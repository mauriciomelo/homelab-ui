'use client';

import { useEffect, useRef, useState } from 'react';
import {
  FormControl,
  FormField,
  FormItem,
  FormMessage,
} from '@/components/ui/form';
import {
  InsetGroup,
  InsetInput,
  InsetRow,
  InsetSectionTitle,
} from '@/components/ui/inset-group';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  Plus,
  Shield,
  Trash2,
  Unlink2,
} from 'lucide-react';
import type { Lens } from '@hookform/lenses';
import { useController, useFormContext, useWatch } from 'react-hook-form';
import type { FieldArrayWithId } from 'react-hook-form';
import { appOrpcClient } from '@/app-orpc/client';
import {
  deriveResourceReferences,
  isAppEnvSecretRef,
  type AppBundleSchema,
} from '@/app/api/schemas';
import { cn } from '@/lib/utils';

type EnvVariable = AppBundleSchema['app']['spec']['envVariables'][number];
const authClientKeys = ['client-id', 'client-secret'] as const;
type AuthClientKey = (typeof authClientKeys)[number];
type AuthClientReference = ReturnType<typeof deriveResourceReferences>[number];
type SecretKeyRef = {
  name: string;
  key: string;
};
type EnvVariableWithSecret = EnvVariable & {
  valueFrom: {
    secretKeyRef: SecretKeyRef;
  };
};

type AuthClientLinkMenuProps = {
  isLinked: boolean;
  index: number;
  authClientReferences: AuthClientReference[];
  onLinkSelect: (index: number, name: string, key: AuthClientKey) => void;
  onLinkClear: (index: number) => void;
};

type UseAuthClientEnvLinksArgs = {
  envVariablesLens: Lens<AppBundleSchema['app']['spec']['envVariables']>;
  additionalResourcesLens: Lens<AppBundleSchema['additionalResources']>;
};

const authClientKeyLabels = {
  'client-id': 'Client ID',
  'client-secret': 'Client Secret',
} satisfies Record<AuthClientKey, string>;

const fieldClassName =
  'h-auto py-1 border-0 bg-transparent px-2 rounded-md transition-colors hover:bg-muted/50 font-mono text-base sm:text-sm shadow-none focus-visible:ring-0';

const hasSecretRef = (
  envVariable: EnvVariable | undefined,
): envVariable is EnvVariableWithSecret => Boolean(envVariable?.valueFrom);

const isAuthClientKey = (value: string): value is AuthClientKey =>
  authClientKeys.some((key) => key === value);

function renderRevealIcon(isLoading: boolean, isVisible: boolean) {
  if (isLoading) {
    return <Loader2 className="h-4 w-4 animate-spin" />;
  }
  if (isVisible) {
    return <EyeOff className="h-4 w-4" />;
  }
  return <Eye className="h-4 w-4" />;
}

function useAuthClientEnvLinks({
  envVariablesLens,
  additionalResourcesLens,
}: UseAuthClientEnvLinksArgs) {
  const { control: resourcesControl, name: resourcesName } =
    additionalResourcesLens.interop();
  const { control: envControl, name: envName } = envVariablesLens.interop();

  const additionalResources = useWatch({
    control: resourcesControl,
    name: resourcesName,
  });
  const envVariables = useWatch({
    control: envControl,
    name: envName,
  });
  const { field: envVariablesField } = useController({
    control: envControl,
    name: envName,
  });
  const authClientReferences = deriveResourceReferences(additionalResources);

  const handleEnvLinkSelect = (
    index: number,
    name: string,
    key: AuthClientKey,
  ) => {
    const currentName = envVariables[index]?.name ?? '';
    const nextVariables = envVariables.map((variable, envIndex) =>
      envIndex === index
        ? {
            name: currentName,
            valueFrom: {
              secretKeyRef: {
                name,
                key,
              },
            },
          }
        : variable,
    );
    envVariablesField.onChange(nextVariables);
  };

  const handleEnvLinkClear = (index: number) => {
    const currentName = envVariables[index]?.name ?? '';
    const currentValue =
      envVariables[index] && 'value' in envVariables[index]
        ? envVariables[index].value
        : '';
    const nextVariables = envVariables.map((variable, envIndex) =>
      envIndex === index
        ? {
            name: currentName,
            value: currentValue ?? '',
          }
        : variable,
    );
    envVariablesField.onChange(nextVariables);
  };

  return {
    envVariables,
    authClientReferences,
    handleEnvLinkSelect,
    handleEnvLinkClear,
  };
}

function AuthClientLinkMenu({
  isLinked,
  index,
  authClientReferences,
  onLinkSelect,
  onLinkClear,
}: AuthClientLinkMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Link secret"
          className={cn(
            'h-9 w-9 shrink-0 transition-colors',
            isLinked
              ? 'bg-blue-50/70 text-blue-700 ring-1 ring-blue-200'
              : 'text-muted-foreground',
          )}
        >
          <Link2
            className={cn(
              'h-4 w-4 transition-colors',
              isLinked ? 'text-blue-700' : 'text-muted-foreground',
            )}
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          disabled={!isLinked}
          onSelect={() => onLinkClear(index)}
        >
          <Unlink2 className="text-muted-foreground h-4 w-4" />
          Unlink
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {authClientReferences.length === 0 ? (
          <DropdownMenuItem disabled>
            No auth clients available
          </DropdownMenuItem>
        ) : (
          authClientReferences.map((reference, authIndex) => (
            <div key={`${reference.name}-${authIndex}`}>
              <DropdownMenuLabel className="text-muted-foreground flex items-center gap-2 text-xs tracking-wide uppercase">
                <Shield className="h-4 w-4" />
                {reference.name}
              </DropdownMenuLabel>
              {reference.keys.map((key) => (
                <DropdownMenuItem
                  key={`${reference.name}-${key}`}
                  onSelect={() => onLinkSelect(index, reference.name, key)}
                >
                  <div className="flex flex-col">
                    <span>{authClientKeyLabels[key]}</span>
                    <span className="text-muted-foreground text-xs">
                      {reference.name}
                    </span>
                  </div>
                </DropdownMenuItem>
              ))}
              {authIndex < authClientReferences.length - 1 ? (
                <DropdownMenuSeparator />
              ) : null}
            </div>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type EnvVariableRowProps = {
  lens: Lens<EnvVariable>;
  index: number;
  appName: string;
  canRevealRemote: boolean;
  allRevealed: boolean;
  revealAllToken: number;
  sharedRevealedValues: Record<string, string>;
  authClientReferences: AuthClientReference[];
  onLinkSelect: (index: number, name: string, key: AuthClientKey) => void;
  onLinkClear: (index: number) => void;
  onRowEdited: () => void;
  onRemove: (index: number) => void;
};

function useEnvSecretRowActions({
  appName,
  storedKey,
  canFetchRemote,
  isStoredAppEnv,
  localValue,
  allRevealed,
  revealAllToken,
  sharedRevealedValues,
  onRowHidden,
}: {
  appName: string;
  storedKey?: string;
  canFetchRemote: boolean;
  isStoredAppEnv: boolean;
  localValue?: string;
  allRevealed: boolean;
  revealAllToken: number;
  sharedRevealedValues: Record<string, string>;
  onRowHidden: () => void;
}) {
  const editVersionRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [isRowRevealed, setIsRowRevealed] = useState(false);
  const [revealedValue, setRevealedValue] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  useEffect(() => {
    if (allRevealed && revealAllToken > 0) {
      setIsRowRevealed(true);
    } else if (!allRevealed) {
      editVersionRef.current += 1;
      setIsRowRevealed(false);
      setRevealedValue(null);
    }
  }, [allRevealed, revealAllToken]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const sharedValue =
    storedKey &&
    Object.prototype.hasOwnProperty.call(sharedRevealedValues, storedKey)
      ? sharedRevealedValues[storedKey]
      : null;
  const effectiveRevealedValue = revealedValue ?? sharedValue;

  const loadRemoteValue = async (): Promise<string | null> => {
    if (effectiveRevealedValue !== null) {
      return effectiveRevealedValue;
    }
    if (!storedKey || !canFetchRemote) {
      return null;
    }

    const requestVersion = editVersionRef.current;
    setIsLoading(true);
    setFetchError(null);
    try {
      const response = await appOrpcClient.apps.getEnvVariableValue({
        appName,
        key: storedKey,
      });
      if (editVersionRef.current !== requestVersion) {
        return null;
      }
      return response.value;
    } catch (error) {
      if (editVersionRef.current === requestVersion) {
        setFetchError(
          error instanceof Error
            ? error.message
            : 'Unable to load environment variable value.',
        );
      }
      return null;
    } finally {
      setIsLoading(false);
    }
  };

  const handleToggleReveal = async () => {
    setFetchError(null);
    if (isRowRevealed) {
      editVersionRef.current += 1;
      onRowHidden();
      setIsRowRevealed(false);
      setRevealedValue(null);
      return;
    }

    if (isStoredAppEnv) {
      const value = await loadRemoteValue();
      if (value !== null) {
        setRevealedValue(value);
        setIsRowRevealed(true);
      }
      return;
    }

    setIsRowRevealed(true);
  };

  const handleCopy = async () => {
    setFetchError(null);
    const valueToCopy = isStoredAppEnv
      ? await loadRemoteValue()
      : (localValue ?? null);

    if (!valueToCopy) {
      return;
    }

    try {
      await navigator.clipboard.writeText(valueToCopy);
      setIsCopied(true);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setIsCopied(false);
      }, 2000);
    } catch {
      setFetchError('Unable to copy value to clipboard.');
    }
  };

  const markEdited = (revertedToStored: boolean) => {
    editVersionRef.current += 1;
    setFetchError(null);
    setRevealedValue(null);
    if (revertedToStored) {
      setIsRowRevealed(false);
    }
  };

  return {
    isVisible: isRowRevealed,
    effectiveRevealedValue,
    isLoading,
    isCopied,
    fetchError,
    handleToggleReveal,
    handleCopy,
    markEdited,
  };
}

function AuthClientLinkedPill({
  storedRef,
  displayValue,
  field,
}: {
  storedRef: SecretKeyRef;
  displayValue: string;
  field: Record<string, unknown>;
}) {
  const linkedKeyLabel = isAuthClientKey(storedRef.key)
    ? authClientKeyLabels[storedRef.key]
    : '';
  return (
    <div className="w-full">
      <input type="hidden" {...field} value={displayValue} />
      <div
        className={cn(
          fieldClassName,
          'flex h-9 w-full items-center gap-2 overflow-hidden rounded-md border border-dashed bg-blue-50/70 px-2.5 text-sm font-medium text-slate-900',
        )}
      >
        <span className="bg-background flex size-6 shrink-0 items-center justify-center rounded-full border text-blue-600">
          <Shield className="h-3.5 w-3.5" />
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="shrink-0">{linkedKeyLabel}</span>
          <span className="text-muted-foreground shrink-0">/</span>
          <span className="text-muted-foreground min-w-0 truncate text-xs">
            {storedRef.name}
          </span>
        </div>
      </div>
    </div>
  );
}

function EnvSecretActionButtons({
  varName,
  isVisible,
  isLoading,
  isCopied,
  canToggleReveal,
  canCopy,
  onToggleReveal,
  onCopy,
}: {
  varName: string;
  isVisible: boolean;
  isLoading: boolean;
  isCopied: boolean;
  canToggleReveal: boolean;
  canCopy: boolean;
  onToggleReveal: () => void;
  onCopy: () => void;
}) {
  const revealVerb = isVisible ? 'Hide' : 'Reveal';
  const copyVerb = isCopied ? 'Copied' : 'Copy';
  const revealLabel = varName
    ? `${revealVerb} value for ${varName}`
    : `${revealVerb} secret value`;
  const copyLabel = varName
    ? `${copyVerb} value for ${varName}`
    : `${copyVerb} secret value`;

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={!canToggleReveal || isLoading}
        onClick={onToggleReveal}
        aria-label={revealLabel}
        className="text-muted-foreground hover:text-foreground h-9 w-9 shrink-0"
      >
        {renderRevealIcon(isLoading, isVisible)}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={!canCopy || isLoading}
        onClick={onCopy}
        aria-label={copyLabel}
        className={cn(
          'h-9 w-9 shrink-0',
          isCopied
            ? 'text-emerald-600'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        {isCopied ? (
          <Check className="h-4 w-4" />
        ) : (
          <Copy className="h-4 w-4" />
        )}
      </Button>
    </>
  );
}

function EnvVariableValueControl({
  valueLens,
  storedRef,
  isAuthClientLinked,
  isStoredAppEnv,
  isVisible,
  effectiveRevealedValue,
  varName,
  fetchError,
  onValueTextChange,
}: {
  valueLens: Lens<EnvVariable['value']>;
  storedRef?: SecretKeyRef;
  isAuthClientLinked: boolean;
  isStoredAppEnv: boolean;
  isVisible: boolean;
  effectiveRevealedValue: string | null;
  varName: string;
  fetchError: string | null;
  onValueTextChange: (
    nextText: string,
    fieldOnChange: (value: string) => void,
  ) => void;
}) {
  const valueInterop = valueLens.interop();
  return (
    <FormField
      control={valueInterop.control}
      name={valueInterop.name}
      render={({ field }) => {
        let displayValue = field.value ?? '';
        if (isStoredAppEnv) {
          displayValue = isVisible ? (effectiveRevealedValue ?? '') : '';
        }

        return (
          <FormItem className="w-0 min-w-0 flex-1 grow space-y-1">
            <FormControl>
              {isAuthClientLinked && storedRef ? (
                <AuthClientLinkedPill
                  storedRef={storedRef}
                  displayValue={displayValue}
                  field={field}
                />
              ) : (
                <Input
                  placeholder={isStoredAppEnv ? '••••••••••••' : 'value'}
                  aria-label={
                    varName
                      ? `Value for ${varName}`
                      : 'Environment variable value'
                  }
                  autoComplete="new-password"
                  spellCheck={false}
                  className={cn(fieldClassName, 'h-9')}
                  type={isVisible ? 'text' : 'password'}
                  {...field}
                  value={displayValue}
                  onChange={(event) =>
                    onValueTextChange(event.target.value, field.onChange)
                  }
                />
              )}
            </FormControl>
            <FormMessage />
            {fetchError ? (
              <p className="text-destructive text-xs" role="alert">
                {fetchError}
              </p>
            ) : null}
          </FormItem>
        );
      }}
    />
  );
}

function asOptionalEnvVariable(
  value: EnvVariable | undefined,
): EnvVariable | undefined {
  return value;
}

function EnvVariableRow({
  lens,
  index,
  appName,
  canRevealRemote,
  allRevealed,
  revealAllToken,
  sharedRevealedValues,
  authClientReferences,
  onLinkSelect,
  onLinkClear,
  onRowEdited,
  onRemove,
}: EnvVariableRowProps) {
  const { setValue } = useFormContext<AppBundleSchema>();
  const { control, name } = lens.interop();
  const envVariable = asOptionalEnvVariable(useWatch({ control, name }));
  const nameInterop = lens.focus('name').interop();
  const valueLens = lens.focus('value');

  const storedRef = hasSecretRef(envVariable)
    ? envVariable.valueFrom.secretKeyRef
    : undefined;
  const isStoredAppEnv = isAppEnvSecretRef(appName, storedRef);
  const isAuthClientLinked = Boolean(storedRef) && !isStoredAppEnv;

  const originalStoredRef = useRef<SecretKeyRef | undefined>(
    isStoredAppEnv ? storedRef : undefined,
  );

  useEffect(() => {
    if (isStoredAppEnv && storedRef) {
      originalStoredRef.current = storedRef;
    } else if (isAuthClientLinked) {
      originalStoredRef.current = undefined;
    }
  }, [isAuthClientLinked, isStoredAppEnv, storedRef]);

  const varName = envVariable?.name ?? '';
  const storedKey = isStoredAppEnv ? storedRef?.key : undefined;
  const canFetchRemote =
    isStoredAppEnv &&
    canRevealRemote &&
    Boolean(appName) &&
    Boolean(storedKey);

  const actions = useEnvSecretRowActions({
    appName,
    storedKey,
    canFetchRemote,
    isStoredAppEnv,
    localValue: envVariable?.value,
    allRevealed,
    revealAllToken,
    sharedRevealedValues,
    onRowHidden: onRowEdited,
  });

  const handleValueTextChange = (
    nextText: string,
    fieldOnChange: (value: string) => void,
  ) => {
    onRowEdited();
    if (nextText === '' && originalStoredRef.current) {
      actions.markEdited(true);
      setValue(
        `app.spec.envVariables.${index}`,
        {
          name: varName,
          valueFrom: {
            secretKeyRef: originalStoredRef.current,
          },
        },
        { shouldDirty: true },
      );
      return;
    }

    actions.markEdited(false);
    if (isStoredAppEnv) {
      setValue(
        `app.spec.envVariables.${index}`,
        { name: varName, value: nextText },
        { shouldDirty: true },
      );
      fieldOnChange(nextText);
      return;
    }

    fieldOnChange(nextText);
  };

  return (
    <InsetRow className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 sm:flex sm:items-start sm:gap-4">
      <FormField
        control={nameInterop.control}
        name={nameInterop.name}
        render={({ field }) => (
          <FormItem className="col-start-1 row-start-1 min-w-0 space-y-0 sm:w-[180px] sm:shrink-0">
            <FormControl>
              <InsetInput
                placeholder="VARIABLE_NAME"
                aria-label="Environment variable name"
                autoComplete="off"
                spellCheck={false}
                className={cn(
                  fieldClassName,
                  'w-full text-left font-semibold text-blue-700 sm:w-[180px]',
                )}
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <div className="col-span-2 row-start-2 flex min-w-0 flex-1 items-start gap-1 sm:col-span-1">
        <EnvVariableValueControl
          valueLens={valueLens}
          storedRef={storedRef}
          isAuthClientLinked={isAuthClientLinked}
          isStoredAppEnv={isStoredAppEnv}
          isVisible={actions.isVisible}
          effectiveRevealedValue={actions.effectiveRevealedValue}
          varName={varName}
          fetchError={actions.fetchError}
          onValueTextChange={handleValueTextChange}
        />
        {!isAuthClientLinked ? (
          <EnvSecretActionButtons
            varName={varName}
            isVisible={actions.isVisible}
            isLoading={actions.isLoading}
            isCopied={actions.isCopied}
            canToggleReveal={isStoredAppEnv ? canFetchRemote : true}
            canCopy={
              isStoredAppEnv ? canFetchRemote : Boolean(envVariable?.value)
            }
            onToggleReveal={() => void actions.handleToggleReveal()}
            onCopy={() => void actions.handleCopy()}
          />
        ) : null}
        <AuthClientLinkMenu
          index={index}
          isLinked={isAuthClientLinked}
          authClientReferences={authClientReferences}
          onLinkSelect={(rowIndex, secretName, key) => {
            originalStoredRef.current = undefined;
            actions.markEdited(true);
            onRowEdited();
            onLinkSelect(rowIndex, secretName, key);
          }}
          onLinkClear={(rowIndex) => {
            originalStoredRef.current = undefined;
            actions.markEdited(true);
            onRowEdited();
            onLinkClear(rowIndex);
          }}
        />
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={() => onRemove(index)}
        aria-label={varName ? `Remove variable ${varName}` : 'Remove variable'}
        className="text-muted-foreground col-start-2 row-start-1 h-8 w-8 shrink-0 sm:order-last"
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </InsetRow>
  );
}

type EnvironmentVariablesSectionProps = {
  envVariablesLens: Lens<AppBundleSchema['app']['spec']['envVariables']>;
  additionalResourcesLens: Lens<AppBundleSchema['additionalResources']>;
  appName: string;
  canRevealRemote: boolean;
  fields: FieldArrayWithId<AppBundleSchema, 'app.spec.envVariables', 'id'>[];
  onAdd: () => void;
  onRemove: (index: number) => void;
};

export function EnvironmentVariablesSection({
  envVariablesLens,
  additionalResourcesLens,
  appName,
  canRevealRemote,
  fields,
  onAdd,
  onRemove,
}: EnvironmentVariablesSectionProps) {
  const {
    envVariables,
    authClientReferences,
    handleEnvLinkSelect,
    handleEnvLinkClear,
  } = useAuthClientEnvLinks({ envVariablesLens, additionalResourcesLens });
  const { control, name } = envVariablesLens.interop();

  const [allRevealed, setAllRevealed] = useState(false);
  const [revealAllToken, setRevealAllToken] = useState(0);
  const [isRevealingAll, setIsRevealingAll] = useState(false);
  const [revealAllError, setRevealAllError] = useState<string | null>(null);
  const [sharedRevealedValues, setSharedRevealedValues] = useState<
    Record<string, string>
  >({});
  const revealAllVersionRef = useRef(0);

  const cancelPendingRevealAll = () => {
    revealAllVersionRef.current += 1;
  };

  const hasAppEnvVariables = envVariables.some(
    (variable) =>
      !variable.valueFrom ||
      isAppEnvSecretRef(appName, variable.valueFrom.secretKeyRef),
  );
  const hasStoredAppEnvVariables = envVariables.some((variable) =>
    isAppEnvSecretRef(appName, variable.valueFrom?.secretKeyRef),
  );

  const handleToggleRevealAll = async () => {
    setRevealAllError(null);
    if (allRevealed) {
      cancelPendingRevealAll();
      setAllRevealed(false);
      setSharedRevealedValues({});
      return;
    }

    const requestVersion = revealAllVersionRef.current + 1;
    revealAllVersionRef.current = requestVersion;

    if (hasStoredAppEnvVariables && canRevealRemote && appName) {
      setIsRevealingAll(true);
      try {
        const response = await appOrpcClient.apps.getEnvVariableValues({
          appName,
        });
        if (revealAllVersionRef.current !== requestVersion) {
          return;
        }
        setSharedRevealedValues(response.values);
        setAllRevealed(true);
        setRevealAllToken((token) => token + 1);
      } catch (error) {
        if (revealAllVersionRef.current === requestVersion) {
          setRevealAllError(
            error instanceof Error
              ? error.message
              : 'Unable to reveal environment variables.',
          );
        }
      } finally {
        setIsRevealingAll(false);
      }
      return;
    }

    setAllRevealed(true);
    setRevealAllToken((token) => token + 1);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-y-1 px-1">
        <InsetSectionTitle id="env-vars-title" className="pb-0">
          Environment Variables
        </InsetSectionTitle>
        <div className="flex items-center gap-1">
          {hasAppEnvVariables ? (
            <Button
              type="button"
              variant="ghost"
              disabled={isRevealingAll}
              onClick={() => void handleToggleRevealAll()}
              className="text-muted-foreground hover:text-foreground h-6 px-2 text-xs font-medium"
            >
              {renderRevealIcon(isRevealingAll, allRevealed)}
              <span className="ml-1">
                {allRevealed ? 'Hide all' : 'Reveal all'}
              </span>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            onClick={onAdd}
            className="h-6 px-2 text-xs font-medium text-blue-600 hover:bg-blue-50 hover:text-blue-700"
          >
            <Plus className="mr-1 h-3 w-3" />
            Add Variable
          </Button>
        </div>
      </div>
      {revealAllError ? (
        <p className="text-destructive px-1 text-xs" role="alert">
          {revealAllError}
        </p>
      ) : null}
      <FormField
        control={control}
        name={name}
        render={() => (
          <InsetGroup role="group" aria-labelledby="env-vars-title">
            {fields.length > 0 && (
              <div className="bg-muted/50 text-muted-foreground hidden items-center gap-4 px-4 py-2 text-xs font-medium sm:flex">
                <span className="w-[180px]">Name</span>
                <span className="flex-1">Value</span>
                <div className="w-28" />
              </div>
            )}
            {fields.map((item, index) => (
              <EnvVariableRow
                key={item.id}
                lens={envVariablesLens.focus(index).defined()}
                index={index}
                appName={appName}
                canRevealRemote={canRevealRemote}
                allRevealed={allRevealed}
                revealAllToken={revealAllToken}
                sharedRevealedValues={sharedRevealedValues}
                authClientReferences={authClientReferences}
                onLinkSelect={handleEnvLinkSelect}
                onLinkClear={handleEnvLinkClear}
                onRowEdited={cancelPendingRevealAll}
                onRemove={onRemove}
              />
            ))}
            {fields.length === 0 && (
              <div className="text-muted-foreground p-8 text-center text-sm">
                No environment variables defined.
              </div>
            )}
          </InsetGroup>
        )}
      />
    </div>
  );
}
