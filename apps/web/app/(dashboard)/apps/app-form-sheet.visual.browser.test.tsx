import { describe, expect, vi } from 'vitest';
import { http } from 'msw';
import { page } from 'vitest/browser';
import { produce } from 'immer';
import { AppFormSheet } from './app-form-sheet';
import { hideCursor } from './Cursor';
import {
  orpcJsonResponse,
  renderWithProviders,
  test,
  userEvent,
} from '@/test-utils/browser';
import { baseApp, storedVariable } from '@/test-utils/fixtures';

vi.mock('server-only', () => ({}));

function buildSecretEnvApp() {
  return produce(baseApp, (app) => {
    app.app.metadata.name = 'fit';
    app.clusterResourceVersion = '14';
    app.envSecretResourceVersion = '9';
    app.app.spec.image = 'forgejo.home.example.com/mauricio/fit:1582c8a';
    app.app.spec.ports = [{ name: 'http', containerPort: 3000 }];
    app.app.spec.ingress = {
      port: { name: 'http' },
      authentication: {
        enabled: true,
        exceptions: [{ method: 'POST', path: '/api/health-connect/webhook' }],
      },
    };
    app.app.spec.envVariables = [
      {
        name: 'HEALTH_WEBHOOK_TOKEN',
        valueFrom: {
          secretKeyRef: {
            name: 'fit-env',
            key: 'HEALTH_WEBHOOK_TOKEN',
          },
        },
      },
      {
        name: 'TZ',
        valueFrom: {
          secretKeyRef: {
            name: 'fit-env',
            key: 'TZ',
          },
        },
      },
      {
        name: 'OAUTH_CLIENT_SECRET',
        valueFrom: {
          secretKeyRef: {
            name: 'fit-auth',
            key: 'client-secret',
          },
        },
      },
    ];
    app.app.spec.resources.limits = { cpu: '500m', memory: '512Mi' };
    app.app.spec.health = {
      check: {
        type: 'httpGet',
        path: '/api/health',
        port: 'http',
      },
    };
    app.additionalResources = [
      {
        apiVersion: 'tesselar.io/v1',
        kind: 'AuthClient',
        metadata: { name: 'fit-auth' },
        spec: {
          redirectUris: ['https://fit.home.example.com/callback'],
        },
      },
    ];
  });
}

function buildFullFeaturedApp() {
  return produce(baseApp, (app) => {
    app.app.metadata.name = 'openwebui';
    app.app.spec.image = 'ghcr.io/open-webui/open-webui:main';
    app.app.spec.ports = [
      { name: 'web', containerPort: 8080 },
      { name: 'metrics', containerPort: 9090 },
    ];
    app.app.spec.envVariables = [
      {
        name: 'OAUTH_CLIENT_ID',
        valueFrom: {
          secretKeyRef: {
            name: 'openwebui-auth-client',
            key: 'client-id',
          },
        },
      },
      {
        name: 'OAUTH_CLIENT_SECRET',
        valueFrom: {
          secretKeyRef: {
            name: 'openwebui-auth-client',
            key: 'client-secret',
          },
        },
      },
      storedVariable('openwebui', 'WEBUI_URL'),
    ];
    app.app.spec.resources.limits = { cpu: '500m', memory: '512Mi' };
    app.app.spec.ingress = { port: { name: 'web' } };
    app.app.spec.health = {
      check: {
        type: 'httpGet',
        path: '/healthz',
        port: 'web',
      },
    };
    app.additionalResources = [
      {
        apiVersion: 'tesselar.io/v1',
        kind: 'AuthClient',
        metadata: { name: 'openwebui-auth-client' },
        spec: {
          redirectUris: [
            'https://openwebui.home.example.com/oauth/oidc/callback',
          ],
        },
      },
      {
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        metadata: { name: 'openwebui-data' },
        spec: {
          accessModes: ['ReadWriteOnce'],
          storageClassName: 'longhorn',
          resources: {
            requests: {
              storage: '5Gi',
            },
          },
        },
      },
    ];
    app.app.spec.volumeMounts = [
      {
        name: 'openwebui-data',
        mountPath: '/app/backend/data',
      },
    ];
  });
}

describe('app-form-sheet visual', () => {
  test('renders a full-featured app edit sheet', async () => {
    const fullFeaturedApp = buildFullFeaturedApp();

    await page.viewport(800, 2000);
    await renderWithProviders(
      <AppFormSheet
        open
        session={{
          mode: 'edit',
          identifier: { appName: fullFeaturedApp.app.metadata.name },
          initialData: fullFeaturedApp,
        }}
        onSessionChange={() => {}}
        onOpenChange={() => {}}
      />,
    );

    await expect
      .poll(() => page.getByText("Edit the App's configuration."))
      .toBeInTheDocument();
    await expect.poll(() => page.getByText('App Basics')).toBeInTheDocument();
    await expect
      .poll(() => page.getByText('Resource Limits'))
      .toBeInTheDocument();
    await expect
      .poll(() => page.getByText('Environment Variables', { exact: true }))
      .toBeInTheDocument();
    await expect
      .poll(() => page.getByText('Additional Resources', { exact: true }))
      .toBeInTheDocument();

    await expect(page.getByRole('dialog')).toMatchScreenshot();
  });

  test('renders secret-by-default environment variables with auth client link', async () => {
    const secretEnvApp = buildSecretEnvApp();

    await page.viewport(800, 1800);
    await renderWithProviders(
      <AppFormSheet
        open
        session={{
          mode: 'edit',
          identifier: { appName: secretEnvApp.app.metadata.name },
          initialData: secretEnvApp,
        }}
        onSessionChange={() => {}}
        onOpenChange={() => {}}
      />,
    );

    await expect
      .poll(() => page.getByText('Environment Variables', { exact: true }))
      .toBeInTheDocument();
    await expect
      .poll(() => page.getByLabelText('Value for HEALTH_WEBHOOK_TOKEN'))
      .toBeInTheDocument();

    await expect(page.getByRole('dialog')).toMatchScreenshot();
  });

  test('renders revealed environment variable alongside masked secrets', async ({
    worker,
  }) => {
    const user = userEvent.setup();
    const secretEnvApp = buildSecretEnvApp();

    worker.use(
      http.post('*/api/app/rpc/apps/getEnvVariableValue', () =>
        orpcJsonResponse({ value: 'whsec_example_token_9f2a' }),
      ),
    );

    await page.viewport(800, 1800);
    await renderWithProviders(
      <AppFormSheet
        open
        session={{
          mode: 'edit',
          identifier: { appName: secretEnvApp.app.metadata.name },
          initialData: secretEnvApp,
        }}
        onSessionChange={() => {}}
        onOpenChange={() => {}}
      />,
    );

    await expect
      .poll(() =>
        page.getByRole('button', {
          name: 'Reveal value for HEALTH_WEBHOOK_TOKEN',
        }),
      )
      .toBeInTheDocument();

    await user.click(
      page.getByRole('button', {
        name: 'Reveal value for HEALTH_WEBHOOK_TOKEN',
      }),
    );

    await expect
      .element(page.getByLabelText('Value for HEALTH_WEBHOOK_TOKEN'))
      .toHaveValue('whsec_example_token_9f2a');

    await expect(page.getByRole('dialog')).toMatchScreenshot();
  });

  test('renders a full-featured app edit sheet on mobile', async () => {
    const fullFeaturedApp = buildFullFeaturedApp();

    await page.viewport(412, 2650);
    await renderWithProviders(
      <AppFormSheet
        open
        session={{
          mode: 'edit',
          identifier: { appName: fullFeaturedApp.app.metadata.name },
          initialData: fullFeaturedApp,
        }}
        onSessionChange={() => {}}
        onOpenChange={() => {}}
      />,
    );

    await expect
      .poll(() => page.getByText("Edit the App's configuration."))
      .toBeInTheDocument();
    await expect.poll(() => page.getByText('App Basics')).toBeInTheDocument();
    await expect
      .poll(() => page.getByText('Resource Limits'))
      .toBeInTheDocument();
    await expect
      .poll(() => page.getByText('Environment Variables', { exact: true }))
      .toBeInTheDocument();
    await expect
      .poll(() => page.getByText('Additional Resources', { exact: true }))
      .toBeInTheDocument();

    const dialog = page.getByRole('dialog').element();
    const scrollContainer = page
      .getByTestId('app-form-scroll-container')
      .element();
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    expect(scrollContainer.scrollWidth).toBeLessThanOrEqual(
      scrollContainer.clientWidth,
    );
    expect(dialog.contains(document.activeElement)).toBe(true);

    hideCursor();
    await expect(page.getByRole('dialog')).toMatchScreenshot();
  });
});
