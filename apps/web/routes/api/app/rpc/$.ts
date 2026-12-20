import { appRouter } from '@/app-orpc/router';
import { RPCHandler } from '@orpc/server/fetch';
import { createFileRoute } from '@tanstack/react-router';

const handler = new RPCHandler(appRouter);

const noStoreRpcPaths = new Set([
  '/api/app/rpc/apps/getEnvVariableValue',
  '/api/app/rpc/apps/getEnvVariableValues',
]);

export function shouldDisableRpcCaching(requestUrl: string) {
  const rawPathname = new URL(requestUrl).pathname;
  let decodedPathname = rawPathname;
  try {
    decodedPathname = decodeURIComponent(rawPathname);
  } catch {
    decodedPathname = rawPathname;
  }
  const normalizedPath = decodedPathname.replace(/\/+$/, '');
  return noStoreRpcPaths.has(normalizedPath);
}

export const Route = createFileRoute('/api/app/rpc/$')({
  server: {
    handlers: {
      ANY: async ({ request }) => {
        const { response } = await handler.handle(request, {
          prefix: '/api/app/rpc',
          context: {},
        });

        if (!response) {
          return new Response('Not found', { status: 404 });
        }

        if (shouldDisableRpcCaching(request.url)) {
          const headers = new Headers(response.headers);
          headers.set('Cache-Control', 'no-store');
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        }

        return response;
      },
    },
  },
});
