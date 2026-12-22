'use client';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { appOrpc } from '@/app-orpc/client';
import { cn } from '@/lib/utils';
import { controlPlaneOrpc } from '@/control-plane-orpc/client';
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { DEVICE_STATUS, type DeviceStatus } from '@/app/constants';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Status } from '@/components/ui/status';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { MINI_PC_MODEL, MiniPCScene } from './mini-pc';
import {
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  Sheet,
} from '@/components/ui/sheet';
import { statusLedProps } from './statusLedProps';
import assert from 'assert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  ChevronRight,
  Cpu,
  HardDrive,
  Icon,
  LineChart,
  MemoryStick,
  Monitor,
  MoreHorizontal,
  Network,
  RotateCcw,
  Tag,
  X,
} from 'lucide-react';
import { faucet } from '@lucide/lab';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { PageContent } from '@/components/page-content';
import { useIsMobile } from '@/hooks/use-mobile';
import { getDeviceDisplayStatus } from '@/lib/app-status';
import {
  APPS_POLL_INTERVAL_MS,
  DEVICES_POLL_INTERVAL_MS,
  DISCOVERED_NODES_POLL_INTERVAL_MS,
} from '@/lib/polling';
import type { DiscoveredNode } from '@/mdns';
import type { ClusterNode } from '@/app/api/devices';
import capitalize from 'lodash/capitalize';
import get from 'lodash/get';
import type { PublishedAppBundle } from '@/app/api/app-workspaces';
import { AppIcon } from '@/components/app-icon';
import { useTransition, animated } from '@react-spring/web';
import { useGLTF } from '@react-three/drei';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export {
  APPS_POLL_INTERVAL_MS,
  DEVICES_POLL_INTERVAL_MS,
  DISCOVERED_NODES_POLL_INTERVAL_MS,
};

type Device =
  | DiscoveredNode
  | (ClusterNode & { port?: number; discoveredNameMismatch?: boolean });
type DeviceWithStatus = Device & { status: DeviceStatus };

type DevicesProps = {
  devicesPollIntervalMs?: number;
  discoveredNodesPollIntervalMs?: number;
  appsPollIntervalMs?: number;
};

type AppsQueryState = 'loading' | 'error' | 'stale' | 'ready';

type DeviceTarget = {
  name: string;
  ip: string;
};

type ResetVerificationState = {
  isResetting: boolean;
  devicesReady: boolean;
  devicesError: boolean;
  discoveredReady: boolean;
  discoveredError: boolean;
};

type ResetEligibility =
  | { allowed: true }
  | { allowed: false; reason: string };

function getDevicesRefreshWarning({
  devicesPending,
  devicesError,
  discoveredError,
  appsError,
  hasNodes,
  hasAppsData,
}: {
  devicesPending: boolean;
  devicesError: boolean;
  discoveredError: boolean;
  appsError: boolean;
  hasNodes: boolean;
  hasAppsData: boolean;
}): string | null {
  if ((devicesPending || devicesError) && !hasNodes) {
    return null;
  }

  const failedParts: string[] = [];
  if (devicesError && hasNodes) {
    failedParts.push('device status');
  }
  if (discoveredError) {
    failedParts.push('local discovery');
  }
  if (appsError) {
    failedParts.push('app placements');
  }

  if (failedParts.length === 0) {
    return null;
  }

  if (failedParts.length === 1) {
    if (devicesError) {
      return 'Device refresh failed. Showing last known nodes.';
    }
    if (discoveredError) {
      return 'Local device discovery failed. Newly available devices may not appear.';
    }
    return hasAppsData
      ? 'App placements refresh failed. Showing last known apps.'
      : "Couldn't load running apps for devices.";
  }

  return `Couldn't refresh ${failedParts.join(' and ')}. Showing last known data.`;
}

function getDeviceResetEligibility(
  device: DeviceWithStatus,
  verification: ResetVerificationState,
): ResetEligibility {
  if (verification.isResetting) {
    return {
      allowed: false,
      reason: 'A factory reset is already in progress.',
    };
  }

  if (verification.devicesError) {
    return {
      allowed: false,
      reason:
        'Factory reset is unavailable while device status refresh is failing.',
    };
  }

  if (verification.discoveredError) {
    return {
      allowed: false,
      reason:
        'Factory reset is unavailable while local discovery is failing.',
    };
  }

  if (!verification.devicesReady) {
    return {
      allowed: false,
      reason: 'Factory reset is unavailable until device status is verified.',
    };
  }

  if (!verification.discoveredReady) {
    return {
      allowed: false,
      reason:
        'Factory reset is unavailable until local discovery is verified.',
    };
  }

  if (device.status === DEVICE_STATUS.NEW) {
    return {
      allowed: false,
      reason: 'Unadopted devices cannot be factory reset.',
    };
  }

  if ('isMaster' in device && device.isMaster) {
    return {
      allowed: false,
      reason: 'Control plane nodes cannot be factory reset.',
    };
  }

  if ('discoveredNameMismatch' in device && device.discoveredNameMismatch) {
    return {
      allowed: false,
      reason:
        'Another device is currently advertised at this IP address via local discovery.',
    };
  }

  if (typeof device.port !== 'number') {
    return {
      allowed: false,
      reason:
        'Factory reset is unavailable until this device is reachable via local discovery.',
    };
  }

  return { allowed: true };
}

function getResetConfirmationEligibility(
  target: DeviceTarget | null,
  liveDeviceAtIp: DeviceWithStatus | undefined,
  verification: ResetVerificationState,
): ResetEligibility {
  if (!target) {
    return { allowed: false, reason: 'This device is no longer available.' };
  }

  if (verification.isResetting) {
    return {
      allowed: false,
      reason: 'A factory reset is already in progress.',
    };
  }

  if (verification.devicesError) {
    return {
      allowed: false,
      reason:
        'Factory reset is unavailable while device status refresh is failing.',
    };
  }

  if (verification.discoveredError) {
    return {
      allowed: false,
      reason:
        'Factory reset is unavailable while local discovery is failing.',
    };
  }

  if (!liveDeviceAtIp) {
    return { allowed: false, reason: 'This device is no longer available.' };
  }

  if (liveDeviceAtIp.name !== target.name || liveDeviceAtIp.ip !== target.ip) {
    return {
      allowed: false,
      reason:
        'A different device is now using this IP address. Close this dialog and confirm again.',
    };
  }

  return getDeviceResetEligibility(liveDeviceAtIp, verification);
}

function nodeApps(apps: PublishedAppBundle[], nodeName: string) {
  return apps.filter((app) =>
    app.status.placements.some((placement) => placement.nodeName === nodeName),
  );
}

function NodeApps(props: {
  apps: PublishedAppBundle[];
  node: string;
  className?: string;
  interactiveMode?: 'context' | 'dropdown';
  maxVisible?: number;
  onOverflowClick?: (trigger: HTMLElement | null) => void;
}) {
  const items = nodeApps(props.apps, props.node);
  const AnimatedDiv = animated('div');
  const restartAppMutation = useMutation(
    controlPlaneOrpc.devices.restartApp.mutationOptions(),
  );

  const transitions = useTransition(items, {
    keys: (item) => item.app.metadata.name,
    from: { opacity: 0, scale: 0 },
    enter: { opacity: 1, scale: 1 },
    leave: { opacity: 0, scale: 0 },
    trail: 100,
  });

  if (props.interactiveMode === 'dropdown') {
    const visibleItems =
      typeof props.maxVisible === 'number'
        ? items.slice(0, props.maxVisible)
        : items;
    const hiddenCount = items.length - visibleItems.length;

    return (
      <div className="flex flex-wrap gap-2">
        {visibleItems.map((item) => (
          <DropdownMenu key={item.app.metadata.name}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`${item.app.metadata.name} actions`}
                className="focus-visible:ring-ring inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-gray-200/90 bg-gray-50 px-2.5 py-1.5 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-100 active:bg-gray-200/70 focus-visible:ring-2 focus-visible:outline-none"
              >
                <span className={cn('size-4 shrink-0', props.className)}>
                  <AppIcon app={item} showStatus={false} showTooltip={false} />
                </span>
                <span className="max-w-[110px] truncate">
                  {item.app.metadata.name}
                </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem
                onClick={() =>
                  restartAppMutation.mutate({ name: item.app.metadata.name })
                }
              >
                <RotateCcw className="size-4" />
                Restart App
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ))}
        {hiddenCount > 0 ? (
          <button
            type="button"
            onClick={(event) => props.onOverflowClick?.(event.currentTarget)}
            className="focus-visible:ring-ring inline-flex min-h-9 items-center rounded-lg border border-dashed border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50 focus-visible:ring-2 focus-visible:outline-none"
          >
            +{hiddenCount} more
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {transitions((style, item) => (
        <AnimatedDiv style={style} className={cn('size-5', props.className)}>
          <ContextMenu>
            <ContextMenuTrigger>
              <AppIcon app={item} />
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem
                onClick={() =>
                  restartAppMutation.mutate({ name: item.app.metadata.name })
                }
              >
                Restart App
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        </AnimatedDiv>
      ))}
    </div>
  );
}

function MobileDeviceCardFooter({
  device,
  deviceIsNew,
  deviceApps,
  allApps,
  appsState,
  isAdopting,
  onAdopt,
  onOpenDetails,
}: {
  device: DeviceWithStatus;
  deviceIsNew: boolean;
  deviceApps: PublishedAppBundle[];
  allApps: PublishedAppBundle[];
  appsState: AppsQueryState;
  isAdopting: boolean;
  onAdopt: (device: DeviceWithStatus) => void;
  onOpenDetails: (device: DeviceWithStatus, trigger: HTMLElement | null) => void;
}) {
  if (deviceIsNew) {
    return (
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-blue-900">
          Ready to join cluster
        </span>
        <Button
          size="sm"
          onClick={() => onAdopt(device)}
          disabled={isAdopting}
        >
          {isAdopting ? 'Adopting...' : 'Adopt Device'}
        </Button>
      </div>
    );
  }

  if (appsState === 'loading') {
    return <Skeleton className="h-5 w-28" />;
  }

  if (appsState === 'error') {
    return (
      <div className="flex items-center justify-between text-xs text-red-600">
        <span>Apps unavailable</span>
        <button
          type="button"
          onClick={(event) => onOpenDetails(device, event.currentTarget)}
          className="inline-flex items-center gap-0.5 font-medium text-gray-600 hover:text-gray-900"
        >
          Details
          <ChevronRight className="size-3.5" />
        </button>
      </div>
    );
  }

  if (deviceApps.length > 0) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-medium text-gray-500">
            Running Apps ({deviceApps.length})
          </span>
          {appsState === 'stale' ? (
            <span className="text-red-600">May be outdated</span>
          ) : null}
        </div>
        <NodeApps
          apps={allApps}
          node={device.name}
          interactiveMode="dropdown"
          maxVisible={4}
          onOverflowClick={(trigger) => onOpenDetails(device, trigger)}
        />
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between text-xs text-gray-500">
      <span>
        No running apps
        {appsState === 'stale' ? (
          <span className="text-red-600"> · May be outdated</span>
        ) : null}
      </span>
      <button
        type="button"
        onClick={(event) => onOpenDetails(device, event.currentTarget)}
        className="inline-flex items-center gap-0.5 font-medium text-gray-600 hover:text-gray-900"
      >
        Details
        <ChevronRight className="size-3.5" />
      </button>
    </div>
  );
}

function MobileDevicesListBody({
  nodes,
  apps,
  appsState,
  isPending,
  isError,
  resetVerification,
  isAdopting,
  onRetry,
  onOpenDetails,
  onOpenReset,
  onDrain,
  onAdopt,
}: {
  nodes: DeviceWithStatus[];
  apps: PublishedAppBundle[];
  appsState: AppsQueryState;
  isPending: boolean;
  isError: boolean;
  resetVerification: ResetVerificationState;
  isAdopting: boolean;
  onRetry: () => void;
  onOpenDetails: (device: DeviceWithStatus, trigger: HTMLElement | null) => void;
  onOpenReset: (device: DeviceWithStatus, trigger: HTMLElement | null) => void;
  onDrain: (name: string) => void;
  onAdopt: (device: DeviceWithStatus) => void;
}) {
  const actionButtonRefs = useRef(new Map<string, HTMLButtonElement>());

  if (isPending && nodes.length === 0) {
    return (
      <div aria-label="Loading devices" className="flex flex-col gap-3">
        {[0, 1].map((item) => (
          <div
            key={item}
            className="space-y-3 rounded-xl border border-gray-200/90 bg-white p-4 shadow-2xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-3 w-24" />
              </div>
              <Skeleton className="h-6 w-16 rounded-full" />
            </div>
            <Skeleton className="h-3.5 w-36" />
            <div className="border-t border-gray-100 pt-3">
              <Skeleton className="h-8 w-full rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (isError && nodes.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-red-200 bg-white px-6 py-8 text-center">
        <div className="space-y-1">
          <p className="text-sm font-medium text-gray-900">
            Couldn&apos;t load devices
          </p>
          <p className="text-xs text-gray-500">
            Check your connection to the control plane and try again.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RotateCcw className="mr-1.5 size-3.5" />
          Retry
        </Button>
      </div>
    );
  }

  if (nodes.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-gray-300 bg-white px-6 py-10 text-center">
        <p className="text-sm font-medium text-gray-900">No devices found</p>
        <p className="text-xs text-gray-500">
          Adopted and newly discovered cluster nodes will appear here.
        </p>
      </div>
    );
  }

  return (
    <ul aria-label="Cluster devices" className="flex flex-col gap-3">
      {nodes.map((device) => {
        const deviceIsNew = device.status === DEVICE_STATUS.NEW;
        const deviceIsMaster = 'isMaster' in device && Boolean(device.isMaster);
        const resetEligibility = getDeviceResetEligibility(
          device,
          resetVerification,
        );
        const displayStatus = getDeviceDisplayStatus(device.status);
        const deviceApps = nodeApps(apps, device.name);
        const memoryText = kibiBytesToGigabytes(device.capacity?.memory);

        return (
          <li
            key={`${device.name}-${device.ip}`}
            className={cn('rounded-xl border bg-white p-4 shadow-2xs', {
              'border-blue-300 bg-blue-50/40': deviceIsNew,
              'border-gray-200/90': !deviceIsNew,
            })}
          >
            <div className="flex items-start justify-between gap-2">
              <button
                type="button"
                onClick={(event) => onOpenDetails(device, event.currentTarget)}
                className="focus-visible:ring-ring flex min-w-0 flex-1 items-start justify-between gap-2 rounded-md text-left focus-visible:ring-2 focus-visible:outline-none"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[15px] font-semibold text-gray-900">
                      {device.name}
                    </span>
                    {deviceIsMaster ? (
                      <span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium text-gray-600">
                        Control Plane
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-xs text-gray-500">
                    {device.ip}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                  <StatusBadge
                    tone={displayStatus.tone}
                    label={displayStatus.label}
                    animate={displayStatus.animate}
                  />
                  {deviceIsNew ? (
                    <ChevronRight
                      className="size-4 text-gray-400"
                      aria-hidden="true"
                    />
                  ) : null}
                </div>
              </button>

              {!deviceIsNew ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      ref={(element) => {
                        if (element) {
                          actionButtonRefs.current.set(device.ip, element);
                        } else {
                          actionButtonRefs.current.delete(device.ip);
                        }
                      }}
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Actions for ${device.name}`}
                      className="-mt-1 -mr-1.5 size-9 shrink-0 text-gray-500"
                    >
                      <MoreHorizontal className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onClick={() =>
                        onOpenDetails(
                          device,
                          actionButtonRefs.current.get(device.ip) ?? null,
                        )
                      }
                    >
                      View Details
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => onDrain(device.name)}>
                      <Icon iconNode={faucet} />
                      Drain
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={!resetEligibility.allowed}
                      onClick={() =>
                        onOpenReset(
                          device,
                          actionButtonRefs.current.get(device.ip) ?? null,
                        )
                      }
                    >
                      <RotateCcw />
                      Factory Reset
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>

            {device.capacity?.cpu || memoryText !== 'Unknown' ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-gray-500">
                {device.capacity?.cpu ? (
                  <span className="inline-flex items-center gap-1">
                    <Cpu className="size-3.5 text-gray-400" />
                    {device.capacity.cpu} CPU
                  </span>
                ) : null}
                {memoryText !== 'Unknown' ? (
                  <span className="inline-flex items-center gap-1">
                    <MemoryStick className="size-3.5 text-gray-400" />
                    {memoryText}
                  </span>
                ) : null}
              </div>
            ) : null}

            <div
              className={cn(
                'mt-3 border-t pt-3',
                deviceIsNew ? 'border-blue-200/70' : 'border-gray-100',
              )}
            >
              <MobileDeviceCardFooter
                device={device}
                deviceIsNew={deviceIsNew}
                deviceApps={deviceApps}
                allApps={apps}
                appsState={appsState}
                isAdopting={isAdopting}
                onAdopt={onAdopt}
                onOpenDetails={onOpenDetails}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function MobileDevicesList({
  nodes,
  adoptedCount,
  discoveredCount,
  apps,
  appsState,
  isPending,
  isError,
  warningMessage,
  resetVerification,
  isAdopting,
  onRetry,
  onOpenDetails,
  onOpenReset,
  onDrain,
  onAdopt,
}: {
  nodes: DeviceWithStatus[];
  adoptedCount: number;
  discoveredCount: number;
  apps: PublishedAppBundle[];
  appsState: AppsQueryState;
  isPending: boolean;
  isError: boolean;
  warningMessage: string | null;
  resetVerification: ResetVerificationState;
  isAdopting: boolean;
  onRetry: () => void;
  onOpenDetails: (device: DeviceWithStatus, trigger: HTMLElement | null) => void;
  onOpenReset: (device: DeviceWithStatus, trigger: HTMLElement | null) => void;
  onDrain: (name: string) => void;
  onAdopt: (device: DeviceWithStatus) => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3.5 pb-4">
      <div className="flex items-center justify-between gap-2 text-sm text-gray-500">
        {isPending && nodes.length === 0 ? (
          <Skeleton className="h-4 w-28" />
        ) : (
          <div>
            <span className="font-medium text-gray-700">
              {adoptedCount} {adoptedCount === 1 ? 'device' : 'devices'}
            </span>
            {discoveredCount > 0 ? (
              <span className="text-blue-600">
                {' '}
                · {discoveredCount} discovered
              </span>
            ) : null}
          </div>
        )}
      </div>

      {warningMessage ? (
        <Alert
          variant="destructive"
          className="flex items-center justify-between gap-2 rounded-xl py-2.5"
        >
          <AlertDescription className="text-xs">
            {warningMessage}
          </AlertDescription>
          <Button size="sm" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        </Alert>
      ) : null}

      <MobileDevicesListBody
        nodes={nodes}
        apps={apps}
        appsState={appsState}
        isPending={isPending}
        isError={isError}
        resetVerification={resetVerification}
        isAdopting={isAdopting}
        onRetry={onRetry}
        onOpenDetails={onOpenDetails}
        onOpenReset={onOpenReset}
        onDrain={onDrain}
        onAdopt={onAdopt}
      />
    </div>
  );
}

function DesktopDevicesTable({
  nodes,
  apps,
  resetVerification,
  isAdopting,
  onOpenDetails,
  onOpenReset,
  onDrain,
  onAdopt,
}: {
  nodes: DeviceWithStatus[];
  apps: PublishedAppBundle[];
  resetVerification: ResetVerificationState;
  isAdopting: boolean;
  onOpenDetails: (device: DeviceWithStatus, trigger?: HTMLElement | null) => void;
  onOpenReset: (device: DeviceWithStatus, trigger?: HTMLElement | null) => void;
  onDrain: (name: string) => void;
  onAdopt: (device: DeviceWithStatus) => void;
}) {
  return (
    <Table className="max-w-7xl table-fixed">
      <TableCaption>A list of your adopted Devices.</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead className="w-2">
            <span className="sr-only">Status</span>
          </TableHead>
          <TableHead className="w-38 font-medium text-gray-600">
            Device
          </TableHead>
          <TableHead className="w-35 font-medium text-gray-600">
            Status
          </TableHead>
          <TableHead className="w-35 font-medium text-gray-600">
            IP Address
          </TableHead>
          <TableHead className="font-medium text-gray-600">
            Running Apps
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {nodes.map((device) => {
          const resetEligibility = getDeviceResetEligibility(
            device,
            resetVerification,
          );
          return (
            <TableRow
              key={`${device.name}-${device.ip}`}
              className={cn({
                'animate-pulse': device.status === DEVICE_STATUS.UNHEALTHY,
              })}
            >
              <TableCell className="w-2">
                <Status {...statusLedProps(device.status)} />
              </TableCell>
              <TableCell className="overflow-hidden overflow-ellipsis font-medium">
                <ContextMenu>
                  <ContextMenuTrigger>
                    <Button
                      onClick={(event) =>
                        onOpenDetails(device, event.currentTarget)
                      }
                      variant="link"
                    >
                      {device.name}
                    </Button>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onClick={() => onOpenDetails(device)}>
                      View Details
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onClick={() => onDrain(device.name)}>
                      <Icon iconNode={faucet} />
                      Drain
                    </ContextMenuItem>
                    <ContextMenuItem
                      className="text-red-500"
                      disabled={!resetEligibility.allowed}
                      onClick={() => onOpenReset(device, null)}
                    >
                      <RotateCcw className="text-red-500" />
                      Factory Reset
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              </TableCell>

              <TableCell
                className={cn('px-2 py-0 font-medium', {
                  'p-0': device.status === DEVICE_STATUS.NEW,
                })}
              >
                <div className="flex min-h-12 items-center">
                  {device.status === DEVICE_STATUS.NEW ? (
                    <Button
                      size="sm"
                      variant={'outline'}
                      className="animate-pulse border-blue-500 text-blue-500 hover:border-blue-600 hover:text-blue-600"
                      onClick={() => onAdopt(device)}
                      disabled={isAdopting}
                    >
                      {isAdopting ? 'Adopting...' : 'Adopt Device'}
                    </Button>
                  ) : (
                    device.status
                  )}
                </div>
              </TableCell>
              <TableCell className="font-medium">{device.ip}</TableCell>
              <TableCell className="font-medium">
                <NodeApps apps={apps} node={device.name}></NodeApps>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function DeviceDetailsRunningApps({
  deviceName,
  apps,
  runningApps,
  appsState,
  isMobile,
}: {
  deviceName: string;
  apps: PublishedAppBundle[];
  runningApps: PublishedAppBundle[];
  appsState: AppsQueryState;
  isMobile: boolean;
}) {
  if (appsState === 'loading') {
    return (
      <Skeleton
        aria-label="Loading running apps"
        className="h-5 w-28"
      />
    );
  }

  if (appsState === 'error') {
    return <div className="text-sm text-red-600">Apps unavailable</div>;
  }

  if (runningApps.length > 0) {
    return (
      <div className="flex flex-col gap-1.5">
        <NodeApps
          className={isMobile ? 'size-4' : 'size-6'}
          apps={apps}
          node={deviceName}
          interactiveMode={isMobile ? 'dropdown' : 'context'}
        />
        {appsState === 'stale' ? (
          <span className="text-xs text-red-600">
            App placements refresh failed. Showing last known apps.
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1 text-sm text-gray-500">
      <span>No running apps yet</span>
      {appsState === 'stale' ? (
        <span className="text-xs text-red-600">
          App placements refresh failed. Showing last known apps.
        </span>
      ) : null}
    </div>
  );
}

function DeviceDetailsSheet({
  open,
  device,
  apps,
  appsState,
  isMobile,
  isAdopting,
  isDraining,
  resetVerification,
  onClose,
  onCloseAutoFocus,
  onAdopt,
  onDrain,
  onOpenReset,
}: {
  open: boolean;
  device?: DeviceWithStatus;
  apps: PublishedAppBundle[];
  appsState: AppsQueryState;
  isMobile: boolean;
  isAdopting: boolean;
  isDraining: boolean;
  resetVerification: ResetVerificationState;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onAdopt: (device: DeviceWithStatus) => void;
  onDrain: (name: string) => void;
  onOpenReset: (device: DeviceWithStatus) => void;
}) {
  const isNew = device?.status === DEVICE_STATUS.NEW;
  const resetEligibility = device
    ? getDeviceResetEligibility(device, resetVerification)
    : null;
  const runningApps = device ? nodeApps(apps, device.name) : [];

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <SheetContent
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          if (
            typeof window !== 'undefined' &&
            window.matchMedia('(width < 40rem)').matches
          ) {
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement) {
              event.currentTarget.focus({ preventScroll: true });
            }
          }
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        className="bg-muted flex h-full w-full max-w-full flex-col gap-0 overflow-hidden p-0 focus:outline-none sm:max-w-[600px]"
      >
        <SheetHeader className="border-b px-4 py-4 sm:border-b-0 sm:px-6">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1.5">
              <SheetTitle className="truncate">{device?.name}</SheetTitle>
              <SheetDescription>Device details</SheetDescription>
            </div>
            <SheetClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Close"
                className="text-muted-foreground -mt-1 -mr-2 shrink-0"
              >
                <X className="size-4" />
              </Button>
            </SheetClose>
          </div>
        </SheetHeader>
        {device && (
          <div
            data-testid="device-details-scroll-container"
            className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:px-6 sm:pt-0 sm:pb-6"
          >
            <div className="rounded-xl border border-gray-200/80 bg-white p-2">
              <MiniPCScene status={device.status} adopting={isAdopting} />
            </div>
            <Alert
              className={cn(
                'flex flex-col gap-3 rounded-xl p-4 transition-all sm:flex-row sm:items-center sm:justify-between',
                {
                  'border-blue-400 bg-blue-50 text-blue-900': isNew,
                  'border-gray-200/80 bg-white': !isNew,
                },
              )}
            >
              <div className="min-w-0 space-y-1">
                <AlertTitle className="flex items-center gap-2 font-medium">
                  <Status {...statusLedProps(device.status)} />{' '}
                  {isNew ? 'Ready for adoption' : device.status}
                </AlertTitle>
                {isNew ? (
                  <AlertDescription className="text-xs text-blue-900">
                    Expand cluster capacity by adopting this device.
                  </AlertDescription>
                ) : null}
              </div>

              {isNew ? (
                <Button
                  className="w-full shrink-0 sm:w-auto"
                  onClick={() => onAdopt(device)}
                  disabled={isAdopting}
                >
                  {isAdopting ? 'Adopting...' : 'Adopt Device'}
                </Button>
              ) : (
                <Button
                  variant="outline"
                  className="w-full shrink-0 sm:w-auto"
                  asChild
                >
                  <a
                    href={`http://grafana.home.mauriciomelo.io/d/cehfovv63aneoe-cluster-otel/cluster?orgId=1&from=now-30m&to=now&timezone=browser&var-Node=${device.name}&refresh=5s`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <LineChart />
                    Explore Metrics
                  </a>
                </Button>
              )}
            </Alert>

            <div className="flex flex-col gap-3 rounded-xl border border-gray-200/80 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
              <h4 className="shrink-0 text-xs font-medium tracking-wider text-gray-500 uppercase">
                Running Apps
              </h4>
              <div className="flex flex-wrap gap-2">
                <DeviceDetailsRunningApps
                  deviceName={device.name}
                  apps={apps}
                  runningApps={runningApps}
                  appsState={appsState}
                  isMobile={isMobile}
                />
              </div>
            </div>

            <NodeDetails node={device} />

            {!isNew && resetEligibility && (
              <div className="space-y-2 pb-4">
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-10 w-full bg-white sm:h-8 sm:w-fit"
                    onClick={() => onDrain(device.name)}
                    disabled={isDraining}
                  >
                    <Icon iconNode={faucet} />
                    Drain Node
                  </Button>
                  <Button
                    variant="outline"
                    className="h-10 w-full bg-white text-red-500 sm:h-8 sm:w-fit"
                    size="sm"
                    onClick={() => onOpenReset(device)}
                    disabled={!resetEligibility.allowed}
                  >
                    <RotateCcw />
                    Factory Reset
                  </Button>
                </div>
                {!resetEligibility.allowed ? (
                  <p className="text-xs text-gray-500">
                    {resetEligibility.reason}
                  </p>
                ) : null}
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function Devices({
  devicesPollIntervalMs = DEVICES_POLL_INTERVAL_MS,
  discoveredNodesPollIntervalMs = DISCOVERED_NODES_POLL_INTERVAL_MS,
  appsPollIntervalMs = APPS_POLL_INTERVAL_MS,
}: DevicesProps) {
  const isMobile = useIsMobile();
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const queryClient = useQueryClient();

  const [activeModal, setActiveModal] = useState<
    'nodeDetails' | 'resetNode' | null
  >(null);

  // Check if the reset mutation is in progress to pause updates, so the apps animation can happen in bulk.
  const isResetting =
    useIsMutating({
      mutationKey: controlPlaneOrpc.devices.reset.mutationKey(),
    }) > 0;

  const devices = useQuery({
    ...controlPlaneOrpc.devices.list.queryOptions(),
    refetchInterval: devicesPollIntervalMs,
    refetchOnMount: 'always',
    enabled: !isResetting,
  });

  const discoveredNodes = useQuery({
    ...controlPlaneOrpc.devices.discoveredNodes.queryOptions(),
    select: (entries) => new Map(entries),
    refetchInterval: discoveredNodesPollIntervalMs,
    refetchOnMount: 'always',
    enabled: !isResetting,
  });
  const apps = useQuery({
    ...appOrpc.apps.list.queryOptions(),
    refetchInterval: appsPollIntervalMs,
    enabled: !isResetting,
  });

  const invalidateQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: controlPlaneOrpc.devices.list.queryKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: controlPlaneOrpc.devices.discoveredNodes.queryKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: appOrpc.apps.list.queryKey(),
      }),
    ]);
  };

  const currentDevices = useMemo(
    () =>
      devices.data?.map((device) => {
        const discovered = discoveredNodes.data?.get(device.ip);
        const discoveredMatchesDevice =
          discovered !== undefined && discovered.name === device.name;
        return {
          ...device,
          port: discoveredMatchesDevice ? discovered.port : undefined,
          discoveredNameMismatch:
            discovered !== undefined && !discoveredMatchesDevice,
        };
      }) || [],
    [devices.data, discoveredNodes.data],
  );

  const canAdoptDiscoveredNodes =
    devices.isSuccess &&
    devices.isFetchedAfterMount &&
    devices.failureCount === 0 &&
    discoveredNodes.isSuccess &&
    discoveredNodes.isFetchedAfterMount &&
    discoveredNodes.failureCount === 0;

  // Gate discovered-as-new classification on verified adopted-device and discovery
  // queries so existing nodes or stale discoveries are never offered for adoption.
  const newDevices = useMemo(
    () =>
      canAdoptDiscoveredNodes
        ? Array.from(discoveredNodes.data.values())
            .filter((node) => {
              return currentDevices.every((device) => device.ip !== node.ip);
            })
            .map((node) => ({ ...node, status: DEVICE_STATUS.NEW }))
        : [],
    [canAdoptDiscoveredNodes, discoveredNodes.data, currentDevices],
  );

  const nodes = [...currentDevices, ...newDevices].sort((a, b) => {
    return a.name.localeCompare(b.name);
  });

  const adoptDeviceMutation = useMutation(
    controlPlaneOrpc.devices.adopt.mutationOptions(),
  );

  const drainCurrentNodeAppsMutation = useMutation(
    controlPlaneOrpc.devices.drainCurrentNodeApps.mutationOptions(),
  );

  const handleAdoptDevice = async (device: DeviceWithStatus) => {
    if (!canAdoptDiscoveredNodes) {
      return;
    }
    assert(typeof device.port === 'number', 'Port is required');
    await adoptDeviceMutation.mutateAsync({
      name: device.name,
      ip: device.ip,
      port: device.port,
    });

    await invalidateQueries();
  };

  const [selectedTarget, setSelectedTarget] = useState<DeviceTarget | null>(
    null,
  );
  const [resetTarget, setResetTarget] = useState<DeviceTarget | null>(null);
  const activeModalRef = useRef<'nodeDetails' | 'resetNode' | null>(null);

  const selected = selectedTarget
    ? nodes.find(
        (node) =>
          node.ip === selectedTarget.ip && node.name === selectedTarget.name,
      )
    : undefined;
  const liveResetDevice = resetTarget
    ? (nodes.find(
        (node) => node.ip === resetTarget.ip && node.name === resetTarget.name,
      ) ?? nodes.find((node) => node.ip === resetTarget.ip))
    : undefined;

  useEffect(() => {
    if (activeModal === 'nodeDetails' && !selected) {
      activeModalRef.current = null;
      setActiveModal(null);
      setSelectedTarget(null);
    }
  }, [activeModal, selected]);

  const resetVerification: ResetVerificationState = {
    isResetting,
    devicesReady:
      devices.isSuccess &&
      devices.isFetchedAfterMount &&
      devices.failureCount === 0,
    devicesError: devices.isError || devices.failureCount > 0,
    discoveredReady:
      discoveredNodes.isSuccess &&
      discoveredNodes.isFetchedAfterMount &&
      discoveredNodes.failureCount === 0,
    discoveredError:
      discoveredNodes.isError || discoveredNodes.failureCount > 0,
  };

  let appsState: AppsQueryState = 'ready';
  if (apps.isPending) {
    appsState = 'loading';
  } else if (apps.isError && !apps.data) {
    appsState = 'error';
  } else if (apps.isError) {
    appsState = 'stale';
  }

  const warningMessage = getDevicesRefreshWarning({
    devicesPending: devices.isPending,
    devicesError: resetVerification.devicesError,
    discoveredError: resetVerification.discoveredError,
    appsError: apps.isError,
    hasNodes: nodes.length > 0,
    hasAppsData: Boolean(apps.data),
  });

  const handleRetry = () => {
    void Promise.all([
      devices.refetch(),
      discoveredNodes.refetch(),
      apps.refetch(),
    ]);
  };

  const handleOpenNodeDetails = (
    node: DeviceWithStatus,
    trigger?: HTMLElement | null,
  ) => {
    lastTriggerRef.current = trigger ?? null;
    activeModalRef.current = 'nodeDetails';
    setSelectedTarget({ name: node.name, ip: node.ip });
    setResetTarget(null);
    setActiveModal('nodeDetails');
  };
  const handleOpenResetNode = (
    node: DeviceWithStatus,
    trigger?: HTMLElement | null,
  ) => {
    if (!getDeviceResetEligibility(node, resetVerification).allowed) {
      return;
    }
    if (trigger !== undefined) {
      lastTriggerRef.current = trigger;
    }
    activeModalRef.current = 'resetNode';
    setSelectedTarget({ name: node.name, ip: node.ip });
    setResetTarget({ name: node.name, ip: node.ip });
    setActiveModal('resetNode');
  };

  const handleCloseModal = () => {
    activeModalRef.current = null;
    setActiveModal(null);
    setSelectedTarget(null);
    setResetTarget(null);
  };

  const restoreTriggerFocus = (event: Event) => {
    if (activeModalRef.current !== null) {
      return;
    }
    const trigger = lastTriggerRef.current;
    if (trigger && trigger.isConnected) {
      event.preventDefault();
      trigger.focus({ preventScroll: true });
    }
  };

  return (
    <>
      <PageContent>
        {isMobile ? (
          <MobileDevicesList
            nodes={nodes}
            adoptedCount={currentDevices.length}
            discoveredCount={newDevices.length}
            apps={apps.data ?? []}
            appsState={appsState}
            isPending={devices.isPending}
            isError={devices.isError}
            warningMessage={warningMessage}
            resetVerification={resetVerification}
            isAdopting={adoptDeviceMutation.isPending}
            onRetry={handleRetry}
            onOpenDetails={handleOpenNodeDetails}
            onOpenReset={handleOpenResetNode}
            onDrain={(name) => drainCurrentNodeAppsMutation.mutate({ name })}
            onAdopt={(device) => {
              void handleAdoptDevice(device);
            }}
          />
        ) : (
          <div className="space-y-4">
            {warningMessage ? (
              <Alert
                variant="destructive"
                className="flex items-center justify-between gap-2 rounded-xl py-2.5"
              >
                <AlertDescription className="text-xs">
                  {warningMessage}
                </AlertDescription>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleRetry}
                >
                  Retry
                </Button>
              </Alert>
            ) : null}
            <DesktopDevicesTable
              nodes={nodes}
              apps={apps.data ?? []}
              resetVerification={resetVerification}
              isAdopting={adoptDeviceMutation.isPending}
              onOpenDetails={handleOpenNodeDetails}
              onOpenReset={handleOpenResetNode}
              onDrain={(name) => drainCurrentNodeAppsMutation.mutate({ name })}
              onAdopt={(device) => {
                void handleAdoptDevice(device);
              }}
            />
          </div>
        )}

        <ResetDeviceDialog
          open={activeModal === 'resetNode'}
          target={resetTarget}
          device={liveResetDevice}
          resetVerification={resetVerification}
          onCloseAutoFocus={restoreTriggerFocus}
          close={handleCloseModal}
        />

        <DeviceDetailsSheet
          open={!!selected && activeModal === 'nodeDetails'}
          device={selected}
          apps={apps.data ?? []}
          appsState={appsState}
          isMobile={isMobile}
          isAdopting={adoptDeviceMutation.isPending}
          isDraining={drainCurrentNodeAppsMutation.isPending}
          resetVerification={resetVerification}
          onClose={handleCloseModal}
          onCloseAutoFocus={restoreTriggerFocus}
          onAdopt={(device) => {
            void handleAdoptDevice(device);
          }}
          onDrain={(name) => drainCurrentNodeAppsMutation.mutate({ name })}
          onOpenReset={handleOpenResetNode}
        />
      </PageContent>
    </>
  );
}

function ResetDeviceDialog({
  target,
  device,
  resetVerification,
  onCloseAutoFocus,
  close,
  open,
}: {
  target: DeviceTarget | null;
  device?: DeviceWithStatus;
  resetVerification: ResetVerificationState;
  onCloseAutoFocus: (event: Event) => void;
  open: boolean;
  close?: () => void;
}) {
  const queryClient = useQueryClient();

  const invalidateQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: controlPlaneOrpc.devices.list.queryKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: controlPlaneOrpc.devices.discoveredNodes.queryKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: appOrpc.apps.list.queryKey(),
      }),
    ]);
  };

  const resetDeviceMutation = useMutation(
    controlPlaneOrpc.devices.reset.mutationOptions(),
  );

  const resetEligibility = getResetConfirmationEligibility(
    target,
    device,
    resetVerification,
  );

  const canConfirmReset =
    resetEligibility.allowed && !resetDeviceMutation.isPending;

  const handleDelete = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (!target || !device) {
      return;
    }
    const currentEligibility = getResetConfirmationEligibility(target, device, {
      ...resetVerification,
      isResetting: resetVerification.isResetting || resetDeviceMutation.isPending,
    });
    if (!currentEligibility.allowed || typeof device.port !== 'number') {
      return;
    }
    await resetDeviceMutation.mutateAsync({
      name: target.name,
      ip: target.ip,
      port: device.port,
    });
    await invalidateQueries();
    close?.();
  };

  const displayName = target?.name ?? device?.name;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          close?.();
        }
      }}
    >
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>Reset {displayName}</AlertDialogTitle>
          <AlertDialogDescription>
            Are you sure you want to reset <strong>{displayName}</strong>? This
            action cannot be undone. All data and configurations will be
            permanently deleted, and the device will be restored to factory
            settings.
          </AlertDialogDescription>
          {!resetEligibility.allowed && !resetDeviceMutation.isPending ? (
            <p role="alert" className="text-sm text-red-600">
              {resetEligibility.reason}
            </p>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={resetDeviceMutation.isPending}>
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            className="bg-red-600 hover:bg-red-700 focus:ring-red-600"
            onClick={handleDelete}
            disabled={!canConfirmReset}
          >
            {resetDeviceMutation.isPending ? 'Resetting...' : 'Reset Device'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function kibiBytesToGigabytes(size: unknown): string {
  if (!size || typeof size !== 'string') return 'Unknown';
  if (!size.includes('Ki')) return 'Unknown';

  const sizeInteger = Number.parseInt(size.replace('Ki', ''));

  const gigabytes = sizeInteger / 976600;

  return `${gigabytes.toFixed(1)} GB`;
}

function NodeDetails({ node }: { node: Device }) {
  const UNKNOWN = 'Unknown';

  const osImage = node.nodeInfo.osImage ? ` (${node.nodeInfo.osImage})` : '';
  const storage = kibiBytesToGigabytes(
    get(node, ['capacity', 'ephemeral-storage']),
  );

  const memory = kibiBytesToGigabytes(node.capacity?.memory);

  const sections = [
    {
      title: 'Info',
      items: [
        {
          label: 'Name',
          value: node.name,
          icon: Tag,
          color: 'group-hover:text-blue-500',
        },
        {
          label: 'Architecture',
          value: node.nodeInfo.architecture || UNKNOWN,
          icon: Cpu,
          color: 'group-hover:text-purple-500',
        },
        {
          label: 'Operating System',
          value:
            `${capitalize(node.nodeInfo.operatingSystem)}${osImage}` || UNKNOWN,
          icon: Monitor,
          color: 'group-hover:text-orange-500',
        },
        {
          label: 'IP Address',
          value: node.ip,
          icon: Network,
          color: 'group-hover:text-indigo-500',
        },
      ],
    },
    {
      title: 'Capacity',
      items: [
        {
          label: 'CPU',
          value: node.capacity?.cpu || UNKNOWN,
          icon: Cpu,
          color: 'group-hover:text-purple-500',
        },
        {
          label: 'Storage',
          value: storage,
          icon: HardDrive,
          color: 'group-hover:text-green-500',
        },
        {
          label: 'Memory',
          value: memory,
          icon: MemoryStick,
          color: 'group-hover:text-red-500',
        },
      ],
    },
  ];

  return (
    <div className="space-y-4">
      {sections.map((section) => (
        <div
          key={section.title}
          className="space-y-1 rounded-xl border border-gray-200/80 bg-white p-4"
        >
          <h4 className="mb-2 text-xs font-medium tracking-wider text-gray-500 uppercase">
            {section.title}
          </h4>
          {section.items.map((item) => (
            <div
              key={item.label}
              className="group flex items-start justify-between gap-3 py-2 text-sm font-medium"
            >
              <div className="flex shrink-0 items-center space-x-2 text-gray-600">
                <item.icon
                  className={cn(
                    `h-4 w-4 shrink-0 transition-colors`,
                    item.color,
                  )}
                />
                <span>{item.label}:</span>
              </div>
              <span className="min-w-0 text-right break-words text-gray-800">
                {item.value}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
useGLTF.preload(MINI_PC_MODEL);
