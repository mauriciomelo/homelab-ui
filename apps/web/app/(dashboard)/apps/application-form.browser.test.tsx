import { describe, expect, vi } from 'vitest';
import { http } from 'msw';
import {
  userEvent,
  renderWithProviders,
  test,
  orpcEventStreamResponse,
  orpcJsonResponse,
} from '@/test-utils/browser';
import {
  baseApp,
  baseAppBundle,
  baseAppManifest,
  basePersistentVolumeClaim,
} from '@/test-utils/fixtures';
import { produce } from 'immer';
import { Apps } from './apps';
import { page } from 'vitest/browser';
import YAML from 'yaml';
import {
  defaultResourceRequests,
  resourceLimitPreset,
} from '@/lib/resource-utils';
import { appBundleSchema, type AppBundleSchema } from '@/app/api/schemas';

vi.mock('server-only', () => ({}));

test.beforeEach(async ({ worker }) => {
  worker.use(
    http.post('*/api/app/rpc/apps/watchApps', () => {
      return orpcEventStreamResponse([{ data: [] }]);
    }),
  );
});

async function readOrpcInput(request: Request): Promise<unknown> {
  const body = await request.json();
  if (typeof body !== 'object' || body === null || !('json' in body)) {
    throw new Error('Expected oRPC payload with json field');
  }

  return body.json;
}
function readInputValue(locator: ReturnType<typeof page.getByPlaceholder>) {
  const element = locator.element();

  if (!(element instanceof HTMLInputElement)) {
    throw new Error('Expected an input element');
  }

  return element.value;
}

describe('Apps Page', () => {
  test('renders the Apps component with table', async ({ worker }) => {
    // macbook  resolution
    const scale = 1;
    await page.viewport(1440 * scale, 920 * scale);
    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () => {
        return orpcEventStreamResponse([[
          produce(baseApp, (app) => {
            app.app.metadata.name = 'myapp';
          }),
          produce(baseApp, (app) => {
            app.app.metadata.name = 'homeassistant';
          }),
        ]]);
      }),
    );
    await renderWithProviders(<Apps />);

    // Check if table is rendered
    const table = page.getByRole('table');
    expect(table).toBeInTheDocument();

    // Check table caption
    const caption = page.getByText('A list of your installed Apps.');
    expect(caption).toBeInTheDocument();

    await expect.poll(() => page.getByText('myapp')).toBeInTheDocument();
    await expect
      .poll(() => page.getByText('homeassistant'))
      .toBeInTheDocument();

    await page.screenshot({});
  });

  test('displays list of applications', async ({ worker }) => {
    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () => {
        return orpcEventStreamResponse([[
          produce(baseApp, (app) => {
            app.app.metadata.name = 'myapp';
          }),
          produce(baseApp, (app) => {
            app.app.metadata.name = 'homeassistant';
          }),
        ]]);
      }),
    );
    await renderWithProviders(<Apps />);

    await expect.poll(() => page.getByText('myapp')).toBeInTheDocument();
    await expect
      .poll(() => page.getByText('homeassistant'))
      .toBeInTheDocument();
  });

  test('opens form sheet when clicking on an app row', async ({ worker }) => {
    const user = userEvent.setup();
    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () => {
        return orpcEventStreamResponse([[
          produce(baseApp, (app) => {
            app.app.metadata.name = 'myapp';
          }),
        ]]);
      }),
    );

    await renderWithProviders(<Apps />);

    await user.click(page.getByText('myapp'));

    expect(page.getByText("Edit the App's configuration.")).toBeInTheDocument();
  });
});

describe('ApplicationForm', () => {
  test('shows a failed policy update and saves disabled login without any exceptions', async ({ worker }) => {
    const user = userEvent.setup();
    let saved: AppBundleSchema | undefined;
    const app = produce(baseApp, (draft) => {
      draft.app.spec.ingress.authentication = {
        enabled: true,
        exceptions: [{ method: 'GET', path: '/legacy' }],
      };
      draft.status.conditions = [{
        type: 'Reconciled', status: 'False', message: 'Could not apply configuration. Retrying.',
      }];
    });
    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () => orpcEventStreamResponse([[app]])),
      http.post('*/api/app/rpc/apps/update', async ({ request }) => {
        saved = appBundleSchema.parse(await readOrpcInput(request));
        return orpcJsonResponse({ success: true });
      }),
    );
    await renderWithProviders(<Apps />);
    await expect.element(page.getByText(/Could not apply configuration/)).toBeVisible();
    await user.click(page.getByText('my-app'));
    await user.click(page.getByRole('switch', { name: 'Require authentication' }));
    await user.click(page.getByRole('button', { name: 'Update' }));
    await expect.poll(() => saved?.app.spec.ingress.authentication).toEqual({ enabled: false });
  });

  test('edits shared login and exact exceptions from the app sheet', async ({
    worker,
  }) => {
    const user = userEvent.setup();
    let saved: AppBundleSchema | undefined;
    const app = produce(baseApp, (draft) => {
      draft.app.spec.ingress.authentication = {
        enabled: true,
        exceptions: [{ method: 'GET', path: '/legacy' }],
      };
    });
    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () =>
        orpcEventStreamResponse([[app]]),
      ),
      http.post('*/api/app/rpc/apps/update', async ({ request }) => {
        saved = appBundleSchema.parse(await readOrpcInput(request));
        return orpcJsonResponse({ success: true });
      }),
    );
    await renderWithProviders(<Apps />);
    await expect
      .element(page.getByRole('img', { name: 'Shared login requested' }))
      .toBeInTheDocument();
    await user.click(page.getByText('my-app'));
    const toggle = page.getByRole('switch', { name: 'Require authentication' });
    await expect.element(toggle).toBeChecked();
    await user.click(page.getByText('Authentication exceptions (1)'));
    await expect
      .element(page.getByRole('textbox', { name: 'Exact path 1' }))
      .toHaveValue('/legacy');
    await user.click(toggle);
    await expect
      .element(page.getByText(/Authentication exceptions/))
      .not.toBeInTheDocument();
    await user.click(toggle);
    await user.click(page.getByText('Authentication exceptions (1)'));
    await expect.element(page.getByRole('textbox', { name: 'Exact path 1' })).toHaveValue('/legacy');
    await user.click(page.getByRole('button', { name: 'Remove exception 1' }));
    await user.click(page.getByRole('button', { name: 'Add exception' }));
    const path = page.getByRole('textbox', { name: 'Exact path 1' });
    await user.fill(path, '/hooks/*');
    await user.click(page.getByText('Authentication exceptions (1)'));
    await user.click(page.getByRole('button', { name: 'Update' }));
    await expect.element(page.getByText(/Enter an exact path/)).toBeVisible();
    await user.fill(path, '/hooks/events');
    await user.click(page.getByRole('button', { name: 'Add exception' }));
    await user.fill(page.getByRole('textbox', { name: 'Exact path 2' }), '/hooks/events');
    await user.click(page.getByRole('button', { name: 'Update' }));
    await expect.element(page.getByText('Duplicate method and path')).toBeVisible();
    await user.click(page.getByRole('button', { name: 'Remove exception 2' }));
    await user.click(page.getByRole('button', { name: 'Update' }));
    await expect
      .poll(() => saved?.app.spec.ingress.authentication)
      .toEqual({
        enabled: true,
        exceptions: [{ path: '/hooks/events', method: 'POST' }],
      });
  });

  test('displays validation error when CPU is 0', async ({ worker }) => {
    const user = userEvent.setup();
    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
          produce(baseApp, (app) => {
            app.app.metadata.name = 'test-app';
            app.app.spec.resources.limits = { cpu: '500m', memory: '512Mi' };
          }),
        ] }]);
        }),
    );

    await renderWithProviders(<Apps />);
    await user.click(await page.getByText('test-app'));

    await user.click(page.getByRole('combobox', { name: 'Preset' }));
    await user.click(page.getByRole('option', { name: 'Custom' }));

    const cpuInput = page.getByTestId('resource-limits-cpu-input');
    await user.fill(cpuInput, '');

    const updateButton = page.getByText('Update');
    await user.click(updateButton);

    await expect
      .poll(() => page.getByText(/CPU must be greater than 0/))
      .toBeInTheDocument();
  });

  test('displays validation error when Memory is 0', async ({ worker }) => {
    const user = userEvent.setup();
    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
          produce(baseApp, (app) => {
            app.app.metadata.name = 'test-app';
            app.app.spec.resources.limits = { cpu: '500m', memory: '512Mi' };
          }),
        ] }]);
        }),
    );

    await renderWithProviders(<Apps />);
    await user.click(await page.getByText('test-app'));

    await user.click(page.getByRole('combobox', { name: 'Preset' }));
    await user.click(page.getByRole('option', { name: 'Custom' }));

    const memoryInput = page.getByTestId('resource-limits-memory-input');
    await user.fill(memoryInput, '');

    const updateButton = page.getByText('Update');
    await user.click(updateButton);

    await expect
      .poll(() => page.getByText(/Memory must be greater than 0/))
      .toBeInTheDocument();
  });

  describe('update application', () => {
    test('populates form fields with initial data', async ({ worker }) => {
      const user = userEvent.setup();
      const openwebuiApp = produce(baseApp, (app) => {
        app.app.metadata.name = 'openwebui';
        app.app.spec.image = 'ghcr.io/open-webui/open-webui:main';
        app.app.spec.ports = [{ name: 'web', containerPort: 8080 }];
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
          { name: 'OAUTH_PROVIDER_NAME', value: 'tesselar' },
          {
            name: 'OPENID_PROVIDER_URL',
            value:
              'https://zitadel.home.example.com/.well-known/openid-configuration',
          },
          {
            name: 'OPENID_REDIRECT_URI',
            value: 'https://openwebui.home.example.com/oauth/oidc/callback',
          },
          {
            name: 'WEBUI_URL',
            value: 'https://openwebui.home.example.com',
          },
          { name: 'ENABLE_OAUTH_SIGNUP', value: 'true' },
          { name: 'ENABLE_LOGIN_FORM', value: 'false' },
          { name: 'OAUTH_MERGE_ACCOUNTS_BY_EMAIL', value: 'true' },
        ];
        app.app.spec.resources.limits = resourceLimitPreset.small.limits;
        app.app.spec.ingress = { port: { name: 'web' } };
        app.app.spec.health = {
          check: {
            type: 'httpGet',
            path: '/',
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
            metadata: { name: 'openwebui-data-pvc' },
            spec: {
              accessModes: ['ReadWriteOnce'],
              storageClassName: 'longhorn',
              resources: {
                requests: {
                  storage: '2Gi',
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

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [openwebuiApp] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      // Open the form sheet
      await user.click(page.getByText('openwebui'));

      const nameInput = page.getByPlaceholder('App Name');
      const imageInput = page.getByPlaceholder(
        'nginx:latest or registry.example.com/my-app:v1.0.0',
      );
      const envNameInputs = page.getByPlaceholder('VARIABLE_NAME');
      const envValueInputs = page.getByPlaceholder('value');

      await expect.element(nameInput).toHaveValue('openwebui');
      await expect
        .element(imageInput)
        .toHaveValue('ghcr.io/open-webui/open-webui:main');

      await expect.poll(() => envNameInputs.elements().length).toBe(9);
      await expect.poll(() => envValueInputs.elements().length).toBe(7);

      await expect.element(envNameInputs.nth(0)).toHaveValue('OAUTH_CLIENT_ID');
      await expect
        .element(envNameInputs.nth(1))
        .toHaveValue('OAUTH_CLIENT_SECRET');
      await expect.element(envNameInputs.nth(5)).toHaveValue('WEBUI_URL');
      await expect
        .element(envValueInputs.nth(3))
        .toHaveValue('https://openwebui.home.example.com');
      await expect
        .poll(() => page.getByText('Client ID').elements().length)
        .toBeGreaterThan(0);
      await expect
        .poll(() => page.getByText('Client Secret').elements().length)
        .toBeGreaterThan(0);

      await expect
        .element(page.getByRole('button', { name: /Web Port/ }).nth(0))
        .toHaveAttribute('aria-pressed', 'true');

      const portNameInput = page.getByLabelText('Port Name').nth(0);
      const portNumberInput = page.getByLabelText('Port Number').nth(0);

      await expect.element(portNameInput).toHaveValue('web');
      await expect.element(portNumberInput).toHaveValue(8080);

      const authClientNameInput = page
        .getByRole('group', { name: /^Auth Client/ })
        .getByLabelText('Name');
      const redirectUriInput = page.getByLabelText('Redirect URIs');
      const pvcNameInput = page
        .getByRole('group', { name: /^Persistent Volume/ })
        .getByLabelText('Name');
      const pvcStorageInput = page.getByRole('textbox', { name: 'Storage' });
      const mountPathInput = page.getByPlaceholder('/data');
      const mountVolumeSelect = page.getByRole('combobox', {
        name: 'Persistent Volume',
      });

      await expect
        .element(authClientNameInput)
        .toHaveValue('openwebui-auth-client');
      await expect
        .element(redirectUriInput)
        .toHaveValue('https://openwebui.home.example.com/oauth/oidc/callback');
      await expect.element(pvcNameInput).toHaveValue('openwebui-data-pvc');
      await expect.element(pvcStorageInput).toHaveValue('2');
      await expect.element(mountPathInput).toHaveValue('/app/backend/data');
      await expect
        .element(mountVolumeSelect)
        .toMatchTextContent('openwebui-data');
    });

    test('renders existing auth clients', async ({ worker }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'auth-app';
              app.additionalResources = [
                {
                  apiVersion: 'tesselar.io/v1',
                  kind: 'AuthClient',
                  metadata: { name: 'authclient-main' },
                  spec: {
                    redirectUris: ['https://example.com/callback'],
                    postLogoutRedirectUris: ['https://example.com/logout'],
                  },
                },
              ];
            }),
          ] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('auth-app'));

      await expect
        .element(page.getByText('Additional Resources', { exact: true }))
        .toBeInTheDocument();
      const authClientNameInput = page
        .getByRole('group', { name: /^Auth Client/ })
        .getByLabelText('Name');
      const redirectUriInput = page.getByLabelText('Redirect URIs');
      const postLogoutUriInput = page.getByLabelText('Post-logout URIs');

      await expect.element(authClientNameInput).toHaveValue('authclient-main');
      await expect
        .element(redirectUriInput)
        .toHaveValue('https://example.com/callback');
      await expect
        .element(postLogoutUriInput)
        .toHaveValue('https://example.com/logout');
    });

    test('adds auth client from additional resources', async ({ worker }) => {
      const user = userEvent.setup();
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'auth-app';
        app.additionalResources = [];
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('auth-app'));

      await user.click(page.getByRole('button', { name: 'Add Resource' }));
      await user.click(page.getByRole('menuitem', { name: 'Auth Client' }));

      await expect
        .poll(() =>
          page
            .getByRole('group', { name: /^Auth Client/ })
            .getByLabelText('Name'),
        )
        .toBeInTheDocument();
      await expect
        .poll(() => page.getByLabelText('Redirect URIs'))
        .toBeInTheDocument();
    });

    test('adds persistent volume from additional resources', async ({
      worker,
    }) => {
      const user = userEvent.setup();
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'pvc-app';
        app.additionalResources = [];
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('pvc-app'));

      await user.click(page.getByRole('button', { name: 'Add Resource' }));
      await user.click(
        page.getByRole('menuitem', { name: 'Persistent Volume' }),
      );

      const volumeNameInput = page
        .getByRole('group', { name: /^Persistent Volume/ })
        .getByLabelText('Name');
      const storageInput = page.getByRole('textbox', { name: 'Storage' });
      const accessModeSelect = page.getByRole('combobox', {
        name: 'Access Mode',
      });
      const storageUnitSelect = page.getByRole('combobox', {
        name: 'storage unit',
      });

      await expect.element(volumeNameInput).toHaveValue('data');
      await expect.element(storageInput).toHaveValue('1');
      await expect.element(storageUnitSelect).toHaveTextContent('Gi');
      await expect.element(accessModeSelect).toHaveValue('ReadWriteOnce');
    });

    test('sets a default auth client name', async ({ worker }) => {
      const user = userEvent.setup();
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'default-auth-app';
        app.additionalResources = [];
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('default-auth-app'));

      await user.click(page.getByRole('button', { name: 'Add Resource' }));
      await user.click(page.getByRole('menuitem', { name: 'Auth Client' }));

      await expect
        .poll(() =>
          page
            .getByRole('group', { name: /^Auth Client/ })
            .getByLabelText('Name'),
        )
        .toHaveValue('authclient');
    });

    test('adds optional post-logout redirect uris', async ({ worker }) => {
      const user = userEvent.setup();
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'logout-auth-app';
        app.additionalResources = [];
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('logout-auth-app'));

      await user.click(page.getByRole('button', { name: 'Add Resource' }));
      await user.click(page.getByRole('menuitem', { name: 'Auth Client' }));

      const postLogoutInput = page.getByLabelText('Post-logout URIs');
      await user.fill(
        postLogoutInput,
        'https://example.com/logout, https://example.com/logout-next',
      );

      await expect
        .element(postLogoutInput)
        .toHaveValue(
          'https://example.com/logout,\nhttps://example.com/logout-next',
        );
    });

    test('shows validation error for invalid redirect uri', async ({
      worker,
    }) => {
      const user = userEvent.setup();
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'invalid-auth-app';
        app.additionalResources = [];
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('invalid-auth-app'));

      await user.click(page.getByRole('button', { name: 'Add Resource' }));
      await user.click(page.getByRole('menuitem', { name: 'Auth Client' }));

      const redirectInput = page.getByLabelText('Redirect URIs');
      await user.fill(redirectInput, 'https://example.com/callback, not-a-url');

      await user.click(page.getByText('Update'));

      await expect
        .poll(
          () =>
            page.getByText('Redirect URI must be a valid URL').elements()
              .length,
        )
        .toBe(1);
    });

    test('manages multiple auth clients', async ({ worker }) => {
      const user = userEvent.setup();
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'multi-auth-app';
        app.additionalResources = [];
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('multi-auth-app'));

      await user.click(page.getByRole('button', { name: 'Add Resource' }));
      await user.click(page.getByRole('menuitem', { name: 'Auth Client' }));

      await user.click(page.getByRole('button', { name: 'Add Resource' }));
      await user.click(page.getByRole('menuitem', { name: 'Auth Client' }));

      await expect
        .poll(
          () =>
            page
              .getByRole('group', { name: /^Auth Client/ })
              .getByLabelText('Name')
              .elements().length,
        )
        .toBe(2);

      const authClientNames = page
        .getByRole('group', { name: /^Auth Client/ })
        .getByLabelText('Name');
      await user.fill(authClientNames.nth(0), 'primary-client');
      await user.fill(authClientNames.nth(1), 'secondary-client');

      await user.click(
        page.getByRole('button', { name: 'Remove Auth Client' }).nth(0),
      );

      await expect
        .poll(
          () =>
            page
              .getByRole('group', { name: /^Auth Client/ })
              .getByLabelText('Name')
              .elements().length,
        )
        .toBe(1);
      await expect
        .element(
          page
            .getByRole('group', { name: /^Auth Client/ })
            .getByLabelText('Name'),
        )
        .toHaveValue('secondary-client');
    });

    test('renders multiple ports correctly', async ({ worker }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'test-app';
              app.app.spec.ports = [
                { name: 'http', containerPort: 80 },
                { name: 'metrics', containerPort: 9090 },
              ];
            }),
          ] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      // Open the form sheet
      await user.click(page.getByText('test-app'));

      const portNameInput0 = page.getByLabelText('Port Name').nth(0);
      const portNumberInput0 = page.getByLabelText('Port Number').nth(0);
      const portNameInput1 = page.getByLabelText('Port Name').nth(1);
      const portNumberInput1 = page.getByLabelText('Port Number').nth(1);

      await expect.element(portNameInput0).toHaveValue('http');
      await expect.element(portNumberInput0).toHaveValue(80);
      await expect.element(portNameInput1).toHaveValue('metrics');
      await expect.element(portNumberInput1).toHaveValue(9090);
    });

    test('adds new port', async ({ worker }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'test-app';
              app.app.spec.ports = [{ name: 'http', containerPort: 80 }];
            }),
          ] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      // Open the form sheet
      await user.click(page.getByText('test-app'));

      await user.click(page.getByRole('button', { name: 'Add Port' }));

      await expect
        .poll(() => page.getByLabelText('Port Name').nth(1))
        .toBeInTheDocument();
    });

    test('removes port', async ({ worker }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'test-app';
              app.app.spec.ports = [
                { name: 'http', containerPort: 80 },
                { name: 'metrics', containerPort: 9090 },
              ];
            }),
          ] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      // Open the form sheet
      await user.click(page.getByText('test-app'));

      // Verify we have 2 ports initially
      await expect
        .element(page.getByLabelText('Port Name').nth(0))
        .toBeInTheDocument();
      await expect
        .element(page.getByLabelText('Port Name').nth(1))
        .toBeInTheDocument();

      // Click remove on the second port
      await user.click(
        page.getByRole('button', { name: 'Remove Port' }).nth(1),
      );

      // Verify second port is gone
      await expect
        .poll(() => page.getByLabelText('Port Name').nth(1).elements().length)
        .toBe(0);

      // Verify first port is still there
      await expect
        .element(page.getByLabelText('Port Name').nth(0))
        .toBeInTheDocument();
    });

    test('updates web port when toggle is clicked', async ({ worker }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'test-app';
              app.app.spec.ports = [{ name: 'http', containerPort: 80 }];
              app.app.spec.ingress = { port: { name: 'http' } };
            }),
          ] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      // Open the form sheet
      await user.click(page.getByText('test-app'));

      // Check initial active web port
      await expect
        .element(page.getByRole('button', { name: /Web Port/ }).nth(0))
        .toHaveAttribute('aria-pressed', 'true');

      // Add a new port
      await user.click(page.getByRole('button', { name: 'Add Port' }));
      const newPortNameInput = page.getByLabelText('Port Name').nth(1);
      await user.fill(newPortNameInput, 'metrics');

      // Click toggle on new port
      await user.click(page.getByRole('button', { name: /Web Port/ }).nth(1));

      // Verify new port is active
      await expect
        .element(page.getByRole('button', { name: /Web Port/ }).nth(1))
        .toHaveAttribute('aria-pressed', 'true');

      // Verify old port is inactive
      await expect
        .element(page.getByRole('button', { name: /Web Port/ }).nth(0))
        .toHaveAttribute('aria-pressed', 'false');
    });

    test('adds new environment variable', async ({ worker }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'test-app';
              app.app.spec.image = 'nginx:latest';
              app.app.spec.envVariables = [{ name: 'VAR1', value: 'value1' }];
            }),
          ] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      // Open the form sheet
      await user.click(page.getByText('test-app'));

      await user.click(page.getByText('Add Variable'));

      await expect
        .poll(() => page.getByPlaceholder('VARIABLE_NAME').elements().length)
        .toBe(2);
    });

    test('handles successful update', async ({ worker }) => {
      let submittedApp: AppBundleSchema | undefined;
      const user = userEvent.setup();

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'test-app';
              app.app.spec.image = 'nginx:latest';
              app.app.spec.envVariables = [
                { name: 'OLD_VAR', value: 'old_value' },
              ];
              app.app.spec.ingress = { port: { name: 'http' } };
            }),
          ] }]);
        }),
        http.post(
          '*/api/app/rpc/apps/update',
          async ({ request }) => {
            submittedApp = appBundleSchema.parse(await readOrpcInput(request));
            return orpcJsonResponse({ success: true });
          },
        ),
      );

      await renderWithProviders(<Apps />);

      // Open the form sheet for the app
      await user.click(await page.getByText('test-app'));

      const imageInput = page.getByPlaceholder(
        'nginx:latest or registry.example.com/my-app:v1.0.0',
      );
      const nameInput = page.getByPlaceholder('VARIABLE_NAME');
      const valueInput = page.getByPlaceholder('value');

      await expect
        .element(page.getByRole('button', { name: /Web Port/ }).nth(0))
        .toHaveAttribute('aria-pressed', 'true');

      await user.fill(imageInput, 'redis:7-alpine');

      await user.fill(nameInput, 'NEW_VAR');
      await user.fill(valueInput, 'new_value');

      await expect.element(nameInput).toHaveValue('NEW_VAR');
      await expect.element(valueInput).toHaveValue('new_value');

      await user.click(page.getByText('Update'));

      await expect
        .poll(() => submittedApp)
        .toEqual({
          app: {
            apiVersion: 'tesselar.io/v1alpha1',
            kind: 'App',
            metadata: {
              name: 'test-app',
            },
            spec: {
              image: 'redis:7-alpine',
              ports: [{ name: 'http', containerPort: 80 }],
              envVariables: [{ name: 'NEW_VAR', value: 'new_value' }],
              resources: {
                requests: defaultResourceRequests,
                limits: { cpu: '1000m', memory: '1Gi' },
              },
              ingress: { port: { name: 'http' } },
              volumeMounts: [],
            },
          },
          additionalResources: [],
        });
    });

    test('links environment variable to auth client secret', async ({
      worker,
    }) => {
      let submittedApp: AppBundleSchema | undefined;
      const user = userEvent.setup();
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'auth-secret-app';
        app.additionalResources = [
          {
            apiVersion: 'tesselar.io/v1',
            kind: 'AuthClient',
            metadata: { name: 'authclient' },
            spec: {
              redirectUris: ['https://example.com/callback'],
            },
          },
        ];
        app.app.spec.envVariables = [
          { name: 'OAUTH_CLIENT_SECRET', value: 'placeholder' },
        ];
        app.app.spec.ingress = { port: { name: 'http' } };
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
        http.post(
          '*/api/app/rpc/apps/update',
          async ({ request }) => {
            submittedApp = appBundleSchema.parse(await readOrpcInput(request));
            return orpcJsonResponse({ success: true });
          },
        ),
      );

      await renderWithProviders(<Apps />);

      await user.click(await page.getByText('auth-secret-app'));

      const linkButton = page.getByRole('button', { name: 'Link secret' });
      await user.click(linkButton);
      await user.click(
        page.getByRole('menuitem', {
          name: 'Client Secret authclient',
        }),
      );

      await user.click(page.getByText('Update'));

      await expect
        .poll(() => submittedApp)
        .toEqual({
          app: {
            apiVersion: 'tesselar.io/v1alpha1',
            kind: 'App',
            metadata: {
              name: 'auth-secret-app',
            },
            spec: {
              image: 'postgres:16',
              ports: [{ name: 'http', containerPort: 80 }],
              envVariables: [
                {
                  name: 'OAUTH_CLIENT_SECRET',
                  valueFrom: {
                    secretKeyRef: {
                      name: 'authclient',
                      key: 'client-secret',
                    },
                  },
                },
              ],
              resources: {
                requests: defaultResourceRequests,
                limits: { cpu: '1000m', memory: '1Gi' },
              },
              ingress: { port: { name: 'http' } },
              volumeMounts: [],
            },
          },
          additionalResources: [
            {
              apiVersion: 'tesselar.io/v1',
              kind: 'AuthClient',
              metadata: { name: 'authclient' },
              spec: {
                redirectUris: ['https://example.com/callback'],
              },
            },
          ],
        });
    });

    test('links volume mount to persistent volume', async ({ worker }) => {
      let submittedApp: AppBundleSchema | undefined;
      const user = userEvent.setup();
      const volumeResource = produce(basePersistentVolumeClaim, (draft) => {
        draft.metadata.name = 'data';
      });
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'pvc-mount-app';
        app.additionalResources = [volumeResource];
        app.app.spec.volumeMounts = [];
        app.app.spec.ingress = { port: { name: 'http' } };
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
        http.post(
          '*/api/app/rpc/apps/update',
          async ({ request }) => {
            submittedApp = appBundleSchema.parse(await readOrpcInput(request));
            return orpcJsonResponse({ success: true });
          },
        ),
      );

      await renderWithProviders(<Apps />);

      await user.click(await page.getByText('pvc-mount-app'));

      await user.click(page.getByRole('button', { name: 'Add Volume Mount' }));

      const mountPathInput = page.getByPlaceholder('/data');
      await user.fill(mountPathInput, '/data');

      const volumeSelect = page.getByRole('combobox', {
        name: 'Persistent Volume',
      });
      await user.click(volumeSelect);
      await user.click(page.getByRole('option', { name: 'data' }));

      await user.click(page.getByText('Update'));

      await expect
        .poll(() => submittedApp)
        .toEqual({
          app: {
            ...app.app,
            spec: {
              ...app.app.spec,
              volumeMounts: [{ mountPath: '/data', name: 'data' }],
            },
          },
          additionalResources: [volumeResource],
        });
    });

    test('shows validation error when auth client link is removed', async ({
      worker,
    }) => {
      const user = userEvent.setup();
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'auth-client-removed-app';
        app.additionalResources = [
          {
            apiVersion: 'tesselar.io/v1',
            kind: 'AuthClient',
            metadata: { name: 'authclient-main' },
            spec: {
              redirectUris: ['https://example.com/callback'],
            },
          },
        ];
        app.app.spec.envVariables = [
          {
            name: 'OAUTH_CLIENT_ID',
            valueFrom: {
              secretKeyRef: {
                name: 'authclient-main',
                key: 'client-id',
              },
            },
          },
        ];
        app.app.spec.ingress = { port: { name: 'http' } };
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      await user.click(await page.getByText('auth-client-removed-app'));

      await user.click(
        page.getByRole('button', { name: 'Remove Auth Client' }),
      );

      await user.click(page.getByText('Update'));

      await expect
        .poll(() =>
          page.getByText('Secret reference must match an existing resource'),
        )
        .toBeInTheDocument();
    });

    test('handles custom resource limits', async ({ worker }) => {
      let submittedApp: AppBundleSchema | undefined;
      const user = userEvent.setup();
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'test-app';
        // sizeToResources.small.limits is used to determine 'small' is selected
        // but baseApp already has string resource limits that need to match
        app.app.spec.resources.limits = { cpu: '500m', memory: '512Mi' };
        app.app.spec.ingress = { port: { name: 'http' } };
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
        http.post(
          '*/api/app/rpc/apps/update',
          async ({ request }) => {
            submittedApp = appBundleSchema.parse(await readOrpcInput(request));
            return orpcJsonResponse({ success: true });
          },
        ),
      );

      await renderWithProviders(<Apps />);

      // Open the form sheet
      await user.click(await page.getByText(app.app.metadata.name));

      // Check current resource limits selection
      await expect(
        page.getByRole('combobox', { name: 'Preset' }),
      ).toMatchTextContent('small');

      // Click on the resource limits select to open it
      await user.click(page.getByRole('combobox', { name: 'Preset' }));

      // Select Custom option
      await user.click(page.getByRole('option', { name: 'Custom' }));

      // Wait for custom input fields to appear
      const cpuInput = page.getByTestId('resource-limits-cpu-input');
      const memoryInput = page.getByTestId('resource-limits-memory-input');

      await expect.element(cpuInput).toBeInTheDocument();
      await expect.element(memoryInput).toBeInTheDocument();

      // Fill in custom values
      await user.fill(cpuInput, '750');
      await user.fill(memoryInput, '768');

      // Submit the form
      await user.click(page.getByText('Update'));

      // Verify the action was called with custom values
      await expect
        .poll(() => submittedApp)
        .toEqual({
          app: {
            ...app.app,
            spec: {
              ...app.app.spec,
              resources: {
                requests: defaultResourceRequests,
                limits: { cpu: '750m', memory: '768Mi' },
              },
              ingress: { port: { name: 'http' } },
              volumeMounts: [],
            },
          },
          additionalResources: [],
        });
    });

    test('pre-populates custom fields when switching from medium to custom', async ({
      worker,
    }) => {
      const user = userEvent.setup();
      const app = produce(baseApp, (app) => {
        app.app.metadata.name = 'medium-app';
        app.app.spec.resources.limits = { cpu: '1', memory: '1Gi' };
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [app] }]);
        }),
      );

      await renderWithProviders(<Apps />);
      await user.click(await page.getByText(app.app.metadata.name));

      await expect(
        page.getByRole('combobox', { name: 'Preset' }),
      ).toMatchTextContent('medium');

      await user.click(page.getByRole('combobox', { name: 'Preset' }));
      await user.click(page.getByRole('option', { name: 'Custom' }));

      const cpuInput = page.getByTestId('resource-limits-cpu-input');
      const memoryInput = page.getByTestId('resource-limits-memory-input');

      await expect.element(cpuInput).toHaveValue('1');
      await expect.element(memoryInput).toHaveValue('1');
      await expect(
        page.getByRole('combobox', { name: 'memory unit' }),
      ).toHaveTextContent('Gi');
    });

    test('app name field is readonly', async ({ worker }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'locked-app';
              app.app.spec.image = 'nginx:latest';
              app.app.spec.envVariables = [{ name: 'VAR', value: 'val' }];
            }),
          ] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      // Open the form sheet
      await user.click(page.getByText('locked-app'));

      const nameInput = page.getByPlaceholder('App Name');
      await expect.element(nameInput).toHaveAttribute('readonly');
    });

    test('renders multiple environment variables correctly', async ({
      worker,
    }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'test-app';
              app.app.spec.image = 'nginx:latest';
              app.app.spec.envVariables = [
                { name: 'VAR1', value: 'value1' },
                { name: 'VAR2', value: 'value2' },
                { name: 'VAR3', value: 'value3' },
              ];
            }),
          ] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      // Open the form sheet
      await user.click(page.getByText('test-app'));

      const nameInputs = page.getByPlaceholder('VARIABLE_NAME').elements();
      const valueInputs = page.getByPlaceholder('value').elements();

      await expect.poll(() => nameInputs.length).toBe(3);
      await expect.poll(() => valueInputs.length).toBe(3);

      await expect.element(nameInputs[0]).toHaveValue('VAR1');
      await expect.element(valueInputs[0]).toHaveValue('value1');
      await expect.element(nameInputs[1]).toHaveValue('VAR2');
      await expect.element(valueInputs[1]).toHaveValue('value2');
      await expect.element(nameInputs[2]).toHaveValue('VAR3');
      await expect.element(valueInputs[2]).toHaveValue('value3');
    });

    test('displays validation error when port names are not unique', async ({
      worker,
    }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'test-app';
              app.app.spec.ports = [{ name: 'http', containerPort: 80 }];
            }),
          ] }]);
        }),
      );

      await renderWithProviders(<Apps />);
      await user.click(await page.getByText('test-app'));

      await user.click(page.getByRole('button', { name: 'Add Port' }));
      const newPortNameInput = page.getByLabelText('Port Name').nth(1);
      await user.fill(newPortNameInput, 'http');

      await user.click(page.getByText('Update'));

      await expect
        .poll(() => page.getByText(/Port name must be unique/))
        .toBeInTheDocument();
    });

    test('displays validation error when port numbers are not unique', async ({
      worker,
    }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [
            produce(baseApp, (app) => {
              app.app.metadata.name = 'test-app';
              app.app.spec.ports = [{ name: 'http', containerPort: 80 }];
            }),
          ] }]);
        }),
      );

      await renderWithProviders(<Apps />);
      await user.click(await page.getByText('test-app'));

      await user.click(page.getByRole('button', { name: 'Add Port' }));
      const newPortNameInput = page.getByLabelText('Port Name').nth(1);
      await user.fill(newPortNameInput, 'metrics');
      const newPortNumberInput = page.getByLabelText('Port Number').nth(1);
      await user.fill(newPortNumberInput, '80');

      await user.click(page.getByText('Update'));

      await expect
        .poll(() => page.getByText(/Port number must be unique/))
        .toBeInTheDocument();
    });
  });

  describe('create application', () => {
    test('captures default health check inputs on create', async ({
      worker,
    }) => {
      let submittedApp: AppBundleSchema | undefined;
      const user = userEvent.setup();

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [] }]);
        }),
        http.post(
          '*/api/app/rpc/apps/create',
          async ({ request }) => {
            submittedApp = appBundleSchema.parse(await readOrpcInput(request));
            return orpcJsonResponse({ success: true });
          },
        ),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('Create App'));

      const healthSection = page.getByRole('group', { name: 'Health Check' });
      const pathInput = healthSection.getByLabelText('Path', { exact: true });
      const portSelect = healthSection.getByLabelText('Port', { exact: true });

      await expect.element(pathInput).toHaveValue('/');
      await expect.element(portSelect).toMatchTextContent('http');

      await user.fill(page.getByPlaceholder('App Name'), 'new-app');
      await user.fill(
        page.getByPlaceholder(
          'nginx:latest or registry.example.com/my-app:v1.0.0',
        ),
        'redis:7-alpine',
      );
      await user.click(page.getByText('Add Variable'));
      await user.fill(page.getByPlaceholder('VARIABLE_NAME'), 'REDIS_HOST');
      await user.fill(page.getByPlaceholder('value'), 'localhost');

      await user.click(page.getByRole('button', { name: 'Create' }));

      await expect
        .poll(() => submittedApp)
        .toEqual({
          app: {
            apiVersion: 'tesselar.io/v1alpha1',
            kind: 'App',
            metadata: {
              name: 'new-app',
            },
            spec: {
              image: 'redis:7-alpine',
              ports: [{ name: 'http', containerPort: 80 }],
              envVariables: [{ name: 'REDIS_HOST', value: 'localhost' }],
              resources: {
                requests: defaultResourceRequests,
                limits: { cpu: '500m', memory: '512Mi' },
              },
              ingress: { port: { name: 'http' } },
              health: {
                check: {
                  type: 'httpGet',
                  path: '/',
                  port: 'http',
                },
              },
              volumeMounts: [],
            },
          },
          additionalResources: [],
        });
      await expect
        .poll(() => document.body.textContent?.includes('Create New App'))
        .toBe(false);
    });

    test('fills form from dropped yaml file', async ({ worker }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('Create App'));

      const nameInput = page.getByPlaceholder('App Name');
      await expect.poll(() => readInputValue(nameInput)).toBe('');

      const appSpec = produce(baseAppBundle, (app) => {
        app.app.metadata.name = 'yaml-app';
        app.app.spec.image = 'redis:7-alpine';
        app.app.spec.ports = [{ name: 'http', containerPort: 8080 }];
        app.app.spec.envVariables = [
          { name: 'REDIS_HOST', value: 'localhost' },
        ];
        app.app.spec.resources = {
          requests: defaultResourceRequests,
          limits: { cpu: '750m', memory: '768Mi' },
        };
        app.app.spec.ingress = { port: { name: 'http' } };
        app.app.spec.health = {
          check: {
            type: 'httpGet',
            path: '/health',
            port: 'http',
          },
        };
      });
      const yamlContent = YAML.stringify(appSpec);
      const dropArea = document.querySelector('[data-testid="app-drop-area"]');
      if (!dropArea) {
        throw new Error('Drop area not found');
      }

      const file = new File([yamlContent], 'app.yaml', { type: 'text/yaml' });
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);

      const createDragEvent = (eventName: string) => {
        const event = new DragEvent(eventName, { bubbles: true });
        Object.defineProperty(event, 'dataTransfer', {
          value: dataTransfer,
        });
        return event;
      };

      ['dragenter', 'dragover', 'drop'].forEach((eventName) => {
        dropArea.dispatchEvent(createDragEvent(eventName));
      });

      await expect
        .poll(() => page.getByRole('button', { name: 'Use values' }))
        .toBeInTheDocument();
      await user.click(page.getByRole('button', { name: 'Use values' }));

      const imageInput = page.getByPlaceholder(
        'nginx:latest or registry.example.com/my-app:v1.0.0',
      );
      const envNameInput = page.getByPlaceholder('VARIABLE_NAME');
      const envValueInput = page.getByPlaceholder('value');
      const portNameInput = page.getByLabelText('Port Name').nth(0);
      const portNumberInput = page.getByLabelText('Port Number').nth(0);
      const healthSection = page.getByRole('group', { name: 'Health Check' });
      const pathInput = healthSection.getByLabelText('Path', { exact: true });

      await expect.element(nameInput).toHaveValue('yaml-app');
      await expect.element(imageInput).toHaveValue('redis:7-alpine');
      await expect.element(envNameInput).toHaveValue('REDIS_HOST');
      await expect.element(envValueInput).toHaveValue('localhost');
      await expect.element(portNameInput).toHaveValue('http');
      await expect.element(portNumberInput).toHaveValue(8080);
      await expect.element(pathInput).toHaveValue('/health');
    });

    test('fills form from dropped bare app manifest', async ({ worker }) => {
      const user = userEvent.setup();
      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [] }]);
        }),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('Create App'));

      const nameInput = page.getByPlaceholder('App Name');
      const appSpec = produce(baseAppManifest, (app) => {
        app.metadata.name = 'yaml-app';
        app.spec.image = 'redis:7-alpine';
        app.spec.ports = [{ name: 'http', containerPort: 8080 }];
      });
      const yamlContent = YAML.stringify(appSpec);
      const dropArea = document.querySelector('[data-testid="app-drop-area"]');
      if (!dropArea) {
        throw new Error('Drop area not found');
      }

      const file = new File([yamlContent], 'app.yaml', { type: 'text/yaml' });
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);

      const createDragEvent = (eventName: string) => {
        const event = new DragEvent(eventName, { bubbles: true });
        Object.defineProperty(event, 'dataTransfer', {
          value: dataTransfer,
        });
        return event;
      };

      ['dragenter', 'dragover', 'drop'].forEach((eventName) => {
        dropArea.dispatchEvent(createDragEvent(eventName));
      });

      await expect
        .poll(() => page.getByRole('button', { name: 'Use values' }))
        .toBeInTheDocument();
      await user.click(page.getByRole('button', { name: 'Use values' }));

      const imageInput = page.getByPlaceholder(
        'nginx:latest or registry.example.com/my-app:v1.0.0',
      );

      await expect.element(nameInput).toHaveValue('yaml-app');
      await expect.element(imageInput).toHaveValue('redis:7-alpine');
      await expect
        .element(page.getByText('No additional resources.'))
        .toBeInTheDocument();
    });

    test('handles successful app creation', async ({ worker }) => {
      let submittedApp: AppBundleSchema | undefined;
      const user = userEvent.setup();

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () => {
          return orpcEventStreamResponse([{ data: [] }]);
        }),
        http.post(
          '*/api/app/rpc/apps/create',
          async ({ request }) => {
            submittedApp = appBundleSchema.parse(await readOrpcInput(request));
            return orpcJsonResponse({ success: true });
          },
        ),
      );

      await renderWithProviders(<Apps />);

      await user.click(page.getByText('Create App'));

      expect(page.getByText('Create New App')).toBeInTheDocument();

      await expect
        .element(page.getByRole('button', { name: /Web Port/ }).nth(0))
        .toHaveAttribute('aria-pressed', 'true');

      const nameInput = page.getByPlaceholder('App Name');
      const imageInput = page.getByPlaceholder(
        'nginx:latest or registry.example.com/my-app:v1.0.0',
      );
      const envNameInput = page.getByPlaceholder('VARIABLE_NAME');
      const envValueInput = page.getByPlaceholder('value');

      await expect.element(nameInput).not.toHaveAttribute('readonly');

      await user.fill(nameInput, 'new-app');
      await user.fill(imageInput, 'redis:7-alpine');
      await user.click(page.getByText('Add Variable'));
      await user.fill(envNameInput, 'REDIS_HOST');
      await user.fill(envValueInput, 'localhost');

      await user.click(page.getByRole('button', { name: 'Create' }));

      await expect
        .poll(() => submittedApp)
        .toEqual({
          app: {
            apiVersion: 'tesselar.io/v1alpha1',
            kind: 'App',
            metadata: {
              name: 'new-app',
            },
            spec: {
              image: 'redis:7-alpine',
              ports: [{ name: 'http', containerPort: 80 }],
              envVariables: [{ name: 'REDIS_HOST', value: 'localhost' }],
              resources: {
                requests: defaultResourceRequests,
                limits: { cpu: '500m', memory: '512Mi' },
              },
              ingress: { port: { name: 'http' } },
              health: {
                check: {
                  type: 'httpGet',
                  path: '/',
                  port: 'http',
                },
              },
              volumeMounts: [],
            },
          },
          additionalResources: [],
        });
      await expect
        .poll(() => document.body.textContent?.includes('Create New App'))
        .toBe(false);
    });
  });
});


describe('cluster app editing', () => {
  test('loads the cluster snapshot and submits its version with the edited image', async ({ worker }) => {
    const listed = produce(baseApp, (draft) => {
      draft.app.metadata.name = 'podinfo';
      draft.app.spec.image = 'podinfo:listed';
    });
    const current = produce(baseAppBundle, (draft) => {
      draft.app.metadata.name = 'podinfo';
      draft.app.spec.image = 'podinfo:cluster';
      draft.clusterResourceVersion = '7';
    });
    let submitted: AppBundleSchema | undefined;
    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () => orpcEventStreamResponse([[{ ...listed, ...current }]])),
      http.post('*/api/app/rpc/apps/update', async ({ request }) => {
        submitted = appBundleSchema.parse(await readOrpcInput(request));
        return orpcJsonResponse({ success: true });
      }),
    );
    const user = userEvent.setup();
    await renderWithProviders(<Apps />);
    await user.click(page.getByText('podinfo', { exact: true }));
    const image = page.getByPlaceholder('nginx:latest or registry.example.com/my-app:v1.0.0');
    await expect.element(image).toHaveValue('podinfo:cluster');
    await user.fill(image, 'podinfo:updated');
    await user.click(page.getByRole('button', { name: 'Update', exact: true }));
    await expect.poll(() => submitted?.app.spec.image).toBe('podinfo:updated');
    expect(submitted?.clusterResourceVersion).toBe('7');
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('secret-by-default environment variables', () => {
  test('masks stored env variables by default, reveals/copies on demand, and supports reveal all', async ({
    worker,
  }) => {
    const singleCalls: unknown[] = [];
    const allCalls: unknown[] = [];
    const originalClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      'clipboard',
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    try {
      const app = produce(baseApp, (draft) => {
        draft.app.metadata.name = 'fit-dev';
        draft.clusterResourceVersion = '11';
        draft.envSecretResourceVersion = '22';
        draft.app.spec.envVariables = [
          {
            name: 'HEALTH_WEBHOOK_TOKEN',
            valueFrom: {
              secretKeyRef: {
                name: 'fit-dev-env',
                key: 'HEALTH_WEBHOOK_TOKEN',
              },
            },
          },
          {
            name: 'TZ',
            valueFrom: {
              secretKeyRef: {
                name: 'fit-dev-env',
                key: 'TZ',
              },
            },
          },
        ];
      });

      worker.use(
        http.post('*/api/app/rpc/apps/watchApps', () =>
          orpcEventStreamResponse([[app]]),
        ),
        http.post(
          '*/api/app/rpc/apps/getEnvVariableValue',
          async ({ request }) => {
            const input = await readOrpcInput(request);
            singleCalls.push(input);
            return orpcJsonResponse({ value: 'live-webhook-token' });
          },
        ),
        http.post(
          '*/api/app/rpc/apps/getEnvVariableValues',
          async ({ request }) => {
            allCalls.push(await readOrpcInput(request));
            return orpcJsonResponse({
              values: {
                HEALTH_WEBHOOK_TOKEN: 'live-webhook-token',
                TZ: 'America/Recife',
              },
            });
          },
        ),
      );

      const user = userEvent.setup();
      await renderWithProviders(<Apps />);
      await user.click(page.getByText('fit-dev', { exact: true }));

      const tokenInput = page.getByLabelText('Value for HEALTH_WEBHOOK_TOKEN');
      const tzInput = page.getByLabelText('Value for TZ');
      await expect.element(tokenInput).toHaveAttribute('type', 'password');
      await expect.element(tokenInput).toHaveValue('');
      expect(singleCalls).toHaveLength(0);
      expect(allCalls).toHaveLength(0);

      await user.click(
        page.getByRole('button', {
          name: 'Copy value for HEALTH_WEBHOOK_TOKEN',
        }),
      );
      await expect
        .poll(() => writeText)
        .toHaveBeenCalledWith('live-webhook-token');
      expect(singleCalls).toEqual([
        { appName: 'fit-dev', key: 'HEALTH_WEBHOOK_TOKEN' },
      ]);

      await user.click(
        page.getByRole('button', {
          name: 'Reveal value for HEALTH_WEBHOOK_TOKEN',
        }),
      );
      await expect.element(tokenInput).toHaveAttribute('type', 'text');
      await expect.element(tokenInput).toHaveValue('live-webhook-token');

      await user.click(
        page.getByRole('button', {
          name: 'Hide value for HEALTH_WEBHOOK_TOKEN',
        }),
      );
      await expect.element(tokenInput).toHaveAttribute('type', 'password');
      await expect.element(tokenInput).toHaveValue('');

      await user.click(page.getByRole('button', { name: 'Reveal all' }));
      await expect.element(tokenInput).toHaveValue('live-webhook-token');
      await expect.element(tzInput).toHaveValue('America/Recife');
      expect(allCalls).toEqual([{ appName: 'fit-dev' }]);

      // Hiding a single row while Reveal all is active works independently
      await user.click(page.getByRole('button', { name: 'Hide value for TZ' }));
      await expect.element(tzInput).toHaveAttribute('type', 'password');
      await expect.element(tokenInput).toHaveAttribute('type', 'text');

      await user.click(page.getByRole('button', { name: 'Hide all' }));
      await expect.element(tokenInput).toHaveAttribute('type', 'password');
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      }
    }
  });

  test('reverts clearing an edited stored env var back to the stored secret ref and ignores stale in-flight reveals', async ({
    worker,
  }) => {
    let submitted: AppBundleSchema | undefined;
    let resolveReveal: ((value: Response) => void) | undefined;

    const app = produce(baseApp, (draft) => {
      draft.app.metadata.name = 'fit-dev';
      draft.clusterResourceVersion = '11';
      draft.envSecretResourceVersion = '22';
      draft.app.spec.envVariables = [
        {
          name: 'HEALTH_WEBHOOK_TOKEN',
          valueFrom: {
            secretKeyRef: {
              name: 'fit-dev-env',
              key: 'HEALTH_WEBHOOK_TOKEN',
            },
          },
        },
      ];
    });

    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () =>
        orpcEventStreamResponse([[app]]),
      ),
      http.post('*/api/app/rpc/apps/getEnvVariableValue', () => {
        return new Promise<Response>((resolve) => {
          resolveReveal = resolve;
        });
      }),
      http.post('*/api/app/rpc/apps/update', async ({ request }) => {
        submitted = appBundleSchema.parse(await readOrpcInput(request));
        return orpcJsonResponse({ success: true });
      }),
    );

    const user = userEvent.setup();
    await renderWithProviders(<Apps />);
    await user.click(page.getByText('fit-dev', { exact: true }));

    const tokenInput = page.getByLabelText('Value for HEALTH_WEBHOOK_TOKEN');
    await user.click(
      page.getByRole('button', {
        name: 'Reveal value for HEALTH_WEBHOOK_TOKEN',
      }),
    );

    // Start typing while reveal is still in flight
    await user.fill(tokenInput, 'typed-new-value');
    resolveReveal?.(orpcJsonResponse({ value: 'stale-cluster-value' }));
    await expect.element(tokenInput).toHaveValue('typed-new-value');
    await expect.element(tokenInput).toHaveAttribute('type', 'password');

    // Clearing reverts to the stored secret ref
    await user.clear(tokenInput);
    await expect.element(tokenInput).toHaveAttribute('placeholder', '••••••••••••');

    await user.click(page.getByRole('button', { name: 'Update', exact: true }));
    await expect.poll(() => submitted).toBeDefined();
    expect(submitted?.app.spec.envVariables).toEqual([
      {
        name: 'HEALTH_WEBHOOK_TOKEN',
        valueFrom: {
          secretKeyRef: {
            name: 'fit-dev-env',
            key: 'HEALTH_WEBHOOK_TOKEN',
          },
        },
      },
    ]);
    expect(submitted?.envSecretResourceVersion).toBe('22');
  });

  test('preserves clusterResourceVersion and envSecretResourceVersion after YAML drop in edit mode', async ({
    worker,
  }) => {
    let submitted: AppBundleSchema | undefined;
    const app = produce(baseApp, (draft) => {
      draft.app.metadata.name = 'fit-dev';
      draft.clusterResourceVersion = '15';
      draft.envSecretResourceVersion = '28';
    });

    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () =>
        orpcEventStreamResponse([[app]]),
      ),
      http.post('*/api/app/rpc/apps/update', async ({ request }) => {
        submitted = appBundleSchema.parse(await readOrpcInput(request));
        return orpcJsonResponse({ success: true });
      }),
    );

    const user = userEvent.setup();
    await renderWithProviders(<Apps />);
    await user.click(page.getByText('fit-dev', { exact: true }));

    const droppedManifest = produce(baseAppManifest, (draft) => {
      draft.metadata.name = 'fit-dev';
      draft.spec.image = 'fit:dropped';
    });
    const yamlFile = new File([YAML.stringify(droppedManifest)], 'app.yaml', {
      type: 'text/yaml',
    });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(yamlFile);

    const dropArea = page.getByTestId('app-drop-area').element();
    dropArea.dispatchEvent(
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }),
    );
    await user.click(page.getByRole('button', { name: 'Use values' }));
    await user.click(page.getByRole('button', { name: 'Update', exact: true }));

    await expect.poll(() => submitted).toBeDefined();
    expect(submitted?.clusterResourceVersion).toBe('15');
    expect(submitted?.envSecretResourceVersion).toBe('28');
    expect(submitted?.app.spec.image).toBe('fit:dropped');
  });

  test('cancels a pending Reveal all when an individual row is hidden', async ({
    worker,
  }) => {
    let resolveRevealAll: ((value: Response) => void) | undefined;
    const app = produce(baseApp, (draft) => {
      draft.app.metadata.name = 'fit-dev';
      draft.clusterResourceVersion = '11';
      draft.envSecretResourceVersion = '22';
      draft.app.spec.envVariables = [
        {
          name: 'HEALTH_WEBHOOK_TOKEN',
          valueFrom: {
            secretKeyRef: {
              name: 'fit-dev-env',
              key: 'HEALTH_WEBHOOK_TOKEN',
            },
          },
        },
        {
          name: 'TZ',
          valueFrom: {
            secretKeyRef: {
              name: 'fit-dev-env',
              key: 'TZ',
            },
          },
        },
      ];
    });

    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () =>
        orpcEventStreamResponse([[app]]),
      ),
      http.post('*/api/app/rpc/apps/getEnvVariableValue', () =>
        orpcJsonResponse({ value: 'live-webhook-token' }),
      ),
      http.post('*/api/app/rpc/apps/getEnvVariableValues', () => {
        return new Promise<Response>((resolve) => {
          resolveRevealAll = resolve;
        });
      }),
    );

    const user = userEvent.setup();
    await renderWithProviders(<Apps />);
    await user.click(page.getByText('fit-dev', { exact: true }));

    const tokenInput = page.getByLabelText('Value for HEALTH_WEBHOOK_TOKEN');
    const tzInput = page.getByLabelText('Value for TZ');

    // Reveal one row first
    await user.click(
      page.getByRole('button', {
        name: 'Reveal value for HEALTH_WEBHOOK_TOKEN',
      }),
    );
    await expect.element(tokenInput).toHaveAttribute('type', 'text');
    await expect.element(tokenInput).toHaveValue('live-webhook-token');

    // Start Reveal all (deferred), then hide that row before the bulk response resolves
    await user.click(page.getByRole('button', { name: 'Reveal all' }));
    await user.click(
      page.getByRole('button', { name: 'Hide value for HEALTH_WEBHOOK_TOKEN' }),
    );
    await expect.element(tokenInput).toHaveAttribute('type', 'password');

    // Resolving the stale bulk request must NOT re-reveal the hidden row
    resolveRevealAll?.(
      orpcJsonResponse({
        values: {
          HEALTH_WEBHOOK_TOKEN: 'live-webhook-token',
          TZ: 'America/Recife',
        },
      }),
    );
    await expect
      .poll(() =>
        page.getByRole('button', { name: 'Reveal all' }).element().hasAttribute('disabled'),
      )
      .toBe(false);
    await expect.element(tokenInput).toHaveAttribute('type', 'password');
    await expect.element(tzInput).toHaveAttribute('type', 'password');
  });
});
