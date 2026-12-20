import { useController, useFieldArray, useFormContext } from 'react-hook-form';
import { Plus, Trash2 } from 'lucide-react';
import type { AppBundleSchema } from '@/app/api/schemas';
import { exceptionMethods } from '@/app/api/schemas/ingress-authentication';
import { Button } from '@/components/ui/button';
import {
  InsetGroup,
  InsetInput,
  InsetRow,
  InsetSectionTitle,
} from '@/components/ui/inset-group';
import { Switch } from '@/components/ui/switch';

export function AuthenticationSection() {
  const { control } = useFormContext<AppBundleSchema>();
  const { field } = useController({
    control,
    name: 'app.spec.ingress.authentication',
  });
  return (
    <section aria-labelledby="auth-title" className="space-y-2">
      <InsetSectionTitle id="auth-title" className="pb-0">
        Authentication
      </InsetSectionTitle>
      <InsetGroup>
        <InsetRow>
          <label
            className="flex-1 cursor-pointer text-sm font-medium"
            htmlFor="shared-login"
          >
            Require authentication
            <span className="text-muted-foreground block text-xs font-normal">
              Visitors must sign in through the cluster’s shared login.
            </span>
          </label>
          <Switch
            id="shared-login"
            aria-label="Require authentication"
            checked={field.value?.enabled ?? false}
            onCheckedChange={(enabled) => field.onChange({ enabled })}
          />
        </InsetRow>
        {field.value?.enabled && <Exceptions />}
      </InsetGroup>
    </section>
  );
}

function Exceptions() {
  const {
    control,
    register,
    formState: { errors },
  } = useFormContext<AppBundleSchema>();
  const { fields, append, remove } = useFieldArray({
    control,
    name: 'app.spec.ingress.authentication.exceptions',
  });
  const issues = errors.app?.spec?.ingress?.authentication?.exceptions;
  return (
    <details className="p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Authentication exceptions ({fields.length})
      </summary>
      <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
        These exact requests skip shared login. The application must protect
        private endpoints.
      </p>
      {fields.map((row, index) => (
        <div key={row.id} className="mt-2">
          <div className="flex items-center gap-2">
            <select
              className="bg-background rounded-md border p-1.5 text-xs"
              aria-label={`Method ${index + 1}`}
              {...register(
                `app.spec.ingress.authentication.exceptions.${index}.method`,
              )}
            >
              {exceptionMethods.map((method) => (
                <option key={method}>{method}</option>
              ))}
            </select>
            <InsetInput
              aria-label={`Exact path ${index + 1}`}
              placeholder="/hooks/events"
              className="min-w-0 flex-1 text-left"
              {...register(
                `app.spec.ingress.authentication.exceptions.${index}.path`,
              )}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove exception ${index + 1}`}
              onClick={() => remove(index)}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
          {issues?.[index]?.path && (
            <p role="alert" className="text-destructive text-xs">
              {issues[index].path.message}
            </p>
          )}
        </div>
      ))}
      <Button
        className="mt-2"
        type="button"
        variant="outline"
        size="sm"
        disabled={fields.length >= 32}
        onClick={() => append({ method: 'POST', path: '' })}
      >
        <Plus className="size-4" /> Add exception
      </Button>
    </details>
  );
}
