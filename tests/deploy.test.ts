import { describe, expect, it } from 'vitest';
import { MAX_PTE_SIZE_BYTES } from '../src/core/api';
import {
  runDeployment,
  unpublishOldVersionsForApp,
  type DeploymentApi,
  type DeploymentHooks,
  type DeploymentRequest,
} from '../src/core/deploy';
import type {
  AutomationExtension,
  DeploySettings,
  DeploymentSnapshot,
  EnvironmentConfig,
  InstalledApp,
  LocalApp,
  OperationRecord,
  PteUploadRequest,
} from '../src/core/types';

function app(id: string, name: string, version: string, deps: LocalApp['dependencies'] = []): LocalApp {
  return {
    id,
    name,
    publisher: 'Test Publisher',
    version,
    projectDir: `/ws/${name}`,
    manifestPath: `/ws/${name}/app.json`,
    dependencies: deps,
  };
}

function installed(appId: string, name: string, version: string): InstalledApp {
  return { appId, name, publisher: 'Test Publisher', version };
}

function makeEnv(overrides: Partial<EnvironmentConfig> = {}): EnvironmentConfig {
  return {
    id: 'env-1',
    profileName: 'Sandbox DK',
    environmentName: 'SANDBOX',
    environmentType: 'Sandbox',
    workspaceFolder: '/ws',
    source: 'launch',
    envKey: 'SANDBOX',
    tenantId: 'tenant-1',
    clientId: 'client-1',
    clientSecret: 'not-a-real-secret',
    credentialIssues: [],
    credentialWarnings: [],
    ...overrides,
  };
}

function makeSettings(overrides: Partial<DeploySettings> = {}): DeploySettings {
  return {
    checkEnvironmentVersion: true,
    allowDowngrade: false,
    autoInstallExternalDependencies: true,
    includeLocalDependencies: true,
    acceptIsvEula: true,
    unpublishOldVersions: false,
    deploymentSchedule: 'Immediate',
    syncMode: 'Add',
    languageId: 'en-US',
    ...overrides,
  };
}

type QueuedOperation = Partial<OperationRecord> | Error;

class FakeApi implements DeploymentApi {
  installed: InstalledApp[] = [];
  automation: AutomationExtension[] = [];
  automationError?: Error;
  readonly unpublishErrors = new Map<string, Error>();
  readonly uploads: PteUploadRequest[] = [];
  readonly polls: Array<{ environmentName: string; appId: string; operationId: string }> = [];
  readonly unpublishCalls: string[] = [];
  readonly events: string[] = [];
  readonly responses = new Map<string, QueuedOperation[]>();
  private counter = 0;

  queue(appId: string, ...responses: QueuedOperation[]): void {
    this.responses.set(appId, [...responses]);
  }

  async listInstalledApps(environmentName: string): Promise<InstalledApp[]> {
    this.events.push(`list:${environmentName}`);
    return this.installed.map((item) => ({ ...item }));
  }

  async uploadPte(request: PteUploadRequest): Promise<OperationRecord> {
    this.events.push(`upload:${request.appId}`);
    this.uploads.push(request);
    const next = this.responses.get(request.appId)?.shift();
    if (next instanceof Error) {
      throw next;
    }
    this.counter += 1;
    const operation = { id: `op-${this.counter}`, status: 'succeeded', ...(next ?? {}) };
    return { ...operation, status: operation.status.toLowerCase() };
  }

  async getAppOperation(environmentName: string, appId: string, operationId: string): Promise<OperationRecord> {
    this.events.push(`poll:${appId}`);
    this.polls.push({ environmentName, appId, operationId });
    const next = this.responses.get(appId)?.shift();
    if (next instanceof Error) {
      throw next;
    }
    if (!next && !this.responses.has(appId)) {
      throw new Error(`No poll response queued for ${appId}`);
    }
    const operation = { status: 'succeeded', ...(next ?? {}), id: operationId };
    return { ...operation, status: operation.status.toLowerCase() };
  }

  async listAutomationExtensions(): Promise<AutomationExtension[]> {
    this.events.push('listAutomation');
    if (this.automationError) {
      throw this.automationError;
    }
    return this.automation.map((item) => ({ ...item }));
  }

  async unpublishExtensionVersion(_environmentName: string, packageId: string): Promise<void> {
    this.events.push(`unpublish:${packageId}`);
    this.unpublishCalls.push(packageId);
    const error = this.unpublishErrors.get(packageId);
    if (error) {
      throw error;
    }
  }
}

function makeHooks(options: { failPackagingFor?: string; readFile?: () => Promise<Uint8Array> } = {}): {
  hooks: DeploymentHooks;
  packageCalls: string[];
  updates: DeploymentSnapshot[];
  logs: string[];
} {
  let clock = Date.parse('2026-03-01T08:00:00.000Z');
  const packageCalls: string[] = [];
  const updates: DeploymentSnapshot[] = [];
  const logs: string[] = [];
  const hooks: DeploymentHooks = {
    packageApp: async (target) => {
      packageCalls.push(target.id);
      if (options.failPackagingFor === target.id) {
        throw new Error('AL compiler failed');
      }
      return `/out/${target.name}_${target.version}.app`;
    },
    readFile: options.readFile ?? (async () => new Uint8Array(2048)),
    sleep: async (milliseconds) => {
      clock += milliseconds;
    },
    now: () => clock,
    onUpdate: (snapshot) => updates.push(snapshot),
    log: (line) => logs.push(line),
  };
  return { hooks, packageCalls, updates, logs };
}

function request(
  selectedApps: LocalApp[],
  allLocalApps: LocalApp[],
  overrides: Partial<DeploymentRequest> = {},
): DeploymentRequest {
  return {
    runId: 'run-1',
    env: makeEnv(),
    selectedApps,
    allLocalApps,
    settings: makeSettings(),
    envLabel: 'Sandbox DK',
    ...overrides,
  };
}

describe('runDeployment happy paths', () => {
  const lib = app('lib', 'Lib', '1.2.0.0');
  const main = app('main', 'Main', '2.0.0.0', [{ id: 'lib', name: 'Lib', version: '1.2.0.0' }]);

  it('packages all apps first, deploys dependencies first, and waits for each install', async () => {
    const api = new FakeApi();
    api.queue(
      'lib',
      { id: 'op-lib', status: 'InProgress' },
      { status: 'InProgress' },
      { status: 'Succeeded', targetAppVersion: '1.2.0.0' },
    );
    api.queue('main', { id: 'op-main', status: 'Succeeded', targetAppVersion: '2.0.0.0' });
    const { hooks, packageCalls, updates, logs } = makeHooks();

    const result = await runDeployment(request([main], [main, lib]), api, hooks);

    expect(result.status).toBe('succeeded');
    expect(result.error).toBeUndefined();
    expect(result.steps.map((step) => [step.name, step.role, step.order, step.status])).toEqual([
      ['Lib', 'dependency', 1, 'succeeded'],
      ['Main', 'requested', 2, 'succeeded'],
    ]);
    expect(result.steps[0].message).toContain('Installed 1.2.0.0');
    expect(result.steps[0].operationId).toBe('op-lib');
    expect(result.steps[1].message).toContain('Installed 2.0.0.0');
    expect(packageCalls).toEqual(['lib', 'main']);
    // Packaging finishes for both apps before the first upload. Main uploads only after Lib's polling succeeds.
    expect(api.events).toEqual([
      'list:SANDBOX',
      'upload:lib',
      'poll:lib',
      'poll:lib',
      'upload:main',
    ]);
    expect(api.uploads.map((upload) => upload.fileName)).toEqual(['Lib_1.2.0.0.app', 'Main_2.0.0.0.app']);
    expect(api.uploads.every((upload) => upload.environmentName === 'SANDBOX')).toBe(true);
    expect(api.uploads[1]).toMatchObject({
      deploymentSchedule: 'Immediate',
      syncMode: 'Add',
      languageId: 'en-US',
      acceptIsvEula: true,
      installOrUpdateNeededDependencies: true,
    });
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.some((snapshot) => snapshot.status === 'running')).toBe(true);
    expect(updates[0].steps).toHaveLength(2);
    expect(logs.some((line) => line.includes('Deployment finished'))).toBe(true);
    expect(result.logs.some((line) => line.startsWith('['))).toBe(true);
    expect(result.startedAt).toBe('2026-03-01T08:00:00.000Z');
    // Two 3-second polls were needed before Lib reported success.
    expect(result.finishedAt).toBe('2026-03-01T08:00:06.000Z');
  });

  it('skips apps that are already current and does not package or upload them', async () => {
    const api = new FakeApi();
    api.installed = [installed('main', 'Main', '2.0.0.0')];
    const { hooks, packageCalls } = makeHooks();

    const result = await runDeployment(request([main], [main]), api, hooks);

    expect(result.status).toBe('succeeded');
    expect(result.steps[0]).toMatchObject({ status: 'skipped', name: 'Main' });
    expect(result.steps[0].message).toContain('already installed');
    expect(packageCalls).toEqual([]);
    expect(api.events).toEqual(['list:SANDBOX']);
    expect(result.logs.join('\n')).toContain('All selected extensions are already current');
  });

  it('deploys a current app when the environment version check is disabled', async () => {
    const api = new FakeApi();
    api.installed = [installed('main', 'Main', '2.0.0.0')];
    const { hooks } = makeHooks();

    const result = await runDeployment(
      request([main], [main], { settings: makeSettings({ checkEnvironmentVersion: false }) }),
      api,
      hooks,
    );

    expect(result.status).toBe('succeeded');
    expect(result.steps[0].status).toBe('succeeded');
    expect(api.uploads).toHaveLength(1);
  });

  it('does not include local dependencies when includeLocalDependencies is off', async () => {
    const api = new FakeApi();
    api.installed = [installed('lib', 'Lib', '1.2.0.0'), installed('main', 'Main', '1.0.0.0')];
    const { hooks, packageCalls } = makeHooks();

    const result = await runDeployment(
      request([main], [main, lib], { settings: makeSettings({ includeLocalDependencies: false }) }),
      api,
      hooks,
    );

    expect(result.status).toBe('succeeded');
    expect(result.steps.map((step) => step.name)).toEqual(['Main']);
    expect(packageCalls).toEqual(['main']);
    expect(api.events).not.toContain('upload:lib');
  });

  it('allows a downgrade when configured and logs a warning', async () => {
    const api = new FakeApi();
    api.installed = [installed('main', 'Main', '5.0.0.0')];
    const { hooks } = makeHooks();

    const result = await runDeployment(
      request([main], [main], { settings: makeSettings({ allowDowngrade: true }) }),
      api,
      hooks,
    );

    expect(result.status).toBe('succeeded');
    expect(result.logs.join('\n')).toContain('will replace the newer installed version 5.0.0.0');
    expect(api.uploads).toHaveLength(1);
  });
});

describe('runDeployment preflight failures', () => {
  const lib = app('lib', 'Lib', '1.2.0.0');
  const main = app('main', 'Main', '2.0.0.0', [{ id: 'lib', name: 'Lib', version: '1.2.0.0' }]);

  it('fails before any API call when the EULA is not accepted', async () => {
    const api = new FakeApi();
    const { hooks, packageCalls } = makeHooks();
    const result = await runDeployment(
      request([main], [main, lib], { settings: makeSettings({ acceptIsvEula: false }) }),
      api,
      hooks,
    );
    expect(result.status).toBe('failed');
    expect(result.error).toContain('EULA');
    expect(api.events).toEqual([]);
    expect(packageCalls).toEqual([]);
    expect(result.finishedAt).toBeDefined();
  });

  it('fails before any API call for an empty selection', async () => {
    const api = new FakeApi();
    const { hooks } = makeHooks();
    const result = await runDeployment(request([], [main]), api, hooks);
    expect(result.status).toBe('failed');
    expect(result.error).toContain('Select at least one extension');
    expect(api.events).toEqual([]);
  });

  it('fails before any API call when local dependencies form a cycle', async () => {
    const a = app('a', 'Alpha', '1.0.0.0', [{ id: 'b' }]);
    const b = app('b', 'Beta', '1.0.0.0', [{ id: 'a' }]);
    const api = new FakeApi();
    const { hooks } = makeHooks();
    const result = await runDeployment(request([a], [a, b]), api, hooks);
    expect(result.status).toBe('failed');
    expect(result.error).toContain('Dependency cycle detected: Alpha -> Beta -> Alpha');
    expect(api.events).toEqual([]);
  });

  it('blocks a local dependency whose local version is too low', async () => {
    const oldLib = app('lib', 'Lib', '1.0.0.0');
    const api = new FakeApi();
    const { hooks } = makeHooks();
    const result = await runDeployment(request([main], [main, oldLib]), api, hooks);
    expect(result.status).toBe('failed');
    expect(result.error).toContain('Main requires local extension Lib 1.2.0.0');
    expect(result.steps.every((step) => step.status === 'blocked')).toBe(true);
    expect(api.uploads).toEqual([]);
  });

  it('blocks deploying a version older than the installed version unless downgrades are allowed', async () => {
    const api = new FakeApi();
    api.installed = [installed('main', 'Main', '3.0.0.0'), installed('lib', 'Lib', '1.2.0.0')];
    const { hooks, packageCalls } = makeHooks();
    const result = await runDeployment(request([main], [main, lib]), api, hooks);
    expect(result.status).toBe('failed');
    expect(result.error).toContain('newer than local version 2.0.0.0');
    expect(packageCalls).toEqual([]);
    expect(api.uploads).toEqual([]);
    expect(result.steps[1].status).toBe('blocked');
  });

  it('blocks missing external dependencies when auto-install is off', async () => {
    const ext = app('ext', 'Ext', '1.0.0.0', [{ id: 'external-lib', name: 'External Lib', version: '2.0.0.0' }]);
    const api = new FakeApi();
    const { hooks } = makeHooks();
    const result = await runDeployment(
      request([ext], [ext], { settings: makeSettings({ autoInstallExternalDependencies: false }) }),
      api,
      hooks,
    );
    expect(result.status).toBe('failed');
    expect(result.error).toContain('Ext needs External Lib 2.0.0.0 is not installed');
    expect(result.error).toContain('Auto-install external dependencies');
    expect(api.uploads).toEqual([]);
  });

  it('blocks future schedules for extensions that are not installed yet', async () => {
    const api = new FakeApi();
    const { hooks, packageCalls } = makeHooks();
    const result = await runDeployment(
      request([main], [main, lib], { settings: makeSettings({ deploymentSchedule: 'NextMinorUpdate' }) }),
      api,
      hooks,
    );
    expect(result.status).toBe('failed');
    expect(result.error).toContain('New extensions must use the Immediate or UpdateWindow schedule');
    expect(packageCalls).toEqual([]);
    expect(api.uploads).toEqual([]);
  });

  it('fails cleanly when installed apps cannot be read', async () => {
    const api = new FakeApi();
    api.listInstalledApps = async () => {
      throw new Error('HTTP 403 Forbidden');
    };
    const { hooks } = makeHooks();
    const result = await runDeployment(request([main], [main]), api, hooks);
    expect(result.status).toBe('failed');
    expect(result.error).toContain('Could not read installed extensions: HTTP 403 Forbidden');
    expect(result.steps[0].status).toBe('blocked');
  });
});

describe('runDeployment upload, polling, and failure handling', () => {
  const lib = app('lib', 'Lib', '1.2.0.0');
  const main = app('main', 'Main', '2.0.0.0', [{ id: 'lib', name: 'Lib', version: '1.2.0.0' }]);

  it('fails the deployment when an upload fails and blocks later steps', async () => {
    const api = new FakeApi();
    api.queue('lib', new Error('HTTP 400 bad package'));
    const { hooks, packageCalls } = makeHooks();

    const result = await runDeployment(request([main], [main, lib]), api, hooks);

    expect(result.status).toBe('failed');
    expect(result.error).toBe('Upload of Lib failed: HTTP 400 bad package');
    expect(result.steps.map((step) => step.status)).toEqual(['failed', 'blocked']);
    expect(result.steps[1].message).toContain('Not deployed because an earlier step did not finish');
    expect(packageCalls).toEqual(['lib', 'main']);
    expect(api.events).toEqual(['list:SANDBOX', 'upload:lib']);
    expect(result.logs.join('\n')).toContain('Deployment failed: Upload of Lib failed');
  });

  it('fails when the install operation reports failure', async () => {
    const api = new FakeApi();
    api.queue(
      'lib',
      { id: 'op-lib', status: 'InProgress' },
      { status: 'Failed', errorMessage: 'Dependency version mismatch' },
    );
    const { hooks } = makeHooks();

    const result = await runDeployment(request([main], [main, lib]), api, hooks);

    expect(result.status).toBe('failed');
    expect(result.error).toContain('Installation of Lib failed: Dependency version mismatch');
    expect(result.error).toContain('(operation op-lib)');
    expect(result.steps[0].status).toBe('failed');
    expect(result.steps[1].status).toBe('blocked');
    expect(api.events).not.toContain('upload:main');
  });

  it('fails when polling throws', async () => {
    const api = new FakeApi();
    api.queue('lib', { id: 'op-lib', status: 'InProgress' }, new Error('network down'));
    const { hooks } = makeHooks();

    const result = await runDeployment(request([main], [main, lib]), api, hooks);

    expect(result.status).toBe('failed');
    expect(result.error).toContain('failed while waiting for operation op-lib: network down');
    expect(api.events).not.toContain('upload:main');
  });

  it('times out polling after the configured timeout', async () => {
    const api = new FakeApi();
    api.queue('lib', { id: 'op-lib', status: 'InProgress' }, { status: 'InProgress' }, { status: 'InProgress' });
    const { hooks } = makeHooks();

    const result = await runDeployment(
      request([main], [main, lib], { pollIntervalMs: 600, pollTimeoutSeconds: 1 }),
      api,
      hooks,
    );

    expect(result.status).toBe('failed');
    expect(result.error).toContain('Timed out after 1 seconds waiting for Lib to install');
    expect(result.error).toContain('Operation ID: op-lib');
    expect(api.polls).toHaveLength(2);
    expect(api.events).not.toContain('upload:main');
  });

  it('treats canceled and skipped operation statuses as failures', async () => {
    for (const status of ['Canceled', 'skipped']) {
      const api = new FakeApi();
      api.queue('lib', { id: 'op-lib', status });
      const { hooks } = makeHooks();
      const result = await runDeployment(request([main], [main, lib]), api, hooks);
      expect(result.status).toBe('failed');
      expect(result.error).toContain(`Installation of Lib failed: Install operation ${status.toLowerCase()}`);
    }
  });

  it('stops before uploading a dependent when the dependency installs below the required version', async () => {
    const api = new FakeApi();
    api.queue('lib', { id: 'op-lib', status: 'Succeeded', targetAppVersion: '1.0.0.0' });
    const { hooks, packageCalls } = makeHooks();

    const result = await runDeployment(request([main], [main, lib]), api, hooks);

    expect(result.status).toBe('failed');
    expect(result.error).toContain('Main needs local extension Lib 1.2.0.0 installed first');
    expect(result.error).toContain('SANDBOX has 1.0.0.0');
    expect(result.steps.map((step) => step.status)).toEqual(['succeeded', 'failed']);
    expect(packageCalls).toEqual(['lib', 'main']);
    expect(api.events).toEqual(['list:SANDBOX', 'upload:lib']);
  });

  it('fails without uploading when packaging fails', async () => {
    const api = new FakeApi();
    const { hooks, packageCalls } = makeHooks({ failPackagingFor: 'main' });

    const result = await runDeployment(request([main], [main, lib]), api, hooks);

    expect(result.status).toBe('failed');
    expect(result.error).toBe('Packaging Main failed: AL compiler failed');
    expect(packageCalls).toEqual(['lib', 'main']);
    expect(result.steps.map((step) => step.status)).toEqual(['blocked', 'failed']);
    expect(api.events).toEqual(['list:SANDBOX']);
  });

  it('rejects empty and oversized packages before uploading', async () => {
    const emptyApi = new FakeApi();
    const empty = await runDeployment(
      request([main], [main]),
      emptyApi,
      makeHooks({ readFile: async () => new Uint8Array(0) }).hooks,
    );
    expect(empty.status).toBe('failed');
    expect(empty.error).toContain('package file is empty'.replace('package file', 'packaged .app file'));
    expect(emptyApi.uploads).toEqual([]);

    const largeApi = new FakeApi();
    const large = await runDeployment(
      request([main], [main]),
      largeApi,
      makeHooks({ readFile: async () => ({ byteLength: MAX_PTE_SIZE_BYTES + 1 }) as unknown as Uint8Array }).hooks,
    );
    expect(large.status).toBe('failed');
    expect(large.error).toContain('50 MB');
    expect(largeApi.uploads).toEqual([]);
  });
});

describe('runDeployment scheduled installs', () => {
  const lib = app('lib', 'Lib', '1.2.0.0');
  const main = app('main', 'Main', '2.0.0.0', [{ id: 'lib', name: 'Lib', version: '1.2.0.0' }]);

  it('returns a scheduled snapshot and does not deploy dependent extensions', async () => {
    const api = new FakeApi();
    api.queue('lib', { id: 'op-lib', status: 'Scheduled' });
    api.queue('main', { id: 'op-main', status: 'Succeeded' });
    const { hooks, packageCalls } = makeHooks();

    const result = await runDeployment(
      request([main], [main, lib], { settings: makeSettings({ deploymentSchedule: 'UpdateWindow' }) }),
      api,
      hooks,
    );

    expect(result.status).toBe('scheduled');
    expect(result.error).toBeUndefined();
    expect(result.steps[0].status).toBe('scheduled');
    expect(result.steps[0].message).toContain('next update window');
    expect(result.steps[1].status).toBe('blocked');
    expect(result.steps[1].message).toContain('Waiting for Lib to be installed');
    expect(result.steps[1].message).toContain('after the install runs in the next update window');
    expect(api.uploads).toHaveLength(1);
    expect(api.uploads[0].deploymentSchedule).toBe('UpdateWindow');
    expect(packageCalls).toEqual(['lib', 'main']);
    expect(result.logs.join('\n')).toContain('Later extensions were not deployed');
  });

  it('shows the next update window time in scheduled step messages when it is known', async () => {
    const api = new FakeApi();
    api.queue('lib', { id: 'op-lib', status: 'Scheduled' });
    const { hooks } = makeHooks();

    const result = await runDeployment(
      request([main], [main, lib], {
        settings: makeSettings({ deploymentSchedule: 'UpdateWindow' }),
        updateInfo: {
          updateWindow: {
            preferredStartTimeUtc: '2026-03-01T22:00:00Z',
            preferredEndTimeUtc: '2026-03-01T23:00:00Z',
          },
        },
      }),
      api,
      hooks,
    );

    expect(result.status).toBe('scheduled');
    expect(result.steps[0].message).toContain('next update window (1 Mar 2026, 22:00–23:00 UTC)');
    expect(result.steps[1].message).toContain(
      'after the install runs in the next update window (1 Mar 2026, 22:00–23:00 UTC)',
    );
  });

  it('still requires credentials-independent preflight and does not schedule new extensions with future schedules', async () => {
    const api = new FakeApi();
    api.installed = [installed('main', 'Main', '1.0.0.0')]; // Root is installed, but Lib is not.
    const { hooks } = makeHooks();
    const result = await runDeployment(
      request([main], [main, lib], { settings: makeSettings({ deploymentSchedule: 'NextMajorUpdate' }) }),
      api,
      hooks,
    );
    expect(result.status).toBe('failed');
    expect(result.error).toContain('Lib is not installed yet');
    expect(api.uploads).toEqual([]);
  });
});

describe('runDeployment step timings and version metadata', () => {
  const lib = app('lib', 'Lib', '1.1.0.0');
  const main = app('main', 'Main', '2.0.0.0', [{ id: 'lib', name: 'Lib', version: '1.1.0.0' }]);

  it('records start and finish times and install versions for succeeded steps', async () => {
    const api = new FakeApi();
    api.installed = [installed('lib', 'Lib', '1.0.0.0')];
    api.queue(
      'lib',
      { id: 'op-lib', status: 'InProgress' },
      { status: 'Succeeded', targetAppVersion: '1.1.0.0' },
    );
    api.queue('main', { id: 'op-main', status: 'Succeeded', targetAppVersion: '2.0.0.0' });
    const { hooks } = makeHooks();

    const result = await runDeployment(request([main], [main, lib]), api, hooks);

    expect(result.status).toBe('succeeded');
    expect(result.finishedAt).toBe('2026-03-01T08:00:03.000Z');
    expect(result.steps[0]).toMatchObject({
      status: 'succeeded',
      previousVersion: '1.0.0.0',
      installedVersion: '1.1.0.0',
      startedAt: '2026-03-01T08:00:00.000Z',
      finishedAt: '2026-03-01T08:00:03.000Z',
    });
    expect(result.steps[1]).toMatchObject({
      status: 'succeeded',
      installedVersion: '2.0.0.0',
      // Packaging for all steps starts at the beginning of the run; the upload waits for Lib.
      startedAt: '2026-03-01T08:00:00.000Z',
      finishedAt: '2026-03-01T08:00:03.000Z',
    });
    expect(result.steps[1].previousVersion).toBeUndefined();
  });

  it('sets finish times on failed and blocked steps', async () => {
    const api = new FakeApi();
    api.queue('lib', new Error('HTTP 400 bad package'));
    const { hooks } = makeHooks();

    const result = await runDeployment(request([main], [main, lib]), api, hooks);

    expect(result.status).toBe('failed');
    expect(result.steps[0].status).toBe('failed');
    expect(result.steps[0].startedAt).toBeDefined();
    expect(result.steps[0].finishedAt).toBe(result.finishedAt);
    expect(result.steps[1].status).toBe('blocked');
    expect(result.steps[1].finishedAt).toBe(result.finishedAt);
  });

  it('sets finish times on scheduled and blocked steps', async () => {
    const api = new FakeApi();
    api.queue('lib', { id: 'op-lib', status: 'Scheduled' });
    const { hooks } = makeHooks();

    const result = await runDeployment(
      request([main], [main, lib], { settings: makeSettings({ deploymentSchedule: 'UpdateWindow' }) }),
      api,
      hooks,
    );

    expect(result.status).toBe('scheduled');
    expect(result.steps[0].status).toBe('scheduled');
    expect(result.steps[0].finishedAt).toBe(result.finishedAt);
    expect(result.steps[1].status).toBe('blocked');
    expect(result.steps[1].finishedAt).toBe(result.finishedAt);
  });

  it('sets a finish time on skipped steps', async () => {
    const api = new FakeApi();
    api.installed = [installed('main', 'Main', '2.0.0.0')];
    const { hooks } = makeHooks();

    const result = await runDeployment(request([main], [main]), api, hooks);

    expect(result.steps[0].status).toBe('skipped');
    expect(result.steps[0].startedAt).toBeUndefined();
    expect(result.steps[0].finishedAt).toBeDefined();
  });
});

describe('cleanup of old versions', () => {
  const main = app('main', 'Main', '2.0.0.0');

  function automationExtension(overrides: Partial<AutomationExtension>): AutomationExtension {
    return {
      packageId: 'pkg',
      id: 'main',
      displayName: 'Main',
      publisher: 'Test Publisher',
      version: '1.0.0.0',
      isInstalled: false,
      publishedAs: 'Tenant',
      ...overrides,
    };
  }

  it('unpublishes only lower, non-installed, tenant-scoped versions of the same app after success', async () => {
    const api = new FakeApi();
    api.installed = [installed('main', 'Main', '1.0.0.0')];
    api.automation = [
      automationExtension({ packageId: 'pkg-old-tenant', version: '1.0.0.0' }),
      automationExtension({ packageId: 'pkg-old-installed', version: '0.9.0.0', isInstalled: true }),
      automationExtension({ packageId: 'pkg-old-global', version: '0.8.0.0', publishedAs: 'Global' }),
      automationExtension({ packageId: 'pkg-old-dev', version: '0.7.0.0', publishedAs: 'DEV' }),
      automationExtension({ packageId: 'pkg-newer', version: '3.0.0.0' }),
      automationExtension({ packageId: 'pkg-current', version: '2.0.0.0' }),
      automationExtension({ packageId: 'pkg-other', id: 'other', displayName: 'Other', version: '0.1.0.0' }),
    ];
    api.queue('main', { id: 'op-main', status: 'Succeeded', targetAppVersion: '2.0.0.0' });
    const { hooks } = makeHooks();

    const result = await runDeployment(
      request([main], [main], { settings: makeSettings({ unpublishOldVersions: true }) }),
      api,
      hooks,
    );

    expect(result.status).toBe('succeeded');
    expect(api.unpublishCalls).toEqual(['pkg-old-tenant']);
    expect(result.steps[0].cleanup).toEqual({
      status: 'done',
      unpublishedVersions: ['1.0.0.0'],
      warnings: [],
    });
    expect(result.logs.join('\n')).toContain('unpublished old version(s) 1.0.0.0');
  });

  it('reports unpublish failures as warnings and keeps the deployment successful', async () => {
    const api = new FakeApi();
    api.automation = [
      automationExtension({ packageId: 'pkg-a', version: '1.0.0.0' }),
      automationExtension({ packageId: 'pkg-b', version: '1.5.0.0' }),
    ];
    api.unpublishErrors.set('pkg-a', new Error('Cannot unpublish the active package.'));
    const { hooks } = makeHooks();

    const result = await runDeployment(
      request([main], [main], { settings: makeSettings({ unpublishOldVersions: true }) }),
      api,
      hooks,
    );

    expect(result.status).toBe('succeeded');
    expect(api.unpublishCalls).toEqual(['pkg-a', 'pkg-b']);
    expect(result.steps[0].cleanup).toMatchObject({
      status: 'warning',
      unpublishedVersions: ['1.5.0.0'],
    });
    expect(result.steps[0].cleanup?.warnings).toHaveLength(1);
    expect(result.steps[0].cleanup?.warnings[0]).toContain('Could not unpublish Main 1.0.0.0');
    expect(result.steps[0].cleanup?.warnings[0]).toContain('Cannot unpublish the active package.');
  });

  it('turns Automation API permission errors into a warning', async () => {
    const api = new FakeApi();
    api.automationError = new Error('HTTP 403 Forbidden');
    const { hooks } = makeHooks();

    const result = await runDeployment(
      request([main], [main], { settings: makeSettings({ unpublishOldVersions: true }) }),
      api,
      hooks,
    );

    expect(result.status).toBe('succeeded');
    expect(result.steps[0].cleanup?.status).toBe('warning');
    expect(result.steps[0].cleanup?.unpublishedVersions).toEqual([]);
    expect(result.steps[0].cleanup?.warnings[0]).toContain('Automation.ReadWrite.All');
    expect(result.steps[0].cleanup?.warnings[0]).toContain('HTTP 403 Forbidden');
  });

  it('does not call the Automation API when cleanup is disabled', async () => {
    const api = new FakeApi();
    const { hooks } = makeHooks();
    const result = await runDeployment(request([main], [main]), api, hooks);
    expect(result.status).toBe('succeeded');
    expect(api.events).not.toContain('listAutomation');
    expect(api.unpublishCalls).toEqual([]);
    expect(result.steps[0].cleanup).toBeUndefined();
  });

  it('unpublishOldVersionsForApp handles only PTE entries and never unpublishes the kept version', async () => {
    const api = new FakeApi();
    api.automation = [
      automationExtension({ packageId: 'keep', version: '4.0.0.0', publishedAs: 'PTE' }),
      automationExtension({ packageId: 'old-1', version: '3.0.0.0', publishedAs: 'PTE' }),
      automationExtension({ packageId: 'old-2', version: '3.5.0.0', publishedAs: 'PerTenant' }),
      automationExtension({ packageId: 'marketplace', version: '1.0.0.0', publishedAs: 'Global' }),
    ];
    const cleanup = await unpublishOldVersionsForApp(api, 'SANDBOX', main, '4.0.0.0');
    expect(cleanup.unpublishedVersions).toEqual(['3.0.0.0', '3.5.0.0']);
    expect(cleanup.warnings).toEqual([]);
    expect(api.unpublishCalls).toEqual(['old-1', 'old-2']);
  });
});
