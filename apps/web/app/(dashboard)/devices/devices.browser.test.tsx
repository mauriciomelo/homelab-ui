import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect } from 'vitest';
import { http } from 'msw';
import { produce } from 'immer';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { Devices } from './devices';
import { DEVICE_STATUS } from '@/app/constants';
import {
  test,
  renderWithProviders,
  userEvent,
  orpcJsonResponse,
} from '@/test-utils/browser';
import { baseApp } from '@/test-utils/fixtures';
import type { ClusterNode } from '@/app/api/devices';
import type { DiscoveredNode } from '@/mdns';

const baseClusterNode: ClusterNode = {
  name: 'control-node',
  isMaster: true,
  nodeInfo: {
    architecture: 'x64',
    operatingSystem: 'linux',
    osImage: 'Ubuntu 24.04',
  },
  capacity: {
    cpu: '8',
    memory: '16777216Ki',
    'ephemeral-storage': '104857600Ki',
  },
  allocable: {
    cpu: '8',
    memory: '16777216Ki',
    'ephemeral-storage': '104857600Ki',
  },
  status: DEVICE_STATUS.HEALTHY,
  ip: '192.168.1.20',
};

const baseDiscoveredNode: DiscoveredNode = {
  name: 'new-node',
  ip: '192.168.1.40',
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

async function readOrpcInput(request: Request): Promise<unknown> {
  const body = await request.json();

  if (!isRecord(body) || !('json' in body)) {
    throw new Error('Expected oRPC payload with json field');
  }

  return body.json;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function mockDevicesQueries({
  clusterNodes,
  discoveredNodes,
  apps,
}: {
  clusterNodes: ClusterNode[];
  discoveredNodes: DiscoveredNode[];
  apps: (typeof baseApp)[];
}) {
  return [
    http.post('*/api/control-plane/rpc/devices/list', () => {
      return orpcJsonResponse(clusterNodes);
    }),
    http.post('*/api/control-plane/rpc/devices/discoveredNodes', () => {
      return orpcJsonResponse(discoveredNodes.map((node) => [node.ip, node]));
    }),
    http.post('*/api/app/rpc/apps/list', () => {
      return orpcJsonResponse(apps);
    }),
  ];
}

describe('Devices Page', () => {
  test('renders adopted and discovered devices in one table', async ({
    worker,
  }) => {
    const adoptedNode = produce(baseClusterNode, (draft) => {
      draft.name = 'alpha-node';
      draft.ip = '192.168.1.21';
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const discoveredNode = produce(baseDiscoveredNode, (draft) => {
      draft.name = 'beta-node';
      draft.ip = '192.168.1.41';
      draft.port = 4001;
    });

    worker.use(
      ...mockDevicesQueries({
        clusterNodes: [adoptedNode],
        discoveredNodes: [discoveredNode],
        apps: [],
      }),
    );

    await renderWithProviders(<Devices />);

    await expect
      .poll(() => page.getByText('alpha-node').elements().length)
      .toBe(1);
    await expect
      .poll(() => page.getByText('beta-node').elements().length)
      .toBe(1);

    await expect.element(page.getByText('Healthy')).toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Adopt Device' }))
      .toBeInTheDocument();

    await expect.element(page.getByText('192.168.1.21')).toBeInTheDocument();
    await expect.element(page.getByText('192.168.1.41')).toBeInTheDocument();
  });

  test('opens node details sheet from table row and closes correctly', async ({
    worker,
  }) => {
    const user = userEvent.setup();

    const adoptedNode = produce(baseClusterNode, (draft) => {
      draft.name = 'alpha-node';
      draft.ip = '192.168.1.21';
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    worker.use(
      ...mockDevicesQueries({
        clusterNodes: [adoptedNode],
        discoveredNodes: [],
        apps: [],
      }),
    );

    await renderWithProviders(<Devices />);

    await user.click(page.getByRole('button', { name: 'alpha-node' }));

    await expect
      .poll(() => page.getByText('Device details').elements().length)
      .toBe(1);
    await expect
      .poll(() => page.getByText('Linux (Ubuntu 24.04)').elements().length)
      .toBe(1);

    await user.click(page.getByRole('button', { name: 'Close' }));

    await expect
      .poll(() => page.getByText('Device details').elements().length)
      .toBe(0);
  });

  test('adopts a new device and refreshes data state', async ({ worker }) => {
    const user = userEvent.setup();
    let adoptPayload: unknown;

    const discoveredNode = produce(baseDiscoveredNode, (draft) => {
      draft.name = 'beta-node';
      draft.ip = '192.168.1.41';
      draft.port = 4001;
    });

    let devicesRequestCount = 0;

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', () => {
        devicesRequestCount += 1;

        return orpcJsonResponse(
          devicesRequestCount === 1
            ? []
            : [
                {
                  ...baseClusterNode,
                  name: discoveredNode.name,
                  ip: discoveredNode.ip,
                  status: DEVICE_STATUS.HEALTHY,
                },
              ],
        );
      }),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () => {
        return orpcJsonResponse(
          devicesRequestCount === 1
            ? [[discoveredNode.ip, discoveredNode]]
            : [],
        );
      }),
      http.post('*/api/app/rpc/apps/list', () => {
        return orpcJsonResponse([]);
      }),
      http.post(
        '*/api/control-plane/rpc/devices/adopt',
        async ({ request }) => {
          adoptPayload = await readOrpcInput(request);
          return orpcJsonResponse(null);
        },
      ),
    );

    await renderWithProviders(<Devices />);

    await expect
      .poll(() => page.getByRole('button', { name: 'Adopt Device' }).elements())
      .toHaveLength(1);

    await user.click(page.getByRole('button', { name: 'Adopt Device' }));

    await expect
      .poll(() => page.getByRole('button', { name: 'Adopt Device' }).elements())
      .toHaveLength(0);

    await expect
      .poll(() => page.getByText('Healthy').elements().length)
      .toBeGreaterThan(0);

    expect(adoptPayload).toEqual({
      name: 'beta-node',
      ip: '192.168.1.41',
      port: 4001,
    });
  });

  test('resets a non-master device via confirmation dialog', async ({
    worker,
  }) => {
    let resetPayload: unknown;

    const nonMasterNode = produce(baseClusterNode, (draft) => {
      draft.name = 'worker-node';
      draft.ip = '192.168.1.31';
      draft.isMaster = false;
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const discoveredPortNode = produce(baseDiscoveredNode, (draft) => {
      draft.name = nonMasterNode.name;
      draft.ip = nonMasterNode.ip;
      draft.port = 4010;
    });

    worker.use(
      ...mockDevicesQueries({
        clusterNodes: [nonMasterNode],
        discoveredNodes: [discoveredPortNode],
        apps: [],
      }),
      http.post(
        '*/api/control-plane/rpc/devices/reset',
        async ({ request }) => {
          resetPayload = await readOrpcInput(request);
          return orpcJsonResponse(null);
        },
      ),
    );

    await renderWithProviders(<Devices />);

    const nodeButton = page.getByRole('button', { name: nonMasterNode.name });

    await nodeButton.click({ button: 'right' });
    await page.getByText('Factory Reset').click();

    await expect
      .poll(() => page.getByRole('button', { name: 'Reset Device' }).elements())
      .toHaveLength(1);

    await page.getByRole('button', { name: 'Reset Device' }).click();

    await expect
      .poll(() => resetPayload)
      .toEqual({
        name: nonMasterNode.name,
        ip: nonMasterNode.ip,
        port: discoveredPortNode.port,
      });

    await expect
      .poll(() => page.getByRole('button', { name: 'Reset Device' }).elements())
      .toHaveLength(0);
  });

  test('blocks reset for master device', async ({ worker }) => {
    const user = userEvent.setup();

    const masterNode = produce(baseClusterNode, (draft) => {
      draft.name = 'control-node';
      draft.ip = '192.168.1.20';
      draft.isMaster = true;
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const discoveredPortNode = produce(baseDiscoveredNode, (draft) => {
      draft.name = masterNode.name;
      draft.ip = masterNode.ip;
      draft.port = 4011;
    });

    worker.use(
      ...mockDevicesQueries({
        clusterNodes: [masterNode],
        discoveredNodes: [discoveredPortNode],
        apps: [],
      }),
    );

    await renderWithProviders(<Devices />);

    await user.click(page.getByRole('button', { name: masterNode.name }));

    await expect
      .poll(() =>
        page.getByRole('button', { name: 'Factory Reset' }).elements(),
      )
      .toHaveLength(1);
    await expect
      .element(page.getByRole('button', { name: 'Factory Reset' }))
      .toBeDisabled();
  });

  test('shows running app icons per node', async ({ worker }) => {
    const alphaNode = produce(baseClusterNode, (draft) => {
      draft.name = 'alpha-node';
      draft.ip = '192.168.1.21';
      draft.isMaster = true;
    });

    const betaNode = produce(baseClusterNode, (draft) => {
      draft.name = 'beta-node';
      draft.ip = '192.168.1.22';
      draft.isMaster = false;
    });

    const appOnAlpha = produce(baseApp, (draft) => {
      draft.app.metadata.name = 'app-alpha';
      draft.status.placements = [{ nodeName: 'alpha-node' }];
    });

    const appOnBeta = produce(baseApp, (draft) => {
      draft.app.metadata.name = 'app-beta';
      draft.status.placements = [{ nodeName: 'beta-node' }];
    });

    worker.use(
      ...mockDevicesQueries({
        clusterNodes: [alphaNode, betaNode],
        discoveredNodes: [],
        apps: [appOnAlpha, appOnBeta],
      }),
    );

    await renderWithProviders(<Devices />);

    const alphaRow = page.getByRole('row', { name: /alpha-node/ });
    const betaRow = page.getByRole('row', { name: /beta-node/ });

    await expect
      .element(alphaRow.getByRole('img', { name: 'app-alpha' }))
      .toBeInTheDocument();
    await expect
      .element(betaRow.getByRole('img', { name: 'app-beta' }))
      .toBeInTheDocument();

    await expect
      .poll(() => alphaRow.getByRole('img', { name: 'app-beta' }).elements())
      .toHaveLength(0);
    await expect
      .poll(() => betaRow.getByRole('img', { name: 'app-alpha' }).elements())
      .toHaveLength(0);
  });

  test('restarts app from node app context menu', async ({ worker }) => {
    let restartPayload: unknown;

    const alphaNode = produce(baseClusterNode, (draft) => {
      draft.name = 'alpha-node';
      draft.ip = '192.168.1.21';
    });

    const appOnAlpha = produce(baseApp, (draft) => {
      draft.app.metadata.name = 'app-alpha';
      draft.status.placements = [{ nodeName: 'alpha-node' }];
    });

    worker.use(
      ...mockDevicesQueries({
        clusterNodes: [alphaNode],
        discoveredNodes: [],
        apps: [appOnAlpha],
      }),
      http.post(
        '*/api/control-plane/rpc/devices/restartApp',
        async ({ request }) => {
          restartPayload = await readOrpcInput(request);
          return orpcJsonResponse(null);
        },
      ),
    );

    await renderWithProviders(<Devices />);

    const appIcon = page.getByRole('img', { name: 'app-alpha' });
    await appIcon.click({ button: 'right' });
    await page.getByText('Restart App').click();

    await expect.poll(() => restartPayload).toEqual({ name: 'app-alpha' });
  });

  test('drains node from context menu', async ({ worker }) => {
    let drainPayload: unknown;

    const alphaNode = produce(baseClusterNode, (draft) => {
      draft.name = 'alpha-node';
      draft.ip = '192.168.1.21';
    });

    worker.use(
      ...mockDevicesQueries({
        clusterNodes: [alphaNode],
        discoveredNodes: [],
        apps: [],
      }),
      http.post(
        '*/api/control-plane/rpc/devices/drainCurrentNodeApps',
        async ({ request }) => {
          drainPayload = await readOrpcInput(request);
          return orpcJsonResponse(null);
        },
      ),
    );

    await renderWithProviders(<Devices />);

    const nodeButton = page.getByRole('button', { name: 'alpha-node' });
    await nodeButton.click({ button: 'right' });
    await page.getByText('Drain').click();

    await expect.poll(() => drainPayload).toEqual({ name: 'alpha-node' });
  });

  test('keeps nodes sorted by name', async ({ worker }) => {
    const zetaNode = produce(baseClusterNode, (draft) => {
      draft.name = 'zeta-node';
      draft.ip = '192.168.1.29';
    });

    const alphaNode = produce(baseClusterNode, (draft) => {
      draft.name = 'alpha-node';
      draft.ip = '192.168.1.21';
    });

    const gammaNode = produce(baseClusterNode, (draft) => {
      draft.name = 'gamma-node';
      draft.ip = '192.168.1.25';
    });

    worker.use(
      ...mockDevicesQueries({
        clusterNodes: [zetaNode, alphaNode, gammaNode],
        discoveredNodes: [],
        apps: [],
      }),
    );

    await renderWithProviders(<Devices />);

    await expect
      .poll(() => {
        return page
          .getByRole('button')
          .elements()
          .map((element) => element.textContent?.trim() ?? '')
          .filter((name) => name.endsWith('-node'));
      })
      .toEqual(['alpha-node', 'gamma-node', 'zeta-node']);
  });

  test('pauses polling-driven churn during reset mutation', async ({
    worker,
  }) => {
    const user = userEvent.setup();
    const testDevicesPollIntervalMs = 1000;
    const testDiscoveredNodesPollIntervalMs = 500;
    const testAppsPollIntervalMs = 500;
    let queryRequestCount = 0;
    let releaseResetMutation: (() => void) | undefined;

    const nonMasterNode = produce(baseClusterNode, (draft) => {
      draft.name = 'worker-node';
      draft.ip = '192.168.1.31';
      draft.isMaster = false;
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const discoveredPortNode = produce(baseDiscoveredNode, (draft) => {
      draft.name = nonMasterNode.name;
      draft.ip = nonMasterNode.ip;
      draft.port = 4010;
    });

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', () => {
        queryRequestCount += 1;
        return orpcJsonResponse([nonMasterNode]);
      }),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () => {
        return orpcJsonResponse([[discoveredPortNode.ip, discoveredPortNode]]);
      }),
      http.post('*/api/app/rpc/apps/list', () => {
        return orpcJsonResponse([]);
      }),
      http.post('*/api/control-plane/rpc/devices/reset', async () => {
        await new Promise<void>((resolve) => {
          releaseResetMutation = resolve;
        });
        return orpcJsonResponse(null);
      }),
    );

    await renderWithProviders(
      <Devices
        devicesPollIntervalMs={testDevicesPollIntervalMs}
        discoveredNodesPollIntervalMs={testDiscoveredNodesPollIntervalMs}
        appsPollIntervalMs={testAppsPollIntervalMs}
      />,
    );

    await expect.poll(() => queryRequestCount).toBeGreaterThan(0);

    await user.click(page.getByRole('button', { name: nonMasterNode.name }));
    await user.click(page.getByRole('button', { name: 'Factory Reset' }));
    await user.click(page.getByRole('button', { name: 'Reset Device' }));

    await expect.poll(() => typeof releaseResetMutation).toBe('function');
    const countWhileResetPending = queryRequestCount;

    await new Promise((resolve) => {
      setTimeout(resolve, testAppsPollIntervalMs * 2);
    });

    expect(queryRequestCount).toBe(countWhileResetPending);

    releaseResetMutation?.();

    await expect
      .poll(() => queryRequestCount, {
        timeout: testAppsPollIntervalMs * 4,
      })
      .toBeGreaterThan(countWhileResetPending);
  });

  test('supports touch actions menu and app restart on mobile viewports', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();
    let drainPayload: unknown;
    let restartPayload: unknown;

    const workerNode = produce(baseClusterNode, (draft) => {
      draft.name = 'worker-node';
      draft.ip = '192.168.1.31';
      draft.isMaster = false;
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const appOnWorker = produce(baseApp, (draft) => {
      draft.app.metadata.name = 'app-worker';
      draft.status.placements = [{ nodeName: 'worker-node' }];
    });

    worker.use(
      ...mockDevicesQueries({
        clusterNodes: [workerNode],
        discoveredNodes: [],
        apps: [appOnWorker],
      }),
      http.post(
        '*/api/control-plane/rpc/devices/drainCurrentNodeApps',
        async ({ request }) => {
          drainPayload = await readOrpcInput(request);
          return orpcJsonResponse(null);
        },
      ),
      http.post(
        '*/api/control-plane/rpc/devices/restartApp',
        async ({ request }) => {
          restartPayload = await readOrpcInput(request);
          return orpcJsonResponse(null);
        },
      ),
    );

    await renderWithProviders(<Devices />);

    await expect
      .element(page.getByRole('list', { name: 'Cluster devices' }))
      .toBeVisible();

    await user.click(
      page.getByRole('button', { name: 'Actions for worker-node' }),
    );
    await user.click(page.getByRole('menuitem', { name: 'Drain' }));
    await expect.poll(() => drainPayload).toEqual({ name: 'worker-node' });

    await user.click(
      page.getByRole('button', { name: 'app-worker actions' }),
    );
    await user.click(page.getByRole('menuitem', { name: 'Restart App' }));
    await expect.poll(() => restartPayload).toEqual({ name: 'app-worker' });
    await expect.element(page.getByRole('menu')).not.toBeInTheDocument();

    const detailsTrigger = page.getByRole('button', { name: /^worker-node/ });
    await expect.element(detailsTrigger).toBeVisible();
    const detailsTriggerEl = detailsTrigger.element();
    await user.click(detailsTrigger);
    await expect.element(page.getByText('Device details')).toBeVisible();

    const miniPcSceneEl = page.getByTestId('mini-pc-scene').element();
    expect(window.getComputedStyle(miniPcSceneEl).pointerEvents).toBe('none');
    await expect
      .poll(() => miniPcSceneEl.querySelector('canvas'))
      .not.toBeNull();
    const canvasEl = miniPcSceneEl.querySelector('canvas');
    expect(canvasEl).not.toBeNull();
    if (canvasEl) {
      expect(window.getComputedStyle(canvasEl).pointerEvents).toBe('none');
      expect(window.getComputedStyle(canvasEl).touchAction).not.toBe('none');
    }

    await expect
      .element(page.getByRole('button', { name: 'Factory Reset' }))
      .toBeDisabled();
    await expect
      .element(
        page.getByText(
          'Factory reset is unavailable until this device is reachable via local discovery.',
        ),
      )
      .toBeVisible();

    await user.click(page.getByRole('button', { name: 'Close', exact: true }));
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(detailsTriggerEl);
  });

  test('disables Factory Reset confirmation if eligibility changes while dialog is open', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();
    let isMasterNow = false;
    let resetCalled = false;

    const workerNode = produce(baseClusterNode, (draft) => {
      draft.name = 'worker-node';
      draft.ip = '192.168.1.31';
      draft.isMaster = false;
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const discoveredPortNode = produce(baseDiscoveredNode, (draft) => {
      draft.name = workerNode.name;
      draft.ip = workerNode.ip;
      draft.port = 4010;
    });

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', () =>
        orpcJsonResponse([{ ...workerNode, isMaster: isMasterNow }]),
      ),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () =>
        orpcJsonResponse([[discoveredPortNode.ip, discoveredPortNode]]),
      ),
      http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse([])),
      http.post('*/api/control-plane/rpc/devices/reset', () => {
        resetCalled = true;
        return orpcJsonResponse(null);
      }),
    );

    await renderWithProviders(
      <Devices
        devicesPollIntervalMs={50}
        discoveredNodesPollIntervalMs={50}
        appsPollIntervalMs={5000}
      />,
    );

    await user.click(page.getByRole('button', { name: /^worker-node/ }));
    await user.click(page.getByRole('button', { name: 'Factory Reset' }));

    const confirmButton = page.getByRole('button', { name: 'Reset Device' });
    await expect.element(confirmButton).toBeEnabled();

    isMasterNow = true;

    await expect.element(confirmButton).toBeDisabled();
    await expect
      .element(page.getByText('Control plane nodes cannot be factory reset.'))
      .toBeVisible();
    expect(resetCalled).toBe(false);
  });

  test('surfaces discovery and app placement failures and distinguishes loading from empty in Device Details', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();
    let discoveredShouldFail = true;
    let appsAttempt = 0;
    let resolveInitialApps: (() => void) | undefined;

    const workerNode = produce(baseClusterNode, (draft) => {
      draft.name = 'worker-node';
      draft.ip = '192.168.1.31';
      draft.isMaster = false;
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const newDiscovered = produce(baseDiscoveredNode, (draft) => {
      draft.name = 'mini-node-3';
      draft.ip = '192.168.1.45';
      draft.port = 4045;
    });

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', () =>
        orpcJsonResponse([workerNode]),
      ),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () => {
        if (discoveredShouldFail) {
          return new Response(null, { status: 500 });
        }
        return orpcJsonResponse([[newDiscovered.ip, newDiscovered]]);
      }),
      http.post('*/api/app/rpc/apps/list', async () => {
        appsAttempt += 1;
        if (appsAttempt === 1) {
          await new Promise<void>((resolve) => {
            resolveInitialApps = resolve;
          });
          return orpcJsonResponse([]);
        }
        return new Response(null, { status: 500 });
      }),
    );

    await renderWithProviders(
      <Devices
        devicesPollIntervalMs={60000}
        discoveredNodesPollIntervalMs={60000}
        appsPollIntervalMs={60000}
      />,
    );

    await expect.poll(() => typeof resolveInitialApps).toBe('function');

    await user.click(page.getByRole('button', { name: /^worker-node/ }));
    await expect.element(page.getByText('Device details')).toBeVisible();
    await expect
      .element(page.getByLabelText('Loading running apps'))
      .toBeVisible();
    expect(page.getByText('No running apps yet').elements()).toHaveLength(0);

    resolveInitialApps?.();
    await expect.element(page.getByText('No running apps yet')).toBeVisible();

    await user.click(page.getByRole('button', { name: 'Close', exact: true }));
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();

    await expect
      .element(
        page.getByText(
          'Local device discovery failed. Newly available devices may not appear.',
        ),
      )
      .toBeVisible();

    discoveredShouldFail = false;
    await user.click(page.getByRole('button', { name: 'Retry' }));

    await expect.element(page.getByText('mini-node-3')).toBeVisible();
    await expect
      .element(
        page.getByText(
          'App placements refresh failed. Showing last known apps.',
        ),
      )
      .toBeVisible();
  });

  test('restores focus to the triggering mobile actions menu button across devices', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();

    const alphaNode = produce(baseClusterNode, (draft) => {
      draft.name = 'alpha-node';
      draft.ip = '192.168.1.21';
      draft.status = DEVICE_STATUS.HEALTHY;
    });
    const betaNode = produce(baseClusterNode, (draft) => {
      draft.name = 'beta-node';
      draft.ip = '192.168.1.22';
      draft.isMaster = false;
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    worker.use(
      ...mockDevicesQueries({
        clusterNodes: [alphaNode, betaNode],
        discoveredNodes: [],
        apps: [],
      }),
    );

    await renderWithProviders(<Devices />);

    const alphaTrigger = page.getByRole('button', { name: /^alpha-node/ });
    await expect.element(alphaTrigger).toBeVisible();
    const alphaTriggerEl = alphaTrigger.element();

    await user.click(alphaTrigger);
    await expect.element(page.getByText('Device details')).toBeVisible();
    await user.click(page.getByRole('button', { name: 'Close', exact: true }));
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(alphaTriggerEl);

    const betaActionsButton = page.getByRole('button', {
      name: 'Actions for beta-node',
    });
    const betaActionsEl = betaActionsButton.element();

    await user.click(betaActionsButton);
    await user.click(page.getByRole('menuitem', { name: 'View Details' }));
    await expect.element(page.getByText('Device details')).toBeVisible();
    await user.click(page.getByRole('button', { name: 'Close', exact: true }));
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(betaActionsEl);
  });

  test('blocks Factory Reset confirmation if another device takes over the same IP while dialog is open', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();
    let activeNodeName = 'alpha-worker';
    let resetCalled = false;

    const sharedIp = '192.168.1.31';

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', () =>
        orpcJsonResponse([
          produce(baseClusterNode, (draft) => {
            draft.name = activeNodeName;
            draft.ip = sharedIp;
            draft.isMaster = false;
            draft.status = DEVICE_STATUS.HEALTHY;
          }),
        ]),
      ),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () =>
        orpcJsonResponse([
          [
            sharedIp,
            produce(baseDiscoveredNode, (draft) => {
              draft.name = activeNodeName;
              draft.ip = sharedIp;
              draft.port = 4010;
            }),
          ],
        ]),
      ),
      http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse([])),
      http.post('*/api/control-plane/rpc/devices/reset', () => {
        resetCalled = true;
        return orpcJsonResponse(null);
      }),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <Devices
          devicesPollIntervalMs={60000}
          discoveredNodesPollIntervalMs={60000}
          appsPollIntervalMs={60000}
        />
      </QueryClientProvider>,
    );

    await user.click(
      page.getByRole('button', { name: 'Actions for alpha-worker' }),
    );
    await user.click(page.getByRole('menuitem', { name: 'Factory Reset' }));

    await expect
      .element(page.getByRole('heading', { name: 'Reset alpha-worker' }))
      .toBeVisible();
    const confirmButton = page.getByRole('button', { name: 'Reset Device' });
    await expect.element(confirmButton).toBeEnabled();

    activeNodeName = 'beta-worker';
    await queryClient.refetchQueries();

    await expect.element(confirmButton).toBeDisabled();
    await expect
      .element(page.getByRole('heading', { name: 'Reset alpha-worker' }))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          'A different device is now using this IP address. Close this dialog and confirm again.',
        ),
      )
      .toBeVisible();
    expect(resetCalled).toBe(false);
  });

  test('disables Factory Reset confirmation when device-list or discovery refresh fails with cached data', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();
    let failDevices = false;
    let failDiscovery = false;
    let resetCalled = false;

    const workerNode = produce(baseClusterNode, (draft) => {
      draft.name = 'worker-node';
      draft.ip = '192.168.1.31';
      draft.isMaster = false;
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const discoveredPortNode = produce(baseDiscoveredNode, (draft) => {
      draft.name = workerNode.name;
      draft.ip = workerNode.ip;
      draft.port = 4010;
    });

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', () => {
        if (failDevices) {
          return new Response(null, { status: 500 });
        }
        return orpcJsonResponse([workerNode]);
      }),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () => {
        if (failDiscovery) {
          return new Response(null, { status: 500 });
        }
        return orpcJsonResponse([[discoveredPortNode.ip, discoveredPortNode]]);
      }),
      http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse([])),
      http.post('*/api/control-plane/rpc/devices/reset', () => {
        resetCalled = true;
        return orpcJsonResponse(null);
      }),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <Devices
          devicesPollIntervalMs={60000}
          discoveredNodesPollIntervalMs={60000}
          appsPollIntervalMs={60000}
        />
      </QueryClientProvider>,
    );

    const actionsButton = page.getByRole('button', {
      name: 'Actions for worker-node',
    });
    await expect.element(actionsButton).toBeVisible();
    const actionsButtonEl = actionsButton.element();

    await user.click(actionsButton);
    await user.click(page.getByRole('menuitem', { name: 'Factory Reset' }));

    const confirmButton = page.getByRole('button', { name: 'Reset Device' });
    await expect.element(confirmButton).toBeEnabled();

    failDevices = true;
    await queryClient.refetchQueries();
    await expect.element(confirmButton).toBeDisabled();
    await expect
      .element(
        page.getByText(
          'Factory reset is unavailable while device status refresh is failing.',
        ),
      )
      .toBeVisible();

    failDevices = false;
    failDiscovery = true;
    await queryClient.refetchQueries();
    await expect.element(confirmButton).toBeDisabled();
    await expect
      .element(
        page.getByText(
          'Factory reset is unavailable while local discovery is failing.',
        ),
      )
      .toBeVisible();

    failDiscovery = false;
    await queryClient.refetchQueries();
    await expect.element(confirmButton).toBeEnabled();
    expect(resetCalled).toBe(false);

    await user.click(page.getByRole('button', { name: 'Cancel' }));
    await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(actionsButtonEl);
  });

  test('blocks Factory Reset when only discovery changes to another device at the same IP', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();
    const sharedIp = '192.168.1.31';
    let discoveredName = 'alpha-worker';
    let resetCalled = false;

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', () =>
        orpcJsonResponse([
          produce(baseClusterNode, (draft) => {
            draft.name = 'alpha-worker';
            draft.ip = sharedIp;
            draft.isMaster = false;
            draft.status = DEVICE_STATUS.HEALTHY;
          }),
        ]),
      ),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () =>
        orpcJsonResponse([
          [
            sharedIp,
            produce(baseDiscoveredNode, (draft) => {
              draft.name = discoveredName;
              draft.ip = sharedIp;
              draft.port = 4010;
            }),
          ],
        ]),
      ),
      http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse([])),
      http.post('*/api/control-plane/rpc/devices/reset', () => {
        resetCalled = true;
        return orpcJsonResponse(null);
      }),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <Devices
          devicesPollIntervalMs={60000}
          discoveredNodesPollIntervalMs={60000}
          appsPollIntervalMs={60000}
        />
      </QueryClientProvider>,
    );

    await user.click(
      page.getByRole('button', { name: 'Actions for alpha-worker' }),
    );
    await user.click(page.getByRole('menuitem', { name: 'Factory Reset' }));

    const confirmButton = page.getByRole('button', { name: 'Reset Device' });
    await expect.element(confirmButton).toBeEnabled();

    discoveredName = 'beta-worker';
    await queryClient.refetchQueries();

    await expect.element(confirmButton).toBeDisabled();
    await expect
      .element(
        page.getByText(
          'Another device is currently advertised at this IP address via local discovery.',
        ),
      )
      .toBeVisible();
    expect(resetCalled).toBe(false);
  });

  test('immediately disables reset and hides cached adoptable discoveries on first failed retry attempt', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();
    let failDevices = false;
    let failDiscovery = false;

    const workerNode = produce(baseClusterNode, (draft) => {
      draft.name = 'worker-node';
      draft.ip = '192.168.1.31';
      draft.isMaster = false;
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const discoveredWorker = produce(baseDiscoveredNode, (draft) => {
      draft.name = workerNode.name;
      draft.ip = workerNode.ip;
      draft.port = 4010;
    });

    const newDiscovered = produce(baseDiscoveredNode, (draft) => {
      draft.name = 'mini-node-3';
      draft.ip = '192.168.1.45';
      draft.port = 4045;
    });

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', () => {
        if (failDevices) {
          return new Response(null, { status: 500 });
        }
        return orpcJsonResponse([workerNode]);
      }),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () => {
        if (failDiscovery) {
          return new Response(null, { status: 500 });
        }
        return orpcJsonResponse([
          [discoveredWorker.ip, discoveredWorker],
          [newDiscovered.ip, newDiscovered],
        ]);
      }),
      http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse([])),
    );

    // Production-like retries with a long retry delay to prove we do not wait
    // for all retries to exhaust before blocking reset and adoption.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: 3, retryDelay: 5000 } },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <Devices
          devicesPollIntervalMs={60000}
          discoveredNodesPollIntervalMs={60000}
          appsPollIntervalMs={60000}
        />
      </QueryClientProvider>,
    );

    await expect
      .element(page.getByRole('button', { name: 'Adopt Device' }))
      .toBeVisible();

    await user.click(
      page.getByRole('button', { name: 'Actions for worker-node' }),
    );
    await user.click(page.getByRole('menuitem', { name: 'Factory Reset' }));

    const confirmButton = page.getByRole('button', { name: 'Reset Device' });
    await expect.element(confirmButton).toBeEnabled();

    failDevices = true;
    void queryClient.refetchQueries();
    await expect.element(confirmButton, { timeout: 1500 }).toBeDisabled();
    await expect
      .element(
        page.getByText(
          'Factory reset is unavailable while device status refresh is failing.',
        ),
        { timeout: 1500 },
      )
      .toBeVisible();

    await queryClient.cancelQueries();
    failDevices = false;
    await queryClient.refetchQueries();
    await expect.element(confirmButton).toBeEnabled();

    failDiscovery = true;
    void queryClient.refetchQueries();

    // Must flip disabled immediately after attempt 1 fails, well before 5s retry.
    await expect.element(confirmButton, { timeout: 1500 }).toBeDisabled();
    await expect
      .element(
        page.getByText(
          'Factory reset is unavailable while local discovery is failing.',
        ),
        { timeout: 1500 },
      )
      .toBeVisible();

    await user.click(page.getByRole('button', { name: 'Cancel' }));
    await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
    expect(
      page.getByRole('button', { name: 'Adopt Device' }).elements(),
    ).toHaveLength(0);

    await queryClient.cancelQueries();
  });

  test('closes Device Details if another device takes over the same IP during polling', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();
    const sharedIp = '192.168.1.31';
    let activeNodeName = 'alpha-worker';

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', () =>
        orpcJsonResponse([
          produce(baseClusterNode, (draft) => {
            draft.name = activeNodeName;
            draft.ip = sharedIp;
            draft.isMaster = false;
            draft.status = DEVICE_STATUS.HEALTHY;
          }),
        ]),
      ),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () =>
        orpcJsonResponse([]),
      ),
      http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse([])),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <Devices
          devicesPollIntervalMs={60000}
          discoveredNodesPollIntervalMs={60000}
          appsPollIntervalMs={60000}
        />
      </QueryClientProvider>,
    );

    await user.click(page.getByRole('button', { name: /^alpha-worker/ }));
    await expect.element(page.getByText('Device details')).toBeVisible();

    activeNodeName = 'beta-worker';
    await queryClient.refetchQueries();

    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await expect.element(page.getByText('beta-worker')).toBeVisible();
  });

  test('keeps reset and adoption disabled across unmount and remount while discovery remains failing', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();
    let failDiscovery = false;

    const workerNode = produce(baseClusterNode, (draft) => {
      draft.name = 'worker-node';
      draft.ip = '192.168.1.31';
      draft.isMaster = false;
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const discoveredWorker = produce(baseDiscoveredNode, (draft) => {
      draft.name = workerNode.name;
      draft.ip = workerNode.ip;
      draft.port = 4010;
    });

    const newDiscovered = produce(baseDiscoveredNode, (draft) => {
      draft.name = 'mini-node-3';
      draft.ip = '192.168.1.45';
      draft.port = 4045;
    });

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', () =>
        orpcJsonResponse([workerNode]),
      ),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () => {
        if (failDiscovery) {
          return new Response(null, { status: 500 });
        }
        return orpcJsonResponse([
          [discoveredWorker.ip, discoveredWorker],
          [newDiscovered.ip, newDiscovered],
        ]);
      }),
      http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse([])),
    );

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          staleTime: 30_000,
          retry: 3,
          retryDelay: 5000,
        },
      },
    });

    const firstRender = await render(
      <QueryClientProvider client={queryClient}>
        <Devices
          devicesPollIntervalMs={60000}
          discoveredNodesPollIntervalMs={60000}
          appsPollIntervalMs={60000}
        />
      </QueryClientProvider>,
    );

    await expect
      .element(page.getByRole('button', { name: 'Adopt Device' }))
      .toBeVisible();

    failDiscovery = true;
    void queryClient.refetchQueries();

    await expect
      .element(
        page.getByText(
          'Local device discovery failed. Newly available devices may not appear.',
        ),
        { timeout: 1500 },
      )
      .toBeVisible();
    expect(
      page.getByRole('button', { name: 'Adopt Device' }).elements(),
    ).toHaveLength(0);

    // Unmount during retry backoff (simulating navigation away and back) with the same QueryClient.
    await firstRender.unmount();

    await render(
      <QueryClientProvider client={queryClient}>
        <Devices
          devicesPollIntervalMs={60000}
          discoveredNodesPollIntervalMs={60000}
          appsPollIntervalMs={60000}
        />
      </QueryClientProvider>,
    );

    await expect
      .element(
        page.getByText(
          'Local device discovery failed. Newly available devices may not appear.',
        ),
        { timeout: 1500 },
      )
      .toBeVisible();
    expect(
      page.getByRole('button', { name: 'Adopt Device' }).elements(),
    ).toHaveLength(0);

    await user.click(page.getByRole('button', { name: /^worker-node/ }));
    await expect
      .element(page.getByRole('button', { name: 'Factory Reset' }))
      .toBeDisabled();
    await expect
      .element(
        page.getByText(
          'Factory reset is unavailable while local discovery is failing.',
        ),
      )
      .toBeVisible();

    await user.click(page.getByRole('button', { name: 'Close', exact: true }));
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();

    // Recover discovery and verify Retry immediately cancels backoff and restores both adoption and reset eligibility.
    failDiscovery = false;
    await user.click(page.getByRole('button', { name: 'Retry' }));

    await expect
      .element(page.getByRole('button', { name: 'Adopt Device' }), {
        timeout: 1500,
      })
      .toBeVisible();
    await user.click(page.getByRole('button', { name: /^worker-node/ }));
    await expect
      .element(page.getByRole('button', { name: 'Factory Reset' }))
      .toBeEnabled();

    await queryClient.cancelQueries();
  });

  test('does not classify discovered nodes as adoptable while devices list is delayed or failed', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    let resolveDevicesList: (() => void) | undefined;

    const existingNode = produce(baseClusterNode, (draft) => {
      draft.name = 'existing-node';
      draft.ip = '192.168.1.50';
      draft.status = DEVICE_STATUS.HEALTHY;
    });

    const overlappingDiscovered = produce(baseDiscoveredNode, (draft) => {
      draft.name = existingNode.name;
      draft.ip = existingNode.ip;
      draft.port = 4050;
    });

    worker.use(
      http.post('*/api/control-plane/rpc/devices/list', async () => {
        await new Promise<void>((resolve) => {
          resolveDevicesList = resolve;
        });
        return orpcJsonResponse([existingNode]);
      }),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () =>
        orpcJsonResponse([[overlappingDiscovered.ip, overlappingDiscovered]]),
      ),
      http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse([])),
    );

    await renderWithProviders(<Devices />);

    await expect.poll(() => typeof resolveDevicesList).toBe('function');
    await expect
      .element(page.getByLabelText('Loading devices'))
      .toBeVisible();
    expect(
      page.getByRole('button', { name: 'Adopt Device' }).elements(),
    ).toHaveLength(0);

    resolveDevicesList?.();

    await expect.element(page.getByText('existing-node')).toBeVisible();
    expect(
      page.getByRole('button', { name: 'Adopt Device' }).elements(),
    ).toHaveLength(0);
  });

  test('shows retryable error without Adopt Device when devices list fails', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const overlappingDiscovered = produce(baseDiscoveredNode, (draft) => {
      draft.name = 'existing-node';
      draft.ip = '192.168.1.50';
      draft.port = 4050;
    });

    worker.use(
      http.post(
        '*/api/control-plane/rpc/devices/list',
        () => new Response(null, { status: 500 }),
      ),
      http.post('*/api/control-plane/rpc/devices/discoveredNodes', () =>
        orpcJsonResponse([[overlappingDiscovered.ip, overlappingDiscovered]]),
      ),
      http.post('*/api/app/rpc/apps/list', () => orpcJsonResponse([])),
    );

    await renderWithProviders(<Devices />);

    await expect
      .element(page.getByText("Couldn't load devices"))
      .toBeVisible();
    await expect
      .element(page.getByRole('button', { name: 'Retry' }))
      .toBeVisible();
    expect(
      page.getByRole('button', { name: 'Adopt Device' }).elements(),
    ).toHaveLength(0);
  });
});
