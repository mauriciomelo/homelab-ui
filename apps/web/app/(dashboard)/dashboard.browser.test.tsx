import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { describe, expect } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { DEVICE_STATUS } from '@/app/constants';
import type { ClusterNode } from '@/app/api/devices';
import type { DiscoveredNode } from '@/mdns';
import { Dashboard } from './dashboard';
import { orpcJsonResponse, test, userEvent } from '@/test-utils/browser';
import { baseApp } from '@/test-utils/fixtures';

const clusterNode: ClusterNode = {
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
};

const discoveredNode: DiscoveredNode = {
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
};

describe('Dashboard Page', () => {
  test('surfaces local discovery errors and recovers on Retry', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();
    let discoveryFailing = true;

    worker.use(
      http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse([baseApp])),
      http.post('*/api/control-plane/rpc/devices/list', () =>
        orpcJsonResponse([clusterNode]),
      ),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () => {
        if (discoveryFailing) {
          return new Response(null, { status: 500 });
        }
        return orpcJsonResponse([[discoveredNode.ip, discoveredNode]]);
      }),
      http.get('https://cdn.simpleicons.org/:name', () => HttpResponse.error()),
    );

    const rootRoute = createRootRoute({ component: Outlet });
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/',
      component: Dashboard,
    });
    const appsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/apps',
      component: () => <div>Apps</div>,
    });
    const devicesRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/devices',
      component: () => <div>Devices</div>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([indexRoute, appsRoute, devicesRoute]),
      history: createMemoryHistory({ initialEntries: ['/'] }),
    });
    await router.load();

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await expect
      .element(
        page.getByText(
          'Local device discovery failed. Newly available devices may not appear.',
        ),
      )
      .toBeVisible();
    await expect.element(page.getByText('Discovery error')).toBeVisible();

    discoveryFailing = false;
    await user.click(page.getByRole('button', { name: 'Retry' }));

    await expect.element(page.getByText('+1 new')).toBeVisible();
    await expect
      .element(
        page.getByText(
          'Local device discovery failed. Newly available devices may not appear.',
        ),
      )
      .not.toBeInTheDocument();

    discoveryFailing = true;
    await queryClient.refetchQueries();

    await expect.element(page.getByText('+1 new (stale)')).toBeVisible();
    await expect
      .element(
        page.getByText(
          'Local device discovery failed. Newly available devices may not appear.',
        ),
      )
      .toBeVisible();
  });
});
