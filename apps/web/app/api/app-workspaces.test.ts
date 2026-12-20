import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KubeConfig,
  AppsV1Api,
  CustomObjectsApi,
  CoreV1Api,
} from '@kubernetes/client-node';
import { http, HttpResponse } from 'msw';
import { produce } from 'immer';
import { server } from '@/test-utils';
import {
  baseAppBundle,
  baseAppManifest,
  basePersistentVolumeClaim,
  storedVariable,
} from '@/test-utils/fixtures';
import {
  getApp,
  getEnvVariableValue,
  getEnvVariableValues,
  updateApp,
  createApp,
  listApps,
} from './app-workspaces';
import {
  APP_ENV_SECRET_LABELS,
  appBundleSchema,
  ENV_SECRET_UPDATED_AT_ANNOTATION,
} from './schemas';

vi.mock('./k8s', () => ({
  appsApi: () => {
    const config = new KubeConfig();
    config.loadFromClusterAndUser(
      { name: 'test', server: 'https://cluster.test', skipTLSVerify: false },
      { name: 'test' },
    );
    return config.makeApiClient(AppsV1Api);
  },
  coreApi: () => {
    const config = new KubeConfig();
    config.loadFromClusterAndUser(
      { name: 'test', server: 'https://cluster.test', skipTLSVerify: false },
      { name: 'test' },
    );
    return config.makeApiClient(CoreV1Api);
  },
  customObjectsApi: () => {
    const config = new KubeConfig();
    config.loadFromClusterAndUser(
      { name: 'test', server: 'https://cluster.test', skipTLSVerify: false },
      { name: 'test' },
    );
    return config.makeApiClient(CustomObjectsApi);
  },
}));

const endpoint =
  'https://cluster.test/apis/tesselar.io/v1alpha1/namespaces/podinfo/apps/podinfo';
function storedApp() {
  const app = produce(baseAppManifest, (draft) => {
    draft.metadata.name = 'podinfo';
    draft.spec.image = 'podinfo:old';
  });
  return {
    ...app,
    metadata: {
      ...app.metadata,
      namespace: 'podinfo',
      resourceVersion: '7',
      uid: 'app-uid',
      labels: { keep: 'yes' },
    },
    status: { phase: 'Running', placements: [], conditions: [] },
  };
}
function submittedApp() {
  return produce(baseAppBundle, (draft) => {
    draft.app.metadata.name = 'podinfo';
    draft.app.spec.image = 'podinfo:new';
    draft.clusterResourceVersion = '7';
  });
}

function appWithResources() {
  return produce(submittedApp(), (draft) => {
    draft.additionalResources = [
      produce(basePersistentVolumeClaim, (volume) => {
        volume.spec.resources.requests.storage = '2Gi';
      }),
      {
        apiVersion: 'tesselar.io/v1',
        kind: 'AuthClient',
        metadata: { name: 'sso' },
        spec: { redirectUris: ['https://podinfo.example.com/callback'] },
      },
    ];
    draft.app.spec.volumeMounts = [{ name: 'data', mountPath: '/data' }];
    draft.app.spec.envVariables = [
      {
        name: 'CLIENT_ID',
        valueFrom: { secretKeyRef: { name: 'sso', key: 'client-id' } },
      },
    ];
  });
}
const volumeEndpoint =
  'https://cluster.test/api/v1/namespaces/podinfo/persistentvolumeclaims/data';
const authEndpoint =
  'https://cluster.test/apis/tesselar.io/v1/namespaces/podinfo/authclients/sso';
const envSecretEndpoint =
  'https://cluster.test/api/v1/namespaces/podinfo/secrets/podinfo-env';
const envAuthCollisionEndpoint =
  'https://cluster.test/apis/tesselar.io/v1/namespaces/podinfo/authclients/podinfo-env';
const deploymentEndpoint =
  'https://cluster.test/apis/apps/v1/namespaces/podinfo/deployments/podinfo';

function ownedEnvSecret(
  data: Record<string, string>,
  resourceVersion = '21',
) {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    type: 'Opaque',
    metadata: {
      name: 'podinfo-env',
      namespace: 'podinfo',
      resourceVersion,
      uid: 'secret-uid',
      labels: {
        ...APP_ENV_SECRET_LABELS,
        'app.kubernetes.io/name': 'podinfo',
      },
      ownerReferences: [
        {
          apiVersion: 'tesselar.io/v1alpha1',
          kind: 'App',
          name: 'podinfo',
          uid: 'app-uid',
          controller: true,
        },
      ],
    },
    data: Object.fromEntries(
      Object.entries(data).map(([k, v]) => [
        k,
        Buffer.from(v, 'utf8').toString('base64'),
      ]),
    ),
  };
}
function respond(body: unknown) {
  return new HttpResponse(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('existing cluster app editing', () => {
  beforeEach(() => {
    server.use(
      http.get(
        'https://cluster.test/api/v1/namespaces/podinfo/persistentvolumeclaims',
        () => HttpResponse.json({ items: [] }),
      ),
      http.get(
        'https://cluster.test/apis/tesselar.io/v1/namespaces/podinfo/authclients',
        () => HttpResponse.json({ items: [] }),
      ),
      http.get(envSecretEndpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get(envAuthCollisionEndpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get(deploymentEndpoint, () =>
        HttpResponse.json({
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          metadata: { name: 'podinfo', namespace: 'podinfo' },
          spec: { template: { metadata: { labels: { app: 'podinfo' } } } },
        }),
      ),
      http.patch(deploymentEndpoint, () => HttpResponse.json({})),
    );
  });
  it('stores new editor values in the Secret and only references in the App', async () => {
    const stored = storedApp();
    let written: unknown;
    let createdSecret: unknown;
    server.use(
      http.get(endpoint, () => HttpResponse.json(stored)),
      http.post(
        'https://cluster.test/api/v1/namespaces/podinfo/secrets',
        async ({ request }) => {
          createdSecret = await request.json();
          return respond(createdSecret);
        },
      ),
      http.put(endpoint, async ({ request }) => {
        written = await request.json();
        return new HttpResponse(JSON.stringify(written), {
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    const bundle = await getApp({ appName: 'podinfo' });
    expect(bundle.clusterResourceVersion).toBe('7');
    expect(bundle.app.spec.image).toBe('podinfo:old');
    const edited = produce(appBundleSchema.parse(bundle), (draft) => {
      draft.app.spec.image = 'podinfo:new';
      draft.app.spec.envVariables = [{ name: 'DB_NAME', value: 'production' }];
    });
    await expect(updateApp(edited)).resolves.toEqual({ success: true });
    expect(createdSecret).toMatchObject({
      kind: 'Secret',
      type: 'Opaque',
      metadata: {
        name: 'podinfo-env',
        namespace: 'podinfo',
        labels: {
          ...APP_ENV_SECRET_LABELS,
          'app.kubernetes.io/name': 'podinfo',
        },
        ownerReferences: [
          expect.objectContaining({
            kind: 'App',
            name: 'podinfo',
            uid: 'app-uid',
          }),
        ],
      },
      data: {
        DB_NAME: Buffer.from('production').toString('base64'),
      },
    });
    expect(written).toMatchObject({
      ...stored,
      metadata: {
        ...stored.metadata,
        annotations: {
          [ENV_SECRET_UPDATED_AT_ANNOTATION]: expect.any(String),
        },
      },
      spec: {
        ...edited.app.spec,
        envVariables: [
          {
            name: 'DB_NAME',
            valueFrom: {
              secretKeyRef: {
                name: 'podinfo-env',
                key: 'DB_NAME',
              },
            },
          },
        ],
      },
    });
  });

  it('rejects stale edits without writing', async () => {
    let writes = 0;
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          ...storedApp(),
          metadata: { ...storedApp().metadata, resourceVersion: '8' },
        }),
      ),
      http.put(endpoint, () => {
        writes += 1;
        return HttpResponse.json({});
      }),
    );
    await expect(updateApp(submittedApp())).rejects.toThrow(
      'changed in the cluster',
    );
    expect(writes).toBe(0);
  });

  it('surfaces Kubernetes write conflicts', async () => {
    server.use(
      http.get(endpoint, () => HttpResponse.json(storedApp())),
      http.post(
        'https://cluster.test/api/v1/namespaces/podinfo/secrets',
        async ({ request }) => respond(await request.json()),
      ),
      http.delete(envSecretEndpoint, () => HttpResponse.json({})),
      http.put(endpoint, () =>
        HttpResponse.json(
          {
            kind: 'Status',
            message: 'Object changed',
            reason: 'Conflict',
            code: 409,
          },
          { status: 409 },
        ),
      ),
    );
    await expect(updateApp(submittedApp())).rejects.toThrow();
  });

  it('rejects broken resource references and missing read versions', async () => {
    const app = submittedApp();
    const withVolume = produce(app, (draft) => {
      draft.app.spec.volumeMounts = [{ name: 'data', mountPath: '/data' }];
    });
    await expect(updateApp(withVolume)).rejects.toThrow();
    const withoutVersion = produce(app, (draft) => {
      delete draft.clusterResourceVersion;
    });
    await expect(updateApp(withoutVersion)).rejects.toThrow('Reload');
  });

  it('surfaces missing apps instead of reading local files', async () => {
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({ message: 'Not found', code: 404 }, { status: 404 }),
      ),
    );
    await expect(getApp({ appName: 'podinfo' })).rejects.toThrow();
  });
  it('lists apps from Kubernetes without a local repository', async () => {
    server.use(
      http.get('https://cluster.test/apis/tesselar.io/v1alpha1/apps', () =>
        HttpResponse.json({ items: [storedApp()] }),
      ),
      http.get(endpoint, () => HttpResponse.json(storedApp())),
    );
    const apps = await listApps();
    expect(apps).toHaveLength(1);
    expect(apps[0]?.app.metadata.name).toBe('podinfo');
    expect(apps[0]?.clusterResourceVersion).toBe('7');
  });

  it('creates a namespace and app env Secret before creating the App directly', async () => {
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
    );
    const writes: string[] = [];
    let created: unknown;
    let createdSecret: unknown;
    let updatedSecret: unknown;
    server.use(
      http.get('https://cluster.test/api/v1/namespaces/podinfo', () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.post('https://cluster.test/api/v1/namespaces', () => {
        writes.push('namespace');
        return HttpResponse.json({ metadata: { name: 'podinfo' } });
      }),
      http.post(
        'https://cluster.test/api/v1/namespaces/podinfo/secrets',
        async ({ request }) => {
          writes.push('secret');
          createdSecret = await request.json();
          return respond(createdSecret);
        },
      ),
      http.put(envSecretEndpoint, async ({ request }) => {
        writes.push('secret-owner');
        updatedSecret = await request.json();
        return respond(updatedSecret);
      }),
      http.post(
        'https://cluster.test/apis/tesselar.io/v1alpha1/namespaces/podinfo/apps',
        async ({ request }) => {
          writes.push('app');
          const parsed: unknown = await request.json();
          created = parsed;
          const record =
            typeof parsed === 'object' && parsed !== null ? parsed : {};
          return respond({
            ...record,
            metadata: { name: 'podinfo', namespace: 'podinfo', uid: 'new-uid' },
          });
        },
      ),
    );
    const input = produce(submittedApp(), (draft) => {
      delete draft.clusterResourceVersion;
    });
    await expect(createApp(input)).resolves.toEqual({ success: true });
    expect(writes).toEqual(['namespace', 'secret', 'app', 'secret-owner']);
    expect(createdSecret).toMatchObject({
      kind: 'Secret',
      metadata: { name: 'podinfo-env', namespace: 'podinfo' },
      data: { DB_NAME: Buffer.from('production').toString('base64') },
    });
    expect(updatedSecret).toMatchObject({
      metadata: {
        ownerReferences: [
          expect.objectContaining({
            kind: 'App',
            name: 'podinfo',
            uid: 'new-uid',
          }),
        ],
      },
    });
    expect(created).toMatchObject({
      kind: 'App',
      metadata: { name: 'podinfo', namespace: 'podinfo' },
      spec: {
        ...input.app.spec,
        envVariables: [
          {
            name: 'DB_NAME',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'DB_NAME' },
            },
          },
        ],
      },
    });
  });

  it('rejects duplicate app creation instead of overwriting it', async () => {
    server.use(http.get(endpoint, () => HttpResponse.json(storedApp())));
    server.use(
      http.get('https://cluster.test/api/v1/namespaces/podinfo', () =>
        HttpResponse.json({ metadata: { name: 'podinfo' } }),
      ),
      http.post(
        'https://cluster.test/apis/tesselar.io/v1alpha1/namespaces/podinfo/apps',
        () =>
          HttpResponse.json(
            { code: 409, message: 'Already exists' },
            { status: 409 },
          ),
      ),
    );
    await expect(createApp(submittedApp())).rejects.toThrow();
  });
  it('creates PVCs and AuthClients before the App with valid references', async () => {
    const bundle = appWithResources();
    const writes: string[] = [];
    const bodies: unknown[] = [];
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get('https://cluster.test/api/v1/namespaces/podinfo', () =>
        HttpResponse.json({ metadata: { name: 'podinfo' } }),
      ),
      http.get(volumeEndpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get(authEndpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.post(
        'https://cluster.test/api/v1/namespaces/podinfo/persistentvolumeclaims',
        async ({ request }) => {
          writes.push('volume');
          const body: unknown = await request.json();
          bodies.push(body);
          return respond(body);
        },
      ),
      http.post(
        'https://cluster.test/apis/tesselar.io/v1/namespaces/podinfo/authclients',
        async ({ request }) => {
          writes.push('auth');
          const body: unknown = await request.json();
          bodies.push(body);
          return respond(body);
        },
      ),
      http.post(
        'https://cluster.test/apis/tesselar.io/v1alpha1/namespaces/podinfo/apps',
        async ({ request }) => {
          writes.push('app');
          const body: unknown = await request.json();
          bodies.push(body);
          return respond(body);
        },
      ),
    );
    await expect(createApp(bundle)).resolves.toEqual({ success: true });
    expect(writes).toEqual(['volume', 'auth', 'app']);
    expect(bodies[0]).toMatchObject({
      kind: 'PersistentVolumeClaim',
      metadata: { name: 'data', namespace: 'podinfo' },
      spec: { resources: { requests: { storage: '2Gi' } } },
    });
    expect(bodies[1]).toMatchObject({
      kind: 'AuthClient',
      metadata: { name: 'sso', namespace: 'podinfo' },
      spec: { redirectUris: ['https://podinfo.example.com/callback'] },
    });
    expect(bodies[2]).toMatchObject({ spec: bundle.app.spec });
  });

  it('updates supporting resources while preserving PVC bindings and resource metadata', async () => {
    const bundle = appWithResources();
    const volume = produce(basePersistentVolumeClaim, (draft) => {
      draft.metadata.name = 'data';
    });
    const boundVolume = {
      ...volume,
      metadata: {
        ...volume.metadata,
        namespace: 'podinfo',
        resourceVersion: '3',
        uid: 'pvc-uid',
        annotations: { binding: 'keep' },
      },
      spec: {
        ...volume.spec,
        volumeName: 'bound-pv',
        volumeMode: 'Filesystem',
      },
      status: { phase: 'Bound' },
    };
    const auth = {
      apiVersion: 'tesselar.io/v1',
      kind: 'AuthClient',
      metadata: {
        name: 'sso',
        namespace: 'podinfo',
        resourceVersion: '4',
        uid: 'auth-uid',
        labels: { keep: 'yes' },
      },
      spec: {
        redirectUris: ['https://old.example.com/callback'],
        postLogoutRedirectUris: ['https://old.example.com/logout'],
      },
    };
    const writes: string[] = [];
    const bodies: unknown[] = [];
    server.use(
      http.get(endpoint, () => HttpResponse.json(storedApp())),
      http.get(volumeEndpoint, () => HttpResponse.json(boundVolume)),
      http.get(authEndpoint, () => HttpResponse.json(auth)),
      http.put(volumeEndpoint, async ({ request }) => {
        writes.push('volume');
        const body: unknown = await request.json();
        bodies.push(body);
        return respond(body);
      }),
      http.put(authEndpoint, async ({ request }) => {
        writes.push('auth');
        const body: unknown = await request.json();
        bodies.push(body);
        return respond(body);
      }),
      http.put(endpoint, async ({ request }) => {
        writes.push('app');
        const body: unknown = await request.json();
        bodies.push(body);
        return respond(body);
      }),
    );
    await expect(updateApp(bundle)).resolves.toEqual({ success: true });
    expect(writes).toEqual(['volume', 'auth', 'app']);
    expect(bodies[0]).toMatchObject({
      metadata: boundVolume.metadata,
      spec: {
        volumeName: 'bound-pv',
        volumeMode: 'Filesystem',
        resources: { requests: { storage: '2Gi' } },
      },
      status: { phase: 'Bound' },
    });
    expect(bodies[1]).toEqual({
      ...auth,
      spec: { redirectUris: ['https://podinfo.example.com/callback'] },
    });
    expect(bodies[2]).toMatchObject({ spec: bundle.app.spec });
  });

  it('does not save the App when an additional resource write fails', async () => {
    let appWrites = 0;
    server.use(
      http.get(endpoint, () => HttpResponse.json(storedApp())),
      http.get(volumeEndpoint, () =>
        HttpResponse.json({ code: 403 }, { status: 403 }),
      ),
      http.put(endpoint, () => {
        appWrites += 1;
        return HttpResponse.json({});
      }),
    );
    await expect(updateApp(appWithResources())).rejects.toThrow();
    expect(appWrites).toBe(0);
  });

  it('adds supporting resources to an existing App', async () => {
    const writes: string[] = [];
    server.use(
      http.get(endpoint, () => HttpResponse.json(storedApp())),
      http.get(volumeEndpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get(authEndpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.post(
        'https://cluster.test/api/v1/namespaces/podinfo/persistentvolumeclaims',
        async ({ request }) => {
          writes.push('volume');
          return respond(await request.json());
        },
      ),
      http.post(
        'https://cluster.test/apis/tesselar.io/v1/namespaces/podinfo/authclients',
        async ({ request }) => {
          writes.push('auth');
          return respond(await request.json());
        },
      ),
      http.put(endpoint, async ({ request }) => {
        writes.push('app');
        return respond(await request.json());
      }),
    );
    await expect(updateApp(appWithResources())).resolves.toEqual({
      success: true,
    });
    expect(writes).toEqual(['volume', 'auth', 'app']);
  });
  it('constructs PVC manifests from typed list items without TypeMeta', async () => {
    const input = appWithResources();
    const items = input.additionalResources.map(({ metadata, spec }) => ({
      metadata,
      spec,
    }));
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({ ...storedApp(), spec: input.app.spec }),
      ),
      http.get(
        'https://cluster.test/api/v1/namespaces/podinfo/persistentvolumeclaims',
        () => HttpResponse.json({ items: [items[0]] }),
      ),
      http.get(
        'https://cluster.test/apis/tesselar.io/v1/namespaces/podinfo/authclients',
        () => HttpResponse.json({ items: [input.additionalResources[1]] }),
      ),
    );
    const loaded = await getApp({ appName: 'podinfo' });
    expect(loaded.additionalResources).toEqual(input.additionalResources);
  });
  it.each([
    { type: 'volume', field: 'apiVersion', value: 'apps/v1' },
    { type: 'volume', field: 'kind', value: 'Secret' },
    { type: 'auth', field: 'apiVersion', value: 'tesselar.io/v2' },
    { type: 'auth', field: 'kind', value: 'App' },
  ])(
    'rejects unexpected $type $field instead of replacing it',
    async ({ type, field, value }) => {
      const input = appWithResources();
      const resource = input.additionalResources.find(
        (item) =>
          item.kind ===
          (type === 'volume' ? 'PersistentVolumeClaim' : 'AuthClient'),
      );
      const collection =
        type === 'volume'
          ? 'api/v1/namespaces/podinfo/persistentvolumeclaims'
          : 'apis/tesselar.io/v1/namespaces/podinfo/authclients';
      server.use(
        http.get(endpoint, () => HttpResponse.json(storedApp())),
        http.get(`https://cluster.test/${collection}`, () =>
          HttpResponse.json({ items: [{ ...resource, [field]: value }] }),
        ),
      );
      await expect(getApp({ appName: 'podinfo' })).rejects.toMatchObject({
        issues: [
          expect.objectContaining({ path: expect.arrayContaining([field]) }),
        ],
      });
    },
  );

  it('rejects AuthClient list items without type metadata', async () => {
    const clients = appWithResources()
      .additionalResources.filter((item) => item.kind === 'AuthClient')
      .map(({ metadata, spec }) => ({ metadata, spec }));
    server.use(
      http.get(endpoint, () => HttpResponse.json(storedApp())),
      http.get(
        'https://cluster.test/apis/tesselar.io/v1/namespaces/podinfo/authclients',
        () => HttpResponse.json({ items: clients }),
      ),
    );
    await expect(getApp({ appName: 'podinfo' })).rejects.toThrow();
  });

  it('loads envSecretResourceVersion without exposing secret values and keeps listApps working when references are broken', async () => {
    const brokenStored = {
      ...storedApp(),
      spec: {
        ...storedApp().spec,
        envVariables: [
          {
            name: 'MISSING_AUTH',
            valueFrom: {
              secretKeyRef: { name: 'deleted-auth-client', key: 'client-id' },
            },
          },
          {
            name: 'HEALTH_WEBHOOK_TOKEN',
            valueFrom: {
              secretKeyRef: {
                name: 'podinfo-env',
                key: 'HEALTH_WEBHOOK_TOKEN',
              },
            },
          },
        ],
      },
    };

    server.use(
      http.get('https://cluster.test/apis/tesselar.io/v1alpha1/apps', () =>
        HttpResponse.json({ items: [brokenStored] }),
      ),
      http.get(endpoint, () => HttpResponse.json(brokenStored)),
      http.get(envSecretEndpoint, () =>
        HttpResponse.json(
          ownedEnvSecret({ HEALTH_WEBHOOK_TOKEN: 'top-secret-token' }, '42'),
        ),
      ),
    );

    const listed = await listApps();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.envSecretResourceVersion).toBe('42');
    expect(JSON.stringify(listed)).not.toContain('top-secret-token');
    expect(JSON.stringify(listed)).not.toContain(
      Buffer.from('top-secret-token').toString('base64'),
    );
  });

  it('preserves an empty stored value when editing the image', async () => {
    const app = produce(storedApp(), (draft) => {
      draft.spec.envVariables = [storedVariable('podinfo', 'OPTIONAL_TOKEN')];
    });
    const secret = ownedEnvSecret({ OPTIONAL_TOKEN: '' });
    let writes = 0;
    server.use(
      http.get(endpoint, () => HttpResponse.json(app)),
      http.get(envSecretEndpoint, () => HttpResponse.json(secret)),
      http.put(envSecretEndpoint, () => {
        writes++;
        return HttpResponse.json(secret);
      }),
      http.put(endpoint, async ({ request }) => respond(await request.json())),
    );

    const current = await getApp({ appName: 'podinfo' });
    const edit = produce(current, (draft) => {
      draft.app.spec.image = 'podinfo:new';
    });
    await expect(updateApp(edit)).resolves.toEqual({ success: true });
    expect(writes).toBe(0);
  });

  it('preserves untouched env vars, supports renames, rotates values, skips no-ops, and rolls the deployment on secret changes', async () => {
    const storedSecret = ownedEnvSecret(
      {
        KEEP_KEY: 'keep-val',
        RENAME_OLD: 'moved-val',
        ROTATE_KEY: 'old-val',
        DELETE_KEY: 'drop-val',
      },
      '30',
    );
    let secretPutCount = 0;
    let deploymentPatchCount = 0;
    let writtenSecret: unknown;
    let writtenApp: unknown;

    const storedWithFourKeys = {
      ...storedApp(),
      spec: {
        ...storedApp().spec,
        envVariables: [
          {
            name: 'KEEP_KEY',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'KEEP_KEY' },
            },
          },
          {
            name: 'RENAME_OLD',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'RENAME_OLD' },
            },
          },
          {
            name: 'ROTATE_KEY',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'ROTATE_KEY' },
            },
          },
          {
            name: 'DELETE_KEY',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'DELETE_KEY' },
            },
          },
        ],
      },
    };

    server.use(
      http.get(endpoint, () => HttpResponse.json(storedWithFourKeys)),
      http.get(envSecretEndpoint, () => HttpResponse.json(storedSecret)),
      http.put(envSecretEndpoint, async ({ request }) => {
        secretPutCount += 1;
        writtenSecret = await request.json();
        return respond(writtenSecret);
      }),
      http.put(endpoint, async ({ request }) => {
        writtenApp = await request.json();
        return respond(writtenApp);
      }),
      http.patch(deploymentEndpoint, () => {
        deploymentPatchCount += 1;
        return HttpResponse.json({});
      }),
    );

    const noOpEdit = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '30';
      draft.app.spec.image = 'podinfo:image-only';
      draft.app.spec.envVariables = [
        {
          name: 'KEEP_KEY',
          valueFrom: {
            secretKeyRef: { name: 'podinfo-env', key: 'KEEP_KEY' },
          },
        },
        {
          name: 'RENAME_OLD',
          valueFrom: {
            secretKeyRef: { name: 'podinfo-env', key: 'RENAME_OLD' },
          },
        },
        {
          name: 'ROTATE_KEY',
          valueFrom: {
            secretKeyRef: { name: 'podinfo-env', key: 'ROTATE_KEY' },
          },
        },
        {
          name: 'DELETE_KEY',
          valueFrom: {
            secretKeyRef: { name: 'podinfo-env', key: 'DELETE_KEY' },
          },
        },
      ];
    });

    await expect(updateApp(noOpEdit)).resolves.toEqual({ success: true });
    expect(secretPutCount).toBe(0);
    expect(deploymentPatchCount).toBe(0);

    const rotatedEdit = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '30';
      draft.app.spec.envVariables = [
        {
          name: 'KEEP_KEY',
          valueFrom: {
            secretKeyRef: { name: 'podinfo-env', key: 'KEEP_KEY' },
          },
        },
        {
          name: 'RENAME_NEW',
          valueFrom: {
            secretKeyRef: { name: 'podinfo-env', key: 'RENAME_OLD' },
          },
        },
        {
          name: 'ROTATE_KEY',
          value: 'new-val',
        },
        {
          name: 'ADDED_KEY',
          value: 'added-val',
        },
      ];
    });

    await expect(updateApp(rotatedEdit)).resolves.toEqual({ success: true });
    // Phase 1 adds new keys while preserving old keys; Phase 2 prunes old keys after App PUT
    // because the live Deployment in this test does not reference the removed keys.
    expect(secretPutCount).toBe(2);
    // Spec changed (renaming/adding keys), so app-controller handles the Deployment rollout
    // instead of updateApp patching the old Deployment directly.
    expect(deploymentPatchCount).toBe(0);
    expect(writtenSecret).toMatchObject({
      data: {
        KEEP_KEY: Buffer.from('keep-val').toString('base64'),
        RENAME_NEW: Buffer.from('moved-val').toString('base64'),
        ROTATE_KEY: Buffer.from('new-val').toString('base64'),
        ADDED_KEY: Buffer.from('added-val').toString('base64'),
      },
    });
    expect(writtenApp).toMatchObject({
      metadata: {
        annotations: {
          [ENV_SECRET_UPDATED_AT_ANNOTATION]: expect.any(String),
        },
      },
      spec: {
        envVariables: [
          {
            name: 'KEEP_KEY',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'KEEP_KEY' },
            },
          },
          {
            name: 'RENAME_NEW',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'RENAME_NEW' },
            },
          },
          {
            name: 'ROTATE_KEY',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'ROTATE_KEY' },
            },
          },
          {
            name: 'ADDED_KEY',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'ADDED_KEY' },
            },
          },
        ],
      },
    });

    // A secret-value-only rotation (unchanged App.spec) triggers a single direct Deployment rollout.
    const secretOnlyStored = {
      ...storedApp(),
      spec: {
        ...submittedApp().app.spec,
        envVariables: [
          {
            name: 'ROTATE_KEY',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'ROTATE_KEY' },
            },
          },
        ],
      },
    };
    server.use(
      http.get(endpoint, () => HttpResponse.json(secretOnlyStored)),
      http.get(envSecretEndpoint, () =>
        HttpResponse.json(ownedEnvSecret({ ROTATE_KEY: 'old-val' }, '31')),
      ),
    );
    const secretValueOnlyEdit = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '31';
      draft.app.spec.envVariables = [
        { name: 'ROTATE_KEY', value: 'rotated-only' },
      ];
    });
    await expect(updateApp(secretValueOnlyEdit)).resolves.toEqual({
      success: true,
    });
    expect(deploymentPatchCount).toBe(1);
  });

  it('rejects stale envSecretResourceVersion, unmanaged secrets, AuthClient collisions, and pre-existing secrets on createApp', async () => {
    const staleSecret = ownedEnvSecret({ KEY: 'val' }, '99');
    server.use(
      http.get(endpoint, () => HttpResponse.json(storedApp())),
      http.get(envSecretEndpoint, () => HttpResponse.json(staleSecret)),
    );

    const staleUpdate = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '10';
    });
    await expect(updateApp(staleUpdate)).rejects.toThrow('secrets changed');

    // Unmanaged Secret (no Tesselar labels)
    server.use(
      http.get(envSecretEndpoint, () =>
        HttpResponse.json({
          apiVersion: 'v1',
          kind: 'Secret',
          type: 'Opaque',
          metadata: {
            name: 'podinfo-env',
            namespace: 'podinfo',
            resourceVersion: '10',
          },
          data: { EXT: Buffer.from('ext').toString('base64') },
        }),
      ),
    );
    await expect(updateApp(staleUpdate)).rejects.toThrow('not managed');

    // Pre-existing Secret in namespace during createApp
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get('https://cluster.test/api/v1/namespaces/podinfo', () =>
        HttpResponse.json({ metadata: { name: 'podinfo' } }),
      ),
      http.get(envSecretEndpoint, () => HttpResponse.json(staleSecret)),
    );
    const freshCreate = produce(submittedApp(), (draft) => {
      delete draft.clusterResourceVersion;
    });
    await expect(createApp(freshCreate)).rejects.toThrow('already exists');

    // AuthClient collision
    server.use(
      http.get(endpoint, () => HttpResponse.json(storedApp())),
      http.get(envSecretEndpoint, () => HttpResponse.json(staleSecret)),
      http.get(envAuthCollisionEndpoint, () =>
        HttpResponse.json({
          apiVersion: 'tesselar.io/v1',
          kind: 'AuthClient',
          metadata: { name: 'podinfo-env' },
          spec: { redirectUris: ['https://example.com/cb'] },
        }),
      ),
    );
    await expect(
      updateApp(
        produce(submittedApp(), (draft) => {
          draft.envSecretResourceVersion = '99';
        }),
      ),
    ).rejects.toThrow('conflicts with an existing AuthClient');
  });

  it('cleans up created env Secret if App creation fails', async () => {
    let deletedSecret = false;
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get('https://cluster.test/api/v1/namespaces/podinfo', () =>
        HttpResponse.json({ metadata: { name: 'podinfo' } }),
      ),
      http.post(
        'https://cluster.test/api/v1/namespaces/podinfo/secrets',
        async ({ request }) => respond(await request.json()),
      ),
      http.post(
        'https://cluster.test/apis/tesselar.io/v1alpha1/namespaces/podinfo/apps',
        () =>
          HttpResponse.json(
            { code: 500, message: 'boom' },
            { status: 500 },
          ),
      ),
      http.delete(envSecretEndpoint, () => {
        deletedSecret = true;
        return HttpResponse.json({});
      }),
    );

    const freshCreate = produce(submittedApp(), (draft) => {
      delete draft.clusterResourceVersion;
    });
    await expect(createApp(freshCreate)).rejects.toThrow();
    expect(deletedSecret).toBe(true);
  });

  it('reveals single and all owned app env Secret values while rejecting AuthClient, unmanaged, terminating, and non-Opaque secrets', async () => {
    const storedWithEnvRefs = {
      ...storedApp(),
      spec: {
        ...storedApp().spec,
        envVariables: [
          {
            name: 'HEALTH_WEBHOOK_TOKEN',
            valueFrom: {
              secretKeyRef: {
                name: 'podinfo-env',
                key: 'HEALTH_WEBHOOK_TOKEN',
              },
            },
          },
          {
            name: 'TZ',
            valueFrom: {
              secretKeyRef: { name: 'podinfo-env', key: 'TZ' },
            },
          },
        ],
      },
    };
    server.use(
      http.get(endpoint, () => HttpResponse.json(storedWithEnvRefs)),
      http.get(envSecretEndpoint, () =>
        HttpResponse.json(
          ownedEnvSecret({
            HEALTH_WEBHOOK_TOKEN: 'super-secret-value',
            TZ: 'America/Recife',
            UNREFERENCED_PENDING_PRUNE: 'should-not-leak',
          }),
        ),
      ),
    );

    await expect(
      getEnvVariableValue({
        appName: 'podinfo',
        key: 'HEALTH_WEBHOOK_TOKEN',
      }),
    ).resolves.toEqual({ value: 'super-secret-value' });

    await expect(
      getEnvVariableValues({ appName: 'podinfo' }),
    ).resolves.toEqual({
      values: {
        HEALTH_WEBHOOK_TOKEN: 'super-secret-value',
        TZ: 'America/Recife',
      },
    });

    await expect(
      getEnvVariableValue({
        appName: 'podinfo',
        key: 'UNREFERENCED_PENDING_PRUNE',
      }),
    ).rejects.toThrow('was not found');

    await expect(
      getEnvVariableValue({ appName: 'podinfo', key: 'MISSING' }),
    ).rejects.toThrow('was not found');

    // AuthClient collision rejected
    server.use(
      http.get(envAuthCollisionEndpoint, () =>
        HttpResponse.json({
          apiVersion: 'tesselar.io/v1',
          kind: 'AuthClient',
          metadata: { name: 'podinfo-env' },
          spec: { redirectUris: ['https://example.com/cb'] },
        }),
      ),
    );
    await expect(
      getEnvVariableValue({ appName: 'podinfo', key: 'HEALTH_WEBHOOK_TOKEN' }),
    ).rejects.toThrow('AuthClient');

    // Terminating secret rejected
    server.use(
      http.get(envAuthCollisionEndpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get(envSecretEndpoint, () =>
        HttpResponse.json({
          ...ownedEnvSecret({ HEALTH_WEBHOOK_TOKEN: 'x' }),
          metadata: {
            ...ownedEnvSecret({ HEALTH_WEBHOOK_TOKEN: 'x' }).metadata,
            deletionTimestamp: '2026-12-20T00:00:00Z',
          },
        }),
      ),
    );
    await expect(
      getEnvVariableValue({ appName: 'podinfo', key: 'HEALTH_WEBHOOK_TOKEN' }),
    ).rejects.toThrow('not managed');

    // Wrong owner UID rejected
    server.use(
      http.get(envSecretEndpoint, () =>
        HttpResponse.json({
          ...ownedEnvSecret({ HEALTH_WEBHOOK_TOKEN: 'x' }),
          metadata: {
            ...ownedEnvSecret({ HEALTH_WEBHOOK_TOKEN: 'x' }).metadata,
            ownerReferences: [
              {
                apiVersion: 'tesselar.io/v1alpha1',
                kind: 'App',
                name: 'podinfo',
                uid: 'different-uid',
              },
            ],
          },
        }),
      ),
    );
    await expect(
      getEnvVariableValue({ appName: 'podinfo', key: 'HEALTH_WEBHOOK_TOKEN' }),
    ).rejects.toThrow('not managed');

    // Missing ownerReferences or missing type rejected (fail closed)
    server.use(
      http.get(envSecretEndpoint, () =>
        HttpResponse.json({
          ...ownedEnvSecret({ HEALTH_WEBHOOK_TOKEN: 'x' }),
          metadata: {
            ...ownedEnvSecret({ HEALTH_WEBHOOK_TOKEN: 'x' }).metadata,
            ownerReferences: [],
          },
        }),
      ),
    );
    await expect(
      getEnvVariableValue({ appName: 'podinfo', key: 'HEALTH_WEBHOOK_TOKEN' }),
    ).rejects.toThrow('not managed');

    server.use(
      http.get(envSecretEndpoint, () => {
        const { type: _omitted, ...withoutType } = ownedEnvSecret({
          HEALTH_WEBHOOK_TOKEN: 'x',
        });
        void _omitted;
        return HttpResponse.json(withoutType);
      }),
    );
    await expect(
      getEnvVariableValue({ appName: 'podinfo', key: 'HEALTH_WEBHOOK_TOKEN' }),
    ).rejects.toThrow('not managed');
  });

  it('does not delete the live Secret if attaching ownerReferences fails after App creation', async () => {
    let deletedSecret = false;
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get('https://cluster.test/api/v1/namespaces/podinfo', () =>
        HttpResponse.json({ metadata: { name: 'podinfo' } }),
      ),
      http.post(
        'https://cluster.test/api/v1/namespaces/podinfo/secrets',
        async ({ request }) => {
          const parsed: unknown = await request.json();
          const record =
            typeof parsed === 'object' && parsed !== null ? parsed : {};
          return respond({
            ...record,
            metadata: {
              name: 'podinfo-env',
              namespace: 'podinfo',
              uid: 'created-sec-uid',
              resourceVersion: '1',
            },
          });
        },
      ),
      http.post(
        'https://cluster.test/apis/tesselar.io/v1alpha1/namespaces/podinfo/apps',
        async ({ request }) => {
          const parsed: unknown = await request.json();
          const record =
            typeof parsed === 'object' && parsed !== null ? parsed : {};
          return respond({
            ...record,
            metadata: { name: 'podinfo', namespace: 'podinfo', uid: 'new-uid' },
          });
        },
      ),
      http.put(envSecretEndpoint, () =>
        HttpResponse.json({ code: 500, message: 'transient' }, { status: 500 }),
      ),
      http.delete(envSecretEndpoint, () => {
        deletedSecret = true;
        return HttpResponse.json({});
      }),
    );

    const freshCreate = produce(submittedApp(), (draft) => {
      delete draft.clusterResourceVersion;
    });
    await expect(createApp(freshCreate)).rejects.toThrow();
    expect(deletedSecret).toBe(false);
  });

  it('preserves old keys and rolls back Secret writes when App PUT fails, strips last-applied annotation, and deletes empty Secrets with preconditions', async () => {
    const storedSecret = ownedEnvSecret({ OLD_KEY: 'old-val' }, '55');
    const secretPuts: unknown[] = [];
    let deleteBody: unknown;
    let writtenApp: unknown;

    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          ...storedApp(),
          metadata: {
            ...storedApp().metadata,
            annotations: {
              'kubectl.kubernetes.io/last-applied-configuration':
                '{"spec":{"envVariables":[{"name":"OLD_KEY","value":"leaked"}]}}',
              'custom.io/keep': 'yes',
            },
          },
        }),
      ),
      http.get(envSecretEndpoint, () => HttpResponse.json(storedSecret)),
      http.put(envSecretEndpoint, async ({ request }) => {
        const body: unknown = await request.json();
        secretPuts.push(body);
        return respond(body);
      }),
      http.put(endpoint, () =>
        HttpResponse.json({ code: 409, message: 'conflict' }, { status: 409 }),
      ),
    );

    const renameEdit = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '55';
      draft.app.spec.envVariables = [
        {
          name: 'NEW_KEY',
          valueFrom: { secretKeyRef: { name: 'podinfo-env', key: 'OLD_KEY' } },
        },
      ];
    });
    await expect(updateApp(renameEdit)).rejects.toThrow();
    // Phase 1 kept OLD_KEY alongside NEW_KEY, and rollback restored OLD_KEY only.
    expect(secretPuts).toHaveLength(2);
    expect(secretPuts[0]).toMatchObject({
      data: {
        OLD_KEY: Buffer.from('old-val').toString('base64'),
        NEW_KEY: Buffer.from('old-val').toString('base64'),
      },
    });
    expect(secretPuts[1]).toMatchObject({
      data: { OLD_KEY: Buffer.from('old-val').toString('base64') },
    });

    // Now let App PUT succeed and verify last-applied-configuration is stripped and custom annotations kept
    server.use(
      http.put(endpoint, async ({ request }) => {
        writtenApp = await request.json();
        return respond(writtenApp);
      }),
    );
    await expect(updateApp(renameEdit)).resolves.toEqual({ success: true });
    expect(writtenApp).toMatchObject({
      metadata: {
        annotations: {
          'custom.io/keep': 'yes',
          [ENV_SECRET_UPDATED_AT_ANNOTATION]: expect.any(String),
        },
      },
    });
    expect(JSON.stringify(writtenApp)).not.toContain(
      'last-applied-configuration',
    );

    // Deleting the last env var deletes the Secret with UID & resourceVersion preconditions
    server.use(
      http.delete(envSecretEndpoint, async ({ request }) => {
        deleteBody = await request.json();
        return HttpResponse.json({});
      }),
    );
    const clearAll = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '55';
      draft.app.spec.envVariables = [];
    });
    await expect(updateApp(clearAll)).resolves.toEqual({ success: true });
    expect(deleteBody).toEqual({
      preconditions: { uid: 'secret-uid', resourceVersion: '55' },
    });
  });

  it('retries a missing Deployment rollout annotation on a subsequent no-op save and skips when already converged', async () => {
    const storedSecret = ownedEnvSecret({ KEY: 'val' }, '60');
    let patchCount = 0;
    let deploymentRolloutAnnotation: string | undefined;

    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          ...storedApp(),
          metadata: {
            ...storedApp().metadata,
            annotations: {
              [ENV_SECRET_UPDATED_AT_ANNOTATION]: '2026-12-20T18:00:00.000Z',
            },
          },
          spec: {
            ...submittedApp().app.spec,
            envVariables: [
              {
                name: 'KEY',
                valueFrom: {
                  secretKeyRef: { name: 'podinfo-env', key: 'KEY' },
                },
              },
            ],
          },
        }),
      ),
      http.get(envSecretEndpoint, () => HttpResponse.json(storedSecret)),
      http.put(endpoint, async ({ request }) => respond(await request.json())),
      http.get(deploymentEndpoint, () =>
        HttpResponse.json({
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          metadata: { name: 'podinfo', namespace: 'podinfo' },
          spec: {
            template: {
              metadata: {
                labels: { app: 'podinfo' },
                ...(deploymentRolloutAnnotation
                  ? {
                      annotations: {
                        [ENV_SECRET_UPDATED_AT_ANNOTATION]:
                          deploymentRolloutAnnotation,
                      },
                    }
                  : {}),
              },
            },
          },
        }),
      ),
      http.patch(deploymentEndpoint, () => {
        patchCount += 1;
        deploymentRolloutAnnotation = '2026-12-20T18:00:00.000Z';
        return HttpResponse.json({});
      }),
    );

    const noOpBundle = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '60';
      draft.app.spec.envVariables = [
        {
          name: 'KEY',
          valueFrom: { secretKeyRef: { name: 'podinfo-env', key: 'KEY' } },
        },
      ];
    });

    await expect(updateApp(noOpBundle)).resolves.toEqual({ success: true });
    expect(patchCount).toBe(1);

    await expect(updateApp(noOpBundle)).resolves.toEqual({ success: true });
    expect(patchCount).toBe(1);
  });

  it('does not roll back the live Secret when an ambiguous 500 error occurs after App create or update persisted, and recovers create ownerReferences', async () => {
    let persistedCreatedApp: unknown;
    let deletedOnCreate = false;
    let recoveredOwnerBody: unknown;

    server.use(
      http.get(endpoint, () =>
        persistedCreatedApp
          ? HttpResponse.json(persistedCreatedApp)
          : HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get('https://cluster.test/api/v1/namespaces/podinfo', () =>
        HttpResponse.json({ metadata: { name: 'podinfo' } }),
      ),
      http.post(
        'https://cluster.test/api/v1/namespaces/podinfo/secrets',
        async ({ request }) => {
          const parsed: unknown = await request.json();
          const record =
            typeof parsed === 'object' && parsed !== null ? parsed : {};
          return respond({
            ...record,
            metadata: {
              name: 'podinfo-env',
              namespace: 'podinfo',
              uid: 'created-sec-uid',
              resourceVersion: '1',
            },
          });
        },
      ),
      http.post(
        'https://cluster.test/apis/tesselar.io/v1alpha1/namespaces/podinfo/apps',
        async ({ request }) => {
          const body: unknown = await request.json();
          const record = typeof body === 'object' && body !== null ? body : {};
          const rawMetadata =
            'metadata' in record &&
            typeof record.metadata === 'object' &&
            record.metadata !== null
              ? record.metadata
              : {};
          persistedCreatedApp = {
            ...record,
            metadata: {
              ...rawMetadata,
              name: 'podinfo',
              namespace: 'podinfo',
              resourceVersion: '1',
              uid: 'committed-create-uid',
            },
          };
          return HttpResponse.json(
            { code: 500, message: 'connection reset after commit' },
            { status: 500 },
          );
        },
      ),
      http.put(envSecretEndpoint, async ({ request }) => {
        recoveredOwnerBody = await request.json();
        return respond(recoveredOwnerBody);
      }),
      http.delete(envSecretEndpoint, () => {
        deletedOnCreate = true;
        return HttpResponse.json({});
      }),
    );

    const freshCreate = produce(submittedApp(), (draft) => {
      delete draft.clusterResourceVersion;
    });
    await expect(createApp(freshCreate)).rejects.toThrow();
    expect(deletedOnCreate).toBe(false);
    expect(recoveredOwnerBody).toMatchObject({
      metadata: {
        resourceVersion: '1',
        ownerReferences: [
          expect.objectContaining({
            kind: 'App',
            name: 'podinfo',
            uid: 'committed-create-uid',
          }),
        ],
      },
    });

    // Same for updateApp: PUT commits (resourceVersion advances) but response returns 500.
    let currentAppRv = '7';
    const secretPuts: unknown[] = [];
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          ...storedApp(),
          metadata: { ...storedApp().metadata, resourceVersion: currentAppRv },
        }),
      ),
      http.get(envSecretEndpoint, () =>
        HttpResponse.json(ownedEnvSecret({ OLD_KEY: 'old-val' }, '55')),
      ),
      http.put(envSecretEndpoint, async ({ request }) => {
        const body: unknown = await request.json();
        secretPuts.push(body);
        return respond(body);
      }),
      http.put(endpoint, () => {
        currentAppRv = '8';
        return HttpResponse.json(
          { code: 500, message: 'lost response after commit' },
          { status: 500 },
        );
      }),
    );

    const renameEdit = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '55';
      draft.app.spec.envVariables = [
        {
          name: 'NEW_KEY',
          valueFrom: { secretKeyRef: { name: 'podinfo-env', key: 'OLD_KEY' } },
        },
      ];
    });
    await expect(updateApp(renameEdit)).rejects.toThrow();
    // Phase 1 staged NEW_KEY; ambiguous 500 with advanced RV must NOT roll back.
    expect(secretPuts).toHaveLength(1);
  });

  it('strips last-applied-configuration on create and when removing all env vars, allows editing apps with unmanaged secrets when unused, defers pruning while Deployment still references old keys, preserves owner-attach RV, handles __proto__ keys, and rejects Kubernetes env expansion references', async () => {
    // 1. createApp strips last-applied-configuration and preserves original secret RV on owner attach
    let createdAppBody: unknown;
    let ownerAttachBody: unknown;
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.get('https://cluster.test/api/v1/namespaces/podinfo', () =>
        HttpResponse.json({ metadata: { name: 'podinfo' } }),
      ),
      http.post(
        'https://cluster.test/api/v1/namespaces/podinfo/secrets',
        async ({ request }) => {
          const parsed: unknown = await request.json();
          const record =
            typeof parsed === 'object' && parsed !== null ? parsed : {};
          return respond({
            ...record,
            metadata: {
              name: 'podinfo-env',
              namespace: 'podinfo',
              uid: 'sec-uid-1',
              resourceVersion: '101',
            },
          });
        },
      ),
      http.get(envSecretEndpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.post(
        'https://cluster.test/apis/tesselar.io/v1alpha1/namespaces/podinfo/apps',
        async ({ request }) => {
          createdAppBody = await request.json();
          const record =
            typeof createdAppBody === 'object' && createdAppBody !== null
              ? createdAppBody
              : {};
          return respond({
            ...record,
            metadata: { name: 'podinfo', namespace: 'podinfo', uid: 'new-uid' },
          });
        },
      ),
      http.put(envSecretEndpoint, async ({ request }) => {
        ownerAttachBody = await request.json();
        return respond(ownerAttachBody);
      }),
    );

    const createWithLastAppliedAndConstructor = produce(
      submittedApp(),
      (draft) => {
        delete draft.clusterResourceVersion;
        draft.app.metadata.annotations = {
          'kubectl.kubernetes.io/last-applied-configuration':
            '{"secret":"leak"}',
          'custom.io/keep': 'yes',
        };
        draft.app.spec.envVariables = [
          { name: 'constructor', value: 'ctor-val' },
        ];
      },
    );

    await expect(
      createApp(createWithLastAppliedAndConstructor),
    ).resolves.toEqual({
      success: true,
    });
    expect(JSON.stringify(createdAppBody)).not.toContain(
      'last-applied-configuration',
    );
    expect(createdAppBody).toMatchObject({
      metadata: { annotations: { 'custom.io/keep': 'yes' } },
    });
    expect(ownerAttachBody).toMatchObject({
      metadata: { resourceVersion: '101' },
      data: {
        constructor: Buffer.from('ctor-val').toString('base64'),
      },
    });

    // Rejects __proto__ explicitly instead of letting @kubernetes/client-node drop it silently.
    const createWithProto = produce(submittedApp(), (draft) => {
      delete draft.clusterResourceVersion;
      draft.app.spec.envVariables = [{ name: '__proto__', value: 'proto-val' }];
    });
    await expect(createApp(createWithProto)).rejects.toMatchObject({
      issues: [
        expect.objectContaining({
          message: 'Variable name "__proto__" is not supported',
        }),
      ],
    });
    await expect(
      getEnvVariableValue({ appName: 'podinfo', key: '__proto__' }),
    ).rejects.toThrow('Invalid environment variable key');

    // 2. Unmanaged <app>-env Secret does not block editing an App that uses no <app>-env vars,
    // and last-applied-configuration is stripped even when clearing all env vars.
    let updatedAppWithoutEnv: unknown;
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          ...storedApp(),
          metadata: {
            ...storedApp().metadata,
            annotations: {
              'kubectl.kubernetes.io/last-applied-configuration':
                '{"spec":{"envVariables":[{"name":"LEAK","value":"plain"}]}}',
            },
          },
        }),
      ),
      http.get(envSecretEndpoint, () =>
        HttpResponse.json({
          apiVersion: 'v1',
          kind: 'Secret',
          type: 'Opaque',
          metadata: {
            name: 'podinfo-env',
            namespace: 'podinfo',
            resourceVersion: '10',
          },
          data: { EXT: Buffer.from('ext').toString('base64') },
        }),
      ),
      http.put(endpoint, async ({ request }) => {
        updatedAppWithoutEnv = await request.json();
        return respond(updatedAppWithoutEnv);
      }),
    );

    const noAppEnvEdit = produce(submittedApp(), (draft) => {
      draft.app.spec.envVariables = [];
    });
    await expect(updateApp(noAppEnvEdit)).resolves.toEqual({ success: true });
    expect(JSON.stringify(updatedAppWithoutEnv)).not.toContain(
      'last-applied-configuration',
    );

    // 3. Defers pruning when live Deployment still references removed/renamed keys.
    const stagedPuts: unknown[] = [];
    server.use(
      http.get(endpoint, () => HttpResponse.json(storedApp())),
      http.get(envSecretEndpoint, () =>
        HttpResponse.json(ownedEnvSecret({ OLD_KEY: 'v1' }, '77')),
      ),
      http.put(envSecretEndpoint, async ({ request }) => {
        const body: unknown = await request.json();
        stagedPuts.push(body);
        return respond(body);
      }),
      http.put(endpoint, async ({ request }) => respond(await request.json())),
      http.get(deploymentEndpoint, () =>
        HttpResponse.json({
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          metadata: { name: 'podinfo', namespace: 'podinfo' },
          spec: {
            template: {
              metadata: { labels: { app: 'podinfo' } },
              spec: {
                containers: [
                  {
                    name: 'podinfo',
                    env: [
                      {
                        name: 'OLD_KEY',
                        valueFrom: {
                          secretKeyRef: { name: 'podinfo-env', key: 'OLD_KEY' },
                        },
                      },
                    ],
                  },
                ],
              },
            },
          },
        }),
      ),
    );
    const deferredPruneEdit = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '77';
      draft.app.spec.envVariables = [
        {
          name: 'NEW_KEY',
          valueFrom: { secretKeyRef: { name: 'podinfo-env', key: 'OLD_KEY' } },
        },
      ];
    });
    await expect(updateApp(deferredPruneEdit)).resolves.toEqual({
      success: true,
    });
    // Only Phase 1 ran (keeping OLD_KEY alongside NEW_KEY); Phase 2 prune is deferred to app-controller.
    expect(stagedPuts).toHaveLength(1);
    expect(stagedPuts[0]).toMatchObject({
      data: {
        OLD_KEY: Buffer.from('v1').toString('base64'),
        NEW_KEY: Buffer.from('v1').toString('base64'),
      },
    });

    // 4. Reject expansion references and store escaped input verbatim.
    const expansionEdit = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '77';
      draft.app.spec.envVariables = [
        { name: 'HOST', value: 'example.com' },
        { name: 'BASE_URL', value: 'https://$(HOST)/api' },
      ];
    });
    await expect(updateApp(expansionEdit)).rejects.toThrow(
      'references "$(HOST)"',
    );

    let writtenSecretBody: unknown;
    server.use(
      http.get(endpoint, () => HttpResponse.json(storedApp())),
      http.get(envSecretEndpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
      http.post(
        'https://cluster.test/api/v1/namespaces/podinfo/secrets',
        async ({ request }) => {
          writtenSecretBody = await request.json();
          return respond(writtenSecretBody);
        },
      ),
      http.put(endpoint, async ({ request }) => respond(await request.json())),
    );
    const escapedEdit = produce(submittedApp(), (draft) => {
      draft.app.spec.envVariables = [
        { name: 'HOST', value: 'example.com' },
        { name: 'ESCAPED_REF', value: '$$(HOST)' },
        { name: 'NEW_PASS', value: 'p@$$word' },
      ];
    });
    await expect(updateApp(escapedEdit)).resolves.toEqual({
      success: true,
    });
    expect(writtenSecretBody).toMatchObject({
      data: {
        HOST: Buffer.from('example.com').toString('base64'),
        ESCAPED_REF: Buffer.from('$$(HOST)').toString('base64'),
        NEW_PASS: Buffer.from('p@$$word').toString('base64'),
      },
    });

    // 5. Preserves revision annotation through finalization AND mints a fresh revision
    // when restoring a recently removed key with identical bytes before deferred cleanup finishes.
    const revisionPuts: unknown[] = [];
    let restoredAppBody: unknown;
    const secretBeforeRestore = {
      ...ownedEnvSecret({ KEEP_A: 'a', RESTORED_B: 'b' }, '88'),
      metadata: {
        ...ownedEnvSecret({ KEEP_A: 'a', RESTORED_B: 'b' }, '88').metadata,
        annotations: {
          'tesselar.io/env-secret-revision': 'rev-old',
        },
      },
    };
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          ...storedApp(),
          metadata: {
            ...storedApp().metadata,
            annotations: { 'tesselar.io/env-secret-revision': 'rev-old' },
          },
          spec: {
            ...storedApp().spec,
            // RESTORED_B was already removed from App.spec while still present in Secret data
            envVariables: [
              {
                name: 'KEEP_A',
                valueFrom: {
                  secretKeyRef: { name: 'podinfo-env', key: 'KEEP_A' },
                },
              },
            ],
          },
        }),
      ),
      http.get(envSecretEndpoint, () => HttpResponse.json(secretBeforeRestore)),
      http.put(envSecretEndpoint, async ({ request }) => {
        const body: unknown = await request.json();
        revisionPuts.push(body);
        return respond(body);
      }),
      http.put(endpoint, async ({ request }) => {
        restoredAppBody = await request.json();
        return respond(restoredAppBody);
      }),
      http.get(deploymentEndpoint, () =>
        HttpResponse.json({ code: 404 }, { status: 404 }),
      ),
    );
    const restoreSameBytesEdit = produce(submittedApp(), (draft) => {
      draft.envSecretResourceVersion = '88';
      draft.app.spec.envVariables = [
        {
          name: 'KEEP_A',
          valueFrom: { secretKeyRef: { name: 'podinfo-env', key: 'KEEP_A' } },
        },
        { name: 'RESTORED_B', value: 'b' },
      ];
    });
    await expect(updateApp(restoreSameBytesEdit)).resolves.toEqual({
      success: true,
    });
    expect(revisionPuts).toHaveLength(1);
    const secretRevMatch = JSON.stringify(revisionPuts[0]).match(
      /"tesselar\.io\/env-secret-revision":"([^"]+)"/,
    );
    expect(secretRevMatch?.[1]).toBeTruthy();
    expect(secretRevMatch?.[1]).not.toBe('rev-old');
    expect(restoredAppBody).toMatchObject({
      metadata: {
        annotations: {
          'tesselar.io/env-secret-revision': secretRevMatch?.[1],
        },
      },
    });
  });
});
