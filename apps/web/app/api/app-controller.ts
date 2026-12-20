import * as k8s from '@kubernetes/client-node';
import { ObjectSerializer } from '@kubernetes/client-node/dist/gen/models/ObjectSerializer.js';
import { V1JSONSchemaProps } from '@kubernetes/client-node';
import assert from 'assert';
import isEqual from 'lodash/isEqual';
import omit from 'lodash/omit';
import { z } from 'zod';

import { APP_STATUS } from '@/app/constants';
import { logger } from '@/lib/logger';
import { applyDeploymentJsonPatches } from './app-deployment-overrides';
import { pruneOwnedEnvSecret } from './app-env-secret';
import {
  exceptionMarker,
  exceptionRouteName,
  toManifests,
  type AppManifests,
} from './app-k8s-adapter';
import {
  apiextensionsV1Api,
  appsApi,
  coreApi,
  customObjectsApi,
  networkingApi,
} from './k8s';
import {
  ENV_SECRET_REVISION_ANNOTATION,
  appCrdSchema,
  appResourceSchema,
  appSchema,
  appStatusSchema,
  type AppSchema,
} from './schemas';
import { toKubernetesJsonSchema } from './schemas/kubernetes-schema-compatibility';

const group = 'tesselar.io';
const version = 'v1alpha1';
const plural = 'apps';
const managedByLabel = 'tesselar-app-controller';
const appNameLabel = 'app.kubernetes.io/name';
const systemConfigName = 'tesselar-system-config';
const systemConfigNamespace = 'tesselar-system';
const watchOptions = { allowWatchBookmarks: true };
const openApiV3Schema = createOpenApiV3Schema();
const reconcileQueue = new Map<string, Promise<void>>();
const appControllerLogger = logger.child({ controller: 'app-controller' });

type WatchedApp = k8s.KubernetesObject & {
  apiVersion: 'tesselar.io/v1alpha1';
  kind: 'App';
  metadata: k8s.V1ObjectMeta;
  spec: AppSchema['spec'];
  status?: z.infer<typeof appStatusSchema>;
};

const crd: k8s.V1CustomResourceDefinition = {
  apiVersion: 'apiextensions.k8s.io/v1',
  kind: 'CustomResourceDefinition',
  metadata: {
    name: `${plural}.${group}`,
  },
  spec: {
    group,
    versions: [
      {
        name: version,
        served: true,
        storage: true,
        schema: {
          openAPIV3Schema: openApiV3Schema,
        },
        subresources: {
          status: {},
        },
      },
    ],
    scope: 'Namespaced',
    names: {
      plural,
      singular: 'app',
      kind: 'App',
      shortNames: ['app'],
    },
  },
};

function createOpenApiV3Schema(): V1JSONSchemaProps {
  // The generated client uses different property names for wire keys such
  // as x-kubernetes-validations. Convert the entire schema to its model first.
  return ObjectSerializer.deserialize(
    // Kubernetes rejects the JSON Schema dialect declaration on CRD roots.
    omit(toKubernetesJsonSchema(appCrdSchema), '$schema'),
    'V1JSONSchemaProps',
    '',
  );
}

function isKubernetesError(err: unknown): err is { code: number } {
  return typeof err === 'object' && err !== null && 'code' in err;
}

const RECONNECT_DELAY_MS = 1000;
let stopActiveWatches: (() => void) | undefined;

type WatchSession = {
  watch: k8s.Watch;
  isStopped: () => boolean;
  abortControllers: Set<AbortController>;
  retryTimers: Set<ReturnType<typeof setTimeout>>;
};

export async function registerAppController() {
  appControllerLogger.info('Registering app controller');
  await createCrdIfNotExists();
  stopAppController();
  stopActiveWatches = watchAppResources();
  appControllerLogger.info('App controller registered');
}

export function stopAppController() {
  stopActiveWatches?.();
  stopActiveWatches = undefined;
}

async function createCrdIfNotExists() {
  const client = apiextensionsV1Api();
  const crdLogger = appControllerLogger.child({
    operation: 'ensure-crd',
    crdName: crd.metadata!.name!,
  });

  try {
    const existing = await client.readCustomResourceDefinition({
      name: crd.metadata!.name!,
    });

    if (needsCrdUpdate(existing)) {
      crdLogger.info('Updating App CRD');
      await client.replaceCustomResourceDefinition({
        name: crd.metadata!.name!,
        body: {
          ...crd,
          metadata: {
            ...existing.metadata,
          },
        },
      });

      crdLogger.info('Updated App CRD');
      return;
    }

    crdLogger.debug('App CRD is up to date');
  } catch (err: unknown) {
    if (isKubernetesError(err) && err.code === 404) {
      crdLogger.info('Creating App CRD');
      await client.createCustomResourceDefinition({ body: crd });
      crdLogger.info('Created App CRD');
      return;
    }

    crdLogger.error({ err }, 'Failed to ensure App CRD');
    throw err;
  }
}

function needsCrdUpdate(existing: Partial<k8s.V1CustomResourceDefinition>) {
  const existingSpec = existing.spec;

  if (existingSpec === undefined) {
    return true;
  }

  const existingVersions = existingSpec.versions;

  const existingVersion = existingVersions.find(
    (item) => item.name === version,
  );

  return (
    existingVersion?.subresources?.status === undefined ||
    !isEqual(existingVersion.schema?.openAPIV3Schema, openApiV3Schema)
  );
}

function watchAppResources() {
  const kc = new k8s.KubeConfig();
  kc.loadFromDefault();
  const watch = new k8s.Watch(kc);
  let stopped = false;
  const session: WatchSession = {
    watch,
    isStopped: () => stopped,
    abortControllers: new Set(),
    retryTimers: new Set(),
  };

  appControllerLogger.info('Starting resource watches');

  watchResource({
    session,
    path: `/apis/${group}/${version}/${plural}`,
    onEvent: createAppWatchHandler(session),
  });

  watchResource({
    session,
    path: '/apis/apps/v1/deployments',
    onEvent: handleDeploymentWatchEvent,
  });

  watchResource({
    session,
    path: '/api/v1/pods',
    onEvent: handlePodWatchEvent,
  });

  return () => {
    if (stopped) {
      return;
    }

    stopped = true;
    appControllerLogger.info('Stopping resource watches');
    for (const timer of session.retryTimers) {
      clearTimeout(timer);
    }
    session.retryTimers.clear();
    for (const controller of session.abortControllers) {
      controller.abort();
    }
    session.abortControllers.clear();
  };
}

function createAppWatchHandler(session: WatchSession) {
  // Deduplicate status-only events while a generation is queued or backing off.
  const pending = new Map<string, WatchedApp>();

  return async (type: string, app: WatchedApp) => {
    const { namespace, name, generation, uid } = app.metadata;
    if (type === 'BOOKMARK' || !namespace || !name) return;
    const key = namespace + '/' + name;
    if (type === 'DELETED' || !shouldReconcileApp(app)) {
      pending.delete(key);
      return;
    }
    const previous = pending.get(key);
    if (
      previous &&
      previous.metadata.uid === uid &&
      generation !== undefined &&
      previous.metadata.generation === generation
    )
      return;
    pending.set(key, app);

    const current = () => !session.isStopped() && pending.get(key) === app;
    const attempt = (delay: number) =>
      runSerialized(key, async () => {
        if (!current()) return;
        try {
          // A watch may have disconnected while we waited. Never replay a
          // superseded generation, especially one granting an old exception.
          if (delay > 0) {
            const live = await getAppResource(name, namespace);
            if (!current()) return;
            if (
              !live ||
              live.metadata?.uid !== uid ||
              live.metadata?.generation !== generation
            ) {
              pending.delete(key);
              return;
            }
          }
          await reconcileApp(app);
          if (!current()) return;
          await reconcileAppStatus({
            name,
            namespace,
            observedGeneration: generation,
            applied: true,
          });
          if (current()) pending.delete(key);
        } catch (error) {
          if (!current()) return;
          const retryMs = Math.min(30_000, delay ? delay * 2 : 1000);
          appControllerLogger.error(
            { err: error, key, generation, retryMs },
            'App reconciliation failed',
          );
          scheduleWatchRetry(session, () => void attempt(retryMs), retryMs);
          await reconcileAppStatus({
            name,
            namespace,
            failure: isKubernetesError(error)
              ? 'Could not apply configuration (Kubernetes ' +
                error.code +
                '). Retrying.'
              : 'Could not apply configuration. Check controller logs. Retrying.',
          }).catch((err: unknown) => {
            appControllerLogger.error(
              { err, key },
              'Failed to report reconciliation error',
            );
          });
        }
      });
    await attempt(0);
  };
}

async function handleDeploymentWatchEvent(
  type: string,
  deployment: k8s.V1Deployment,
) {
  if (
    type === 'DELETED' ||
    type === 'BOOKMARK' ||
    !deployment.metadata?.namespace
  ) {
    return;
  }

  const namespace = deployment.metadata.namespace;
  const name = deployment.metadata.name;

  if (!name) {
    return;
  }

  const eventLogger = appControllerLogger.child({
    eventType: type,
    name,
    namespace,
    resource: 'deployment',
  });

  await runSerialized(`${namespace}/${name}`, async () => {
    eventLogger.debug('Refreshing app status from deployment event');
    await reconcileAppStatus({
      name,
      namespace,
    });
  });
}

async function handlePodWatchEvent(type: string, pod: k8s.V1Pod) {
  if (type === 'DELETED' || type === 'BOOKMARK' || !pod.metadata?.namespace) {
    return;
  }

  const namespace = pod.metadata.namespace;
  const name = pod.metadata.labels?.[appNameLabel] ?? pod.metadata.labels?.app;

  if (!name) {
    return;
  }

  const eventLogger = appControllerLogger.child({
    eventType: type,
    name,
    namespace,
    resource: 'pod',
  });

  await runSerialized(`${namespace}/${name}`, async () => {
    eventLogger.debug('Refreshing app status from pod event');
    await reconcileAppStatus({
      name,
      namespace,
    });
  });
}

async function runSerialized(key: string, operation: () => Promise<void>) {
  appControllerLogger.debug({ key }, 'Queueing serialized reconcile operation');
  const previous = reconcileQueue.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(operation)
    .finally(() => {
      if (reconcileQueue.get(key) === next) {
        reconcileQueue.delete(key);
      }
    });

  reconcileQueue.set(key, next);
  await next;
}

function registerAbortController(
  session: WatchSession,
  controller: AbortController | undefined,
  onRegistered: (registered: AbortController) => void,
) {
  if (!controller) {
    return;
  }

  if (session.isStopped()) {
    controller.abort();
    return;
  }

  session.abortControllers.add(controller);
  onRegistered(controller);
}

function scheduleWatchRetry(
  session: WatchSession,
  retry: () => void,
  delay = RECONNECT_DELAY_MS,
) {
  if (session.isStopped()) {
    return;
  }

  const timer = setTimeout(() => {
    session.retryTimers.delete(timer);
    if (!session.isStopped()) {
      retry();
    }
  }, delay);
  session.retryTimers.add(timer);
}

function handleWatchClosed(
  session: WatchSession,
  path: string,
  error: unknown,
  reconnect: () => void,
) {
  if (session.isStopped()) {
    return;
  }

  if (error) {
    appControllerLogger.error({ err: error, path }, 'Watch stream failed');
  } else {
    appControllerLogger.info({ path }, 'Watch stream closed; reconnecting');
  }

  reconnect();
}

function watchResource<T extends k8s.KubernetesObject>({
  session,
  path,
  onEvent,
}: {
  session: WatchSession;
  path: string;
  onEvent: (type: string, obj: T) => Promise<void>;
}) {
  const startWatch = () => {
    if (session.isStopped()) {
      return;
    }

    appControllerLogger.debug({ path }, 'Registering watch');
    let currentAbortController: AbortController | undefined;

    void Promise.resolve(
      session.watch.watch(
        path,
        { ...watchOptions },
        async (type, apiObj: T) => {
          if (session.isStopped()) {
            return;
          }

          try {
            await onEvent(type, apiObj);
          } catch (error) {
            appControllerLogger.error(
              {
                err: error,
                path,
                eventType: type,
                ...getObjectLogContext(apiObj),
              },
              'Watch event handler failed',
            );
          }
        },
        (error) => {
          if (currentAbortController) {
            session.abortControllers.delete(currentAbortController);
          }

          handleWatchClosed(session, path, error, startWatch);
        },
      ),
    )
      .then((controller: AbortController | undefined) => {
        registerAbortController(session, controller, (registered) => {
          currentAbortController = registered;
        });
      })
      .catch((error: unknown) => {
        if (!session.isStopped()) {
          appControllerLogger.error(
            { err: error, path },
            'Watch startup failed',
          );
          scheduleWatchRetry(session, startWatch);
        }
      });
  };

  startWatch();
}

function shouldReconcileApp(app: WatchedApp) {
  const observedGeneration = app.status?.observedGeneration;
  const generation = app.metadata.generation;

  if (typeof generation !== 'number') {
    return true;
  }

  if (typeof observedGeneration !== 'number') {
    return true;
  }

  return observedGeneration < generation;
}

async function reconcileApp(apiObj: WatchedApp) {
  const name = apiObj.metadata.name;
  const namespace = apiObj.metadata.namespace;
  const uid = apiObj.metadata.uid;

  assert(typeof name === 'string', 'Name must be a string');
  assert(typeof namespace === 'string', 'Namespace must be a string');
  assert(typeof uid === 'string', 'UID must be a string');

  const reconcileLogger = appControllerLogger.child({
    operation: 'reconcile-app',
    name,
    namespace,
    generation: apiObj.metadata.generation,
  });

  const app = appSchema.parse({
    apiVersion: apiObj.apiVersion,
    kind: apiObj.kind,
    metadata: {
      name,
      annotations: apiObj.metadata.annotations,
    },
    spec: apiObj.spec,
  });

  const { domain, authMiddleware } = await getClusterIngressConfig();
  const { deployment, service, ingress, exceptionRoute } = toManifests(
    app,
    domain,
    authMiddleware,
  );
  const patchedDeployment = applyDeploymentJsonPatches({
    deployment,
    patches: app.spec.overrides?.deploymentJsonPatches,
  });
  const ownerReferences: k8s.V1OwnerReference[] = [
    {
      apiVersion: apiObj.apiVersion,
      kind: apiObj.kind,
      name,
      uid,
      controller: true,
      blockOwnerDeletion: true,
    },
  ];

  // Install the access policy before exposing a new workload or changing its port.
  await applyIngress(
    withControlledMetadata(ingress, namespace, ownerReferences),
    exceptionRoute,
    ownerReferences,
  );
  const controlledDeployment = withControlledMetadata(
    patchedDeployment,
    namespace,
    ownerReferences,
  );
  await Promise.all([
    applyDeployment(controlledDeployment),
    applyService(withControlledMetadata(service, namespace, ownerReferences)),
  ]);
  await pruneOwnedEnvSecret({
    appName: name,
    appUid: uid,
    appEnvSecretRevision:
      app.metadata.annotations?.[ENV_SECRET_REVISION_ANNOTATION],
    envVariables: app.spec.envVariables,
    deployment: controlledDeployment,
  });

  reconcileLogger.info({ domain }, 'Applied app runtime resources');
}

async function reconcileAppStatus({
  name,
  namespace,
  observedGeneration,
  applied = false,
  failure,
}: {
  applied?: boolean;
  failure?: string;
  name: string | undefined;
  namespace: string | undefined;
  observedGeneration?: number;
}) {
  const statusLogger = appControllerLogger.child({
    operation: 'reconcile-app-status',
    name,
    namespace,
    observedGeneration,
  });

  if (!name || !namespace || name !== namespace) {
    statusLogger.debug(
      'Skipping status reconcile for non-app namespace mapping',
    );
    return;
  }

  const appResource = await getAppResource(name, namespace);

  if (!appResource) {
    statusLogger.debug(
      'Skipping status reconcile because app resource was not found',
    );
    return;
  }

  const currentStatus = appStatusSchema.safeParse(appResource.status);
  const nextStatus = await buildAppStatus({
    name,
    namespace,
    observedGeneration:
      observedGeneration ??
      (currentStatus.success
        ? currentStatus.data.observedGeneration
        : undefined),
  });

  // Pod and Deployment events must not clear a failed configuration update.
  if (failure) {
    nextStatus.conditions.push({
      type: 'Reconciled',
      status: 'False',
      reason: 'ApplyFailed',
      message: failure,
    });
  } else if (!applied && currentStatus.success) {
    nextStatus.conditions.push(
      ...currentStatus.data.conditions.filter(
        (condition) => condition.type === 'Reconciled',
      ),
    );
  }

  if (currentStatus.success && isEqual(currentStatus.data, nextStatus)) {
    statusLogger.debug('Skipping status update because status is unchanged');
    return;
  }

  const latestAppResource = await getAppResource(name, namespace);

  if (!latestAppResource) {
    statusLogger.debug(
      'Skipping status update because latest app resource was not found',
    );
    return;
  }

  const latestStatus = appStatusSchema.safeParse(latestAppResource.status);

  if (latestStatus.success && isEqual(latestStatus.data, nextStatus)) {
    statusLogger.debug(
      'Skipping status update because latest status is unchanged',
    );
    return;
  }

  await customObjectsApi()
    .replaceNamespacedCustomObjectStatus({
      group,
      version,
      namespace,
      plural,
      name,
      body: {
        ...latestAppResource,
        status: nextStatus,
      },
    })
    .catch((error) => {
      if (isKubernetesError(error) && error.code === 404) {
        statusLogger.warn(
          'Skipping status update because app resource disappeared',
        );
        return;
      }

      throw error;
    });

  statusLogger.info({ phase: nextStatus.phase }, 'Updated app status');
}

async function getAppResource(name: string, namespace: string) {
  try {
    const resource = await customObjectsApi().getNamespacedCustomObject({
      group,
      version,
      namespace,
      plural,
      name,
    });

    appResourceSchema.parse(resource);

    return resource;
  } catch (error) {
    if (isKubernetesError(error) && error.code === 404) {
      appControllerLogger.debug(
        { name, namespace, operation: 'get-app-resource' },
        'App resource was not found',
      );
      return null;
    }

    throw error;
  }
}

async function buildAppStatus({
  name,
  namespace,
  observedGeneration,
}: {
  name: string;
  namespace: string;
  observedGeneration?: number;
}) {
  const [deployment, pods] = await Promise.all([
    readDeployment({ name, namespace }),
    coreApi().listNamespacedPod({ namespace }),
  ]);

  const deploymentConditions = (deployment?.status?.conditions ?? []).map(
    (condition) => ({
      type: condition.type,
      status: condition.status,
      lastTransitionTime: condition.lastTransitionTime?.toISOString(),
      reason: condition.reason,
      message: condition.message,
    }),
  );

  const desiredReplicas = deployment?.spec?.replicas ?? 1;
  const readyReplicas = deployment?.status?.readyReplicas ?? 0;
  const phase =
    deployment && readyReplicas >= desiredReplicas && desiredReplicas > 0
      ? APP_STATUS.RUNNING
      : APP_STATUS.PENDING;

  const placements = pods.items
    .filter((pod) => pod.metadata?.labels?.app === name)
    .map((pod) => ({
      nodeName: pod.spec?.nodeName,
    }))
    .filter(
      (placement, index, placementsList) =>
        placementsList.findIndex(
          (candidate) => candidate.nodeName === placement.nodeName,
        ) === index,
    );

  return appStatusSchema.parse({
    phase,
    observedGeneration,
    placements,
    conditions: deploymentConditions,
  });
}

async function getClusterIngressConfig() {
  const configMap = await coreApi().readNamespacedConfigMap({
    name: systemConfigName,
    namespace: systemConfigNamespace,
  });

  const domain = configMap.data?.domain;

  assert(
    typeof domain === 'string' && domain.length > 0,
    'Domain must be configured in tesselar-system-config ConfigMap',
  );

  appControllerLogger.debug({ domain }, 'Loaded cluster domain');

  return {
    domain,
    authMiddleware: (configMap.data?.authMiddleware ?? '').trim() || undefined,
  };
}

function withControlledMetadata<T extends { metadata: k8s.V1ObjectMeta }>(
  resource: T,
  namespace: string,
  ownerReferences: k8s.V1OwnerReference[],
): T {
  return {
    ...resource,
    metadata: {
      ...resource.metadata,
      namespace,
      ownerReferences,
      labels: {
        ...resource.metadata.labels,
        'app.kubernetes.io/managed-by': managedByLabel,
        [appNameLabel]: ownerReferences[0].name,
      },
    },
  };
}

async function readDeployment({
  name,
  namespace,
}: {
  name: string;
  namespace: string;
}) {
  try {
    return await appsApi().readNamespacedDeployment({
      name,
      namespace,
    });
  } catch (error) {
    if (isKubernetesError(error) && error.code === 404) {
      appControllerLogger.debug(
        { name, namespace, operation: 'read-deployment' },
        'Deployment was not found',
      );
      return null;
    }

    throw error;
  }
}

async function applyDeployment(deployment: k8s.V1Deployment) {
  const client = appsApi();
  const metadata = deployment.metadata;
  const spec = deployment.spec;

  assert(metadata?.name, 'Deployment name must be defined');
  assert(metadata.namespace, 'Deployment namespace must be defined');
  assert(spec, 'Deployment spec must be defined');

  const name = metadata.name;
  const namespace = metadata.namespace;
  const deploymentLogger = appControllerLogger.child({
    operation: 'apply-deployment',
    name,
    namespace,
    resource: 'deployment',
  });

  const templateLabels = spec.template.metadata?.labels ?? {};
  spec.template.metadata = {
    ...spec.template.metadata,
    labels: {
      ...templateLabels,
      'app.kubernetes.io/managed-by': managedByLabel,
      [appNameLabel]: metadata.name,
    },
  };

  try {
    const current = await client.readNamespacedDeployment({
      name,
      namespace,
    });

    deploymentLogger.info('Replacing deployment');
    await client.replaceNamespacedDeployment({
      name,
      namespace,
      body: {
        ...deployment,
        metadata: {
          ...metadata,
          resourceVersion: current.metadata?.resourceVersion,
        },
      },
    });
  } catch (err: unknown) {
    if (isKubernetesError(err) && err.code === 404) {
      deploymentLogger.info('Creating deployment');
      await client.createNamespacedDeployment({
        namespace,
        body: deployment,
      });
      return;
    }

    throw err;
  }
}

async function applyService(service: k8s.V1Service) {
  const client = coreApi();
  const metadata = service.metadata;

  assert(metadata?.name, 'Service name must be defined');
  assert(metadata.namespace, 'Service namespace must be defined');

  const name = metadata.name;
  const namespace = metadata.namespace;
  const serviceLogger = appControllerLogger.child({
    operation: 'apply-service',
    name,
    namespace,
    resource: 'service',
  });

  try {
    const current = await client.readNamespacedService({
      name,
      namespace,
    });

    serviceLogger.info('Replacing service');
    await client.replaceNamespacedService({
      name,
      namespace,
      body: {
        ...service,
        metadata: {
          ...metadata,
          resourceVersion: current.metadata?.resourceVersion,
        },
      },
    });
  } catch (err: unknown) {
    if (isKubernetesError(err) && err.code === 404) {
      serviceLogger.info('Creating service');
      await client.createNamespacedService({
        namespace,
        body: service,
      });
      return;
    }

    throw err;
  }
}

const routeResource = {
  group: 'traefik.io',
  version: 'v1alpha1',
  plural: 'ingressroutes',
};

const routeMetadata = z.object({
  metadata: z.object({
    uid: z.string(),
    resourceVersion: z.string(),
    ownerReferences: z
      .array(z.object({ uid: z.string(), controller: z.boolean().optional() }))
      .optional(),
  }),
});

async function reconcileExceptions(
  namespace: string,
  name: string,
  route: AppManifests['exceptionRoute'],
  owners: k8s.V1OwnerReference[],
  optional = false,
) {
  const client = customObjectsApi();
  const key = { ...routeResource, namespace, name: exceptionRouteName(name) };
  const existing: unknown = await client
    .getNamespacedCustomObject(key)
    .catch((err: unknown) => {
      if (
        isKubernetesError(err) &&
        (err.code === 404 || (optional && err.code === 403))
      )
        return undefined;
      throw err;
    });
  if (existing === undefined) {
    if (route)
      await client.createNamespacedCustomObject({
        ...routeResource,
        namespace,
        body: withControlledMetadata(route, namespace, owners),
      });
    return;
  }

  const { metadata } = routeMetadata.parse(existing);
  const controlled = metadata.ownerReferences?.some(
    (owner) => owner.controller && owner.uid === owners[0].uid,
  );
  if (optional && !controlled) return;
  assert(
    controlled,
    'Refusing to modify an IngressRoute owned by another resource',
  );
  const { uid, resourceVersion } = metadata;
  if (!route) {
    await client
      .deleteNamespacedCustomObject({
        ...key,
        body: { preconditions: { uid, resourceVersion } },
      })
      .catch((error: unknown) => {
        if (!isKubernetesError(error) || error.code !== 404) throw error;
      });
    return;
  }
  const desired = withControlledMetadata(route, namespace, owners);
  await client.replaceNamespacedCustomObject({
    ...key,
    body: { ...desired, metadata: { ...desired.metadata, resourceVersion } },
  });
}

async function applyIngress(
  ingress: k8s.V1Ingress,
  route: AppManifests['exceptionRoute'],
  owners: k8s.V1OwnerReference[],
) {
  const client = networkingApi();
  const metadata = ingress.metadata;
  assert(
    metadata?.name && metadata.namespace,
    'Ingress must have a name and namespace',
  );
  const { name, namespace } = metadata;
  const current = await client
    .readNamespacedIngress({ name, namespace })
    .catch((err: unknown) => {
      if (!isKubernetesError(err) || err.code !== 404) throw err;
      return undefined;
    });

  // The route can outlive the Ingress and its annotations. Look it up by
  // name. Only an unmarked public host can tolerate missing Traefik RBAC.
  const protectedHost =
    !!metadata.annotations?.[
      'traefik.ingress.kubernetes.io/router.middlewares'
    ];
  if (!protectedHost) {
    const marked = current?.metadata?.annotations?.[exceptionMarker] === 'true';
    await reconcileExceptions(namespace, name, undefined, owners, !marked);
  }
  if (current) {
    await client.replaceNamespacedIngress({
      name,
      namespace,
      body: {
        ...ingress,
        metadata: {
          ...metadata,
          resourceVersion: current.metadata?.resourceVersion,
        },
      },
    });
  } else {
    await client.createNamespacedIngress({ namespace, body: ingress });
  }
  if (protectedHost) await reconcileExceptions(namespace, name, route, owners);
}

function getObjectLogContext(resource: k8s.KubernetesObject) {
  return {
    name: resource.metadata?.name,
    namespace: resource.metadata?.namespace,
  };
}
