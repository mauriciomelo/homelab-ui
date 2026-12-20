import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  beforeEach(() => {
    vi.clearAllMocks();

    mockAppsApiClient.readNamespacedDeployment.mockRejectedValue({ code: 404 });
    mockAppsApiClient.createNamespacedDeployment.mockResolvedValue({});
    mockAppsApiClient.replaceNamespacedDeployment.mockResolvedValue({});

    mockCoreApiClient.readNamespacedConfigMap.mockResolvedValue({
      data: { domain: 'home.mauriciomelo.io' },
    });
    mockCoreApiClient.listNamespacedPod.mockResolvedValue({ items: [] });
    mockCoreApiClient.readNamespacedService.mockRejectedValue({ code: 404 });
    mockCoreApiClient.createNamespacedService.mockResolvedValue({});
    mockCoreApiClient.replaceNamespacedService.mockResolvedValue({});

    mockCustomObjectsApiClient.getNamespacedCustomObject.mockResolvedValue({
      ...baseAppManifest,
      metadata: { name: 'demo-app', namespace: 'demo-app' },
      status: {
        phase: 'Running',
        observedGeneration: 3,
        placements: [],
        conditions: [],
      },
    });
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

  it('updates the App CRD when the status subresource is missing', async () => {
    mockApiextensionsV1ApiClient.readCustomResourceDefinition.mockResolvedValue({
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
    });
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
      mockNetworkingApiClient.replaceNamespacedIngress.mock.calls.at(-1)?.[0].body
        .metadata.annotations,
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
      mockCustomObjectsApiClient.replaceNamespacedCustomObjectStatus,
    ).not.toHaveBeenCalled();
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
    expect(mockAppsApiClient.replaceNamespacedDeployment).not.toHaveBeenCalled();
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
});
