import {
  PatchStrategy,
  setHeaderOptions,
  type V1Secret,
} from '@kubernetes/client-node';
import { z } from 'zod/v4';
import fs from 'fs';
import YAML from 'yaml';
import isEqual from 'lodash/isEqual';
import { appsApi, customObjectsApi, coreApi } from './k8s';
import { getLiveApps, watchLiveApps } from './applications';
import {
  APP_ENV_SECRET_LABELS,
  ENV_SECRET_UPDATED_AT_ANNOTATION,
  appBundleReadSchema,
  appBundleSchema,
  appNamePattern,
  appSchema,
  appStatusSchema,
  authClientSchema,
  envSecretKeyPattern,
  envSecretName,
  isAppEnvSecretRef,
  persistentVolumeClaimSchema,
  type AppBundleSchema,
  type AdditionalResourceSchema,
  kustomizationSchema,
  namespaceSchema,
} from './schemas';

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
    uid: z.string().optional(),
    annotations: z.record(z.string(), z.string()).optional(),
  }),
});

const createdAppMetadataSchema = z.looseObject({
  metadata: z
    .looseObject({
      uid: z.string().min(1).optional(),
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
  key: z.string().min(1).max(253).regex(envSecretKeyPattern),
});

const envVariableValuesRequestSchema = z.object({
  appName: z.string().min(1).max(253).regex(appNamePattern),
});

export async function getEnvVariableValue(
  input: unknown,
): Promise<{ value: string }> {
  const { appName, key } = envVariableValueRequestSchema.parse(input);
  const { secret } = await readVerifiedEnvSecretForReveal(appName);
  const data = secret.data ?? {};
  if (!Object.prototype.hasOwnProperty.call(data, key)) {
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
  const { secret } = await readVerifiedEnvSecretForReveal(appName);
  const data = secret.data ?? {};
  const values: Record<string, string> = {};
  for (const [key, encoded] of Object.entries(data)) {
    values[key] = Buffer.from(encoded, 'base64').toString('utf8');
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

  let createdEnvSecret: V1Secret | undefined;
  if (needsEnvSecret) {
    if (await hasAuthClient(name, secretName)) {
      throw new Error(
        `Secret "${secretName}" conflicts with an existing AuthClient.`,
      );
    }
    const existingSecret = await readEnvSecretIfExists(name);
    if (existingSecret) {
      throw new Error(
        `Secret "${secretName}" already exists in namespace "${name}".`,
      );
    }
    createdEnvSecret = await coreApi().createNamespacedSecret({
      namespace: name,
      body: buildEnvSecretBody(name, nextSecretData),
    });
  }

  try {
    await applyAdditionalResources(name, bundle.additionalResources);
    const createdAppResult: unknown =
      await customObjectsApi().createNamespacedCustomObject({
        ...identity,
        namespace: name,
        body: {
          ...bundle.app,
          metadata: { ...bundle.app.metadata, namespace: name },
          spec: {
            ...bundle.app.spec,
            envVariables: persistedEnvVariables,
          },
        },
      });

    const parsedCreated = createdAppMetadataSchema.safeParse(createdAppResult);
    const createdUid = parsedCreated.success
      ? parsedCreated.data.metadata?.uid
      : undefined;
    if (createdEnvSecret && createdUid) {
      const latestSecret =
        (await readEnvSecretIfExists(name)) ?? createdEnvSecret;
      await coreApi().replaceNamespacedSecret({
        name: secretName,
        namespace: name,
        body: buildEnvSecretBody(
          name,
          nextSecretData,
          createdUid,
          latestSecret,
        ),
      });
    }
  } catch (error) {
    if (createdEnvSecret) {
      await coreApi()
        .deleteNamespacedSecret({ name: secretName, namespace: name })
        .catch(() => undefined);
    }
    throw error;
  }

  return { success: true };
}

export async function updateApp(input: AppBundleSchema) {
  const bundle = appBundleSchema.parse(input);
  if (!bundle.clusterResourceVersion) {
    throw new Error('Reload the app from the cluster before updating it.');
  }
  const name = bundle.app.metadata.name;
  const { stored } = await readStoredApp(name);
  if (bundle.clusterResourceVersion !== stored.metadata.resourceVersion) {
    throw new Error('The app changed in the cluster. Reload it before saving.');
  }

  const existingSecret = await verifyUpdateEnvSecretPreconditions({
    appName: name,
    appUid: stored.metadata.uid,
    expectedResourceVersion: bundle.envSecretResourceVersion,
  });

  const { nextSecretData, persistedEnvVariables } = prepareUpdateEnvSecret(
    name,
    bundle.app.spec.envVariables,
    existingSecret?.data ?? {},
  );

  if (Object.keys(nextSecretData).length > 0 && !existingSecret) {
    await assertNoAuthClientCollision(name, envSecretName(name));
  }

  await applyAdditionalResources(name, bundle.additionalResources);

  const secretChanged = await reconcileEnvSecret({
    appName: name,
    appUid: stored.metadata.uid,
    existingSecret,
    nextSecretData,
  });

  const updatedAt = secretChanged ? new Date().toISOString() : undefined;
  const nextAnnotations = updatedAt
    ? {
        ...stored.metadata.annotations,
        [ENV_SECRET_UPDATED_AT_ANNOTATION]: updatedAt,
      }
    : stored.metadata.annotations;

  await customObjectsApi().replaceNamespacedCustomObject({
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
      spec: {
        ...bundle.app.spec,
        envVariables: persistedEnvVariables,
      },
    },
  });

  if (updatedAt) {
    await triggerDeploymentRollout(name, updatedAt);
  }

  return { success: true };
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
}: {
  appName: string;
  appUid?: string;
  expectedResourceVersion?: string;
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

  await assertNoAuthClientCollision(appName, secretName);
  if (!isOwnedEnvSecret(existingSecret, appName, appUid)) {
    throw new Error(
      `Refusing to modify Secret "${secretName}" because it is not managed by Tesselar.`,
    );
  }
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

function isOwnedEnvSecret(
  secret: V1Secret,
  appName: string,
  appUid?: string,
): boolean {
  if (secret.metadata?.deletionTimestamp) {
    return false;
  }
  if (secret.type && secret.type !== 'Opaque') {
    return false;
  }
  const labels = secret.metadata?.labels;
  if (
    !labels ||
    labels['app.kubernetes.io/managed-by'] !==
      APP_ENV_SECRET_LABELS['app.kubernetes.io/managed-by'] ||
    labels['tesselar.io/secret-role'] !==
      APP_ENV_SECRET_LABELS['tesselar.io/secret-role'] ||
    labels['app.kubernetes.io/name'] !== appName
  ) {
    return false;
  }
  const ownerReferences = secret.metadata?.ownerReferences;
  if (ownerReferences && ownerReferences.length > 0) {
    return ownerReferences.some(
      (reference) =>
        reference.kind === 'App' &&
        reference.name === appName &&
        (!appUid || reference.uid === appUid),
    );
  }
  return true;
}

async function readVerifiedEnvSecretForReveal(appName: string) {
  const { stored } = await readStoredApp(appName);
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
  return { stored, secret };
}

function prepareCreateEnvSecret(
  appName: string,
  envVariables: AppBundleSchema['app']['spec']['envVariables'],
) {
  const secretName = envSecretName(appName);
  const nextSecretData: Record<string, string> = {};
  const persistedEnvVariables: AppBundleSchema['app']['spec']['envVariables'] =
    [];

  for (const envVariable of envVariables) {
    if (envVariable.valueFrom) {
      if (isAppEnvSecretRef(appName, envVariable.valueFrom.secretKeyRef)) {
        throw new Error(
          `Environment variable "${envVariable.name}" requires a value when creating an app.`,
        );
      }
      persistedEnvVariables.push(envVariable);
      continue;
    }

    const value = envVariable.value ?? '';
    nextSecretData[envVariable.name] = Buffer.from(value, 'utf8').toString(
      'base64',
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
  }

  return { nextSecretData, persistedEnvVariables };
}

function prepareUpdateEnvSecret(
  appName: string,
  envVariables: AppBundleSchema['app']['spec']['envVariables'],
  existingData: Record<string, string>,
) {
  const secretName = envSecretName(appName);
  const nextSecretData: Record<string, string> = {};
  const persistedEnvVariables: AppBundleSchema['app']['spec']['envVariables'] =
    [];

  for (const envVariable of envVariables) {
    if (envVariable.valueFrom) {
      if (!isAppEnvSecretRef(appName, envVariable.valueFrom.secretKeyRef)) {
        persistedEnvVariables.push(envVariable);
        continue;
      }

      const sourceKey = envVariable.valueFrom.secretKeyRef.key;
      if (!Object.prototype.hasOwnProperty.call(existingData, sourceKey)) {
        throw new Error(
          `Environment variable "${envVariable.name}" references a missing secret key "${sourceKey}". Enter a new value or reload.`,
        );
      }

      nextSecretData[envVariable.name] = existingData[sourceKey];
      persistedEnvVariables.push({
        name: envVariable.name,
        valueFrom: {
          secretKeyRef: {
            name: secretName,
            key: envVariable.name,
          },
        },
      });
      continue;
    }

    const value = envVariable.value ?? '';
    nextSecretData[envVariable.name] = Buffer.from(value, 'utf8').toString(
      'base64',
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
  }

  return { nextSecretData, persistedEnvVariables };
}

function buildEnvSecretBody(
  appName: string,
  data: Record<string, string>,
  appUid?: string,
  existing?: V1Secret,
): V1Secret {
  const secretName = envSecretName(appName);
  const existingWithoutStringData = existing
    ? (({ stringData: _ignored, ...rest }) => {
        void _ignored;
        return rest;
      })(existing)
    : undefined;

  const ownerReferences = appUid
    ? [
        {
          apiVersion: 'tesselar.io/v1alpha1',
          kind: 'App',
          name: appName,
          uid: appUid,
          controller: true,
          blockOwnerDeletion: true,
        },
      ]
    : existing?.metadata?.ownerReferences;

  return {
    ...existingWithoutStringData,
    apiVersion: 'v1',
    kind: 'Secret',
    type: 'Opaque',
    metadata: {
      ...existing?.metadata,
      name: secretName,
      namespace: appName,
      labels: {
        ...existing?.metadata?.labels,
        ...APP_ENV_SECRET_LABELS,
        'app.kubernetes.io/name': appName,
      },
      ...(ownerReferences ? { ownerReferences } : {}),
    },
    data,
  };
}

async function reconcileEnvSecret({
  appName,
  appUid,
  existingSecret,
  nextSecretData,
}: {
  appName: string;
  appUid?: string;
  existingSecret?: V1Secret;
  nextSecretData: Record<string, string>;
}): Promise<boolean> {
  const secretName = envSecretName(appName);
  const hasEntries = Object.keys(nextSecretData).length > 0;

  if (!hasEntries) {
    if (!existingSecret) {
      return false;
    }
    await coreApi().deleteNamespacedSecret({
      name: secretName,
      namespace: appName,
    });
    return true;
  }

  if (!existingSecret) {
    await coreApi().createNamespacedSecret({
      namespace: appName,
      body: buildEnvSecretBody(appName, nextSecretData, appUid),
    });
    return true;
  }

  const existingData = existingSecret.data ?? {};
  const needsOwnerRef =
    Boolean(appUid) &&
    !(existingSecret.metadata?.ownerReferences ?? []).some(
      (ref) => ref.kind === 'App' && ref.name === appName && ref.uid === appUid,
    );

  if (isEqual(existingData, nextSecretData) && !needsOwnerRef) {
    return false;
  }

  await coreApi().replaceNamespacedSecret({
    name: secretName,
    namespace: appName,
    body: buildEnvSecretBody(appName, nextSecretData, appUid, existingSecret),
  });

  return !isEqual(existingData, nextSecretData);
}

async function triggerDeploymentRollout(name: string, updatedAt: string) {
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
                  [ENV_SECRET_UPDATED_AT_ANNOTATION]: updatedAt,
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
