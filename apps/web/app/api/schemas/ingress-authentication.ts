import { z } from 'zod';

export const exceptionMethods = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
] as const;

// Interpolate only literal path segments into Traefik rules. No patterns,
// query strings, quoting, encoded separators, empty segments or traversal.
const exception = z.object({
  method: z.enum(exceptionMethods),
  path: z
    .string()
    .max(512)
    .regex(
      /^\/\.?[A-Za-z0-9_~-][A-Za-z0-9._~-]*(\/\.?[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/,
      'Enter an exact path such as /hooks/events',
    ),
});

export const ingressAuthenticationSchema = z
  .object({
    enabled: z.boolean(),
    exceptions: z
      .array(exception)
      .max(32)
      .meta({
        'x-kubernetes-list-type': 'map',
        'x-kubernetes-list-map-keys': ['method', 'path'],
      })
      .optional(),
  })
  .superRefine(({ enabled, exceptions }, ctx) => {
    const seen = new Set<string>();
    exceptions?.forEach(({ method, path }, index) => {
      const key = method + ' ' + path;
      if (!enabled || seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['exceptions', index, 'path'],
          message: enabled
            ? 'Duplicate method and path'
            : 'Enable authentication before adding exceptions',
        });
      }
      seen.add(key);
    });
  })
  .meta({
    description:
      'Require shared login for this host. Exceptions bypass login and must be protected by the app.',
    'x-kubernetes-validations': [
      {
        rule: 'self.enabled || !has(self.exceptions) || size(self.exceptions) == 0',
        message: 'Exceptions require authentication to be enabled',
      },
    ],
  });
