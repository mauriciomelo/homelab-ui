import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import { baseAppBundle, storedVariable } from '@/test-utils/fixtures';
import { toManifests } from './app-k8s-adapter';
import {
  appBundleReadSchema,
  appBundleSchema,
  appCrdSchema,
  appSchema,
} from './schemas';
import { toKubernetesJsonSchema } from './schemas/kubernetes-schema-compatibility';

describe('App environment variables', () => {
  it('accepts new values only on submission', () => {
    const input = produce(baseAppBundle, (draft) => {
      draft.app.spec.envVariables = [{ name: 'REGION', value: 'west' }];
    });
    expect(appBundleSchema.safeParse(input).success).toBe(true);
    expect(appBundleReadSchema.safeParse(input).success).toBe(false);
    expect(appSchema.safeParse(input.app).success).toBe(false);
    expect(appCrdSchema.safeParse(input.app).success).toBe(false);
  });

  it('requires valueFrom and omits value in the installed CRD schema', () => {
    const schema = toKubernetesJsonSchema(appCrdSchema);
    const items = schema.properties?.spec.properties?.envVariables.items;
    expect(items).toMatchObject({ required: ['name', 'valueFrom'] });
    expect(items).not.toHaveProperty('properties.value');
  });

  it('passes managed and AuthClient references through to the Deployment', () => {
    const stored = produce(baseAppBundle, (draft) => {
      draft.app.spec.envVariables = [
        storedVariable(draft.app.metadata.name, 'REGION'),
        {
          name: 'CLIENT_ID',
          valueFrom: { secretKeyRef: { name: 'sso', key: 'client-id' } },
        },
      ];
    });
    const { app } = appBundleReadSchema.parse(stored);
    const { deployment } = toManifests(app);
    expect(deployment.spec.template.spec.containers[0].env).toEqual(
      stored.app.spec.envVariables,
    );
  });
});
