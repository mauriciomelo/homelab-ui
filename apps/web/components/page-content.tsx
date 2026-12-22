import { cn } from '@/lib/utils';

export function PageContent({
  children,
  className,
}: React.HTMLProps<HTMLDivElement> & { children: React.ReactNode }) {
  return (
    <div
      className={cn(
        'mx-0 my-0 flex w-full min-w-0 flex-1 flex-col gap-4 rounded-none px-4 py-4 md:mx-2 md:my-8 md:w-fit md:rounded-lg md:p-6',
        className,
      )}
    >
      {children}
    </div>
  );
}
