import { APP_STATUS, DEVICE_STATUS, type DeviceStatus } from '@/app/constants';
import type { PublishedAppBundle } from '@/app/api/app-workspaces';
import type { StatusTone } from '@/components/status-badge';

export type AppReconcileFailure = {
  failed: true;
  message: string;
};

export type AppDisplayStatus = {
  tone: StatusTone;
  label: string;
  animate: boolean;
  errorMessage?: string;
  priority: number;
};

export function getAppReconcileFailure(
  app: PublishedAppBundle,
): AppReconcileFailure | null {
  const failedCondition = app.status.conditions.find(
    (condition) =>
      condition.type === 'Reconciled' && condition.status === 'False',
  );
  if (!failedCondition) {
    return null;
  }

  return {
    failed: true,
    message: failedCondition.message?.trim() || 'Reconciliation failed',
  };
}

export function getAppDisplayStatus(app: PublishedAppBundle): AppDisplayStatus {
  const failure = getAppReconcileFailure(app);
  if (failure) {
    return {
      tone: 'danger',
      label: 'Error',
      animate: false,
      errorMessage: failure.message,
      priority: 0,
    };
  }

  if (app.status.phase === APP_STATUS.PENDING) {
    return {
      tone: 'warning',
      label: app.status.phase,
      animate: true,
      priority: 1,
    };
  }

  if (app.status.phase === APP_STATUS.RUNNING) {
    return {
      tone: 'success',
      label: app.status.phase,
      animate: false,
      priority: 3,
    };
  }

  return {
    tone: 'neutral',
    label: app.status.phase,
    animate: false,
    priority: 2,
  };
}

export function isAppHealthy(app: PublishedAppBundle): boolean {
  return getAppDisplayStatus(app).tone === 'success';
}

export function sortAppsByAttention(
  apps: PublishedAppBundle[],
): PublishedAppBundle[] {
  return [...apps].sort((a, b) => {
    const priorityDiff =
      getAppDisplayStatus(a).priority - getAppDisplayStatus(b).priority;
    if (priorityDiff !== 0) {
      return priorityDiff;
    }
    return a.app.metadata.name.localeCompare(b.app.metadata.name);
  });
}

export function formatShortImageRef(image: string): string {
  const trimmed = image.trim();
  if (!trimmed) {
    return '';
  }

  const [withoutDigest, digest] = trimmed.split('@');
  const lastSegment = withoutDigest.split('/').pop() ?? withoutDigest;
  if (lastSegment.includes(':')) {
    return lastSegment;
  }

  if (digest) {
    const shortHash = digest.replace(/^sha256:/, '').slice(0, 8);
    return shortHash ? `${lastSegment}@${shortHash}` : lastSegment;
  }

  return lastSegment;
}

export function getDeviceDisplayStatus(status: DeviceStatus): {
  tone: StatusTone;
  label: string;
  animate: boolean;
} {
  if (status === DEVICE_STATUS.HEALTHY) {
    return { tone: 'success', label: status, animate: false };
  }
  if (status === DEVICE_STATUS.UNHEALTHY) {
    return { tone: 'danger', label: status, animate: true };
  }
  if (status === DEVICE_STATUS.NEW) {
    return { tone: 'info', label: status, animate: true };
  }
  return { tone: 'neutral', label: status, animate: false };
}
