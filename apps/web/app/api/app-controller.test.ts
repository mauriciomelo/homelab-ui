import { ObjectSerializer } from '@kubernetes/client-node/dist/gen/models/ObjectSerializer.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as k8s from '@kubernetes/client-node';
import { produce } from 'immer';

import { registerAppController, stopAppController } from './app-controller';
import { baseAppManifest } from '@/test-utils/fixtures';

const {
  mockApiextensionsV1ApiClient,
  mockAppsApiClient,
  mockCoreApiClient,
  mockCustomObjectsApiClient,
  mockNetworkingApiClient,
  mockWatch,
} = vi.hoisted(() => {
  return {
    mockApiextensionsV1ApiClient: {
      readCustomResourceDefinition: vi.fn(),
      createCustomResourceDefinition: vi.fn(),
      replaceCustomResourceDefinition: vi.fn(),
    },
    mockAppsApiClient: {
      readNamespacedDeployment: vi.fn(),
      createNamespacedDeployment: vi.fn(),
      replaceNamespacedDeployment: vi.fn(),
    },
    mockCoreApiClient: {
      readNamespacedConfigMap: vi.fn(),
      listNamespacedPod: vi.fn(),
      readNamespacedSecret: vi.fn(),
      replaceNamespacedSecret: vi.fn(),
      deleteNamespacedSecret: vi.fn(),
      readNamespacedService: vi.fn(),
      createNamespacedService: vi.fn(),
      replaceNamespacedService: vi.fn(),
    },
    mockCustomObjectsApiClient: {
      getNamespacedCustomObject: vi.fn(),
      createNamespacedCustomObject: vi.fn(),
      replaceNamespacedCustomObject: vi.fn(),
      deleteNamespacedCustomObject: vi.fn(),
      replaceNamespacedCustomObjectStatus: vi.fn(),
    },
    mockNetworkingApiClient: {
      readNamespacedIngress: vi.fn(),
      createNamespacedIngress: vi.fn(),
      replaceNamespacedIngress: vi.fn(),
    },
    mockWatch: {
      watch: vi.fn(),
    },
  };
});

vi.mock('@kubernetes/client-node', async (importOriginal) => {
  const mod = await importOriginal<typeof k8s>();

  class MockKubeConfig {
    loadFromDefault = vi.fn();
    makeApiClient = vi.fn((client) => {
      if (client === mod.ApiextensionsV1Api) {
        return mockApiextensionsV1ApiClient;
      }

      if (client === mod.AppsV1Api) {
        return mockAppsApiClient;
      }

      if (client === mod.CoreV1Api) {
        return mockCoreApiClient;
      }

      if (client === mod.CustomObjectsApi) {
        return mockCustomObjectsApiClient;
      }

      if (client === mod.NetworkingV1Api) {
        return mockNetworkingApiClient;
      }

      return {};
    });
  }

  return {
    ...mod,
    KubeConfig: MockKubeConfig,
    Watch: vi.fn().mockImplementation(function () {
      return mockWatch;
    }),
  };
});

describe('registerAppController', () => {
  afterEach(() => {
    stopAppController();
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockCustomObjectsApiClient.deleteNamespacedCustomObject.mockResolvedValue(
      {},
    );

    mockAppsApiClient.readNamespacedDeployment.mockRejectedValue({ code: 404 });
    mockAppsApiClient.createNamespacedDeployment.mockResolvedValue({});
    mockAppsApiClient.replaceNamespacedDeployment.mockResolvedValue({});

    mockCoreApiClient.readNamespacedConfigMap.mockResolvedValue({
      data: { domain: 'home.mauriciomelo.io' },
    });
    mockCoreApiClient.listNamespacedPod.mockResolvedValue({ items: [] });
    mockCoreApiClient.readNamespacedSecret.mockRejectedValue({ code: 404 });
    mockCoreApiClient.replaceNamespacedSecret.mockResolvedValue({});
    mockCoreApiClient.deleteNamespacedSecret.mockResolvedValue({});
    mockCoreApiClient.readNamespacedService.mockRejectedValue({ code: 404 });
    mockCoreApiClient.createNamespacedService.mockResolvedValue({});
    mockCoreApiClient.replaceNamespacedService.mockResolvedValue({});

    mockCustomObjectsApiClient.getNamespacedCustomObject.mockImplementation(
      async ({ plural }) => {
        if (plural === 'ingressroutes') throw { code: 404 };
        return {
          ...baseAppManifest,
          metadata: { name: 'demo-app', namespace: 'demo-app' },
          status: {
            phase: 'Running',
            observedGeneration: 3,
            placements: [],
            conditions: [],
          },
        };
      },
    );
    mockCustomObjectsApiClient.replaceNamespacedCustomObjectStatus.mockResolvedValue(
      {},
    );

    mockNetworkingApiClient.readNamespacedIngress.mockRejectedValue({
      code: 404,
    });
    mockNetworkingApiClient.createNamespacedIngress.mockResolvedValue({});
    mockNetworkingApiClient.replaceNamespacedIngress.mockResolvedValue({});
  });

  it('creates the App CRD if it does not exist', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockRejectedValue(
      {
        code: 404,
      },
    );
    mockApiextensionsV1ApiClient.createCustomResourceDefinition.mockResolvedValue(
      {},
    );

    await registerAppController();

    expect(
      mockApiextensionsV1ApiClient.createCustomResourceDefinition,
    ).toHaveBeenCalledWith({
      body: expect.objectContaining({
        metadata: { name: 'apps.tesselar.io' },
        spec: expect.objectContaining({
          group: 'tesselar.io',
          names: expect.objectContaining({ kind: 'App', plural: 'apps' }),
        }),
      }),
    });
  });

  it('sends Kubernetes exception validation and uniqueness through the generated client', async () => {
    const api = mockApiextensionsV1ApiClient;
    api.readCustomResourceDefinition.mockRejectedValueOnce({ code: 404 });
    await registerAppController();
    const { body } = api.createCustomResourceDefinition.mock.calls[0][0];
    const wire = ObjectSerializer.serialize(
      body,
      'V1CustomResourceDefinition',
      '',
    );
    const schema = wire.spec.versions[0].schema.openAPIV3Schema;
    expect(schema.$schema).toBeUndefined();
    expect(
      schema.properties.spec.properties.ingress.properties.authentication,
    ).toMatchObject({
      'x-kubernetes-validations': [
        expect.objectContaining({
          rule: 'self.enabled || !has(self.exceptions) || size(self.exceptions) == 0',
        }),
      ],
      properties: {
        exceptions: {
          'x-kubernetes-list-type': 'map',
          'x-kubernetes-list-map-keys': ['method', 'path'],
        },
      },
    });
    api.readCustomResourceDefinition.mockResolvedValueOnce(
      ObjectSerializer.deserialize(wire, 'V1CustomResourceDefinition', ''),
    );
    await registerAppController();
    expect(api.replaceCustomResourceDefinition).not.toHaveBeenCalled();
  });

  it('updates the App CRD when the status subresource is missing', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {
        metadata: {
          name: 'apps.tesselar.io',
          resourceVersion: '1',
        },
        spec: {
          versions: [
            {
              name: 'v1alpha1',
              schema: { openAPIV3Schema: {} },
            },
          ],
        },
      },
    );
    await registerAppController();

    expect(
      mockApiextensionsV1ApiClient.replaceCustomResourceDefinition,
    ).toHaveBeenCalledWith({
      name: 'apps.tesselar.io',
      body: expect.objectContaining({
        metadata: expect.objectContaining({ resourceVersion: '1' }),
        spec: expect.objectContaining({
          versions: [
            expect.objectContaining({
              subresources: { status: {} },
            }),
          ],
        }),
      }),
    });
  });

  it('creates, updates and removes only the App-owned exception route', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {},
    );
    await registerAppController();
    const onEvent = mockWatch.watch.mock.calls[0][2];
    const app = produce(baseAppManifest, (draft) => {
      draft.spec.ingress.authentication = {
        enabled: true,
        exceptions: [{ method: 'POST', path: '/events' }],
      };
    });
    const metadata = { name: 'my-app', namespace: 'my-app', uid: 'app-uid' };
    const api = mockCustomObjectsApiClient;
    api.getNamespacedCustomObject.mockRejectedValueOnce({ code: 404 });
    await onEvent('ADDED', { ...app, metadata });
    const route = api.createNamespacedCustomObject.mock.calls[0][0].body;
    expect(route.metadata).toMatchObject({
      name: 'my-app-auth-exceptions',
      namespace: 'my-app',
      labels: { 'app.kubernetes.io/name': 'my-app' },
      ownerReferences: [
        expect.objectContaining({ uid: 'app-uid', controller: true }),
      ],
    });
    const existing = {
      metadata: { ...route.metadata, uid: 'route-uid', resourceVersion: '8' },
    };
    mockNetworkingApiClient.readNamespacedIngress.mockResolvedValue({
      metadata: {
        resourceVersion: '4',
        annotations: { 'tesselar.io/has-auth-exceptions': 'true' },
      },
    });
    api.getNamespacedCustomObject.mockResolvedValueOnce(existing);
    const changed = produce(app, (draft) => {
      draft.spec.ingress.authentication = {
        enabled: true,
        exceptions: [{ method: 'POST', path: '/other' }],
      };
    });
    await onEvent('MODIFIED', { ...changed, metadata });
    const updated = api.replaceNamespacedCustomObject.mock.calls[0][0].body;
    expect(updated.metadata.resourceVersion).toBe('8');
    expect(updated.spec.routes).toHaveLength(1);
    expect(updated.spec.routes[0].match).toContain('Path(`/other`)');
    api.getNamespacedCustomObject.mockResolvedValueOnce(existing);
    await onEvent('MODIFIED', { ...baseAppManifest, metadata });
    expect(api.deleteNamespacedCustomObject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'my-app-auth-exceptions',
        body: { preconditions: { uid: 'route-uid', resourceVersion: '8' } },
      }),
    );
    expect(
      mockNetworkingApiClient.replaceNamespacedIngress.mock.calls.at(-1)?.[0]
        .body.metadata.annotations,
    ).toEqual({});
  });

  it('keeps the protection marker when a conflicting route prevents cleanup', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {},
    );
    await registerAppController();
    mockNetworkingApiClient.readNamespacedIngress.mockResolvedValue({
      metadata: {
        resourceVersion: '4',
        annotations: { 'tesselar.io/has-auth-exceptions': 'true' },
      },
    });
    mockCustomObjectsApiClient.getNamespacedCustomObject.mockResolvedValueOnce({
      metadata: {
        uid: 'other',
        resourceVersion: '8',
        ownerReferences: [{ uid: 'other-app', controller: true }],
      },
    });
    await mockWatch.watch.mock.calls[0][2]('MODIFIED', {
      ...baseAppManifest,
      metadata: { name: 'my-app', namespace: 'my-app', uid: 'app-uid' },
    });
    expect(
      mockCustomObjectsApiClient.deleteNamespacedCustomObject,
    ).not.toHaveBeenCalled();
    expect(
      mockNetworkingApiClient.replaceNamespacedIngress,
    ).not.toHaveBeenCalled();
    expect(
      mockCustomObjectsApiClient.replaceNamespacedCustomObjectStatus.mock
        .calls[0][0].body.status.conditions,
    ).toContainEqual(
      expect.objectContaining({ type: 'Reconciled', status: 'False' }),
    );
  });

  it.each(['missing', 'unmarked', 'concurrent deletion'])(
    'revokes exceptions and retains shared login with a %s Ingress or route',
    async (scenario) => {
      mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
        {},
      );
      await registerAppController();
      const api = mockCustomObjectsApiClient;
      if (scenario !== 'missing') {
        mockNetworkingApiClient.readNamespacedIngress.mockResolvedValue({
          metadata: { resourceVersion: '5' },
        });
      }
      if (scenario === 'concurrent deletion') {
        api.deleteNamespacedCustomObject.mockRejectedValueOnce({ code: 404 });
      }
      api.getNamespacedCustomObject.mockResolvedValueOnce({
        metadata: {
          uid: 'route',
          resourceVersion: '8',
          ownerReferences: [{ uid: 'app-uid', controller: true }],
        },
      });
      const app = produce(baseAppManifest, (draft) => {
        draft.spec.ingress.authentication = { enabled: true };
      });
      mockCoreApiClient.readNamespacedConfigMap.mockResolvedValue({
        data: {
          domain: 'example.org',
          authMiddleware: '  system-login@kubernetescrd  ',
        },
      });
      await mockWatch.watch.mock.calls[0][2]('MODIFIED', {
        ...app,
        metadata: { name: 'my-app', namespace: 'my-app', uid: 'app-uid' },
      });
      const ingress =
        scenario === 'missing'
          ? mockNetworkingApiClient.createNamespacedIngress
          : mockNetworkingApiClient.replaceNamespacedIngress;
      expect(
        ingress.mock.calls[0][0].body.metadata.annotations[
          'traefik.ingress.kubernetes.io/router.middlewares'
        ],
      ).toBe('system-login@kubernetescrd');
      expect(api.deleteNamespacedCustomObject).toHaveBeenCalledOnce();
      expect(api.deleteNamespacedCustomObject).toHaveBeenCalledBefore(
        mockAppsApiClient.createNamespacedDeployment,
      );
    },
  );

  it('reports failed route updates, backs off and clears the failure on success', async () => {
    vi.useFakeTimers();
    const name = 'a'.repeat(63);
    const app = produce(baseAppManifest, (draft) => {
      draft.metadata.name = name;
      draft.spec.ingress.authentication = {
        enabled: true,
        exceptions: [{ method: 'POST', path: '/events' }],
      };
    });
    const live = {
      ...app,
      metadata: { name, namespace: name, uid: 'app-uid', generation: 5 },
    };
    const api = mockCustomObjectsApiClient;
    api.getNamespacedCustomObject.mockImplementation(async ({ plural }) => {
      if (plural === 'ingressroutes') throw { code: 404 };
      return live;
    });
    api.createNamespacedCustomObject
      .mockRejectedValueOnce({ code: 403 })
      .mockResolvedValue({});
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {},
    );
    await registerAppController();
    const event = mockWatch.watch.mock.calls[0][2];
    await event('ADDED', live);
    const failed =
      api.replaceNamespacedCustomObjectStatus.mock.calls[0][0].body;
    expect(failed.status.conditions).toContainEqual(
      expect.objectContaining({
        type: 'Reconciled',
        status: 'False',
        message: expect.stringContaining('403'),
      }),
    );
    expect(mockAppsApiClient.createNamespacedDeployment).not.toHaveBeenCalled();
    await event('MODIFIED', failed);
    await vi.advanceTimersByTimeAsync(999);
    expect(api.createNamespacedCustomObject).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(api.createNamespacedCustomObject).toHaveBeenCalledTimes(2);
    expect(
      api.createNamespacedCustomObject.mock.calls[1][0].body.metadata.labels[
        'app.kubernetes.io/name'
      ],
    ).toBe(name);
    expect(mockAppsApiClient.createNamespacedDeployment).toHaveBeenCalledOnce();
    expect(
      api.replaceNamespacedCustomObjectStatus.mock.calls.at(-1)?.[0].body
        .status,
    ).toMatchObject({ observedGeneration: 5, conditions: [] });
  });

  it('does not replay a failed exception after a newer App generation revokes it', async () => {
    vi.useFakeTimers();
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {},
    );
    await registerAppController();
    const api = mockCustomObjectsApiClient;
    const event = mockWatch.watch.mock.calls[0][2];
    const metadata = {
      name: 'my-app',
      namespace: 'my-app',
      uid: 'app-uid',
      generation: 4,
    };
    const app = produce(baseAppManifest, (draft) => {
      draft.spec.ingress.authentication = {
        enabled: true,
        exceptions: [{ method: 'POST', path: '/events' }],
      };
    });
    api.createNamespacedCustomObject.mockRejectedValueOnce({ code: 409 });
    await event('MODIFIED', { ...app, metadata });
    const newer = produce(app, (draft) => {
      draft.spec.ingress.authentication = { enabled: true };
    });
    await event('MODIFIED', {
      ...newer,
      metadata: { ...metadata, generation: 5 },
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.createNamespacedCustomObject).toHaveBeenCalledOnce();
    expect(mockAppsApiClient.createNamespacedDeployment).toHaveBeenCalledOnce();
  });

  it('creates generated runtime resources on ADDED', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {},
    );
    mockCoreApiClient.listNamespacedPod.mockResolvedValue({
      items: [
        {
          metadata: { labels: { app: 'demo-app' } },
          spec: { nodeName: 'alpha-node' },
        },
      ],
    });

    await registerAppController();

    const watchCallback = mockWatch.watch.mock.calls[0][2];
    const app = produce(baseAppManifest, (draft) => {
      draft.metadata.name = 'demo-app';
      draft.spec.ports = [{ name: 'web', containerPort: 8080 }];
      draft.spec.ingress = { port: { name: 'web' } };
      draft.spec.volumeMounts = [{ name: 'data', mountPath: '/data' }];
      draft.spec.health = {
        check: {
          type: 'httpGet',
          path: '/healthz',
          port: 'web',
        },
      };
      draft.spec.overrides = {
        deploymentJsonPatches: [
          {
            op: 'add',
            path: '/spec/template/spec/securityContext',
            value: { fsGroup: 1000 },
          },
          {
            op: 'add',
            path: '/spec/template/spec/containers/0/securityContext',
            value: { runAsUser: 1000, runAsGroup: 1000 },
          },
        ],
      };
    });

    await watchCallback('ADDED', {
      ...app,
      metadata: {
        ...app.metadata,
        namespace: 'demo-app',
        uid: 'app-uid',
      },
    });

    expect(mockAppsApiClient.createNamespacedDeployment).toHaveBeenCalledWith({
      namespace: 'demo-app',
      body: expect.objectContaining({
        metadata: expect.objectContaining({
          name: 'demo-app',
          namespace: 'demo-app',
          labels: expect.objectContaining({
            'app.kubernetes.io/managed-by': 'tesselar-app-controller',
          }),
          ownerReferences: [
            expect.objectContaining({
              name: 'demo-app',
              uid: 'app-uid',
              controller: true,
            }),
          ],
        }),
        spec: expect.objectContaining({
          strategy: { type: 'Recreate' },
          template: expect.objectContaining({
            spec: expect.objectContaining({
              securityContext: { fsGroup: 1000 },
              containers: [
                expect.objectContaining({
                  image: app.spec.image,
                  securityContext: {
                    runAsUser: 1000,
                    runAsGroup: 1000,
                  },
                  resources: app.spec.resources,
                  startupProbe: expect.objectContaining({
                    httpGet: { path: '/healthz', port: 'web' },
                  }),
                  volumeMounts: [{ name: 'data', mountPath: '/data' }],
                }),
              ],
              volumes: [
                {
                  name: 'data',
                  persistentVolumeClaim: { claimName: 'data' },
                },
              ],
            }),
          }),
        }),
      }),
    });

    expect(mockCoreApiClient.createNamespacedService).toHaveBeenCalledWith({
      namespace: 'demo-app',
      body: expect.objectContaining({
        metadata: expect.objectContaining({
          name: 'demo-app',
          namespace: 'demo-app',
        }),
        spec: expect.objectContaining({
          ports: [
            expect.objectContaining({
              name: 'web',
              port: 8080,
              targetPort: 'web',
            }),
          ],
        }),
      }),
    });

    expect(
      mockNetworkingApiClient.createNamespacedIngress,
    ).toHaveBeenCalledWith({
      namespace: 'demo-app',
      body: expect.objectContaining({
        metadata: expect.objectContaining({
          name: 'demo-app',
          namespace: 'demo-app',
        }),
        spec: expect.objectContaining({
          rules: [
            expect.objectContaining({
              host: 'demo-app.home.mauriciomelo.io',
            }),
          ],
        }),
      }),
    });

    expect(
      mockCustomObjectsApiClient.replaceNamespacedCustomObjectStatus,
    ).toHaveBeenCalledWith({
      group: 'tesselar.io',
      version: 'v1alpha1',
      namespace: 'demo-app',
      plural: 'apps',
      name: 'demo-app',
      body: expect.objectContaining({
        status: expect.objectContaining({
          phase: 'Pending',
          observedGeneration: 3,
          placements: [{ nodeName: 'alpha-node' }],
          conditions: [],
        }),
      }),
    });
  });

  it('replaces generated runtime resources on MODIFIED', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {},
    );
    mockAppsApiClient.readNamespacedDeployment.mockResolvedValue({
      metadata: { resourceVersion: '1', generation: 7 },
      spec: { replicas: 1 },
      status: {
        readyReplicas: 1,
        conditions: [
          {
            type: 'Available',
            status: 'True',
            reason: 'MinimumReplicasAvailable',
            message: 'Deployment has minimum availability.',
            lastTransitionTime: new Date('2026-03-17T18:00:00Z'),
          },
        ],
      },
    });
    mockCoreApiClient.listNamespacedPod.mockResolvedValue({
      items: [
        {
          metadata: { labels: { app: 'demo-app' } },
          spec: { nodeName: 'alpha-node' },
        },
      ],
    });
    mockCoreApiClient.readNamespacedService.mockResolvedValue({
      metadata: { resourceVersion: '2' },
    });
    mockNetworkingApiClient.readNamespacedIngress.mockResolvedValue({
      metadata: { resourceVersion: '3' },
    });

    await registerAppController();

    const watchCallback = mockWatch.watch.mock.calls[0][2];
    const app = produce(baseAppManifest, (draft) => {
      draft.metadata.name = 'demo-app';
      draft.spec.image = 'redis:7-alpine';
    });

    await watchCallback('MODIFIED', {
      ...app,
      metadata: {
        ...app.metadata,
        namespace: 'demo-app',
        generation: 3,
        uid: 'app-uid',
      },
    });

    expect(mockAppsApiClient.replaceNamespacedDeployment).toHaveBeenCalledWith({
      name: 'demo-app',
      namespace: 'demo-app',
      body: expect.objectContaining({
        metadata: expect.objectContaining({ resourceVersion: '1' }),
      }),
    });
    expect(mockCoreApiClient.replaceNamespacedService).toHaveBeenCalledWith({
      name: 'demo-app',
      namespace: 'demo-app',
      body: expect.objectContaining({
        metadata: expect.objectContaining({ resourceVersion: '2' }),
      }),
    });
    expect(
      mockNetworkingApiClient.replaceNamespacedIngress,
    ).toHaveBeenCalledWith({
      name: 'demo-app',
      namespace: 'demo-app',
      body: expect.objectContaining({
        spec: expect.objectContaining({
          rules: [
            expect.objectContaining({
              host: 'demo-app.home.mauriciomelo.io',
            }),
          ],
        }),
        metadata: expect.objectContaining({ resourceVersion: '3' }),
      }),
    });
    expect(
      mockCustomObjectsApiClient.replaceNamespacedCustomObjectStatus,
    ).toHaveBeenCalledWith({
      group: 'tesselar.io',
      version: 'v1alpha1',
      namespace: 'demo-app',
      plural: 'apps',
      name: 'demo-app',
      body: expect.objectContaining({
        status: {
          phase: 'Running',
          observedGeneration: 3,
          placements: [{ nodeName: 'alpha-node' }],
          conditions: [
            {
              type: 'Available',
              status: 'True',
              reason: 'MinimumReplicasAvailable',
              message: 'Deployment has minimum availability.',
              lastTransitionTime: '2026-03-17T18:00:00.000Z',
            },
          ],
        },
      }),
    });
  });

  it('skips app reconciliation on status-only app updates', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {},
    );

    await registerAppController();

    const watchCallback = mockWatch.watch.mock.calls[0][2];
    const app = produce(baseAppManifest, (draft) => {
      draft.metadata.name = 'demo-app';
    });

    await watchCallback('MODIFIED', {
      ...app,
      metadata: {
        ...app.metadata,
        namespace: 'demo-app',
        uid: 'app-uid',
        generation: 3,
      },
      status: {
        phase: 'Running',
        observedGeneration: 3,
        placements: [],
        conditions: [],
      },
    });

    expect(mockAppsApiClient.readNamespacedDeployment).not.toHaveBeenCalled();
    expect(mockAppsApiClient.createNamespacedDeployment).not.toHaveBeenCalled();
    expect(
      mockAppsApiClient.replaceNamespacedDeployment,
    ).not.toHaveBeenCalled();
  });

  it('preserves observedGeneration during deployment-driven status refreshes', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {},
    );
    mockAppsApiClient.readNamespacedDeployment.mockResolvedValue({
      metadata: { resourceVersion: '1', generation: 42 },
      spec: { replicas: 1 },
      status: {
        readyReplicas: 1,
        conditions: [
          {
            type: 'Available',
            status: 'True',
            reason: 'MinimumReplicasAvailable',
            message: 'Deployment has minimum availability.',
            lastTransitionTime: new Date('2026-03-17T18:00:00Z'),
          },
        ],
      },
    });
    mockCoreApiClient.listNamespacedPod.mockResolvedValue({
      items: [
        {
          metadata: { labels: { app: 'demo-app' } },
          spec: { nodeName: 'alpha-node' },
        },
      ],
    });

    await registerAppController();

    const deploymentWatchCallback = mockWatch.watch.mock.calls[1][2];

    await deploymentWatchCallback('MODIFIED', {
      metadata: {
        name: 'demo-app',
        namespace: 'demo-app',
      },
    });

    expect(
      mockCustomObjectsApiClient.replaceNamespacedCustomObjectStatus,
    ).toHaveBeenCalledWith({
      group: 'tesselar.io',
      version: 'v1alpha1',
      namespace: 'demo-app',
      plural: 'apps',
      name: 'demo-app',
      body: expect.objectContaining({
        status: expect.objectContaining({
          observedGeneration: 3,
        }),
      }),
    });
  });

  it('reconnects when a controller watch closes and aborts watches on shutdown', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {},
    );
    const abortSpy = vi.fn();
    mockWatch.watch.mockResolvedValue({ abort: abortSpy });

    await registerAppController();

    expect(mockWatch.watch).toHaveBeenCalledTimes(3);

    const onAppsWatchDone = mockWatch.watch.mock.calls[0][3];
    onAppsWatchDone(new Error('Watch connection reset'));

    expect(mockWatch.watch).toHaveBeenCalledTimes(4);
    expect(mockWatch.watch.mock.calls[3][0]).toBe(
      '/apis/tesselar.io/v1alpha1/apps',
    );

    await Promise.resolve();
    stopAppController();

    expect(abortSpy).toHaveBeenCalled();

    const onAppsWatchDoneAfterStop = mockWatch.watch.mock.calls[3][3];
    onAppsWatchDoneAfterStop(new Error('Closed on shutdown'));

    expect(mockWatch.watch).toHaveBeenCalledTimes(4);
  });

  it('prunes unreferenced keys and deletes empty owned app-env Secrets after applying Deployment, without touching unmanaged Secrets', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue(
      {},
    );
    mockWatch.watch.mockResolvedValue({ abort: vi.fn() });

    const callOrder: string[] = [];
    mockAppsApiClient.createNamespacedDeployment.mockImplementation(async () => {
      callOrder.push('applyDeployment');
      return {};
    });
    mockCoreApiClient.replaceNamespacedSecret.mockImplementation(async () => {
      callOrder.push('replaceSecret');
      return {};
    });
    mockCoreApiClient.deleteNamespacedSecret.mockImplementation(async () => {
      callOrder.push('deleteSecret');
      return {};
    });

    const ownedSecret = {
      apiVersion: 'v1',
      kind: 'Secret',
      type: 'Opaque',
      metadata: {
        name: 'demo-app-env',
        namespace: 'demo-app',
        uid: 'sec-uid-1',
        resourceVersion: '12',
        labels: {
          'app.kubernetes.io/managed-by': 'tesselar',
          'tesselar.io/secret-role': 'app-env',
          'app.kubernetes.io/name': 'demo-app',
        },
        ownerReferences: [
          {
            apiVersion: 'tesselar.io/v1alpha1',
            kind: 'App',
            name: 'demo-app',
            uid: 'app-uid-1',
            controller: true,
          },
        ],
      },
      data: {
        KEEP_KEY: Buffer.from('keep').toString('base64'),
        STALE_KEY: Buffer.from('stale').toString('base64'),
      },
    };
    mockCoreApiClient.readNamespacedSecret.mockResolvedValue(ownedSecret);

    await registerAppController();
    const appWatchCallback = mockWatch.watch.mock.calls[0][2];

    const appWithOneKey = produce(baseAppManifest, (draft) => {
      draft.metadata.name = 'demo-app';
      draft.spec.envVariables = [
        {
          name: 'KEEP_KEY',
          valueFrom: {
            secretKeyRef: { name: 'demo-app-env', key: 'KEEP_KEY' },
          },
        },
      ];
    });

    await appWatchCallback('MODIFIED', {
      ...appWithOneKey,
      metadata: {
        ...appWithOneKey.metadata,
        namespace: 'demo-app',
        uid: 'app-uid-1',
        generation: 2,
      },
      status: { observedGeneration: 1 },
    });

    expect(callOrder).toEqual(['applyDeployment', 'replaceSecret']);
    expect(mockCoreApiClient.replaceNamespacedSecret).toHaveBeenCalledWith({
      name: 'demo-app-env',
      namespace: 'demo-app',
      body: expect.objectContaining({
        data: {
          KEEP_KEY: Buffer.from('keep').toString('base64'),
        },
      }),
    });

    // When all app-env references are removed, controller deletes the owned Secret with preconditions.
    callOrder.length = 0;
    const appWithNoEnvKeys = produce(baseAppManifest, (draft) => {
      draft.metadata.name = 'demo-app';
      draft.spec.envVariables = [];
    });

    await appWatchCallback('MODIFIED', {
      ...appWithNoEnvKeys,
      metadata: {
        ...appWithNoEnvKeys.metadata,
        namespace: 'demo-app',
        uid: 'app-uid-1',
        generation: 3,
      },
      status: { observedGeneration: 2 },
    });

    expect(callOrder).toEqual(['applyDeployment', 'deleteSecret']);
    expect(mockCoreApiClient.deleteNamespacedSecret).toHaveBeenCalledWith({
      name: 'demo-app-env',
      namespace: 'demo-app',
      body: { preconditions: { uid: 'sec-uid-1', resourceVersion: '12' } },
    });

    // Unmanaged Secret is never modified or deleted.
    mockCoreApiClient.replaceNamespacedSecret.mockClear();
    mockCoreApiClient.deleteNamespacedSecret.mockClear();
    mockCoreApiClient.readNamespacedSecret.mockResolvedValue({
      ...ownedSecret,
      metadata: { name: 'demo-app-env', namespace: 'demo-app' },
    });

    await appWatchCallback('MODIFIED', {
      ...appWithNoEnvKeys,
      metadata: {
        ...appWithNoEnvKeys.metadata,
        namespace: 'demo-app',
        uid: 'app-uid-1',
        generation: 4,
      },
      status: { observedGeneration: 3 },
    });

    expect(mockCoreApiClient.replaceNamespacedSecret).not.toHaveBeenCalled();
    expect(mockCoreApiClient.deleteNamespacedSecret).not.toHaveBeenCalled();

    // Newly staged Secret (revision annotation ahead of App revision) is never pruned or deleted
    // by an older App reconciliation, and IS pruned once the matching App revision reconciles
    // while preserving the revision annotation to fence out even older reconciliations.
    mockCoreApiClient.replaceNamespacedSecret.mockClear();
    mockCoreApiClient.deleteNamespacedSecret.mockClear();
    mockCoreApiClient.readNamespacedSecret.mockResolvedValue({
      ...ownedSecret,
      metadata: {
        ...ownedSecret.metadata,
        annotations: {
          'tesselar.io/env-secret-revision': 'rev-2',
        },
      },
      data: {
        NEW_KEY: Buffer.from('staged').toString('base64'),
      },
    });

    await appWatchCallback('MODIFIED', {
      ...appWithNoEnvKeys,
      metadata: {
        ...appWithNoEnvKeys.metadata,
        namespace: 'demo-app',
        uid: 'app-uid-1',
        generation: 5,
        annotations: {
          'tesselar.io/env-secret-revision': 'rev-1',
        },
      },
      status: { observedGeneration: 4 },
    });

    expect(mockCoreApiClient.replaceNamespacedSecret).not.toHaveBeenCalled();
    expect(mockCoreApiClient.deleteNamespacedSecret).not.toHaveBeenCalled();

    // Once the App with matching revision rev-2 reconciles, stale keys ARE pruned cleanly
    // and the Secret keeps rev-2 so older reconciliations still cannot prune it.
    mockCoreApiClient.readNamespacedSecret.mockResolvedValue({
      ...ownedSecret,
      metadata: {
        ...ownedSecret.metadata,
        annotations: {
          'tesselar.io/env-secret-revision': 'rev-2',
        },
      },
      data: {
        KEEP_KEY: Buffer.from('keep').toString('base64'),
        STALE_KEY: Buffer.from('stale').toString('base64'),
      },
    });
    await appWatchCallback('MODIFIED', {
      ...appWithOneKey,
      metadata: {
        ...appWithOneKey.metadata,
        namespace: 'demo-app',
        uid: 'app-uid-1',
        generation: 6,
        annotations: {
          'tesselar.io/env-secret-revision': 'rev-2',
        },
      },
      status: { observedGeneration: 5 },
    });

    expect(mockCoreApiClient.replaceNamespacedSecret).toHaveBeenCalledWith({
      name: 'demo-app-env',
      namespace: 'demo-app',
      body: expect.objectContaining({
        metadata: expect.objectContaining({
          annotations: {
            'tesselar.io/env-secret-revision': 'rev-2',
          },
        }),
        data: {
          KEEP_KEY: Buffer.from('keep').toString('base64'),
        },
      }),
    });
  });
});
