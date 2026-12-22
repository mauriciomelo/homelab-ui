import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { produce } from 'immer';
import { http, HttpResponse } from 'msw';
import { describe, expect } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { Apps } from './apps';
import {
  orpcEventStreamResponse,
  test,
  userEvent,
} from '@/test-utils/browser';
import { baseApp } from '@/test-utils/fixtures';

describe('Apps Page', () => {
  test('retains last known apps across live stream retries and recovers on Retry', async ({
    worker,
  }) => {
    await page.viewport(412, 891);
    const user = userEvent.setup();

    const forgejo = produce(baseApp, (draft) => {
      draft.app.metadata.name = 'forgejo';
      draft.app.spec.image = 'codeberg.org/forgejo/forgejo:11';
    });
    const jellyfin = produce(baseApp, (draft) => {
      draft.app.metadata.name = 'jellyfin';
      draft.app.spec.image = 'lscr.io/linuxserver/jellyfin:latest';
    });

    let streamPhase: 'initial' | 'failing' | 'recovered' = 'initial';
    let failedAttempts = 0;

    worker.use(
      http.post('*/api/app/rpc/apps/watchApps', () => {
        if (streamPhase === 'initial') {
          return orpcEventStreamResponse([[forgejo]]);
        }
        if (streamPhase === 'failing') {
          failedAttempts += 1;
          return new Response(null, { status: 500 });
        }
        return orpcEventStreamResponse([[forgejo, jellyfin]]);
      }),
      http.get('https://cdn.simpleicons.org/:name', () => HttpResponse.error()),
    );

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: 2,
          retryDelay: 10,
        },
      },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <Apps />
      </QueryClientProvider>,
    );

    await expect.element(page.getByText('forgejo')).toBeVisible();

    streamPhase = 'failing';
    await queryClient.refetchQueries({ queryKey: ['watch-apps'] });

    await expect.poll(() => failedAttempts).toBe(3);
    await expect
      .element(
        page.getByText('Live updates interrupted. Showing last known apps.'),
      )
      .toBeVisible();
    await expect.element(page.getByText('forgejo')).toBeVisible();

    streamPhase = 'recovered';
    await user.click(page.getByRole('button', { name: 'Retry' }));

    await expect.element(page.getByText('jellyfin')).toBeVisible();
    await expect
      .element(
        page.getByText('Live updates interrupted. Showing last known apps.'),
      )
      .not.toBeInTheDocument();
  });
});
