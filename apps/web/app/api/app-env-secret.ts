import type * as k8s from '@kubernetes/client-node';

import { coreApi } from './k8s';
import {
  APP_ENV_SECRET_LABELS,
  ENV_SECRET_STAGING_ANNOTATION,
  envSecretName,
  isAppEnvSecretRef,
  type AppSchema,
} from './schemas';

export function setStringEntry(
  target: Record<string, string>,
  key: string,
  value: string,
) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function mergeStringEntries(
  base: Record<string, string>,
  override: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    setStringEntry(merged, key, value);
  }
  for (const [key, value] of Object.entries(override)) {
    setStringEntry(merged, key, value);
  }
  return merged;
}

export function hasOwnStringEntry(
  record: Record<string, string>,
  key: string,
): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

export function isOwnedEnvSecret(
  secret: k8s.V1Secret,
  appName: string,
  appUid?: string,
): boolean {
  if (!appUid || secret.metadata?.deletionTimestamp) {
    return false;
  }
  if (secret.type !== 'Opaque') {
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
  if (!ownerReferences || ownerReferences.length === 0) {
    return false;
  }
  return ownerReferences.some(
    (reference) =>
      reference.apiVersion === 'tesselar.io/v1alpha1' &&
      reference.kind === 'App' &&
      reference.name === appName &&
      reference.uid === appUid,
  );
}

export function buildEnvSecretBody(
  appName: string,
  data: Record<string, string>,
  appUid?: string,
  existing?: k8s.V1Secret,
  stagingRevision?: string | null,
): k8s.V1Secret {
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
        },
      ]
    : existing?.metadata?.ownerReferences;

  const nextAnnotations = buildEnvSecretAnnotations(
    existing?.metadata?.annotations,
    stagingRevision,
  );
  const { annotations: _existingAnnotations, ...existingMetadata } =
    existing?.metadata ?? {};
  void _existingAnnotations;

  return {
    ...existingWithoutStringData,
    apiVersion: 'v1',
    kind: 'Secret',
    type: 'Opaque',
    metadata: {
      ...existingMetadata,
      name: secretName,
      namespace: appName,
      labels: {
        ...existing?.metadata?.labels,
        ...APP_ENV_SECRET_LABELS,
        'app.kubernetes.io/name': appName,
      },
      ...(nextAnnotations ? { annotations: nextAnnotations } : {}),
      ...(ownerReferences ? { ownerReferences } : {}),
    },
    data,
  };
}

function buildEnvSecretAnnotations(
  existingAnnotations: Record<string, string> | undefined,
  stagingRevision: string | null | undefined,
): Record<string, string> | undefined {
  if (stagingRevision === undefined) {
    return existingAnnotations;
  }

  const next: Record<string, string> = { ...existingAnnotations };
  if (stagingRevision === null) {
    delete next[ENV_SECRET_STAGING_ANNOTATION];
    return Object.keys(next).length > 0 ? next : undefined;
  }

  next[ENV_SECRET_STAGING_ANNOTATION] = stagingRevision;
  return next;
}

export async function deleteEnvSecretWithPreconditions(
  appName: string,
  secret: k8s.V1Secret,
) {
  const uid = secret.metadata?.uid;
  const resourceVersion = secret.metadata?.resourceVersion;
  const preconditions =
    uid || resourceVersion
      ? {
          ...(uid ? { uid } : {}),
          ...(resourceVersion ? { resourceVersion } : {}),
        }
      : undefined;

  await coreApi().deleteNamespacedSecret({
    name: envSecretName(appName),
    namespace: appName,
    ...(preconditions ? { body: { preconditions } } : {}),
  });
}

export function getAppReferencedEnvSecretKeys(
  appName: string,
  envVariables: AppSchema['spec']['envVariables'],
): Set<string> {
  const keys = new Set<string>();
  for (const envVariable of envVariables) {
    const secretKeyRef = envVariable.valueFrom?.secretKeyRef;
    if (secretKeyRef && isAppEnvSecretRef(appName, secretKeyRef)) {
      keys.add(secretKeyRef.key);
    }
  }
  return keys;
}

export function inspectDeploymentEnvSecretUsage(
  deployment: k8s.V1Deployment | undefined,
  secretName: string,
): { usesEnvFrom: boolean; keys: Set<string> } {
  const keys = new Set<string>();
  let usesEnvFrom = false;
  const podSpec = deployment?.spec?.template.spec;
  const containers = [
    ...(podSpec?.containers ?? []),
    ...(podSpec?.initContainers ?? []),
  ];

  for (const container of containers) {
    for (const envFromSource of container.envFrom ?? []) {
      if (envFromSource.secretRef?.name === secretName) {
        usesEnvFrom = true;
      }
    }
    for (const envVar of container.env ?? []) {
      const secretKeyRef = envVar.valueFrom?.secretKeyRef;
      if (secretKeyRef?.name === secretName && secretKeyRef.key) {
        keys.add(secretKeyRef.key);
      }
    }
  }

  return { usesEnvFrom, keys };
}

function getHttpErrorCode(error: unknown): number | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'number'
  ) {
    return error.code;
  }
  return undefined;
}

export async function pruneOwnedEnvSecret({
  appName,
  appUid,
  appEnvSecretRevision,
  envVariables,
  deployment,
}: {
  appName: string;
  appUid: string;
  appEnvSecretRevision?: string;
  envVariables: AppSchema['spec']['envVariables'];
  deployment?: k8s.V1Deployment;
}) {
  const secretName = envSecretName(appName);
  const appKeys = getAppReferencedEnvSecretKeys(appName, envVariables);
  const deploymentUsage = inspectDeploymentEnvSecretUsage(
    deployment,
    secretName,
  );
  if (deploymentUsage.usesEnvFrom) {
    return;
  }

  const referencedKeys = new Set([...appKeys, ...deploymentUsage.keys]);
  const secret = await coreApi()
    .readNamespacedSecret({ name: secretName, namespace: appName })
    .catch((error: unknown) => {
      const code = getHttpErrorCode(error);
      if (code === 404 || (code === 403 && referencedKeys.size === 0)) {
        return undefined;
      }
      throw error;
    });

  if (!secret || !isOwnedEnvSecret(secret, appName, appUid)) {
    return;
  }

  const secretStagingRevision =
    secret.metadata?.annotations?.[ENV_SECRET_STAGING_ANNOTATION];
  if (
    secretStagingRevision &&
    secretStagingRevision !== appEnvSecretRevision
  ) {
    // Secret was staged for a newer/uncommitted App update; do not prune with an older App generation.
    return;
  }

  if (referencedKeys.size === 0) {
    await deleteEnvSecretWithPreconditions(appName, secret).catch(
      (error: unknown) => {
        const code = getHttpErrorCode(error);
        if (code !== 404 && code !== 409) {
          throw error;
        }
      },
    );
    return;
  }

  const existingData = secret.data ?? {};
  const existingKeys = Object.keys(existingData);
  const hasUnreferencedKeys = existingKeys.some(
    (key) => !referencedKeys.has(key),
  );
  if (!hasUnreferencedKeys) {
    return;
  }

  const prunedData: Record<string, string> = {};
  for (const [key, value] of Object.entries(existingData)) {
    if (referencedKeys.has(key)) {
      setStringEntry(prunedData, key, value);
    }
  }

  await coreApi()
    .replaceNamespacedSecret({
      name: secretName,
      namespace: appName,
      body: buildEnvSecretBody(appName, prunedData, appUid, secret, null),
    })
    .catch((error: unknown) => {
      const code = getHttpErrorCode(error);
      if (code !== 404 && code !== 409) {
        throw error;
      }
    });
}
