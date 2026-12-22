import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { produce } from 'immer';
import { http, HttpResponse } from 'msw';
import { expect, vi } from 'vitest';
import { page } from 'vitest/browser';
import { APP_STATUS, DEVICE_STATUS } from '@/app/constants';
import type { ClusterNode } from '@/app/api/devices';
import type { DiscoveredNode } from '@/mdns';
import { Route as indexRouteDefinition } from '@/routes/index';
import { Route as appsRouteDefinition } from '@/routes/apps';
import { Route as devicesRouteDefinition } from '@/routes/devices';
import { hideCursor } from './apps/Cursor';
import {
  orpcEventStreamResponse,
  orpcJsonResponse,
  renderWithProviders,
  test,
  userEvent,
} from '@/test-utils/browser';
import { baseApp } from '@/test-utils/fixtures';

vi.mock('server-only', () => ({}));

const nodes: ClusterNode[] = [
  {
    name: 'flying-nimbus',
    isMaster: false,
    nodeInfo: {
      architecture: 'amd64',
      operatingSystem: 'linux',
      osImage: 'Ubuntu 24.04.1 LTS',
    },
    capacity: {
      cpu: '3',
      memory: '8192000Ki',
      'ephemeral-storage': '83886080Ki',
    },
    allocable: {
      cpu: '3',
      memory: '8192000Ki',
      'ephemeral-storage': '83886080Ki',
    },
    status: DEVICE_STATUS.HEALTHY,
    ip: '10.10.10.230',
  },
  {
    name: 'k3s-1',
    isMaster: true,
    nodeInfo: {
      architecture: 'amd64',
      operatingSystem: 'linux',
      osImage: 'Ubuntu 24.04.1 LTS',
    },
    capacity: {
      cpu: '4',
      memory: '10485760Ki',
      'ephemeral-storage': '83886080Ki',
    },
    allocable: {
      cpu: '4',
      memory: '10485760Ki',
      'ephemeral-storage': '83886080Ki',
    },
    status: DEVICE_STATUS.HEALTHY,
    ip: '10.10.10.70',
  },
];

const discovered: DiscoveredNode[] = [
  {
    name: 'mini-node-3',
    ip: '10.10.10.240',
    port: 3001,
    nodeInfo: {
      architecture: 'arm64',
      operatingSystem: 'linux',
      osImage: 'Debian 12',
    },
    capacity: {
      cpu: 4,
      memory: '8388608Ki',
    },
  },
];

function buildApps() {
  return [
    'forgejo',
    'frigate',
    'jellyfin',
    'opencode',
    'openwebui',
    'podinfo',
    'syncthing',
  ].map((name) =>
    produce(baseApp, (app) => {
      app.app.metadata.name = name;
      if (name === 'podinfo') {
        app.status.phase = APP_STATUS.PENDING;
      }
      if (name === 'syncthing') {
        app.status.conditions = [
          {
            type: 'Reconciled',
            status: 'False',
            message: 'Image pull failed. Retrying.',
          },
        ];
      }
    }),
  );
}

test('renders the Dashboard route on Galaxy S25 Ultra portrait and navigates to Apps', async ({
  worker,
}) => {
  await page.viewport(412, 891);
  const apps = buildApps();
  worker.use(
    http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse(apps)),
    http.post('*/api/app/rpc/apps/watchApps', () =>
      orpcEventStreamResponse([apps]),
    ),
    http.post('*/api/control-plane/rpc/devices/list', () =>
      orpcJsonResponse(nodes),
    ),
    http.post('*/api/control-plane/rpc/devices/discoveredNodes', () =>
      orpcJsonResponse(discovered.map((node) => [node.ip, node])),
    ),
    http.get('https://cdn.simpleicons.org/:name', () => HttpResponse.error()),
    http.get('https://github.com/mauriciomelo.png', () => HttpResponse.error()),
  );

  const rootRoute = createRootRoute({ component: Outlet });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: indexRouteDefinition.options.component,
  });
  const appsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/apps',
    component: appsRouteDefinition.options.component,
  });
  const devicesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/devices',
    component: devicesRouteDefinition.options.component,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, appsRoute, devicesRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  await router.load();
  await renderWithProviders(<RouterProvider router={router} />);

  await expect
    .element(page.getByRole('heading', { name: 'Dashboard', exact: true }))
    .toBeInTheDocument();
  await expect.element(page.getByText('5 running')).toBeVisible();
  await expect.element(page.getByText('1 issue')).toBeVisible();
  await expect.element(page.getByText('2 healthy')).toBeVisible();
  await expect.element(page.getByText('+1 new')).toBeVisible();
  await expect.element(page.getByText('syncthing')).toBeVisible();
  await expect.element(page.getByText('podinfo')).toBeVisible();
  await expect
    .poll(() => Array.from(document.images).every((image) => image.complete))
    .toBe(true);
  await document.fonts.ready;
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
    window.innerWidth,
  );
  hideCursor();

  await expect(page).toMatchScreenshot('dashboard-galaxy-s25-ultra.png', {
    screenshotOptions: { fullPage: false, scale: 'css' },
  });

  const user = userEvent.setup();
  await user.click(page.getByRole('link', { name: /Apps/ }).first());
  await expect
    .element(page.getByRole('heading', { name: 'Apps', exact: true }))
    .toBeVisible();
});
