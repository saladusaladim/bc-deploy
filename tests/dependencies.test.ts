import { describe, expect, it } from 'vitest';
import {
  analyzeAppDependencies,
  DependencyCycleError,
  findInstalledApp,
  orderLocalApps,
} from '../src/core/dependencies';
import type { InstalledApp, LocalApp } from '../src/core/types';

function localApp(id: string, name: string, version: string, deps: LocalApp['dependencies'] = []): LocalApp {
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

function installedApp(appId: string, name: string, version: string): InstalledApp {
  return { appId, name, publisher: 'Test Publisher', version };
}

describe('findInstalledApp', () => {
  it('matches case-insensitively and returns the highest installed version', () => {
    const installed = [
      installedApp('ABC-123', 'App', '1.0.0.0'),
      installedApp('abc-123', 'App', '1.2.0.0'),
      installedApp('abc-123', 'App', '1.1.0.0'),
    ];
    expect(findInstalledApp(installed, 'AbC-123')?.version).toBe('1.2.0.0');
    expect(findInstalledApp(installed, 'missing')).toBeUndefined();
  });
});

describe('analyzeAppDependencies', () => {
  const base = localApp('app-base', 'Base', '1.0.0.0');
  const app = localApp('app-main', 'Main', '1.0.0.0', [
    { id: 'app-base', name: 'Base', version: '1.0.0.0' },
    { id: 'ext-lib', name: 'External Lib', version: '2.0.0.0' },
    { id: 'ext-missing', name: 'Missing Lib' },
  ]);

  it('classifies local, external, and missing dependencies', () => {
    const installed = [installedApp('ext-lib', 'External Lib', '1.5.0.0')];
    const analysis = analyzeAppDependencies(app, [app, base], installed, new Set(['app-base', 'app-main']));

    expect(analysis.dependencies.map((dep) => [dep.id, dep.kind, dep.satisfied])).toEqual([
      ['app-base', 'local', true],
      ['ext-lib', 'external', false],
      ['ext-missing', 'missing', false],
    ]);
    expect(analysis.unmetLocal).toEqual([]);
    expect(analysis.externalUnmet.map((dep) => dep.id)).toEqual(['ext-lib', 'ext-missing']);
    expect(analysis.dependencies[0].resolvedVersion).toBe('1.0.0.0');
    expect(analysis.dependencies[1].resolvedVersion).toBe('1.5.0.0');
    expect(analysis.dependencies[1].note).toContain('1.5.0.0');
  });

  it('does not treat a local dependency as satisfied when its local version is too low', () => {
    const oldBase = localApp('app-base', 'Base', '0.9.0.0');
    const analysis = analyzeAppDependencies(app, [app, oldBase], [], new Set(['app-base', 'app-main']));
    expect(analysis.unmetLocal).toHaveLength(1);
    expect(analysis.unmetLocal[0]).toMatchObject({ kind: 'local', satisfied: false, resolvedVersion: '0.9.0.0' });
  });

  it('falls back to the installed version when a local project is not in the plan', () => {
    const installed = [installedApp('app-base', 'Base', '1.0.0.0'), installedApp('ext-lib', 'External Lib', '2.0.0.0')];
    const satisfied = analyzeAppDependencies(app, [app, base], installed, new Set(['app-main']));
    expect(satisfied.dependencies[0]).toMatchObject({
      kind: 'local',
      satisfied: true,
      resolvedVersion: '1.0.0.0',
    });
    expect(satisfied.unmetLocal).toEqual([]);
    expect(satisfied.externalUnmet.map((dep) => dep.id)).toEqual(['ext-missing']);

    const unsatisfied = analyzeAppDependencies(app, [app, base], [installed[1]], new Set(['app-main']));
    expect(unsatisfied.unmetLocal).toHaveLength(1);
    expect(unsatisfied.unmetLocal[0].note).toContain('not included in this plan');
  });

  it('treats external dependencies as satisfied when installed at or above the required version', () => {
    const installed = [
      installedApp('ext-lib', 'External Lib', '2.0.0.0'),
      installedApp('ext-missing', 'Missing Lib', '1.0.0.0'),
    ];
    const analysis = analyzeAppDependencies(app, [app, base], installed, new Set(['app-base', 'app-main']));
    expect(analysis.externalUnmet).toEqual([]);
    expect(analysis.dependencies.every((dep) => dep.satisfied)).toBe(true);
  });
});

describe('orderLocalApps', () => {
  it('puts transitive local dependencies before their dependents', () => {
    const core = localApp('core', 'Core', '1.0.0.0');
    const lib = localApp('lib', 'Lib', '1.0.0.0', [{ id: 'core', version: '1.0.0.0' }]);
    const app = localApp('app', 'App', '1.0.0.0', [{ id: 'lib', version: '1.0.0.0' }]);
    const unrelated = localApp('other', 'Other', '1.0.0.0');

    const order = orderLocalApps([app], [app, lib, core, unrelated], true);
    expect(order.map((item) => item.id)).toEqual(['core', 'lib', 'app']);

    const shared = localApp('shared', 'Shared', '1.0.0.0', [
      { id: 'core' },
      { id: 'lib' },
      { id: 'app' },
    ]);
    const second = orderLocalApps([lib, shared], [core, lib, app, shared], true);
    // core and lib are deployed before app; shared depends on all of them and comes last.
    expect(second.map((item) => item.id)).toEqual(['core', 'lib', 'app', 'shared']);
  });

  it('does not include local dependencies when disabled', () => {
    const lib = localApp('lib', 'Lib', '1.0.0.0');
    const app = localApp('app', 'App', '1.0.0.0', [{ id: 'lib' }]);
    expect(orderLocalApps([app], [app, lib], false).map((item) => item.id)).toEqual(['app']);
  });

  it('deduplicates selected apps', () => {
    const a = localApp('a', 'A', '1.0.0.0');
    const order = orderLocalApps([a, a], [a], true);
    expect(order.map((item) => item.id)).toEqual(['a']);
  });

  it('matches dependency ids case-insensitively', () => {
    const lib = localApp('LIB-ID', 'Lib', '1.0.0.0');
    const app = localApp('app', 'App', '1.0.0.0', [{ id: 'lib-id' }]);
    expect(orderLocalApps([app], [app, lib], true).map((item) => item.id)).toEqual(['LIB-ID', 'app']);
  });

  it('throws a DependencyCycleError that names the cycle', () => {
    const a = localApp('a', 'Alpha', '1.0.0.0', [{ id: 'b' }]);
    const b = localApp('b', 'Beta', '1.0.0.0', [{ id: 'c' }]);
    const c = localApp('c', 'Gamma', '1.0.0.0', [{ id: 'a' }]);
    let caught: unknown;
    try {
      orderLocalApps([a], [a, b, c], true);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DependencyCycleError);
    expect((caught as DependencyCycleError).cycle).toEqual(['Alpha', 'Beta', 'Gamma', 'Alpha']);
    expect((caught as Error).message).toContain('Alpha -> Beta -> Gamma -> Alpha');
  });
});
