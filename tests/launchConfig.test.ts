import { describe, expect, it } from 'vitest';
import {
  defaultCredentialVar,
  normalizeEnvKey,
  parseLaunchEnvironments,
  parseSettingsEnvironments,
} from '../src/core/launchConfig';

describe('normalizeEnvKey and defaultCredentialVar', () => {
  it('builds upper snake case keys', () => {
    expect(normalizeEnvKey('sandbox-dk')).toBe('SANDBOX_DK');
    expect(normalizeEnvKey('MyProdEnv')).toBe('MY_PROD_ENV');
    expect(normalizeEnvKey('  CRONUS Production  ')).toBe('CRONUS_PRODUCTION');
    expect(normalizeEnvKey('---')).toBe('DEFAULT');
  });

  it('builds default variable names', () => {
    expect(defaultCredentialVar('CLIENT_SECRET', 'SANDBOX_DK')).toBe('BCDEPLOY_SANDBOX_DK_CLIENT_SECRET');
    expect(defaultCredentialVar('CLIENT_ID', 'PROD')).toBe('BCDEPLOY_PROD_CLIENT_ID');
    expect(defaultCredentialVar('TENANT_ID', 'PROD')).toBe('BCDEPLOY_PROD_TENANT_ID');
  });
});

describe('parseLaunchEnvironments', () => {
  it('parses AL configurations with comments and trailing commas', () => {
    const text = `{
      // Launch configs
      "version": "0.2.0",
      "configurations": [
        {
          "type": "al",
          "name": "Sandbox DK",
          "environmentName": "SANDBOX-DK",
          "environmentType": "Sandbox",
          "tenantId": "11111111-1111-1111-1111-111111111111",
          "clientId": "22222222-2222-2222-2222-222222222222",
          "clientSecret": "\${env:BCDEPLOY_SANDBOX_DK_CLIENT_SECRET}",
        },
        { "type": "node", "name": "Not AL", "program": "server.js" },
        { "type": "al", "name": "No environment" },
      ],
    }`;
    const envs = parseLaunchEnvironments(text, '/ws/.vscode/launch.json', '/ws');
    expect(envs).toHaveLength(1);
    const env = envs[0];
    expect(env.profileName).toBe('Sandbox DK');
    expect(env.environmentName).toBe('SANDBOX-DK');
    expect(env.environmentType).toBe('Sandbox');
    expect(env.envKey).toBe('SANDBOX_DK');
    expect(env.tenantIdRef).toBe('11111111-1111-1111-1111-111111111111');
    expect(env.clientIdRef).toBe('22222222-2222-2222-2222-222222222222');
    expect(env.secretRef).toBe('${env:BCDEPLOY_SANDBOX_DK_CLIENT_SECRET}');
    expect(env.source).toBe('launch');
    expect(env.sourceFile).toBe('/ws/.vscode/launch.json');
    expect(env.workspaceFolder).toBe('/ws');
    expect(env.id).toBe('launch::/ws::Sandbox DK');
  });

  it('supports bcDeploy fields nested in a launch configuration', () => {
    const text = JSON.stringify({
      configurations: [
        {
          type: 'al',
          name: 'Production',
          environmentName: 'PROD',
          bcDeploy: {
            name: 'Production profile',
            environmentType: 'Production',
            envKey: 'prod-eu',
            tenantIdVar: 'MY_TENANT',
            clientIdVar: 'MY_CLIENT',
            clientSecretVar: 'MY_SECRET',
          },
        },
        {
          type: 'bcdeploy',
          name: 'Settings-only config',
          environment: 'SANDBOX',
          clientSecretEnv: 'ALT_SECRET',
        },
      ],
    });
    const envs = parseLaunchEnvironments(text, '/ws/sub/.vscode/launch.json', '/ws/sub');
    expect(envs).toHaveLength(2);
    expect(envs[0]).toMatchObject({
      profileName: 'Production',
      environmentName: 'PROD',
      environmentType: 'Production',
      envKey: 'PROD_EU',
      tenantIdVar: 'MY_TENANT',
      clientIdVar: 'MY_CLIENT',
      secretVar: 'MY_SECRET',
    });
    expect(envs[1]).toMatchObject({
      profileName: 'Settings-only config',
      environmentName: 'SANDBOX',
      envKey: 'SANDBOX',
      secretVar: 'ALT_SECRET',
    });
  });

  it('gives duplicate profile names unique ids', () => {
    const text = JSON.stringify({
      configurations: [
        { type: 'al', name: 'Same', environmentName: 'ENV1' },
        { type: 'al', name: 'Same', environmentName: 'ENV2' },
        { type: 'al', name: 'Same', environmentName: 'ENV3' },
      ],
    });
    const envs = parseLaunchEnvironments(text, '/ws/.vscode/launch.json', '/ws');
    expect(envs.map((env) => env.id)).toEqual([
      'launch::/ws::Same',
      'launch::/ws::Same#2',
      'launch::/ws::Same#3',
    ]);
    expect(envs.map((env) => env.environmentName)).toEqual(['ENV1', 'ENV2', 'ENV3']);
  });

  it('returns nothing for invalid or unrelated launch files', () => {
    expect(parseLaunchEnvironments('{ not json', '/ws/.vscode/launch.json', '/ws')).toEqual([]);
    expect(parseLaunchEnvironments('{"version":"0.2.0"}', '/ws/.vscode/launch.json', '/ws')).toEqual([]);
    expect(
      parseLaunchEnvironments(
        JSON.stringify({ configurations: [{ type: 'chrome', name: 'Chrome', environmentName: 'X' }] }),
        '/ws/.vscode/launch.json',
        '/ws',
      ),
    ).toEqual([]);
  });

  it('accepts numeric tenant ids and trims strings', () => {
    const text = JSON.stringify({
      configurations: [{ type: 'al', name: '  Trimmed  ', environmentName: ' ENV ', tenantId: 12345 }],
    });
    const envs = parseLaunchEnvironments(text, '/ws/.vscode/launch.json', '/ws');
    expect(envs[0].profileName).toBe('Trimmed');
    expect(envs[0].environmentName).toBe('ENV');
    expect(envs[0].tenantIdRef).toBe('12345');
  });
});

describe('parseSettingsEnvironments', () => {
  it('builds environment specs from settings entries', () => {
    const envs = parseSettingsEnvironments(
      [
        {
          name: 'Test',
          environmentName: 'TEST',
          environmentType: 'Sandbox',
          tenantId: 'tenant',
          clientId: 'client',
          clientSecretVar: 'TEST_SECRET',
        },
        { name: 'Missing env name' },
        'not-an-object',
      ],
      '/ws',
    );
    expect(envs).toHaveLength(1);
    expect(envs[0]).toMatchObject({
      id: 'settings::0::Test',
      profileName: 'Test',
      environmentName: 'TEST',
      environmentType: 'Sandbox',
      tenantIdRef: 'tenant',
      clientIdRef: 'client',
      secretVar: 'TEST_SECRET',
      envKey: 'TEST',
      source: 'settings',
      workspaceFolder: '/ws',
    });
  });

  it('returns an empty list for non-array input', () => {
    expect(parseSettingsEnvironments(undefined, '/ws')).toEqual([]);
    expect(parseSettingsEnvironments({}, '/ws')).toEqual([]);
  });
});
