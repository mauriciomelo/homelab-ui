import { z } from 'zod';
import {
  additionalResourceSchema,
  deriveResourceReferences,
} from './additional-resource-schema';
import { appInputSchema, appSchema, defaultAppData } from './app-schema';
import {
  envSecretKeyPattern,
  envSecretName,
  isAppEnvSecretRef,
  isValidEnvSecretKey,
  reservedEnvSecretKeys,
} from './env-secret';

export const appBundleReadSchema = z.object({
  clusterResourceVersion: z.string().min(1).optional(),
  envSecretResourceVersion: z.string().min(1).optional(),
  app: appSchema,
  additionalResources: z.array(additionalResourceSchema),
});

const appBundleInputSchema = appBundleReadSchema.extend({ app: appInputSchema });

export const appBundleSchema = appBundleInputSchema.superRefine((data, ctx) => {
  validateBrokenEnvReferences(data).forEach(({ index }) => {
    ctx.addIssue({
      code: 'custom',
      message: 'Secret reference must match an existing resource',
      path: ['app', 'spec', 'envVariables', index, 'value'],
    });
  });

  validateDuplicateEnvVariables(data).forEach(({ index }) => {
    ctx.addIssue({
      code: 'custom',
      message: 'Duplicate environment variable name',
      path: ['app', 'spec', 'envVariables', index, 'name'],
    });
  });

  validateInvalidEnvSecretKeys(data).forEach(({ index, message }) => {
    ctx.addIssue({
      code: 'custom',
      message,
      path: ['app', 'spec', 'envVariables', index, 'name'],
    });
  });

  validateReservedAuthClientNames(data).forEach(({ index }) => {
    ctx.addIssue({
      code: 'custom',
      message: 'AuthClient name conflicts with the app environment secret',
      path: ['additionalResources', index, 'metadata', 'name'],
    });
  });

  validateBrokenVolumeMountReferences(data).forEach(({ index }) => {
    ctx.addIssue({
      code: 'custom',
      message: 'Volume mount must reference a persistent volume',
      path: ['app', 'spec', 'volumeMounts', index, 'name'],
    });
  });
});

export type AppBundleSchema = z.infer<typeof appBundleSchema>;

export const defaultAppBundleData = {
  app: defaultAppData,
  additionalResources: [],
} satisfies AppBundleSchema;

function validateBrokenEnvReferences(data: AppBundleSchema) {
  const authClientKeysByName = new Map<string, Set<string>>();

  for (const reference of deriveResourceReferences(data.additionalResources)) {
    authClientKeysByName.set(reference.name, new Set(reference.keys));
  }

  const appName = data.app.metadata.name;

  return data.app.spec.envVariables.flatMap((envVariable, index) => {
    if (!envVariable.valueFrom) {
      return [];
    }

    const secretKeyRef = envVariable.valueFrom.secretKeyRef;

    if (isAppEnvSecretRef(appName, secretKeyRef)) {
      if (!isValidEnvSecretKey(secretKeyRef.key)) {
        return [{ index, secretName: secretKeyRef.name }];
      }
      return [];
    }

    const allowedKeys = authClientKeysByName.get(secretKeyRef.name);
    if (!allowedKeys || !allowedKeys.has(secretKeyRef.key)) {
      return [{ index, secretName: secretKeyRef.name }];
    }

    return [];
  });
}

function validateDuplicateEnvVariables(data: AppBundleSchema) {
  const seenNames = new Set<string>();

  return data.app.spec.envVariables.flatMap((envVariable, index) => {
    const name = envVariable.name.trim();
    if (!name) {
      return [];
    }

    if (seenNames.has(name)) {
      return [{ index, name }];
    }

    seenNames.add(name);
    return [];
  });
}

function validateInvalidEnvSecretKeys(data: AppBundleSchema) {
  const appName = data.app.metadata.name;

  return data.app.spec.envVariables.flatMap((envVariable, index) => {
    const isAuthClientRef =
      Boolean(envVariable.valueFrom) &&
      !isAppEnvSecretRef(appName, envVariable.valueFrom?.secretKeyRef);

    if (isAuthClientRef || !envVariable.name) {
      return [];
    }

    if (envVariable.name.length > 253) {
      return [
        {
          index,
          message: 'Variable name must be 253 characters or fewer',
        },
      ];
    }

    if (reservedEnvSecretKeys.has(envVariable.name)) {
      return [
        {
          index,
          message: `Variable name "${envVariable.name}" is not supported`,
        },
      ];
    }

    if (!envSecretKeyPattern.test(envVariable.name)) {
      return [
        {
          index,
          message:
            'Variable name may only contain letters, numbers, ".", "-" or "_"',
        },
      ];
    }

    return [];
  });
}

function validateReservedAuthClientNames(data: AppBundleSchema) {
  const reservedName = data.app.metadata.name
    ? envSecretName(data.app.metadata.name)
    : '';

  if (!reservedName) {
    return [];
  }

  return data.additionalResources.flatMap((resource, index) => {
    if (
      resource.kind === 'AuthClient' &&
      resource.metadata.name === reservedName
    ) {
      return [{ index }];
    }
    return [];
  });
}

function validateBrokenVolumeMountReferences(data: AppBundleSchema) {
  const pvcNames = new Set(
    data.additionalResources
      .filter((resource) => resource.kind === 'PersistentVolumeClaim')
      .map((resource) => resource.metadata.name),
  );

  return (data.app.spec.volumeMounts ?? []).flatMap((volumeMount, index) => {
    if (!pvcNames.has(volumeMount.name)) {
      return [{ index, name: volumeMount.name }];
    }

    return [];
  });
}
