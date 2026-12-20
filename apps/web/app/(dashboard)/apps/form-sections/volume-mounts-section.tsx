'use client';

import type { FieldArrayWithId } from 'react-hook-form';
import type { Lens } from '@hookform/lenses';
import { Button } from '@/components/ui/button';
import {
  FormControl,
  FormField,
  FormItem,
  FormMessage,
} from '@/components/ui/form';
import { Plus, Trash2 } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { AppBundleSchema, PersistentVolumeClaimSchema } from '@/app/api/schemas';

type VolumeMountsSectionProps = {
  volumeMountsLens: Lens<AppBundleSchema['app']['spec']['volumeMounts']>;
  volumeMountFields: FieldArrayWithId<AppBundleSchema, 'app.spec.volumeMounts', 'id'>[];
  persistentVolumeClaims: PersistentVolumeClaimSchema[];
  onAdd: () => void;
  onRemove: (index: number) => void;
};

import {
  InsetGroup,
  InsetSectionTitle,
  InsetRow,
  InsetInput,
} from '@/components/ui/inset-group';

export function VolumeMountsSection({
  volumeMountsLens,
  volumeMountFields,
  persistentVolumeClaims,
  onAdd,
  onRemove,
}: VolumeMountsSectionProps) {
  const fieldClassName = 'font-mono text-base sm:text-sm m-0';
  const hasPersistentVolumeClaims = persistentVolumeClaims.length > 0;
  const { control, name } = volumeMountsLens.defined().interop();

  return (
    <FormField
      control={control}
      name={name}
      render={() => (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <InsetSectionTitle id="volume-mounts-title" className="pb-0">
              Volume Mounts
            </InsetSectionTitle>
            <Button
              type="button"
              variant="ghost"
              onClick={onAdd}
              className="h-6 px-2 text-xs font-medium text-blue-600 hover:text-blue-700 hover:bg-blue-50"
            >
              <Plus className="mr-1 h-3 w-3" />
              Add Volume Mount
            </Button>
          </div>
          <InsetGroup role="group" aria-labelledby="volume-mounts-title">
            {volumeMountFields.length > 0 && (
              <div className="hidden items-center gap-4 bg-muted/50 px-4 py-2 text-xs font-medium text-muted-foreground sm:flex">
                <span className="w-1/3">Mount Path</span>
                <span className="flex-1">Persistent Volume</span>
                <div className="w-8" />
              </div>
            )}
            {volumeMountFields.length > 0 ? (
              volumeMountFields.map((item, index) => {
                const mountLens = volumeMountsLens.defined().focus(index).defined();
                const mountPathInterop = mountLens
                  .focus('mountPath')
                  .interop();
                const volumeNameInterop = mountLens
                  .focus('name')
                  .interop();

                return (
                  <InsetRow
                    key={item.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:flex sm:items-center sm:gap-4"
                  >
                    <FormField
                      control={mountPathInterop.control}
                      name={mountPathInterop.name}
                      render={({ field }) => (
                        <FormItem className="col-start-1 row-start-1 min-w-0 space-y-0 sm:w-1/3">
                          <FormControl>
                            <InsetInput
                              placeholder="/data"
                              aria-label="Mount Path"
                              className={cn(fieldClassName, 'text-left')}
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={volumeNameInterop.control}
                      name={volumeNameInterop.name}
                      render={({ field }) => (
                        <FormItem className="col-span-2 row-start-2 min-w-0 space-y-0 sm:col-span-1 sm:flex-1">
                          <Select
                            onValueChange={field.onChange}
                            value={field.value}
                          >
                            <FormControl>
                              <SelectTrigger
                                aria-label="Persistent Volume"
                                className="h-auto py-1 w-full border-0 bg-transparent px-2 rounded-md transition-colors hover:bg-muted/50 shadow-none focus:ring-0 text-left"
                              >
                                <SelectValue placeholder="Select a persistent volume">
                                  {field.value ? (
                                    <span className="font-mono">
                                      {field.value}
                                    </span>
                                  ) : null}
                                </SelectValue>
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {hasPersistentVolumeClaims ? (
                                persistentVolumeClaims.map((resource) => (
                                  <SelectItem
                                    key={resource.metadata.name}
                                    value={resource.metadata.name}
                                  >
                                    <span className="font-mono">
                                      {resource.metadata.name}
                                    </span>
                                  </SelectItem>
                                ))
                              ) : (
                                <SelectItem value="no-pv" disabled>
                                  Add a persistent volume in Additional
                                  Resources
                                </SelectItem>
                              )}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => onRemove(index)}
                      aria-label="Remove Volume Mount"
                      className="col-start-2 row-start-1 h-8 w-8 shrink-0 text-muted-foreground opacity-100 transition-opacity focus-visible:opacity-100 [@media(hover:hover)]:sm:opacity-0 [@media(hover:hover)]:sm:group-hover:opacity-100"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </InsetRow>
                );
              })
            ) : (
              <div className="p-8 text-center text-sm text-muted-foreground">
                No volume mounts configured.
              </div>
            )}
          </InsetGroup>
        </div>
      )}
    />
  );
}
