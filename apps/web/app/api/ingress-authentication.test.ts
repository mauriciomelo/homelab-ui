import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { baseAppManifest } from '@/test-utils/fixtures';
import { appSchema } from './schemas';
import { toManifests } from './app-k8s-adapter';
import { ingressAuthenticationSchema } from './schemas/ingress-authentication';

const protectedApp = produce(baseAppManifest, (draft) => {
  draft.spec.ingress.authentication = { enabled: true };
});

describe('shared login', () => {
  it('keeps existing ingresses unchanged without authentication', () => {
    const { ingress, exceptionRoute } = toManifests(baseAppManifest);
    expect(ingress.metadata.annotations).toEqual({});
    expect(ingress.spec.tls).toBeUndefined();
    expect(exceptionRoute).toBeUndefined();
  });

  it('uses the cluster middleware on the whole HTTPS host', () => {
    const { ingress, exceptionRoute } = toManifests(
      protectedApp,
      'example.org',
      'system-login@kubernetescrd',
    );
    expect(ingress.metadata.annotations).toMatchObject({
      'traefik.ingress.kubernetes.io/router.middlewares':
        'system-login@kubernetescrd',
      'traefik.ingress.kubernetes.io/router.entrypoints': 'websecure',
    });
    expect(ingress.spec.tls).toEqual([{ hosts: ['my-app.example.org'] }]);
    expect(exceptionRoute).toBeUndefined();
    expect(() => toManifests(protectedApp, 'example.org', '')).toThrow();
  });

  it.each([
    '/',
    'relative',
    '//host',
    '/a//b',
    '/a/',
    '/api/*',
    '/user/{id}',
    '/a/../b',
    '/a/./b',
    '/..',
    '/.',
    '/a%2fb',
    '/x?q',
    '/x#frag',
    '/x`) || PathPrefix(`/',
  ])('rejects a nonliteral path %s', (path) => {
    expect(
      ingressAuthenticationSchema.safeParse({
        enabled: true,
        exceptions: [{ method: 'POST', path }],
      }).success,
    ).toBe(false);
  });

  it('accepts literal discovery endpoints', () => {
    expect(
      ingressAuthenticationSchema.safeParse({
        enabled: true,
        exceptions: [{ method: 'GET', path: '/.well-known/webfinger' }],
      }).success,
    ).toBe(true);
  });

  it('rejects disabled, duplicate or missing-method exceptions', () => {
    const rule = { method: 'POST', path: '/events' };
    for (const value of [
      { enabled: false, exceptions: [rule] },
      { enabled: true, exceptions: [rule, rule] },
      { enabled: true, exceptions: [{ path: '/events' }] },
      { enabled: true, exceptions: [{ ...rule, method: '*' }] },
    ]) {
      expect(ingressAuthenticationSchema.safeParse(value).success).toBe(false);
    }
  });

  it('generates only the declared methods for this host and named port', () => {
    const app = produce(protectedApp, (draft) => {
      draft.spec.ingress.authentication = {
        enabled: true,
        exceptions: [
          { method: 'POST', path: '/hooks/events' },
          { method: 'PUT', path: '/hooks/events' },
        ],
      };
    });
    const { ingress, exceptionRoute } = toManifests(
      appSchema.parse(app),
      'example.org',
    );
    expect(
      ingress.metadata.annotations[
        'traefik.ingress.kubernetes.io/router.middlewares'
      ],
    ).toBe('tesselar-system-shared-login@kubernetescrd');
    expect(exceptionRoute?.spec).toEqual({
      entryPoints: ['websecure'],
      tls: {},
      routes: ['POST', 'PUT'].map((method) => ({
        kind: 'Rule',
        match:
          'Host(`my-app.example.org`) && Path(`/hooks/events`) && Method(`' +
          method +
          '`)',
        priority: 200,
        services: [{ name: 'my-app', port: 'http' }],
      })),
    });
  });
});
