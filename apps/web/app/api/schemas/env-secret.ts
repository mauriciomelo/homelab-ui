export const ENV_SECRET_SUFFIX = '-env';
export const ENV_SECRET_UPDATED_AT_ANNOTATION =
  'tesselar.io/env-secret-updated-at';
export const ENV_SECRET_STAGING_ANNOTATION = 'tesselar.io/env-secret-staging';
export const ENV_SECRET_REVISION_ANNOTATION =
  'tesselar.io/env-secret-revision';

export const APP_ENV_SECRET_LABELS = {
  'app.kubernetes.io/managed-by': 'tesselar',
  'tesselar.io/secret-role': 'app-env',
} as const;

export const appNamePattern =
  /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;

export const envSecretKeyPattern = /^[-._a-zA-Z0-9]+$/;

// @kubernetes/client-node's ObjectSerializer builds plain objects for Secret.data
// maps and silently drops "__proto__" during serialization/deserialization.
export const reservedEnvSecretKeys: ReadonlySet<string> = new Set([
  '__proto__',
]);

export function isValidEnvSecretKey(key: string) {
  return (
    key.length > 0 &&
    key.length <= 253 &&
    envSecretKeyPattern.test(key) &&
    !reservedEnvSecretKeys.has(key)
  );
}

export function envSecretName(appName: string) {
  return `${appName}${ENV_SECRET_SUFFIX}`;
}

export function isAppEnvSecretRef(
  appName: string,
  secretKeyRef?: { name: string; key: string },
) {
  return Boolean(
    appName && secretKeyRef && secretKeyRef.name === envSecretName(appName),
  );
}
