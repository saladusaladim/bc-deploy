import { describe, expect, it } from 'vitest';
import {
  resolveEnvironmentCredentials,
  type CredentialContext,
} from '../src/core/credentials';
import type { EnvironmentConfig } from '../src/core/types';

function spec(overrides: Partial<EnvironmentConfig> = {}): EnvironmentConfig {
  return {
    id: 'env-1',
    profileName: 'Sandbox',
    environmentName: 'SANDBOX',
    workspaceFolder: '/ws',
    source: 'launch',
    envKey: 'SANDBOX',
    credentialIssues: [],
    credentialWarnings: [],
    ...overrides,
  };
}

function context(overrides: Partial<CredentialContext> = {}): CredentialContext {
  return {
    dotenvSources: [],
    processEnv: {},
    defaultEnvFile: '/ws/.env.bcdeploy',
    defaultEnvFileLabel: '.env.bcdeploy',
    ...overrides,
  };
}

describe('resolveEnvironmentCredentials', () => {
  it('uses default per-environment variables when no explicit fields exist', async () => {
    const resolved = await resolveEnvironmentCredentials(
      spec({ envKey: 'SANDBOX_DK' }),
      context({
        dotenvSources: [
          {
            filePath: '/ws/.env.bcdeploy',
            label: '.env.bcdeploy',
            values: {
              BCDEPLOY_SANDBOX_DK_TENANT_ID: 'tenant-1',
              BCDEPLOY_SANDBOX_DK_CLIENT_ID: 'client-1',
              BCDEPLOY_SANDBOX_DK_CLIENT_SECRET: 'secret-1',
            },
          },
        ],
      }),
    );
    expect(resolved.credentialIssues).toEqual([]);
    expect(resolved.tenantId).toBe('tenant-1');
    expect(resolved.clientId).toBe('client-1');
    expect(resolved.clientSecret).toBe('secret-1');
    expect(resolved.secretSource).toBe('.env.bcdeploy');
    expect(resolved.secretEnvFile).toBe('/ws/.env.bcdeploy');
    expect(resolved.secretEnvVar).toBe('BCDEPLOY_SANDBOX_DK_CLIENT_SECRET');
  });

  it('resolves different client IDs and secrets per environment', async () => {
    const ctx = context({
      dotenvSources: [
        {
          filePath: '/ws/.env.bcdeploy',
          label: '.env.bcdeploy',
          values: { SECRET_A: 'secret-a', SECRET_B: 'secret-b' },
        },
      ],
    });
    const a = await resolveEnvironmentCredentials(
      spec({ envKey: 'A', tenantIdRef: 'tenant', clientIdRef: 'client-a', secretRef: '${env:SECRET_A}' }),
      ctx,
    );
    const b = await resolveEnvironmentCredentials(
      spec({ envKey: 'B', tenantIdRef: 'tenant', clientIdRef: 'client-b', secretVar: 'SECRET_B' }),
      ctx,
    );
    expect(a).toMatchObject({ tenantId: 'tenant', clientId: 'client-a', clientSecret: 'secret-a' });
    expect(b).toMatchObject({ tenantId: 'tenant', clientId: 'client-b', clientSecret: 'secret-b' });
    expect(a.credentialIssues).toEqual([]);
    expect(b.credentialIssues).toEqual([]);
  });

  it('prefers .env sources in order over the process environment', async () => {
    const resolved = await resolveEnvironmentCredentials(
      spec({ tenantIdRef: 't', clientIdRef: 'c', secretVar: 'SECRET' }),
      context({
        dotenvSources: [
          { filePath: '/ws/.env.bcdeploy', label: '.env.bcdeploy', values: { SECRET: 'from-local', ALSO: 'local' } },
          { filePath: '/root/.env', label: 'root .env', values: { SECRET: 'from-root' } },
        ],
        processEnv: { SECRET: 'from-process' },
      }),
    );
    expect(resolved.clientSecret).toBe('from-local');
    expect(resolved.secretSource).toBe('.env.bcdeploy');

    const fromProcess = await resolveEnvironmentCredentials(
      spec({ tenantIdRef: 't', clientIdRef: 'c', secretVar: 'PROCESS_ONLY' }),
      context({
        dotenvSources: [{ filePath: '/ws/.env.bcdeploy', label: '.env.bcdeploy', values: {} }],
        processEnv: { PROCESS_ONLY: 'process-secret' },
      }),
    );
    expect(fromProcess.clientSecret).toBe('process-secret');
    expect(fromProcess.secretSource).toBe('process environment');
    expect(fromProcess.credentialIssues).toEqual([]);
  });

  it('prefers explicit variable names over literal values in references', async () => {
    const resolved = await resolveEnvironmentCredentials(
      spec({ secretVar: 'EXPLICIT_SECRET', secretRef: 'literal-ignored' }),
      context({
        dotenvSources: [{ filePath: '/ws/.env.bcdeploy', label: '.env.bcdeploy', values: { EXPLICIT_SECRET: 'var-secret' } }],
      }),
    );
    expect(resolved.clientSecret).toBe('var-secret');
    expect(resolved.secretFromLiteral).toBe(false);
  });

  it('does not fall back when an explicit variable or reference is unresolved', async () => {
    const explicitVar = await resolveEnvironmentCredentials(
      spec({ tenantIdRef: 't', clientIdRef: 'c', secretVar: 'MISSING_SECRET' }),
      context({
        dotenvSources: [
          {
            filePath: '/ws/.env.bcdeploy',
            label: '.env.bcdeploy',
            values: { BCDEPLOY_SANDBOX_CLIENT_SECRET: 'fallback-should-not-be-used' },
          },
        ],
      }),
    );
    expect(explicitVar.clientSecret).toBeUndefined();
    expect(explicitVar.credentialIssues.join(' ')).toContain('MISSING_SECRET');

    const explicitEnvRef = await resolveEnvironmentCredentials(
      spec({ secretRef: '${env:MISSING_REF}' }),
      context({
        dotenvSources: [
          { filePath: '/ws/.env.bcdeploy', label: '.env.bcdeploy', values: { BCDEPLOY_SANDBOX_CLIENT_SECRET: 'nope' } },
        ],
      }),
    );
    expect(explicitEnvRef.clientSecret).toBeUndefined();
    expect(explicitEnvRef.credentialIssues.join(' ')).toContain('MISSING_REF');
  });

  it('reads ${secret:KEY} from SecretStorage', async () => {
    const stored: Record<string, string> = { 'bcdeploy.prod.clientSecret': 'vault-secret' };
    const resolved = await resolveEnvironmentCredentials(
      spec({ tenantIdRef: 't', clientIdRef: 'c', secretRef: '${secret:bcdeploy.prod.clientSecret}' }),
      context({ getSecret: async (key) => stored[key] }),
    );
    expect(resolved.clientSecret).toBe('vault-secret');
    expect(resolved.secretStorageKey).toBe('bcdeploy.prod.clientSecret');
    expect(resolved.secretSource).toContain('SecretStorage');
    expect(resolved.credentialIssues).toEqual([]);
  });

  it('reports a missing SecretStorage value', async () => {
    const resolved = await resolveEnvironmentCredentials(
      spec({ tenantIdRef: 't', clientIdRef: 'c', secretRef: '${secret:missing.key}' }),
      context({ getSecret: async () => undefined }),
    );
    expect(resolved.clientSecret).toBeUndefined();
    expect(resolved.secretStorageKey).toBe('missing.key');
    expect(resolved.credentialIssues.join(' ')).toContain('missing.key');
  });

  it('flags literal secrets with a warning but still resolves them', async () => {
    const resolved = await resolveEnvironmentCredentials(
      spec({ tenantIdRef: 't', clientIdRef: 'c', secretRef: 'plain-literal' }),
      context(),
    );
    expect(resolved.clientSecret).toBe('plain-literal');
    expect(resolved.secretFromLiteral).toBe(true);
    expect(resolved.secretSource).toBe('launch configuration (literal)');
    expect(resolved.credentialWarnings.join(' ')).toContain('launch configuration');
  });

  it('rejects unsupported expression syntax', async () => {
    const resolved = await resolveEnvironmentCredentials(
      spec({ tenantIdRef: 't', clientIdRef: 'c', secretRef: '${vault:whatever}' }),
      context(),
    );
    expect(resolved.credentialIssues.join(' ')).toContain('unsupported expression');
  });

  it('collects missing tenant, client, and secret issues', async () => {
    const resolved = await resolveEnvironmentCredentials(spec({ envKey: 'EMPTY' }), context());
    expect(resolved.credentialIssues).toHaveLength(3);
    expect(resolved.credentialIssues.join('\n')).toContain('BCDEPLOY_EMPTY_TENANT_ID');
    expect(resolved.credentialIssues.join('\n')).toContain('BCDEPLOY_EMPTY_CLIENT_ID');
    expect(resolved.credentialIssues.join('\n')).toContain('BCDEPLOY_EMPTY_CLIENT_SECRET');
    expect(resolved.tenantId).toBeUndefined();
    expect(resolved.clientId).toBeUndefined();
    expect(resolved.clientSecret).toBeUndefined();
  });

  it('records the default env file as the secret write target when missing', async () => {
    const resolved = await resolveEnvironmentCredentials(
      spec({ tenantIdRef: 't', clientIdRef: 'c', secretVar: 'S' }),
      context({ defaultEnvFile: '/ws/.env.bcdeploy' }),
    );
    expect(resolved.credentialIssues).toHaveLength(1);
    expect(resolved.secretEnvFile).toBe('/ws/.env.bcdeploy');
    expect(resolved.secretEnvVar).toBe('S');
  });
});
