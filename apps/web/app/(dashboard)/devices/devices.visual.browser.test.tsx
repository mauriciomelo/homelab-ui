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
import { DEVICE_STATUS } from '@/app/constants';
import type { ClusterNode } from '@/app/api/devices';
import type { DiscoveredNode } from '@/mdns';
import { Route as devicesRouteDefinition } from '@/routes/devices';
import { hideCursor } from '../apps/Cursor';
import {
  orpcJsonResponse,
  renderWithProviders,
  test,
  userEvent,
} from '@/test-utils/browser';
import { baseApp } from '@/test-utils/fixtures';

vi.mock('server-only', () => ({}));
vi.mock('./mini-pc', () => ({
  MINI_PC_MODEL: '/models/minipc.gltf',
  MiniPCScene: ({ status }: { status: string }) => (
    <div
      data-testid="mini-pc-preview"
      className="pointer-events-none flex h-[150px] w-full flex-col items-center justify-center gap-1 rounded-lg bg-gray-100 text-xs text-gray-500 select-none"
    >
      <span className="font-medium text-gray-700">Mini PC Preview</span>
      <span>Status: {status}</span>
    </div>
  ),
}));

const realisticNodes: ClusterNode[] = [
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

const realisticDiscoveredNodes: DiscoveredNode[] = [
  {
    name: 'flying-nimbus',
    ip: '10.10.10.230',
    port: 3001,
    nodeInfo: {
      architecture: 'amd64',
      operatingSystem: 'linux',
      osImage: 'Ubuntu 24.04.1 LTS',
    },
    capacity: {
      cpu: 3,
      memory: '8192000Ki',
    },
  },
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

function buildRealisticApps() {
  return [
    { name: 'forgejo', node: 'flying-nimbus' },
    { name: 'frigate', node: 'flying-nimbus' },
    { name: 'jellyfin', node: 'flying-nimbus' },
    { name: 'opencode', node: 'flying-nimbus' },
    { name: 'openwebui', node: 'flying-nimbus' },
    { name: 'podinfo', node: 'k3s-1' },
    { name: 'syncthing', node: 'k3s-1' },
  ].map(({ name, node }) =>
    produce(baseApp, (app) => {
      app.app.metadata.name = name;
      app.status.placements = [{ nodeName: node }];
    }),
  );
}

async function renderDevicesRoute() {
  const rootRoute = createRootRoute({ component: Outlet });
  const devicesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/devices',
    component: devicesRouteDefinition.options.component,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([devicesRoute]),
    history: createMemoryHistory({ initialEntries: ['/devices'] }),
  });
  await router.load();
  await renderWithProviders(<RouterProvider router={router} />);
}

test('renders Devices route and Node Details sheet on Galaxy S25 Ultra portrait', async ({
  worker,
}) => {
  await page.viewport(412, 891);
  const apps = buildRealisticApps();
  worker.use(
    http.post('*/api/control-plane/rpc/devices/list', () =>
      orpcJsonResponse(realisticNodes),
    ),
    http.post('*/api/control-plane/rpc/devices/discoveredNodes', () =>
      orpcJsonResponse(
        realisticDiscoveredNodes.map((node) => [node.ip, node]),
      ),
    ),
    http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse(apps)),
    http.get('https://cdn.simpleicons.org/:name', () => HttpResponse.error()),
    http.get('https://github.com/mauriciomelo.png', () => HttpResponse.error()),
  );

  await renderDevicesRoute();

  await expect
    .element(page.getByRole('heading', { name: 'Devices', exact: true }))
    .toBeInTheDocument();
  const deviceList = page.getByRole('list', { name: 'Cluster devices' });
  await expect.element(deviceList).toBeVisible();
  await expect
    .poll(() => deviceList.getByRole('listitem').elements().length)
    .toBe(realisticNodes.length + 1);
  await expect
    .poll(() => Array.from(document.images).every((image) => image.complete))
    .toBe(true);
  await document.fonts.ready;
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
    window.innerWidth,
  );
  hideCursor();

  await expect(page).toMatchScreenshot('devices-galaxy-s25-ultra.png', {
    screenshotOptions: { fullPage: false, scale: 'css' },
  });

  const user = userEvent.setup();
  const flyingNimbusTrigger = page.getByRole('button', {
    name: /^flying-nimbus/,
  });
  await user.click(flyingNimbusTrigger);

  const dialog = page.getByRole('dialog');
  await expect.element(dialog).toBeVisible();
  await expect.element(page.getByText('Device details')).toBeVisible();
  expect(
    window.getComputedStyle(page.getByTestId('mini-pc-preview').element())
      .pointerEvents,
  ).toBe('none');

  const dialogEl = dialog.element();
  const scrollContainer = page
    .getByTestId('device-details-scroll-container')
    .element();
  expect(dialogEl.scrollWidth).toBeLessThanOrEqual(dialogEl.clientWidth);
  expect(scrollContainer.scrollWidth).toBeLessThanOrEqual(
    scrollContainer.clientWidth,
  );
  expect(dialogEl.contains(document.activeElement)).toBe(true);

  hideCursor();
  await expect(page).toMatchScreenshot(
    'devices-galaxy-s25-ultra-details-open.png',
    {
      screenshotOptions: { fullPage: false, scale: 'css' },
    },
  );

  const factoryReset = page
    .getByRole('button', { name: 'Factory Reset' })
    .element();
  factoryReset.scrollIntoView({ block: 'end' });
  await expect.poll(() => scrollContainer.scrollTop).toBeGreaterThan(0);

  hideCursor();
  await expect(page).toMatchScreenshot(
    'devices-galaxy-s25-ultra-details-scrolled.png',
    {
      screenshotOptions: { fullPage: false, scale: 'css' },
    },
  );

  await user.click(page.getByRole('button', { name: 'Close', exact: true }));
  await expect.element(dialog).not.toBeInTheDocument();
  await expect
    .poll(() => document.activeElement)
    .toBe(flyingNimbusTrigger.element());
});
