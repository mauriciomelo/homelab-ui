import * as z from 'zod';

import {
  AdditionalResourceSchema,
  AppBundleSchema,
  AppSchema,
} from './schemas';
import {
  deploymentSchema,
  ENV_SECRET_UPDATED_AT_ANNOTATION,
  ingressSchema,
  namespaceSchema,
  serviceSchema,
} from './schemas';

type HealthCheck = NonNullable<AppSchema['spec']['health']>['check'];

const HEALTH_DEFAULTS = {
  startup: {
    initialDelaySeconds: 5,
    periodSeconds: 5,
    timeoutSeconds: 2,
    failureThreshold: 60,
  },
  readiness: {
    periodSeconds: 10,
    timeoutSeconds: 2,
    successThreshold: 1,
    failureThreshold: 3,
  },
  liveness: {
    periodSeconds: 10,
    timeoutSeconds: 2,
    successThreshold: 1,
    failureThreshold: 3,
  },
};

/**
 * Generates Kubernetes manifests (Deployment, Ingress, Kustomization, etc.)
 * from the base app schema.
 */
export type AppManifests = {
  deployment: z.infer<typeof deploymentSchema>;
  ingress: z.infer<typeof ingressSchema>;
  exceptionRoute?: ReturnType<typeof buildExceptionRoute>;
  service: z.infer<typeof serviceSchema>;
  namespace: z.infer<typeof namespaceSchema>;
  additionalResources: AdditionalResourceSchema[];
};

export const exceptionMarker = 'tesselar.io/has-auth-exceptions';
export const exceptionRouteName = (name: string) => name + '-auth-exceptions';

function buildExceptionRoute(app: AppSchema, host: string) {
  const { authentication, port } = app.spec.ingress;
  if (!authentication?.enabled || !authentication.exceptions?.length) return;

  return {
    apiVersion: 'traefik.io/v1alpha1',
    kind: 'IngressRoute',
    metadata: { name: exceptionRouteName(app.metadata.name) },
    spec: {
      entryPoints: ['websecure'],
      tls: {},
      routes: authentication.exceptions.map(({ method, path }) => ({
        kind: 'Rule',
        match: `Host(\`${host}\`) && Path(\`${path}\`) && Method(\`${method}\`)`,
        priority: 200,
        services: [{ name: app.metadata.name, port: port.name }],
      })),
    },
  };
}

export function toManifests(
  app: AppSchema,
  domain = '${DOMAIN}',
  middleware = 'tesselar-system-shared-login@kubernetescrd',
): AppManifests {
  const host = `${app.metadata.name}.${domain}`;
  const protectedHost = app.spec.ingress.authentication?.enabled;
  if (protectedHost) {
    // Traefik treats braces and backticks as syntax even inside matchers.
    z.string()
      .regex(/^[a-z0-9-]+$/)
      .parse(app.metadata.name);
    if (domain !== '${DOMAIN}')
      z.string()
        .regex(/^[a-z0-9.-]+$/)
        .parse(domain);
    z.string()
      .regex(/^[a-z0-9.-]+@kubernetescrd$/)
      .parse(middleware);
  }
  const exceptionRoute = buildExceptionRoute(app, host);
  const healthProbes = app.spec.health
    ? buildHealthProbes(app.spec.health.check)
    : {};
  const envSecretUpdatedAt =
    app.metadata.annotations?.[ENV_SECRET_UPDATED_AT_ANNOTATION];
  const deployment: z.infer<typeof deploymentSchema> = {
    apiVersion: 'apps/v1',
    kind: 'Deployment' as const,
    metadata: {
      name: app.metadata.name,
    },
    spec: {
      strategy: {
        type: 'Recreate',
      },
      selector: {
        matchLabels: {
          app: app.metadata.name,
        },
      },
      template: {
        metadata: {
          labels: {
            app: app.metadata.name,
          },
          ...(envSecretUpdatedAt
            ? {
                annotations: {
                  [ENV_SECRET_UPDATED_AT_ANNOTATION]: envSecretUpdatedAt,
                },
              }
            : {}),
        },
        spec: {
          containers: [
            {
              name: app.metadata.name,
              image: app.spec.image,
              ports: app.spec.ports.map((port) => ({
                name: port.name,
                containerPort: port.containerPort,
              })),
              env: toContainerEnvVariables(app.spec.envVariables),
              resources: app.spec.resources,
              volumeMounts: app.spec.volumeMounts,
              ...healthProbes,
            },
          ],

          volumes: deriveVolumesFromMounts(app.spec.volumeMounts),
        },
      },
    },
  };

  const ingress: z.infer<typeof ingressSchema> = {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress' as const,
    metadata: {
      name: app.metadata.name,
      annotations: protectedHost
        ? {
            'traefik.ingress.kubernetes.io/router.entrypoints': 'websecure',
            'traefik.ingress.kubernetes.io/router.middlewares': middleware,
            'traefik.ingress.kubernetes.io/router.priority': '100',
            ...(exceptionRoute && { [exceptionMarker]: 'true' }),
          }
        : {},
    },
    spec: {
      ...(protectedHost && {
        ingressClassName: 'traefik',
        tls: [{ hosts: [host] }],
      }),
      rules: [
        {
          host,
          http: {
            paths: [
              {
                path: '/',
                pathType: 'Prefix' as const,
                backend: {
                  service: {
                    name: app.metadata.name,
                    port: { name: app.spec.ingress.port.name },
                  },
                },
              },
            ],
          },
        },
      ],
    },
  };

  const service: z.infer<typeof serviceSchema> = {
    apiVersion: 'v1',
    kind: 'Service' as const,
    metadata: {
      name: app.metadata.name,
    },
    spec: {
      type: 'ClusterIP',
      selector: {
        app: app.metadata.name,
      },
      ports: app.spec.ports.map((port) => ({
        name: port.name,
        port: port.containerPort,
        protocol: 'TCP',
        targetPort: port.name,
      })),
    },
  };

  const namespace: z.infer<typeof namespaceSchema> = {
    apiVersion: 'v1',
    kind: 'Namespace' as const,
    metadata: {
      name: app.metadata.name,
      labels: {
        name: app.metadata.name,
      },
    },
  };

  return {
    deployment,
    ingress,
    exceptionRoute,
    service,
    namespace,
    additionalResources: [],
  };
}

export function toBundleManifests({
  app,
  additionalResources,
}: AppBundleSchema): AppManifests {
  return {
    ...toManifests(app),
    additionalResources,
  };
}

function buildHealthProbes(check: HealthCheck) {
  return {
    startupProbe: {
      httpGet: { path: check.path, port: check.port },
      ...HEALTH_DEFAULTS.startup,
    },
    readinessProbe: {
      httpGet: { path: check.path, port: check.port },
      ...HEALTH_DEFAULTS.readiness,
    },
    livenessProbe: {
      httpGet: { path: check.path, port: check.port },
      ...HEALTH_DEFAULTS.liveness,
    },
  };
}

function deriveVolumesFromMounts(volumeMounts: AppSchema['spec']['volumeMounts']) {
  if (!volumeMounts) {
    return;
  }

  const claimNameSet = new Set(
    volumeMounts.map((volumeMount) => volumeMount.name),
  );

  return Array.from(claimNameSet).map((volumeMountName) => ({
    name: volumeMountName,
    persistentVolumeClaim: {
      claimName: volumeMountName,
    },
  }));
}

function toContainerEnvVariables(envVariables: AppSchema['spec']['envVariables']) {
  return envVariables.map((envVariable) => {
    if (envVariable.valueFrom) {
      return {
        name: envVariable.name,
        valueFrom: envVariable.valueFrom,
      };
    }

    return {
      name: envVariable.name,
      value: envVariable.value ?? '',
    };
  });
}
