import {
  createApp,
  getApp,
  getEnvVariableValue,
  getEnvVariableValues,
  listApps,
  updateApp,
  watchApps,
  publishedAppBundleSchema,
} from '@/app/api/app-workspaces';
import {
  appBundleSchema,
  appNamePattern,
  envSecretKeyPattern,
} from '@/app/api/schemas';
import { eventIterator, os } from '@orpc/server';
import z from 'zod/v4';

export const appRouter = {
  apps: {
    list: os.handler(() => listApps()),
    getApp: os
      .input(z.object({ appName: z.string().min(1) }))
      .handler(({ input }) => getApp(input)),
    getEnvVariableValue: os
      .input(
        z.object({
          appName: z.string().min(1).max(253).regex(appNamePattern),
          key: z.string().min(1).max(253).regex(envSecretKeyPattern),
        }),
      )
      .handler(({ input }) => getEnvVariableValue(input)),
    getEnvVariableValues: os
      .input(
        z.object({
          appName: z.string().min(1).max(253).regex(appNamePattern),
        }),
      )
      .handler(({ input }) => getEnvVariableValues(input)),
    create: os.input(appBundleSchema).handler(({ input }) => createApp(input)),
    update: os.input(appBundleSchema).handler(({ input }) => updateApp(input)),
    watchApps: os
      .output(eventIterator(z.array(publishedAppBundleSchema)))
      .handler(async function* () {
        yield* watchApps();
      }),
  },
};
