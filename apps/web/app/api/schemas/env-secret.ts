export const ENV_SECRET_SUFFIX = '-env';
export const ENV_SECRET_UPDATED_AT_ANNOTATION =
  'tesselar.io/env-secret-updated-at';

export const APP_ENV_SECRET_LABELS = {
  'app.kubernetes.io/managed-by': 'tesselar',
  'tesselar.io/secret-role': 'app-env',
} as const;

export const appNamePattern =
  /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;

export const envSecretKeyPattern = /^[-._a-zA-Z0-9]+$/;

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
