import { cn } from '@/lib/utils';
import { Status } from '@/components/ui/status';

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

const toneConfig: Record<
  StatusTone,
  {
    pill: string;
    dot: 'green' | 'orange' | 'red' | 'blue' | 'gray';
  }
> = {
  success: {
    pill: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200',
    dot: 'green',
  },
  warning: {
    pill: 'bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200',
    dot: 'orange',
  },
  danger: {
    pill: 'bg-red-50 text-red-700 ring-1 ring-inset ring-red-200',
    dot: 'red',
  },
  info: {
    pill: 'bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-200',
    dot: 'blue',
  },
  neutral: {
    pill: 'bg-gray-100 text-gray-600 ring-1 ring-inset ring-gray-200',
    dot: 'gray',
  },
};

export function StatusBadge({
  tone,
  label,
  animate = false,
  className,
}: {
  tone: StatusTone;
  label: string;
  animate?: boolean;
  className?: string;
}) {
  const { pill, dot } = toneConfig[tone];
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium',
        pill,
        className,
      )}
    >
      <Status color={dot} animate={animate} />
      {label}
    </span>
  );
}
