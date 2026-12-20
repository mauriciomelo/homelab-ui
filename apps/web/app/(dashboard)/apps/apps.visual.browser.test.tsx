import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { produce } from 'immer';
import { http, HttpResponse } from 'msw';
import { expect, vi } from 'vitest';
import { page } from 'vitest/browser';
import { Route as appsRouteDefinition } from '@/routes/apps';
import { hideCursor } from './Cursor';
import {
  orpcEventStreamResponse,
  renderWithProviders,
  test,
  userEvent,
} from '@/test-utils/browser';
import { baseApp, storedVariable } from '@/test-utils/fixtures';

vi.mock('server-only', () => ({}));

function buildRealisticApps() {
  return [
    'forgejo',
    'frigate',
    'jellyfin',
    'opencode',
    'openwebui',
    'podinfo',
    'syncthing',
  ].map((name) =>
    produce(baseApp, (app) => {
      app.app.metadata.name = name;
      if (name !== 'openwebui') {
        return;
      }

      app.clusterResourceVersion = '14';
      app.envSecretResourceVersion = '9';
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
    }),
  );
}

async function renderAppsRoute() {
  const rootRoute = createRootRoute({ component: Outlet });
  const appsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/apps',
    component: appsRouteDefinition.options.component,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([appsRoute]),
    history: createMemoryHistory({ initialEntries: ['/apps'] }),
  });
  await router.load();
  await renderWithProviders(<RouterProvider router={router} />);
}

test('renders the Apps page at Galaxy S25 Ultra portrait size', async ({
  worker,
}) => {
  await page.viewport(412, 891);
  const apps = [
    'forgejo',
    'frigate',
    'jellyfin',
    'opencode',
    'openwebui',
    'podinfo',
    'syncthing',
  ].map((name) =>
    produce(baseApp, (app) => {
      app.app.metadata.name = name;
    }),
  );
  worker.use(
    http.post('*/api/app/rpc/apps/watchApps', () =>
      orpcEventStreamResponse([apps]),
    ),
    http.get('https://cdn.simpleicons.org/:name', () => HttpResponse.error()),
    http.get('https://github.com/mauriciomelo.png', () => HttpResponse.error()),
  );

  await renderAppsRoute();

  await expect
    .element(page.getByRole('heading', { name: 'Apps', exact: true }))
    .toBeInTheDocument();
  await expect
    .poll(() => page.getByRole('row').elements().length)
    .toBe(apps.length + 1);
  await expect
    .element(page.getByRole('button', { name: 'Create App' }))
    .toBeInTheDocument();
  await expect
    .poll(() => Array.from(document.images).every((image) => image.complete))
    .toBe(true);
  await document.fonts.ready;
  hideCursor();

  const user = userEvent.setup();
  const menuButton = page.getByRole('button', { name: 'Open navigation' });
  await expect.element(menuButton).toBeVisible();
  await expect
    .element(page.getByRole('link', { name: 'Dashboard', exact: true }))
    .not.toBeInTheDocument();
  await expect(page).toMatchScreenshot('apps-galaxy-s25-ultra.png', {
    screenshotOptions: { fullPage: false, scale: 'css' },
  });

  await user.click(menuButton);
  const navigation = page.getByRole('dialog', { name: 'Sidebar', exact: true });
  await expect.element(navigation).toBeVisible();
  for (const name of ['Dashboard', 'Apps', 'Devices', 'Settings']) {
    await expect
      .element(navigation.getByRole('link', { name, exact: true }))
      .toBeVisible();
  }
  hideCursor();
  await expect(page).toMatchScreenshot('apps-galaxy-s25-ultra-menu-open.png', {
    screenshotOptions: { fullPage: false, scale: 'css' },
  });

  await user.click(navigation.getByRole('link', { name: 'Apps', exact: true }));
  await expect.element(navigation).not.toBeInTheDocument();
  await user.click(menuButton);
  await user.click(page.getByRole('button', { name: 'Close navigation' }));
  await expect.element(navigation).not.toBeInTheDocument();
  await user.click(menuButton);
  await user.keyboard('{Escape}');
  await expect.element(navigation).not.toBeInTheDocument();
});

test('opens and scrolls an app edit sheet from the Apps route on mobile', async ({
  worker,
}) => {
  await page.viewport(412, 891);
  const apps = buildRealisticApps();
  worker.use(
    http.post('*/api/app/rpc/apps/watchApps', () =>
      orpcEventStreamResponse([apps]),
    ),
    http.get('https://cdn.simpleicons.org/:name', () => HttpResponse.error()),
    http.get('https://github.com/mauriciomelo.png', () => HttpResponse.error()),
  );

  await renderAppsRoute();

  await expect
    .poll(() => page.getByRole('row').elements().length)
    .toBe(apps.length + 1);
  await expect
    .poll(() => Array.from(document.images).every((image) => image.complete))
    .toBe(true);
  await document.fonts.ready;

  const user = userEvent.setup();
  await user.click(page.getByText('openwebui', { exact: true }));

  const dialog = page.getByRole('dialog');
  await expect.element(dialog).toBeVisible();
  await expect
    .element(page.getByText("Edit the App's configuration."))
    .toBeVisible();

  const dialogEl = dialog.element();
  const scrollContainer = page
    .getByTestId('app-form-scroll-container')
    .element();
  expect(dialogEl.scrollWidth).toBeLessThanOrEqual(dialogEl.clientWidth);
  expect(scrollContainer.scrollWidth).toBeLessThanOrEqual(
    scrollContainer.clientWidth,
  );
  expect(scrollContainer.scrollHeight).toBeGreaterThan(
    scrollContainer.clientHeight,
  );
  expect(dialogEl.contains(document.activeElement)).toBe(true);

  hideCursor();
  await expect(page).toMatchScreenshot('apps-galaxy-s25-ultra-app-form-open.png', {
    screenshotOptions: { fullPage: false, scale: 'css' },
  });

  const envTitle = page
    .getByText('Environment Variables', { exact: true })
    .element();
  envTitle.scrollIntoView({ block: 'start' });
  await expect.poll(() => scrollContainer.scrollTop).toBeGreaterThan(0);

  hideCursor();
  await expect(page).toMatchScreenshot(
    'apps-galaxy-s25-ultra-app-form-scrolled.png',
    {
      screenshotOptions: { fullPage: false, scale: 'css' },
    },
  );

  await user.click(page.getByRole('button', { name: 'Close', exact: true }));
  await expect.element(dialog).not.toBeInTheDocument();
});
