'use client';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Form } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { X } from 'lucide-react';
import { defaultAppBundleData, type AppBundleSchema } from '@/app/api/schemas';
import { ApplicationForm, useApplicationForm } from './application-form';
import { AppDropArea, useAppDropArea } from './app-drop-area';

export type AppFormMode = 'edit' | 'create';
export type AppFormSheetSession =
  | { mode: 'create'; initialData?: AppBundleSchema }
  | {
      mode: 'edit';
      identifier: { appName: string };
      initialData: AppBundleSchema;
    };
type AppFormSheetProps = {
  open: boolean;
  session: AppFormSheetSession | null;
  onSessionChange: (session: AppFormSheetSession | null) => void;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
};

export function AppFormSheet(props: AppFormSheetProps) {
  const { session, onCloseAutoFocus } = props;
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          if (
            session?.mode === 'edit' &&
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
        className="bg-muted w-full max-w-full gap-0 focus:outline-none sm:max-w-[680px] sm:gap-4"
      >
        {props.open && session ? (
          <AppFormSheetBody
            key={
              session.mode === 'edit' ? session.identifier.appName : 'create'
            }
            {...props}
            session={session}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function AppFormSheetBody({
  session,
  onSessionChange,
  onOpenChange,
}: AppFormSheetProps & { session: AppFormSheetSession }) {
  const { mode } = session;
  const form = useApplicationForm({
    mode,
    defaultValues: session.initialData ?? defaultAppBundleData,
    onSaveSuccess: () => {
      onSessionChange(null);
      onOpenChange(false);
    },
  });
  const dropArea = useAppDropArea({ form: form.form });
  const pending = form.form.formState.isSubmitting;
  const idleLabel = mode === 'create' ? 'Create' : 'Update';
  const pendingLabel = mode === 'create' ? 'Creating...' : 'Updating...';
  return (
    <Form {...form.form}>
      <form
        onSubmit={form.onSubmit}
        autoComplete="off"
        className="flex min-h-0 flex-1 flex-col"
      >
        <SheetHeader className="border-b sm:border-b-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1.5">
              <SheetTitle className="truncate">
                {mode === 'create'
                  ? 'Create New App'
                  : session.identifier.appName}
              </SheetTitle>
              <SheetDescription>
                {mode === 'create'
                  ? 'Configure your new application.'
                  : "Edit the App's configuration."}
              </SheetDescription>
            </div>
            <SheetClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Close"
                className="text-muted-foreground -mt-1 -mr-2 shrink-0 sm:hidden"
              >
                <X className="h-4 w-4" />
              </Button>
            </SheetClose>
          </div>
        </SheetHeader>
        <AppDropArea className="min-h-0 flex-1" {...dropArea.dropAreaProps}>
          <div
            data-testid="app-form-scroll-container"
            className="min-h-0 flex-1 overflow-y-auto"
          >
            <ApplicationForm className="p-4" {...form} />
          </div>
        </AppDropArea>
        {form.form.formState.errors.root?.message ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>
              {form.form.formState.errors.root.message}
            </AlertDescription>
          </Alert>
        ) : null}
        <SheetFooter className="flex-row justify-end border-t sm:border-t-0">
          <SheetClose asChild>
            <Button
              type="button"
              variant="outline"
              className="flex-1 sm:flex-initial"
            >
              Cancel
            </Button>
          </SheetClose>
          <Button
            type="submit"
            disabled={pending}
            className="flex-1 sm:flex-initial"
          >
            {pending ? pendingLabel : idleLabel}
          </Button>
        </SheetFooter>
      </form>
    </Form>
  );
}
