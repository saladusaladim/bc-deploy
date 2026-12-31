import { describe, expect, it } from 'vitest';
import { evaluateAppForEnvironment, getVersionState } from '../src/core/status';
import type { DeploySettings, InstalledApp, LocalApp } from '../src/core/types';

const settings: DeploySettings = {
  checkEnvironmentVersion: true,
  allowDowngrade: false,
  autoInstallExternalDependencies: true,
  includeLocalDependencies: true,
  acceptIsvEula: true,
  unpublishOldVersions: false,
  deploymentSchedule: 'Immediate',
  syncMode: 'Add',
  languageId: 'en-US',
};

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

function installed(appId: string, version: string, name = 'App'): InstalledApp {
  return { appId, name, publisher: 'Test Publisher', version };
}

describe('getVersionState', () => {
  it('classifies current, update, ahead, and not-installed', () => {
    expect(getVersionState('1.0.0.0', undefined)).toBe('not-installed');
    expect(getVersionState('1.0.0.0', '1.0.0.0')).toBe('current');
    expect(getVersionState('1.0.0.1', '1.0.0.0')).toBe('update');
    expect(getVersionState('1.0.0.0', '1.0.0.1')).toBe('ahead');
  });
});

describe('evaluateAppForEnvironment', () => {
  const main = app('main', 'Main', '1.0.0.0', [{ id: 'lib', name: 'Lib', version: '1.0.0.0' }]);

  it('returns state unknown and no plan evaluation before the environment is synced', () => {
    const view = evaluateAppForEnvironment({
      app: main,
      localApps: [main],
      installedApps: undefined,
      settings,
      credentialsReady: true,
    });
    expect(view.state).toBe('unknown');
    expect(view.installedVersion).toBeUndefined();
    expect(view.blockers).toEqual([]);
    expect(view.deployable).toBe(true);
    expect(view.plan.map((step) => step.appId)).toEqual(['main']);
  });

  it('reports missing credentials as blockers', () => {
    const view = evaluateAppForEnvironment({
      app: main,
      localApps: [main],
      installedApps: [],
      settings,
      credentialsReady: false,
      credentialIssues: ['Client secret is not set.'],
    });
    expect(view.deployable).toBe(false);
    expect(view.blockers).toContain('Client secret is not set.');
  });

  it('marks a current app as skipped by default', () => {
    const view = evaluateAppForEnvironment({
      app: main,
      localApps: [main],
      installedApps: [installed('main', '1.0.0.0', 'Main')],
      settings,
      credentialsReady: true,
    });
    expect(view.state).toBe('current');
    expect(view.installedVersion).toBe('1.0.0.0');
    expect(view.skippedByDefault).toBe(true);
    expect(view.deployable).toBe(true);
  });

  it('includes local dependencies in the plan and orders them first', () => {
    const lib = app('lib', 'Lib', '1.2.0.0');
    const view = evaluateAppForEnvironment({
      app: main,
      localApps: [main, lib],
      installedApps: [installed('main', '0.9.0.0', 'Main')],
      settings,
      credentialsReady: true,
    });
    expect(view.state).toBe('update');
    expect(view.skippedByDefault).toBe(false);
    expect(view.plan.map((step) => [step.appId, step.role])).toEqual([
      ['lib', 'dependency'],
      ['main', 'requested'],
    ]);
    expect(view.dependencies[0]).toMatchObject({ id: 'lib', kind: 'local', satisfied: true });
    expect(view.blockers).toEqual([]);
  });

  it('blocks when a local dependency version is too low', () => {
    const lib = app('lib', 'Lib', '0.5.0.0');
    const view = evaluateAppForEnvironment({
      app: main,
      localApps: [main, lib],
      installedApps: [],
      settings,
      credentialsReady: true,
    });
    expect(view.deployable).toBe(false);
    expect(view.blockers.join('\n')).toContain('requires local extension Lib 1.0.0.0');
  });

  it('warns about missing external dependencies when auto-install is enabled', () => {
    const ext = app('ext', 'Ext', '1.0.0.0', [{ id: 'external-lib', name: 'External Lib', version: '2.0.0.0' }]);
    const enabled = evaluateAppForEnvironment({
      app: ext,
      localApps: [ext],
      installedApps: [],
      settings: { ...settings, autoInstallExternalDependencies: true },
      credentialsReady: true,
    });
    expect(enabled.blockers).toEqual([]);
    expect(enabled.warnings.join(' ')).toContain('External Lib 2.0.0.0 is not installed');
    expect(enabled.warnings.join(' ')).toContain('automatically');

    const disabled = evaluateAppForEnvironment({
      app: ext,
      localApps: [ext],
      installedApps: [],
      settings: { ...settings, autoInstallExternalDependencies: false },
      credentialsReady: true,
    });
    expect(disabled.deployable).toBe(false);
    expect(disabled.blockers.join(' ')).toContain('External Lib 2.0.0.0 is not installed');
  });

  it('blocks deploying an older local version unless downgrades are allowed', () => {
    const installedMain = [installed('main', '2.0.0.0', 'Main'), installed('lib', '1.0.0.0', 'Lib')];
    const blocked = evaluateAppForEnvironment({
      app: main,
      localApps: [main, app('lib', 'Lib', '1.0.0.0')],
      installedApps: installedMain,
      settings,
      credentialsReady: true,
    });
    expect(blocked.state).toBe('ahead');
    expect(blocked.deployable).toBe(false);
    expect(blocked.blockers.join(' ')).toContain('newer than local version');

    const allowed = evaluateAppForEnvironment({
      app: main,
      localApps: [main, app('lib', 'Lib', '1.0.0.0')],
      installedApps: installedMain,
      settings: { ...settings, allowDowngrade: true },
      credentialsReady: true,
    });
    expect(allowed.deployable).toBe(true);
    expect(allowed.warnings.join(' ')).toContain('will replace the newer installed version');
  });

  it('ignores version state when the environment version check is disabled', () => {
    const view = evaluateAppForEnvironment({
      app: main,
      localApps: [main, app('lib', 'Lib', '1.0.0.0')],
      installedApps: [installed('main', '2.0.0.0', 'Main'), installed('lib', '1.0.0.0', 'Lib')],
      settings: { ...settings, checkEnvironmentVersion: false },
      credentialsReady: true,
    });
    expect(view.state).toBe('ahead');
    expect(view.deployable).toBe(true);
    expect(view.skippedByDefault).toBe(false);
  });

  it('does not skip a current app when a dependency blocks it', () => {
    const dep = app('dep', 'Dep', '0.1.0.0', [{ id: 'external-lib' }]);
    const root = app('root', 'Root', '1.0.0.0', [{ id: 'dep' }]);
    const view = evaluateAppForEnvironment({
      app: root,
      localApps: [root, dep],
      installedApps: [installed('root', '1.0.0.0', 'Root'), installed('dep', '1.0.0.0', 'Dep')],
      settings: { ...settings, autoInstallExternalDependencies: false },
      credentialsReady: true,
    });
    expect(view.state).toBe('current');
    expect(view.deployable).toBe(false);
    expect(view.skippedByDefault).toBe(false);
  });

  it('blocks future schedules for extensions that are not installed yet', () => {
    for (const schedule of ['NextMinorUpdate', 'NextMajorUpdate'] as const) {
      const view = evaluateAppForEnvironment({
        app: main,
        localApps: [main, app('lib', 'Lib', '1.0.0.0')],
        installedApps: [],
        settings: { ...settings, deploymentSchedule: schedule },
        credentialsReady: true,
      });
      expect(view.deployable).toBe(false);
      expect(view.blockers.join(' ')).toContain('New extensions must use the Immediate or UpdateWindow schedule');
    }

    const allowed = evaluateAppForEnvironment({
      app: main,
      localApps: [main, app('lib', 'Lib', '1.0.0.0')],
      installedApps: [],
      settings: { ...settings, deploymentSchedule: 'UpdateWindow' },
      credentialsReady: true,
    });
    expect(allowed.deployable).toBe(true);
  });

  it('reports dependency cycles as blockers', () => {
    const a = app('a', 'Alpha', '1.0.0.0', [{ id: 'b' }]);
    const b = app('b', 'Beta', '1.0.0.0', [{ id: 'a' }]);
    const view = evaluateAppForEnvironment({
      app: a,
      localApps: [a, b],
      installedApps: [],
      settings,
      credentialsReady: true,
    });
    expect(view.deployable).toBe(false);
    expect(view.blockers.join(' ')).toContain('Dependency cycle detected');
  });
});
