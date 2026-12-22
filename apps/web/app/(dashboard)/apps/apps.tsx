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
import { cn } from '@/lib/utils';
import { appOrpcClient } from '@/app-orpc/client';
import { APP_STATUS } from '@/app/constants';
import {
  experimental_streamedQuery as streamedQuery,
  useQuery,
} from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { PublishedAppBundle } from '@/app/api/app-workspaces';
import { Status } from '@/components/ui/status';
import { StatusBadge } from '@/components/status-badge';
import { PageContent } from '@/components/page-content';
import { AppIcon, appStatusProps } from '@/components/app-icon';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useIsMobile } from '@/hooks/use-mobile';
import {
  formatShortImageRef,
  getAppDisplayStatus,
  getAppReconcileFailure,
  isAppHealthy,
} from '@/lib/app-status';
import { ChevronRight, LockKeyhole, Plus, RotateCcw } from 'lucide-react';
import { AppFormSheet, type AppFormSheetSession } from './app-form-sheet';

const initialAppItems: PublishedAppBundle[] = [];

function MobileAppsListBody({
  apps,
  hasData,
  isPending,
  isError,
  onRetry,
  onEdit,
}: {
  apps: PublishedAppBundle[];
  hasData: boolean;
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
  onEdit: (app: PublishedAppBundle, trigger: HTMLElement | null) => void;
}) {
  if (isPending && !hasData) {
    return (
      <div
        aria-label="Loading apps"
        className="divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-200/90 bg-white shadow-2xs"
      >
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex items-center gap-3 px-3.5 py-3">
            <Skeleton className="size-10 shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-3 w-40" />
            </div>
            <Skeleton className="h-6 w-16 rounded-full" />
          </div>
        ))}
      </div>
    );
  }

  if (isError && !hasData) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-red-200 bg-white px-6 py-8 text-center">
        <div className="space-y-1">
          <p className="text-sm font-medium text-gray-900">
            Couldn&apos;t load apps
          </p>
          <p className="text-xs text-gray-500">
            Check your connection to the cluster and try again.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RotateCcw className="mr-1.5 size-3.5" />
          Retry
        </Button>
      </div>
    );
  }

  if (apps.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-gray-300 bg-white px-6 py-10 text-center">
        <p className="text-sm font-medium text-gray-900">
          No apps installed yet
        </p>
        <p className="text-xs text-gray-500">
          Create your first application to deploy it on your cluster.
        </p>
      </div>
    );
  }

  return (
    <ul
      aria-label="Installed apps"
      className="divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-200/90 bg-white shadow-2xs"
    >
      {apps.map((app) => {
        const displayStatus = getAppDisplayStatus(app);
        const shortImage = formatShortImageRef(app.app.spec.image);

        return (
          <li key={app.app.metadata.name}>
            <button
              type="button"
              onClick={(event) => onEdit(app, event.currentTarget)}
              className="focus-visible:ring-ring flex min-h-[64px] w-full items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-gray-50 active:bg-gray-100 focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
            >
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-gray-200/80 bg-gray-50 p-2">
                <div className="size-5">
                  <AppIcon app={app} showStatus={false} showTooltip={false} />
                </div>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[15px] font-medium text-gray-900">
                    {app.app.metadata.name}
                  </span>
                  {app.app.spec.ingress.authentication?.enabled && (
                    <LockKeyhole
                      className="text-muted-foreground size-3.5 shrink-0"
                      aria-label="Shared login requested"
                      role="img"
                    />
                  )}
                </div>
                {displayStatus.errorMessage ? (
                  <p className="mt-0.5 line-clamp-2 text-xs text-red-600">
                    {displayStatus.errorMessage}
                  </p>
                ) : (
                  <p className="mt-0.5 truncate font-mono text-xs text-gray-500">
                    {shortImage}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <StatusBadge
                  tone={displayStatus.tone}
                  label={displayStatus.label}
                  animate={displayStatus.animate}
                />
                <ChevronRight
                  className="size-4 text-gray-400"
                  aria-hidden="true"
                />
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function DesktopAppsTable({
  apps,
  onCreate,
  onEdit,
}: {
  apps: PublishedAppBundle[];
  onCreate: (trigger: HTMLElement | null) => void;
  onEdit: (app: PublishedAppBundle, trigger: HTMLElement | null) => void;
}) {
  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button onClick={(event) => onCreate(event.currentTarget)}>
          <Plus className="mr-2 h-4 w-4" />
          Create App
        </Button>
      </div>
      <Table className="max-w-7xl table-fixed">
        <TableCaption>A list of your installed Apps.</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead className="w-2">
              <span className="sr-only">Status</span>
            </TableHead>
            <TableHead className="w-8"></TableHead>
            <TableHead className="w-[200px] font-medium text-gray-600">
              App
            </TableHead>
            <TableHead className="font-medium text-gray-600">Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {apps.map((app) => (
            <TableRow
              key={app.app.metadata.name}
              className={cn({
                'animate-pulse': app.status.phase === APP_STATUS.PENDING,
              })}
            >
              <TableCell className="w-2">
                <Status {...appStatusProps(app.status.phase)} />
              </TableCell>
              <TableCell>
                <div className="size-4">
                  <AppIcon app={app} showStatus={false} />
                </div>
              </TableCell>
              <TableCell
                className="cursor-pointer font-medium"
                onClick={(event) => {
                  onEdit(app, event.currentTarget);
                }}
              >
                <div className="flex min-h-9 items-center">
                  {app.app.metadata.name}
                  {app.app.spec.ingress.authentication?.enabled && (
                    <LockKeyhole
                      className="text-muted-foreground ml-2 size-3.5"
                      aria-label="Shared login requested"
                      role="img"
                    />
                  )}
                </div>
              </TableCell>

              <TableCell className="font-medium">
                {getAppReconcileFailure(app)?.message ?? app.status.phase}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

function MobileAppsSummary({
  apps,
  isPending,
  hasLoaded,
}: {
  apps: PublishedAppBundle[];
  isPending: boolean;
  hasLoaded: boolean;
}) {
  if (isPending && !hasLoaded) {
    return <Skeleton className="h-4 w-24" />;
  }

  const healthyCount = apps.filter((app) => isAppHealthy(app)).length;
  const issueCount = apps.filter((app) =>
    Boolean(getAppReconcileFailure(app)),
  ).length;

  let summaryNote: React.ReactNode = null;
  if (apps.length > 0 && issueCount > 0) {
    summaryNote = (
      <span className="text-red-600">
        {' '}
        · {issueCount} {issueCount === 1 ? 'issue' : 'issues'}
      </span>
    );
  } else if (apps.length > 0 && healthyCount < apps.length) {
    summaryNote = <span> · {healthyCount} running</span>;
  }

  return (
    <>
      <span className="font-medium text-gray-700">
        {apps.length} {apps.length === 1 ? 'app' : 'apps'}
      </span>
      {summaryNote}
    </>
  );
}

export function Apps() {
  const isMobile = useIsMobile();
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const watchedApps = useQuery({
    queryKey: ['watch-apps'],
    queryFn: streamedQuery({
      streamFn: async () => appOrpcClient.apps.watchApps(),
      initialValue: initialAppItems,
      reducer: (_previous, nextItems) => nextItems,
      refetchMode: 'append',
    }),
  });

  const [sheetSession, setSheetSession] = useState<AppFormSheetSession | null>(
    null,
  );
  const appItems = watchedApps.data ?? [];
  const hasData = watchedApps.data !== undefined;

  const handleCreateApp = (trigger?: HTMLElement | null) => {
    lastTriggerRef.current = trigger ?? null;
    setSheetSession({ mode: 'create' });
  };

  const handleEditApp = (
    app: PublishedAppBundle,
    trigger?: HTMLElement | null,
  ) => {
    lastTriggerRef.current = trigger ?? null;
    const identifier = { appName: app.app.metadata.name };

    setSheetSession({ mode: 'edit', identifier, initialData: app });
  };

  const handleCloseForm = () => {
    setSheetSession(null);
  };

  return (
    <>
      <PageContent>
        {isMobile ? (
          <div className="flex min-w-0 flex-1 flex-col gap-3.5 pb-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 text-sm text-gray-500">
                <MobileAppsSummary
                  apps={appItems}
                  isPending={watchedApps.isPending}
                  hasLoaded={hasData}
                />
              </div>
              <Button
                size="sm"
                onClick={(event) => handleCreateApp(event.currentTarget)}
                className="shrink-0"
              >
                <Plus className="mr-1.5 h-4 w-4" />
                Create App
              </Button>
            </div>

            {watchedApps.isError && hasData ? (
              <Alert
                variant="destructive"
                className="flex items-center justify-between gap-2 rounded-xl py-2.5"
              >
                <AlertDescription className="text-xs">
                  Live updates interrupted. Showing last known apps.
                </AlertDescription>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void watchedApps.refetch()}
                >
                  Retry
                </Button>
              </Alert>
            ) : null}

            <MobileAppsListBody
              apps={appItems}
              hasData={hasData}
              isPending={watchedApps.isPending}
              isError={watchedApps.isError}
              onRetry={() => void watchedApps.refetch()}
              onEdit={handleEditApp}
            />
          </div>
        ) : (
          <DesktopAppsTable
            apps={appItems}
            onCreate={handleCreateApp}
            onEdit={handleEditApp}
          />
        )}
        <AppFormSheet
          open={sheetSession !== null}
          session={sheetSession}
          onSessionChange={setSheetSession}
          onCloseAutoFocus={(event) => {
            const trigger = lastTriggerRef.current;
            if (trigger && trigger.isConnected) {
              event.preventDefault();
              trigger.focus({ preventScroll: true });
            }
          }}
          onOpenChange={(open) => {
            if (!open) {
              handleCloseForm();
            }
          }}
        />
      </PageContent>
    </>
  );
}
