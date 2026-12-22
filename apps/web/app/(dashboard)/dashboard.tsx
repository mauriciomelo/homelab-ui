'use client';

import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, PencilRuler, RotateCcw, Server } from 'lucide-react';
import { appOrpc } from '@/app-orpc/client';
import { controlPlaneOrpc } from '@/control-plane-orpc/client';
import { DEVICE_STATUS } from '@/app/constants';
import type { PublishedAppBundle } from '@/app/api/app-workspaces';
import type { ClusterNode } from '@/app/api/devices';
import { AppIcon } from '@/components/app-icon';
import { PageContent } from '@/components/page-content';
import { StatusBadge } from '@/components/status-badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Status } from '@/components/ui/status';
import {
  getAppDisplayStatus,
  getAppReconcileFailure,
  getDeviceDisplayStatus,
  isAppHealthy,
  sortAppsByAttention,
} from '@/lib/app-status';
import {
  APPS_POLL_INTERVAL_MS,
  DEVICES_POLL_INTERVAL_MS,
  DISCOVERED_NODES_POLL_INTERVAL_MS,
} from '@/lib/polling';

type QueryLoadState = 'loading' | 'error' | 'ready';

function getLoadState(
  isPending: boolean,
  isError: boolean,
  hasData: boolean,
): QueryLoadState {
  if (isPending && !hasData) {
    return 'loading';
  }
  if (isError && !hasData) {
    return 'error';
  }
  return 'ready';
}

function getAppsSummaryColor(
  total: number,
  healthy: number,
  failed: number,
): 'green' | 'orange' | 'red' | 'gray' {
  if (failed > 0) {
    return 'red';
  }
  if (total > 0 && healthy === total) {
    return 'green';
  }
  if (total > 0) {
    return 'orange';
  }
  return 'gray';
}

function getDevicesSummaryColor(
  total: number,
  healthy: number,
): 'green' | 'orange' | 'gray' {
  if (total > 0 && healthy === total) {
    return 'green';
  }
  if (total > 0) {
    return 'orange';
  }
  return 'gray';
}

function AppsSummaryTile({
  state,
  total,
  healthy,
  failed,
}: {
  state: QueryLoadState;
  total: number;
  healthy: number;
  failed: number;
}) {
  let content: React.ReactNode;
  if (state === 'loading') {
    content = (
      <div className="space-y-2">
        <Skeleton className="h-7 w-10" />
        <Skeleton className="h-3.5 w-20" />
      </div>
    );
  } else if (state === 'error') {
    content = (
      <div className="space-y-1">
        <div className="text-2xl font-semibold text-gray-400">—</div>
        <div className="text-xs text-red-600">Unavailable</div>
      </div>
    );
  } else {
    content = (
      <>
        <div className="text-2xl font-semibold text-gray-900">{total}</div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
          <span className="inline-flex items-center gap-1.5">
            <Status
              color={getAppsSummaryColor(total, healthy, failed)}
              animate={false}
            />
            {healthy} running
          </span>
          {failed > 0 ? (
            <span className="font-medium text-red-600">
              {failed} {failed === 1 ? 'issue' : 'issues'}
            </span>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <Link
      to="/apps"
      className="focus-visible:ring-ring flex flex-col justify-between gap-3 rounded-xl border border-gray-200/90 bg-white p-4 shadow-2xs transition-colors hover:bg-gray-50 active:bg-gray-100 focus-visible:ring-2 focus-visible:outline-none"
    >
      <div className="flex items-center justify-between gap-2 text-gray-500">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium tracking-wide uppercase">
          <PencilRuler className="size-3.5" />
          Apps
        </span>
        <ChevronRight className="size-4 text-gray-400" />
      </div>
      <div>{content}</div>
    </Link>
  );
}

function DevicesSummaryTile({
  state,
  total,
  healthy,
  discovered,
  discoveryError,
}: {
  state: QueryLoadState;
  total: number;
  healthy: number;
  discovered: number;
  discoveryError: boolean;
}) {
  let content: React.ReactNode;
  if (state === 'loading') {
    content = (
      <div className="space-y-2">
        <Skeleton className="h-7 w-10" />
        <Skeleton className="h-3.5 w-20" />
      </div>
    );
  } else if (state === 'error') {
    content = (
      <div className="space-y-1">
        <div className="text-2xl font-semibold text-gray-400">—</div>
        <div className="text-xs text-red-600">Unavailable</div>
      </div>
    );
  } else {
    let discoveryNote: React.ReactNode = null;
    if (discoveryError) {
      discoveryNote = (
        <span className="font-medium text-red-600">
          {discovered > 0 ? `+${discovered} new (stale)` : 'Discovery error'}
        </span>
      );
    } else if (discovered > 0) {
      discoveryNote = (
        <span className="font-medium text-blue-600">+{discovered} new</span>
      );
    }

    content = (
      <>
        <div className="text-2xl font-semibold text-gray-900">{total}</div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
          <span className="inline-flex items-center gap-1.5">
            <Status
              color={getDevicesSummaryColor(total, healthy)}
              animate={false}
            />
            {healthy} healthy
          </span>
          {discoveryNote}
        </div>
      </>
    );
  }

  return (
    <Link
      to="/devices"
      className="focus-visible:ring-ring flex flex-col justify-between gap-3 rounded-xl border border-gray-200/90 bg-white p-4 shadow-2xs transition-colors hover:bg-gray-50 active:bg-gray-100 focus-visible:ring-2 focus-visible:outline-none"
    >
      <div className="flex items-center justify-between gap-2 text-gray-500">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium tracking-wide uppercase">
          <Server className="size-3.5" />
          Devices
        </span>
        <ChevronRight className="size-4 text-gray-400" />
      </div>
      <div>{content}</div>
    </Link>
  );
}

function DashboardAppsSection({
  state,
  apps,
}: {
  state: QueryLoadState;
  apps: PublishedAppBundle[];
}) {
  let body: React.ReactNode;
  if (state === 'loading') {
    body = (
      <div className="divide-y divide-gray-100">
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            className="flex items-center justify-between gap-3 px-4 py-2.5"
          >
            <div className="flex items-center gap-2.5">
              <Skeleton className="size-7 rounded-md" />
              <Skeleton className="h-4 w-24" />
            </div>
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
        ))}
      </div>
    );
  } else if (state === 'error') {
    body = (
      <p className="px-4 py-6 text-center text-xs text-red-600">
        Unable to load apps.
      </p>
    );
  } else if (apps.length === 0) {
    body = (
      <p className="px-4 py-6 text-center text-xs text-gray-500">
        No apps deployed yet.
      </p>
    );
  } else {
    body = (
      <ul className="divide-y divide-gray-100">
        {apps.map((app) => {
          const displayStatus = getAppDisplayStatus(app);
          return (
            <li
              key={app.app.metadata.name}
              className="flex items-center justify-between gap-3 px-4 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-gray-200/80 bg-gray-50 p-1">
                  <div className="size-4">
                    <AppIcon app={app} showStatus={false} showTooltip={false} />
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-gray-900">
                    {app.app.metadata.name}
                  </div>
                  {displayStatus.errorMessage ? (
                    <div className="truncate text-xs text-red-600">
                      {displayStatus.errorMessage}
                    </div>
                  ) : null}
                </div>
              </div>
              <StatusBadge
                tone={displayStatus.tone}
                label={displayStatus.label}
                animate={displayStatus.animate}
              />
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <section className="overflow-hidden rounded-xl border border-gray-200/90 bg-white shadow-2xs">
      <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
        <h3 className="text-sm font-semibold text-gray-900">Apps</h3>
        <Link
          to="/apps"
          className="inline-flex items-center gap-0.5 text-xs font-medium text-gray-600 hover:text-gray-900"
        >
          View all
          <ChevronRight className="size-3.5" />
        </Link>
      </div>
      {body}
    </section>
  );
}

function DashboardNodesSection({
  state,
  devices,
}: {
  state: QueryLoadState;
  devices: ClusterNode[];
}) {
  let body: React.ReactNode;
  if (state === 'loading') {
    body = (
      <div className="divide-y divide-gray-100">
        {[0, 1].map((row) => (
          <div
            key={row}
            className="flex items-center justify-between gap-3 px-4 py-2.5"
          >
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-3 w-20" />
            </div>
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
        ))}
      </div>
    );
  } else if (state === 'error') {
    body = (
      <p className="px-4 py-6 text-center text-xs text-red-600">
        Unable to load cluster nodes.
      </p>
    );
  } else if (devices.length === 0) {
    body = (
      <p className="px-4 py-6 text-center text-xs text-gray-500">
        No nodes adopted yet.
      </p>
    );
  } else {
    body = (
      <ul className="divide-y divide-gray-100">
        {devices.map((device) => {
          const displayStatus = getDeviceDisplayStatus(device.status);
          return (
            <li
              key={`${device.name}-${device.ip}`}
              className="flex items-center justify-between gap-3 px-4 py-2.5"
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-gray-900">
                  {device.name}
                </div>
                <div className="truncate font-mono text-xs text-gray-500">
                  {device.ip}
                </div>
              </div>
              <StatusBadge
                tone={displayStatus.tone}
                label={displayStatus.label}
                animate={displayStatus.animate}
              />
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <section className="overflow-hidden rounded-xl border border-gray-200/90 bg-white shadow-2xs">
      <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
        <h3 className="text-sm font-semibold text-gray-900">Cluster Nodes</h3>
        <Link
          to="/devices"
          className="inline-flex items-center gap-0.5 text-xs font-medium text-gray-600 hover:text-gray-900"
        >
          View all
          <ChevronRight className="size-3.5" />
        </Link>
      </div>
      {body}
    </section>
  );
}

function getDashboardErrorMessage({
  appsError,
  devicesError,
  discoveredError,
}: {
  appsError: boolean;
  devicesError: boolean;
  discoveredError: boolean;
}): string | null {
  if (appsError || devicesError) {
    return 'Some cluster metrics could not be loaded.';
  }
  if (discoveredError) {
    return 'Local device discovery failed. Newly available devices may not appear.';
  }
  return null;
}

export function Dashboard() {
  const appsQuery = useQuery({
    ...appOrpc.apps.list.queryOptions(),
    refetchInterval: APPS_POLL_INTERVAL_MS,
  });
  const devicesQuery = useQuery({
    ...controlPlaneOrpc.devices.list.queryOptions(),
    refetchInterval: DEVICES_POLL_INTERVAL_MS,
  });
  const discoveredQuery = useQuery({
    ...controlPlaneOrpc.devices.discoveredNodes.queryOptions(),
    select: (entries) => new Map(entries),
    refetchInterval: DISCOVERED_NODES_POLL_INTERVAL_MS,
  });

  const apps = appsQuery.data ?? [];
  const devices = devicesQuery.data ?? [];
  const discoveredCount = devicesQuery.isSuccess
    ? Array.from(discoveredQuery.data?.values() ?? []).filter((node) =>
        devices.every((device) => device.ip !== node.ip),
      ).length
    : 0;

  const healthyAppsCount = apps.filter((app) => isAppHealthy(app)).length;
  const failedAppsCount = apps.filter((app) =>
    Boolean(getAppReconcileFailure(app)),
  ).length;
  const healthyDevicesCount = devices.filter(
    (device) => device.status === DEVICE_STATUS.HEALTHY,
  ).length;

  const prioritizedApps = sortAppsByAttention(apps).slice(0, 5);
  const appsLoadState = getLoadState(
    appsQuery.isPending,
    appsQuery.isError,
    Boolean(appsQuery.data),
  );
  const devicesLoadState = getLoadState(
    devicesQuery.isPending,
    devicesQuery.isError,
    Boolean(devicesQuery.data),
  );
  const errorMessage = getDashboardErrorMessage({
    appsError: appsQuery.isError,
    devicesError: devicesQuery.isError,
    discoveredError: discoveredQuery.isError,
  });

  const handleRetryAll = () => {
    if (appsQuery.isError) {
      void appsQuery.refetch();
    }
    if (devicesQuery.isError) {
      void devicesQuery.refetch();
    }
    if (discoveredQuery.isError) {
      void discoveredQuery.refetch();
    }
  };

  return (
    <PageContent className="md:w-full md:max-w-5xl">
      <div className="flex min-w-0 flex-1 flex-col gap-4 pb-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-gray-900 md:text-lg">
            Cluster overview
          </h2>
          <p className="text-sm text-gray-500">
            Quick status of your applications and cluster nodes.
          </p>
        </div>

        {errorMessage ? (
          <Alert
            variant="destructive"
            className="flex items-center justify-between gap-3 rounded-xl py-2.5"
          >
            <AlertDescription className="text-xs">
              {errorMessage}
            </AlertDescription>
            <Button size="sm" variant="outline" onClick={handleRetryAll}>
              <RotateCcw className="mr-1.5 size-3.5" />
              Retry
            </Button>
          </Alert>
        ) : null}

        <div className="grid grid-cols-2 gap-3 sm:gap-4">
          <AppsSummaryTile
            state={appsLoadState}
            total={apps.length}
            healthy={healthyAppsCount}
            failed={failedAppsCount}
          />
          <DevicesSummaryTile
            state={devicesLoadState}
            total={devices.length}
            healthy={healthyDevicesCount}
            discovered={discoveredCount}
            discoveryError={discoveredQuery.isError}
          />
        </div>

        <DashboardAppsSection state={appsLoadState} apps={prioritizedApps} />
        <DashboardNodesSection state={devicesLoadState} devices={devices} />
      </div>
    </PageContent>
  );
}
