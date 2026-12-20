import {
  PatchStrategy,
  setHeaderOptions,
  type V1Deployment,
  type V1Secret,
} from '@kubernetes/client-node';
import { z } from 'zod/v4';
import crypto from 'crypto';
import fs from 'fs';
import YAML from 'yaml';
import isEqual from 'lodash/isEqual';
import {
  buildEnvSecretBody,
  deleteEnvSecretWithPreconditions,
  getAppReferencedEnvSecretKeys,
  hasOwnStringEntry,
  inspectDeploymentEnvSecretUsage,
  isOwnedEnvSecret,
  mergeStringEntries,
  setStringEntry,
} from './app-env-secret';
import { appsApi, customObjectsApi, coreApi } from './k8s';
import { getLiveApps, watchLiveApps } from './applications';
import {
  ENV_SECRET_REVISION_ANNOTATION,
  ENV_SECRET_UPDATED_AT_ANNOTATION,
  appBundleReadSchema,
  appBundleSchema,
  appNamePattern,
  appSchema,
  appStatusSchema,
  authClientSchema,
  envSecretName,
  isAppEnvSecretRef,
  isValidEnvSecretKey,
  persistentVolumeClaimSchema,
  type AppBundleSchema,
  type AdditionalResourceSchema,
  kustomizationSchema,
  namespaceSchema,
} from './schemas';

const LAST_APPLIED_ANNOTATION =
  'kubectl.kubernetes.io/last-applied-configuration';

const DETERMINISTIC_WRITE_REJECTION_CODES = new Set([
  400, 401, 403, 404, 409, 422,
]);

const requiredBundleFiles: ReadonlySet<string> = new Set([
  'app.yaml',
  'namespace.yaml',
]);

export type PublishedAppBundle = z.infer<typeof publishedAppBundleSchema>;

export const publishedAppBundleSchema = appBundleReadSchema.safeExtend({
  status: appStatusSchema,
});

const identity = { group: 'tesselar.io', version: 'v1alpha1', plural: 'apps' };
const authClientGroup = {
  group: 'tesselar.io',
  version: 'v1',
  plural: 'authclients',
};

const storedAppSchema = z.looseObject({
  metadata: z.looseObject({
    name: z.string(),
    namespace: z.string(),
    resourceVersion: z.string(),
    generation: z.number().optional(),
    uid: z.string().optional(),
    annotations: z.record(z.string(), z.string()).optional(),
  }),
});

const writtenAppMetadataSchema = z.looseObject({
  metadata: z
    .looseObject({
      uid: z.string().min(1).optional(),
      generation: z.number().optional(),
    })
    .optional(),
});

// PVC lists identify the item type once, so items can omit apiVersion and kind.
const persistentVolumeClaimResponseSchema = z
  .object({
    ...persistentVolumeClaimSchema.shape,
    apiVersion: z.literal('v1').optional(),
    kind: z.literal('PersistentVolumeClaim').optional(),
  })
  .transform(({ metadata, spec }) =>
    persistentVolumeClaimSchema.parse({
      apiVersion: 'v1',
      kind: 'PersistentVolumeClaim',
      metadata,
      spec,
    }),
  );

const envVariableValueRequestSchema = z.object({
  appName: z.string().min(1).max(253).regex(appNamePattern),
  key: z
    .string()
    .refine(isValidEnvSecretKey, 'Invalid environment variable key'),
});

const envVariableValuesRequestSchema = z.object({
  appName: z.string().min(1).max(253).regex(appNamePattern),
});

export async function getEnvVariableValue(
  input: unknown,
): Promise<{ value: string }> {
  const { appName, key } = envVariableValueRequestSchema.parse(input);
  const { app, secret } = await readVerifiedEnvSecretForReveal(appName);
  const referencedKeys = getAppReferencedEnvSecretKeys(
    appName,
    app.spec.envVariables,
  );
  const data = secret.data ?? {};
  if (!referencedKeys.has(key) || !hasOwnStringEntry(data, key)) {
    throw new Error(
      `Environment variable "${key}" was not found in Secret "${envSecretName(appName)}".`,
    );
  }
  return {
    value: Buffer.from(data[key], 'base64').toString('utf8'),
  };
}

export async function getEnvVariableValues(
  input: unknown,
): Promise<{ values: Record<string, string> }> {
  const { appName } = envVariableValuesRequestSchema.parse(input);
  const { app, secret } = await readVerifiedEnvSecretForReveal(appName);
  const referencedKeys = getAppReferencedEnvSecretKeys(
    appName,
    app.spec.envVariables,
  );
  const data = secret.data ?? {};
  const values: Record<string, string> = {};
  for (const [key, encoded] of Object.entries(data)) {
    if (referencedKeys.has(key)) {
      setStringEntry(values, key, Buffer.from(encoded, 'base64').toString('utf8'));
    }
  }
  return { values };
}

export async function getApp(input: unknown): Promise<AppBundleSchema> {
  const { appName: name } = z
    .object({ appName: z.string().min(1) })
    .parse(input);
  const { stored, app } = await readStoredApp(name);
  const [additionalResources, envSecret] = await Promise.all([
    readAdditionalResources(name),
    readEnvSecretIfExists(name),
  ]);
  const ownedEnvSecret =
    envSecret && isOwnedEnvSecret(envSecret, name, stored.metadata.uid)
      ? envSecret
      : undefined;

  return appBundleReadSchema.parse({
    app,
    additionalResources,
    clusterResourceVersion: stored.metadata.resourceVersion,
    ...(ownedEnvSecret?.metadata?.resourceVersion && {
      envSecretResourceVersion: ownedEnvSecret.metadata.resourceVersion,
    }),
  });
}

export async function createApp(input: AppBundleSchema) {
  const bundle = appBundleSchema.parse(input);
  const name = bundle.app.metadata.name;
  const existing: unknown = await customObjectsApi()
    .getNamespacedCustomObject({ ...identity, name, namespace: name })
    .catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
      return undefined;
    });
  if (existing !== undefined) throw new Error(`App "${name}" already exists.`);

  const { nextSecretData, persistedEnvVariables } = prepareCreateEnvSecret(
    name,
    bundle.app.spec.envVariables,
  );
  const needsEnvSecret = Object.keys(nextSecretData).length > 0;
  const secretName = envSecretName(name);

  try {
    await coreApi().readNamespace({ name });
  } catch (error) {
    if (!isNotFound(error)) throw error;
    await coreApi().createNamespace({
      body: { apiVersion: 'v1', kind: 'Namespace', metadata: { name } },
    });
  }

  const createRevision = needsEnvSecret ? crypto.randomUUID() : undefined;

  let createdEnvSecret: V1Secret | undefined;
  if (needsEnvSecret) {
    await assertNoAuthClientCollision(name, secretName);
    const existingSecret = await readEnvSecretIfExists(name);
    if (existingSecret) {
      throw new Error(
        `Secret "${secretName}" already exists in namespace "${name}".`,
      );
    }
    createdEnvSecret = await coreApi().createNamespacedSecret({
      namespace: name,
      body: buildEnvSecretBody(
        name,
        nextSecretData,
        undefined,
        undefined,
        createRevision,
      ),
    });
  }

  const nextCreateAnnotations = buildNextAppAnnotations({
    submittedAnnotations: bundle.app.metadata.annotations,
    secretRevision: createRevision,
    omitWhenEmpty: true,
  });
  const { annotations: _submittedAnnotations, ...metadataWithoutAnnotations } =
    bundle.app.metadata;
  void _submittedAnnotations;
  const createMetadata = {
    ...metadataWithoutAnnotations,
    namespace: name,
    ...(nextCreateAnnotations ? { annotations: nextCreateAnnotations } : {}),
  };

  let createdAppResult: unknown;
  let appCreateAttempted = false;
  try {
    await applyAdditionalResources(name, bundle.additionalResources);
    appCreateAttempted = true;
    createdAppResult = await customObjectsApi().createNamespacedCustomObject({
      ...identity,
      namespace: name,
      body: {
        ...bundle.app,
        metadata: createMetadata,
        spec: {
          ...bundle.app.spec,
          envVariables: persistedEnvVariables,
        },
      },
    });
  } catch (error) {
    if (createdEnvSecret) {
      await handleFailedCreateAppEnvSecret({
        appName: name,
        appCreateAttempted,
        createRevision,
        createdEnvSecret,
        data: nextSecretData,
        error,
      });
    }
    throw error;
  }

  const parsedCreated = writtenAppMetadataSchema.safeParse(createdAppResult);
  const createdUid = parsedCreated.success
    ? parsedCreated.data.metadata?.uid
    : undefined;
  if (createdEnvSecret && createdUid) {
    await attachCreatedEnvSecretOwner({
      appName: name,
      appUid: createdUid,
      createdEnvSecret,
      data: nextSecretData,
    });
  }

  return { success: true };
}

export async function updateApp(input: AppBundleSchema) {
  const bundle = appBundleSchema.parse(input);
  if (!bundle.clusterResourceVersion) {
    throw new Error('Reload the app from the cluster before updating it.');
  }
  const name = bundle.app.metadata.name;
  const { stored, app: storedApp } = await readStoredApp(name);
  if (bundle.clusterResourceVersion !== stored.metadata.resourceVersion) {
    throw new Error('The app changed in the cluster. Reload it before saving.');
  }

  const wantsAppEnvSecret = bundle.app.spec.envVariables.some(
    (variable) =>
      !variable.valueFrom ||
      isAppEnvSecretRef(name, variable.valueFrom.secretKeyRef),
  );
  const existingSecret = await verifyUpdateEnvSecretPreconditions({
    appName: name,
    appUid: stored.metadata.uid,
    expectedResourceVersion: bundle.envSecretResourceVersion,
    wantsAppEnvSecret,
  });

  const { nextSecretData, persistedEnvVariables } = prepareUpdateEnvSecret(
    name,
    bundle.app.spec.envVariables,
    existingSecret?.data ?? {},
    storedApp.spec.envVariables,
  );

  if (Object.keys(nextSecretData).length > 0 && !existingSecret) {
    await assertNoAuthClientCollision(name, envSecretName(name));
  }

  await applyAdditionalResources(name, bundle.additionalResources);

  const stageResult = await stageEnvSecretBeforeAppUpdate({
    appName: name,
    appUid: stored.metadata.uid,
    existingSecret,
    nextSecretData,
    storedReferencedKeys: getAppReferencedEnvSecretKeys(
      name,
      storedApp.spec.envVariables,
    ),
  });

  const secretChanged = !isEqual(existingSecret?.data ?? {}, nextSecretData);
  const updatedAt = secretChanged ? new Date().toISOString() : undefined;
  const nextAnnotations = buildNextAppAnnotations({
    storedAnnotations: stored.metadata.annotations,
    submittedAnnotations: bundle.app.metadata.annotations,
    updatedAt,
    secretRevision: stageResult.stagingRevision,
  });
  const nextAppSpec = {
    ...bundle.app.spec,
    envVariables: persistedEnvVariables,
  };

  let updatedAppResult: unknown;
  try {
    updatedAppResult = await customObjectsApi().replaceNamespacedCustomObject({
      ...identity,
      name,
      namespace: name,
      body: {
        ...stored,
        metadata: {
          ...stored.metadata,
          ...bundle.app.metadata,
          ...(nextAnnotations ? { annotations: nextAnnotations } : {}),
        },
        spec: nextAppSpec,
      },
    });
  } catch (error) {
    if (
      await canSafelyRollbackUpdateEnvSecret(
        name,
        stored.metadata.resourceVersion,
        error,
      )
    ) {
      await rollbackStagedEnvSecret({
        appName: name,
        appUid: stored.metadata.uid,
        existingSecret,
        stageResult,
      }).catch(() => undefined);
    }
    throw error;
  }

  const specChanged = didAppSpecChange({
    storedGeneration: stored.metadata.generation,
    storedSpec: storedApp.spec,
    nextSpec: nextAppSpec,
    updatedAppResult,
  });

  const deployment = await readDeploymentIfExists(name);
  await finalizeEnvSecretAfterAppUpdate({
    appName: name,
    appUid: stored.metadata.uid,
    existingSecret,
    stageResult,
    nextSecretData,
    deployment,
  });

  const desiredRolloutAt =
    updatedAt ?? nextAnnotations?.[ENV_SECRET_UPDATED_AT_ANNOTATION];
  if (desiredRolloutAt && !specChanged) {
    await reconcileDeploymentRollout(name, desiredRolloutAt, deployment);
  }

  return { success: true };
}

function buildNextAppAnnotations({
  storedAnnotations,
  submittedAnnotations,
  updatedAt,
  secretRevision,
  omitWhenEmpty = false,
}: {
  storedAnnotations?: Record<string, string>;
  submittedAnnotations?: Record<string, string>;
  updatedAt?: string;
  secretRevision?: string;
  omitWhenEmpty?: boolean;
}) {
  if (
    !storedAnnotations &&
    !submittedAnnotations &&
    !updatedAt &&
    !secretRevision
  ) {
    return undefined;
  }

  const merged: Record<string, string> = {
    ...storedAnnotations,
    ...submittedAnnotations,
  };

  delete merged[LAST_APPLIED_ANNOTATION];

  restoreOrUpdateManagedAnnotation(
    merged,
    ENV_SECRET_UPDATED_AT_ANNOTATION,
    storedAnnotations?.[ENV_SECRET_UPDATED_AT_ANNOTATION],
    updatedAt,
  );
  restoreOrUpdateManagedAnnotation(
    merged,
    ENV_SECRET_REVISION_ANNOTATION,
    storedAnnotations?.[ENV_SECRET_REVISION_ANNOTATION],
    secretRevision,
  );

  if (omitWhenEmpty && Object.keys(merged).length === 0) {
    return undefined;
  }

  return merged;
}

function restoreOrUpdateManagedAnnotation(
  target: Record<string, string>,
  key: string,
  storedValue: string | undefined,
  nextValue: string | undefined,
) {
  if (nextValue) {
    target[key] = nextValue;
  } else if (storedValue) {
    target[key] = storedValue;
  } else {
    delete target[key];
  }
}

async function assertNoAuthClientCollision(
  namespace: string,
  secretName: string,
) {
  if (await hasAuthClient(namespace, secretName)) {
    throw new Error(
      `Secret "${secretName}" conflicts with an existing AuthClient.`,
    );
  }
}

async function verifyUpdateEnvSecretPreconditions({
  appName,
  appUid,
  expectedResourceVersion,
  wantsAppEnvSecret,
}: {
  appName: string;
  appUid?: string;
  expectedResourceVersion?: string;
  wantsAppEnvSecret: boolean;
}) {
  const secretName = envSecretName(appName);
  const existingSecret = await readEnvSecretIfExists(appName);

  if (!existingSecret) {
    if (expectedResourceVersion) {
      throw new Error(
        'The app secrets changed in the cluster. Reload it before saving.',
      );
    }
    return undefined;
  }

  if (!isOwnedEnvSecret(existingSecret, appName, appUid)) {
    if (!wantsAppEnvSecret && !expectedResourceVersion) {
      return undefined;
    }
    await assertNoAuthClientCollision(appName, secretName);
    throw new Error(
      `Refusing to modify Secret "${secretName}" because it is not managed by Tesselar.`,
    );
  }

  await assertNoAuthClientCollision(appName, secretName);
  if (existingSecret.metadata?.resourceVersion !== expectedResourceVersion) {
    throw new Error(
      'The app secrets changed in the cluster. Reload it before saving.',
    );
  }

  return existingSecret;
}

export async function* watchApps(): AsyncGenerator<PublishedAppBundle[]> {
  for await (const apps of watchLiveApps()) {
    yield await Promise.all(
      apps.map(async (app) => ({
        ...(await getApp({ appName: app.metadata.name })),
        status: app.status,
      })),
    );
  }
}

export async function listApps(): Promise<PublishedAppBundle[]> {
  const apps = await getLiveApps();
  return Promise.all(
    apps.map(async (app) => ({
      ...(await getApp({ appName: app.metadata.name })),
      status: app.status,
    })),
  );
}

export async function getFile<T>({
  path: filePath,
  schema,
}: {
  path: string;
  schema: z.ZodType<T>;
}): Promise<{ data: T; raw: unknown }> {
  const fileText = await fs.promises.readFile(filePath, 'utf-8');

  const documents = YAML.parseAllDocuments(fileText.toString());
  const errors = documents.flatMap((document) => document.errors);
  if (errors.length > 0) {
    throw errors[0];
  }

  const rawDocuments = documents.map((document) => document.toJSON());
  if (rawDocuments.length === 1) {
    const raw = rawDocuments[0];
    return { data: schema.parse(raw), raw };
  }

  const matched = rawDocuments.find((raw) => schema.safeParse(raw).success);
  if (!matched) {
    throw new Error('No matching document found');
  }

  return { data: schema.parse(matched), raw: matched };
}

export async function readAppBundleFromDirectory(appPath: string): Promise<{
  app: z.infer<typeof appSchema>;
  additionalResources: AdditionalResourceSchema[];
}> {
  const kustomizationResult = await getFile({
    path: `${appPath}/kustomization.yaml`,
    schema: kustomizationSchema,
  });

  const kustomizationResources = new Set(kustomizationResult.data.resources);
  const missingRequiredFiles = requiredBundleFiles.difference(
    kustomizationResources,
  );

  if (missingRequiredFiles.size > 0) {
    throw new Error(
      Array.from(missingRequiredFiles)
        .map(
          (resourceFile) =>
            `kustomization.resources: Missing required resource "${resourceFile}"`,
        )
        .join('; '),
    );
  }

  const appResult = await getCanonicalApp(appPath);
  await getFile({
    path: `${appPath}/namespace.yaml`,
    schema: namespaceSchema,
  });

  function schemaForFile(
    filename: string,
  ): z.ZodType<AdditionalResourceSchema> | undefined {
    if (filename.match(/\.authclient\.yaml$/)) {
      return authClientSchema;
    }

    if (filename.match(/\.persistentvolumeclaim\.yaml$/)) {
      return persistentVolumeClaimSchema;
    }

    return undefined;
  }

  const additionalResources = await Promise.all(
    kustomizationResult.data.resources
      .filter((resourceFile) => !requiredBundleFiles.has(resourceFile))
      .map(async (resourceFile) => {
        const schema = schemaForFile(resourceFile);
        if (!schema) {
          throw new Error(
            `kustomization.resources: Unsupported resource file "${resourceFile}"`,
          );
        }

        const { data } = await getFile({
          path: `${appPath}/${resourceFile}`,
          schema,
        });

        return data;
      }),
  );

  const parsedBundle = appBundleSchema.parse({
    app: appResult,
    additionalResources,
  });

  return {
    app: parsedBundle.app,
    additionalResources: parsedBundle.additionalResources,
  };
}

async function getCanonicalApp(
  appPath: string,
): Promise<z.infer<typeof appSchema>> {
  const { data } = await getFile({
    path: `${appPath}/app.yaml`,
    schema: appSchema,
  });

  return data;
}

async function readStoredApp(name: string) {
  const result: unknown = await customObjectsApi().getNamespacedCustomObject({
    ...identity,
    name,
    namespace: name,
  });
  const stored = storedAppSchema.parse(result);
  if (stored.metadata.name !== name || stored.metadata.namespace !== name) {
    throw new Error('App name must match its namespace.');
  }
  return { stored, app: appSchema.parse(result) };
}

async function readAdditionalResources(namespace: string) {
  const [volumes, clients] = await Promise.all([
    coreApi().listNamespacedPersistentVolumeClaim({ namespace }),
    customObjectsApi().listNamespacedCustomObject({
      ...authClientGroup,
      namespace,
    }),
  ]);
  return [
    ...volumes.items.map((volume) =>
      persistentVolumeClaimResponseSchema.parse(volume),
    ),
    ...z.object({ items: z.array(authClientSchema) }).parse(clients).items,
  ];
}

async function readEnvSecretIfExists(
  appName: string,
): Promise<V1Secret | undefined> {
  return coreApi()
    .readNamespacedSecret({ name: envSecretName(appName), namespace: appName })
    .catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
      return undefined;
    });
}

async function hasAuthClient(
  namespace: string,
  name: string,
): Promise<boolean> {
  const found: unknown = await customObjectsApi()
    .getNamespacedCustomObject({ ...authClientGroup, namespace, name })
    .catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
      return undefined;
    });
  return found !== undefined;
}

async function readVerifiedEnvSecretForReveal(appName: string) {
  const { stored, app } = await readStoredApp(appName);
  const secretName = envSecretName(appName);
  if (await hasAuthClient(appName, secretName)) {
    throw new Error(
      `Secret "${secretName}" is managed by an AuthClient and cannot be revealed here.`,
    );
  }
  const secret = await coreApi().readNamespacedSecret({
    name: secretName,
    namespace: appName,
  });
  if (!isOwnedEnvSecret(secret, appName, stored.metadata.uid)) {
    throw new Error(
      `Secret "${secretName}" is not managed as an app environment secret.`,
    );
  }
  return { stored, app, secret };
}

function findKubernetesEnvExpansionRef(
  value: string,
  earlierNames: ReadonlySet<string>,
): string | undefined {
  const unescaped = value.replaceAll('$$', '');
  for (const match of unescaped.matchAll(/\$\(([^)]+)\)/g)) {
    const referencedName = match[1];
    if (referencedName && earlierNames.has(referencedName)) {
      return referencedName;
    }
  }
  return undefined;
}

function assertNoKubernetesEnvExpansion(
  envName: string,
  value: string,
  earlierNames: ReadonlySet<string>,
) {
  const referencedName = findKubernetesEnvExpansionRef(value, earlierNames);
  if (referencedName) {
    throw new Error(
      `Environment variable "${envName}" references "$(${referencedName})", which Kubernetes does not expand when stored in a Secret. Replace it with the explicit value before saving.`,
    );
  }
}

function prepareCreateEnvSecret(
  appName: string,
  envVariables: AppBundleSchema['app']['spec']['envVariables'],
) {
  const secretName = envSecretName(appName);
  const nextSecretData: Record<string, string> = {};
  const persistedEnvVariables: AppBundleSchema['app']['spec']['envVariables'] =
    [];
  const earlierNames = new Set<string>();

  for (const envVariable of envVariables) {
    if (envVariable.valueFrom) {
      if (isAppEnvSecretRef(appName, envVariable.valueFrom.secretKeyRef)) {
        throw new Error(
          `Environment variable "${envVariable.name}" requires a value when creating an app.`,
        );
      }
      persistedEnvVariables.push(envVariable);
      earlierNames.add(envVariable.name);
      continue;
    }

    const value = envVariable.value ?? '';
    assertNoKubernetesEnvExpansion(envVariable.name, value, earlierNames);
    setStringEntry(
      nextSecretData,
      envVariable.name,
      Buffer.from(value, 'utf8').toString('base64'),
    );
    persistedEnvVariables.push({
      name: envVariable.name,
      valueFrom: {
        secretKeyRef: {
          name: secretName,
          key: envVariable.name,
        },
      },
    });
    earlierNames.add(envVariable.name);
  }

  return { nextSecretData, persistedEnvVariables };
}

function prepareUpdateEnvSecret(
  appName: string,
  envVariables: AppBundleSchema['app']['spec']['envVariables'],
  existingData: Record<string, string>,
  storedEnvVariables: AppBundleSchema['app']['spec']['envVariables'],
) {
  const secretName = envSecretName(appName);
  const nextSecretData: Record<string, string> = {};
  const persistedEnvVariables: AppBundleSchema['app']['spec']['envVariables'] =
    [];
  const earlierNames = new Set<string>();
  const storedLiteralValues = new Map<string, string>();
  for (const storedVariable of storedEnvVariables) {
    if (!storedVariable.valueFrom && storedVariable.value !== undefined) {
      storedLiteralValues.set(storedVariable.name, storedVariable.value);
    }
  }

  for (const envVariable of envVariables) {
    if (envVariable.valueFrom) {
      if (!isAppEnvSecretRef(appName, envVariable.valueFrom.secretKeyRef)) {
        persistedEnvVariables.push(envVariable);
        earlierNames.add(envVariable.name);
        continue;
      }

      const sourceKey = envVariable.valueFrom.secretKeyRef.key;
      if (!hasOwnStringEntry(existingData, sourceKey)) {
        throw new Error(
          `Environment variable "${envVariable.name}" references a missing secret key "${sourceKey}". Enter a new value or reload.`,
        );
      }

      setStringEntry(nextSecretData, envVariable.name, existingData[sourceKey]);
      persistedEnvVariables.push({
        name: envVariable.name,
        valueFrom: {
          secretKeyRef: {
            name: secretName,
            key: envVariable.name,
          },
        },
      });
      earlierNames.add(envVariable.name);
      continue;
    }

    const rawValue = envVariable.value ?? '';
    assertNoKubernetesEnvExpansion(envVariable.name, rawValue, earlierNames);
    const isUnchangedMigratedLiteral =
      storedLiteralValues.get(envVariable.name) === rawValue;
    // Kubernetes reduces "$$" to "$" in literal env values, whereas secretKeyRef supplies
    // stored bytes verbatim. Preserve the original runtime value when migrating existing literals.
    const persistedValue = isUnchangedMigratedLiteral
      ? rawValue.replaceAll('$$', '$')
      : rawValue;
    setStringEntry(
      nextSecretData,
      envVariable.name,
      Buffer.from(persistedValue, 'utf8').toString('base64'),
    );
    persistedEnvVariables.push({
      name: envVariable.name,
      valueFrom: {
        secretKeyRef: {
          name: secretName,
          key: envVariable.name,
        },
      },
    });
    earlierNames.add(envVariable.name);
  }

  return { nextSecretData, persistedEnvVariables };
}

async function attachCreatedEnvSecretOwner({
  appName,
  appUid,
  createdEnvSecret,
  data,
}: {
  appName: string;
  appUid: string;
  createdEnvSecret: V1Secret;
  data: Record<string, string>;
}) {
  const secretName = envSecretName(appName);
  await coreApi().replaceNamespacedSecret({
    name: secretName,
    namespace: appName,
    body: buildEnvSecretBody(appName, data, appUid, createdEnvSecret),
  });
}

type StagedEnvSecretResult = {
  action: 'none' | 'created' | 'updated';
  writtenSecret?: V1Secret;
  stagedData: Record<string, string>;
  stagingRevision?: string;
};

async function stageEnvSecretBeforeAppUpdate({
  appName,
  appUid,
  existingSecret,
  nextSecretData,
  storedReferencedKeys,
}: {
  appName: string;
  appUid?: string;
  existingSecret?: V1Secret;
  nextSecretData: Record<string, string>;
  storedReferencedKeys: ReadonlySet<string>;
}): Promise<StagedEnvSecretResult> {
  const hasEntries = Object.keys(nextSecretData).length > 0;

  if (!hasEntries) {
    return { action: 'none', stagedData: existingSecret?.data ?? {} };
  }

  if (!existingSecret) {
    const stagingRevision = crypto.randomUUID();
    const created = await coreApi().createNamespacedSecret({
      namespace: appName,
      body: buildEnvSecretBody(
        appName,
        nextSecretData,
        appUid,
        undefined,
        stagingRevision,
      ),
    });
    return {
      action: 'created',
      writtenSecret: created,
      stagedData: nextSecretData,
      stagingRevision,
    };
  }

  const existingData = existingSecret.data ?? {};
  // Phase 1 keeps all existing keys while adding/updating new ones so a failed
  // App replace never leaves the still-active App referencing missing keys.
  const stagedData = mergeStringEntries(existingData, nextSecretData);
  const restoresOrAddsKey = Object.keys(nextSecretData).some(
    (key) => !storedReferencedKeys.has(key),
  );

  if (isEqual(existingData, stagedData) && !restoresOrAddsKey) {
    return { action: 'none', stagedData: existingData };
  }

  const stagingRevision = crypto.randomUUID();
  const updated = await coreApi().replaceNamespacedSecret({
    name: envSecretName(appName),
    namespace: appName,
    body: buildEnvSecretBody(
      appName,
      stagedData,
      appUid,
      existingSecret,
      stagingRevision,
    ),
  });
  return {
    action: 'updated',
    writtenSecret: updated,
    stagedData,
    stagingRevision,
  };
}

async function rollbackStagedEnvSecret({
  appName,
  appUid,
  existingSecret,
  stageResult,
}: {
  appName: string;
  appUid?: string;
  existingSecret?: V1Secret;
  stageResult: StagedEnvSecretResult;
}) {
  if (stageResult.action === 'created' && stageResult.writtenSecret) {
    await deleteEnvSecretWithPreconditions(appName, stageResult.writtenSecret);
    return;
  }

  if (
    stageResult.action === 'updated' &&
    existingSecret &&
    stageResult.writtenSecret
  ) {
    const previousRevision =
      existingSecret.metadata?.annotations?.[ENV_SECRET_REVISION_ANNOTATION] ??
      null;
    await coreApi().replaceNamespacedSecret({
      name: envSecretName(appName),
      namespace: appName,
      body: buildEnvSecretBody(
        appName,
        existingSecret.data ?? {},
        appUid,
        stageResult.writtenSecret,
        previousRevision,
      ),
    });
  }
}

async function finalizeEnvSecretAfterAppUpdate({
  appName,
  appUid,
  existingSecret,
  stageResult,
  nextSecretData,
  deployment,
}: {
  appName: string;
  appUid?: string;
  existingSecret?: V1Secret;
  stageResult: StagedEnvSecretResult;
  nextSecretData: Record<string, string>;
  deployment?: V1Deployment;
}) {
  const hasEntries = Object.keys(nextSecretData).length > 0;
  const deletingSecret = !hasEntries && Boolean(existingSecret);
  const keysToRemove = Object.keys(stageResult.stagedData).filter(
    (key) => !hasOwnStringEntry(nextSecretData, key),
  );

  if (
    deploymentStillBlocksEnvSecretCleanup(
      deployment,
      envSecretName(appName),
      keysToRemove,
      deletingSecret,
    )
  ) {
    // Let app-controller prune or delete once it applies the updated Deployment.
    return;
  }

  if (!hasEntries) {
    if (existingSecret) {
      await deleteEnvSecretWithPreconditions(appName, existingSecret);
    }
    return;
  }

  if (isEqual(stageResult.stagedData, nextSecretData)) {
    return;
  }

  const baseSecret = stageResult.writtenSecret ?? existingSecret;
  if (!baseSecret) {
    return;
  }

  await coreApi().replaceNamespacedSecret({
    name: envSecretName(appName),
    namespace: appName,
    body: buildEnvSecretBody(appName, nextSecretData, appUid, baseSecret),
  });
}

function deploymentStillBlocksEnvSecretCleanup(
  deployment: V1Deployment | undefined,
  secretName: string,
  keysToRemove: string[],
  deletingSecret: boolean,
): boolean {
  if (!deployment || (keysToRemove.length === 0 && !deletingSecret)) {
    return false;
  }
  const usage = inspectDeploymentEnvSecretUsage(deployment, secretName);
  if (usage.usesEnvFrom) {
    return true;
  }
  return keysToRemove.some((key) => usage.keys.has(key));
}

function didAppSpecChange({
  storedGeneration,
  storedSpec,
  nextSpec,
  updatedAppResult,
}: {
  storedGeneration?: number;
  storedSpec: AppBundleSchema['app']['spec'];
  nextSpec: AppBundleSchema['app']['spec'];
  updatedAppResult: unknown;
}): boolean {
  const parsedUpdated = writtenAppMetadataSchema.safeParse(updatedAppResult);
  const updatedGeneration = parsedUpdated.success
    ? parsedUpdated.data.metadata?.generation
    : undefined;
  if (
    typeof storedGeneration === 'number' &&
    typeof updatedGeneration === 'number'
  ) {
    return updatedGeneration !== storedGeneration;
  }
  return !isEqual(storedSpec, nextSpec);
}

async function readDeploymentIfExists(
  name: string,
): Promise<V1Deployment | undefined> {
  return appsApi()
    .readNamespacedDeployment({ name, namespace: name })
    .catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
      return undefined;
    });
}

async function reconcileDeploymentRollout(
  name: string,
  desiredRolloutAt: string,
  existingDeployment?: V1Deployment,
) {
  const deployment =
    existingDeployment ?? (await readDeploymentIfExists(name));

  if (!deployment) {
    return;
  }

  const currentRolloutAt =
    deployment.spec?.template.metadata?.annotations?.[
      ENV_SECRET_UPDATED_AT_ANNOTATION
    ];
  if (currentRolloutAt === desiredRolloutAt) {
    return;
  }

  await appsApi()
    .patchNamespacedDeployment(
      {
        name,
        namespace: name,
        body: {
          spec: {
            template: {
              metadata: {
                annotations: {
                  [ENV_SECRET_UPDATED_AT_ANNOTATION]: desiredRolloutAt,
                },
              },
            },
          },
        },
      },
      setHeaderOptions('Content-Type', PatchStrategy.StrategicMergePatch),
    )
    .catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
    });
}

function isDeterministicWriteRejection(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'number' &&
    DETERMINISTIC_WRITE_REJECTION_CODES.has(error.code)
  );
}

async function readStoredAppIfExists(name: string) {
  try {
    const result: unknown = await customObjectsApi().getNamespacedCustomObject({
      ...identity,
      name,
      namespace: name,
    });
    return storedAppSchema.parse(result);
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    throw error;
  }
}

async function handleFailedCreateAppEnvSecret({
  appName,
  appCreateAttempted,
  createRevision,
  createdEnvSecret,
  data,
  error,
}: {
  appName: string;
  appCreateAttempted: boolean;
  createRevision?: string;
  createdEnvSecret: V1Secret;
  data: Record<string, string>;
  error: unknown;
}) {
  if (!appCreateAttempted || isDeterministicWriteRejection(error)) {
    await deleteEnvSecretWithPreconditions(appName, createdEnvSecret).catch(
      () => undefined,
    );
    return;
  }

  let existing: z.infer<typeof storedAppSchema> | undefined;
  try {
    existing = await readStoredAppIfExists(appName);
  } catch {
    return;
  }

  if (!existing) {
    await deleteEnvSecretWithPreconditions(appName, createdEnvSecret).catch(
      () => undefined,
    );
    return;
  }

  const committedRevision =
    existing.metadata.annotations?.[ENV_SECRET_REVISION_ANNOTATION];
  if (
    createRevision &&
    committedRevision === createRevision &&
    existing.metadata.uid
  ) {
    await attachCreatedEnvSecretOwner({
      appName,
      appUid: existing.metadata.uid,
      createdEnvSecret,
      data,
    }).catch(() => undefined);
  }
}

async function canSafelyRollbackUpdateEnvSecret(
  name: string,
  expectedResourceVersion: string,
  error: unknown,
): Promise<boolean> {
  if (isDeterministicWriteRejection(error)) {
    return true;
  }
  try {
    const current = await readStoredAppIfExists(name);
    return current?.metadata.resourceVersion === expectedResourceVersion;
  } catch {
    return false;
  }
}

function isNotFound(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 404
  );
}

async function applyAdditionalResources(
  namespace: string,
  resources: AdditionalResourceSchema[],
) {
  for (const resource of resources) {
    const name = resource.metadata.name;
    if (resource.kind === 'PersistentVolumeClaim') {
      const existing = await coreApi()
        .readNamespacedPersistentVolumeClaim({ name, namespace })
        .catch((error: unknown) => {
          if (!isNotFound(error)) throw error;
          return undefined;
        });
      if (!existing) {
        await coreApi().createNamespacedPersistentVolumeClaim({
          namespace,
          body: {
            ...resource,
            metadata: { ...resource.metadata, namespace },
          },
        });
      } else if (
        !isEqual(persistentVolumeClaimResponseSchema.parse(existing), resource)
      ) {
        await coreApi().replaceNamespacedPersistentVolumeClaim({
          name,
          namespace,
          body: {
            ...existing,
            metadata: { ...existing.metadata, ...resource.metadata, namespace },
            spec: { ...existing.spec, ...resource.spec },
          },
        });
      }
    } else {
      const resourceIdentity = {
        ...authClientGroup,
        namespace,
      };
      const result: unknown = await customObjectsApi()
        .getNamespacedCustomObject({ ...resourceIdentity, name })
        .catch((error: unknown) => {
          if (!isNotFound(error)) throw error;
          return undefined;
        });
      if (result === undefined) {
        await customObjectsApi().createNamespacedCustomObject({
          ...resourceIdentity,
          body: {
            ...resource,
            metadata: { ...resource.metadata, namespace },
          },
        });
      } else if (!isEqual(authClientSchema.parse(result), resource)) {
        const existing = storedAppSchema.parse(result);
        await customObjectsApi().replaceNamespacedCustomObject({
          ...resourceIdentity,
          name,
          body: {
            ...existing,
            metadata: { ...existing.metadata, ...resource.metadata, namespace },
            spec: resource.spec,
          },
        });
      }
    }
  }
}
