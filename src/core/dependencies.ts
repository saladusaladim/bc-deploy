import type { AppDependency, DependencyView, InstalledApp, LocalApp } from './types';
import { compareVersions, isVersionAtLeast } from './version';

export class DependencyCycleError extends Error {
  constructor(public readonly cycle: string[]) {
    super(`Dependency cycle detected: ${cycle.join(' -> ')}`);
    this.name = 'DependencyCycleError';
  }
}

export function normalizeAppId(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

export function findInstalledApp(installedApps: InstalledApp[], appId: string): InstalledApp | undefined {
  const wanted = normalizeAppId(appId);
  const matches = installedApps.filter((app) => normalizeAppId(app.appId) === wanted);
  if (matches.length === 0) {
    return undefined;
  }
  return matches.reduce((best, current) => (compareVersions(current.version, best.version) > 0 ? current : best));
}

export interface AppDependencyAnalysis {
  appId: string;
  dependencies: DependencyView[];
  unmetLocal: DependencyView[];
  externalUnmet: DependencyView[];
}

/**
 * Resolves each direct dependency of one app:
 * - local: another project in the workspace
 * - external: installed in the environment (satisfied or outdated)
 * - missing: not local and not installed in the environment
 *
 * planningIds is the set of local apps that will be deployed in the same plan. If a local dependency
 * is not in that set (includeLocalDependencies=false), the installed version must satisfy it instead.
 */
export function analyzeAppDependencies(
  app: LocalApp,
  localApps: LocalApp[],
  installedApps: InstalledApp[],
  planningIds?: ReadonlySet<string>,
): AppDependencyAnalysis {
  const localById = new Map<string, LocalApp>();
  for (const local of localApps) {
    localById.set(normalizeAppId(local.id), local);
  }
  const dependencies: DependencyView[] = [];
  const unmetLocal: DependencyView[] = [];
  const externalUnmet: DependencyView[] = [];

  for (const dependency of app.dependencies) {
    const requiredVersion = dependency.version?.trim() || undefined;
    const local = localById.get(normalizeAppId(dependency.id));
    let view: DependencyView;

    if (local && (!planningIds || planningIds.has(normalizeAppId(local.id)))) {
      const satisfied = isVersionAtLeast(local.version, requiredVersion);
      view = {
        id: dependency.id,
        name: dependency.name ?? local.name,
        publisher: dependency.publisher ?? local.publisher,
        requiredVersion,
        kind: 'local',
        resolvedVersion: local.version,
        satisfied,
        note: satisfied
          ? undefined
          : `The local project '${local.name}' is version ${local.version}, below the required ${requiredVersion}.`,
      };
      if (!satisfied) {
        unmetLocal.push(view);
      }
    } else if (local) {
      // A local project exists, but it is not part of this deployment plan. Use the installed version.
      const installed = findInstalledApp(installedApps, dependency.id);
      const satisfied = Boolean(installed && isVersionAtLeast(installed.version, requiredVersion));
      view = {
        id: dependency.id,
        name: dependency.name ?? local.name,
        publisher: dependency.publisher ?? local.publisher,
        requiredVersion,
        kind: 'local',
        resolvedVersion: installed?.version,
        satisfied,
        note: !installed
          ? `Local project '${local.name}' is not included in this plan and the dependency is not installed.`
          : satisfied
            ? undefined
            : `Local project '${local.name}' is not included in this plan, and installed version ${installed.version} is below required ${requiredVersion}.`,
      };
      if (!satisfied) {
        unmetLocal.push(view);
      }
    } else {
      const installed = findInstalledApp(installedApps, dependency.id);
      if (installed) {
        const satisfied = isVersionAtLeast(installed.version, requiredVersion);
        view = {
          id: dependency.id,
          name: dependency.name ?? installed.name,
          publisher: dependency.publisher ?? installed.publisher,
          requiredVersion,
          kind: 'external',
          resolvedVersion: installed.version,
          satisfied,
          note: satisfied ? undefined : `Installed version ${installed.version} is below the required ${requiredVersion}.`,
        };
      } else {
        view = {
          id: dependency.id,
          name: dependency.name,
          publisher: dependency.publisher,
          requiredVersion,
          kind: 'missing',
          satisfied: false,
          note: 'Not installed in the environment and no local project provides it.',
        };
      }
      if (!view.satisfied) {
        externalUnmet.push(view);
      }
    }

    dependencies.push(view);
  }

  return { appId: app.id, dependencies, unmetLocal, externalUnmet };
}

/**
 * Returns local apps in deployment order: dependencies before the apps that need them.
 * The returned list includes transitive local dependencies unless includeDependencies is false.
 */
export function orderLocalApps(selectedApps: LocalApp[], allLocalApps: LocalApp[], includeDependencies = true): LocalApp[] {
  const byId = new Map<string, LocalApp>();
  for (const app of allLocalApps) {
    byId.set(normalizeAppId(app.id), app);
  }
  for (const app of selectedApps) {
    const key = normalizeAppId(app.id);
    if (!byId.has(key)) {
      byId.set(key, app);
    }
  }

  const state = new Map<string, 'visiting' | 'done'>();
  const names = new Map<string, string>();
  const stack: string[] = [];
  const ordered: LocalApp[] = [];

  const visit = (app: LocalApp): void => {
    const key = normalizeAppId(app.id);
    names.set(key, app.name);
    const current = state.get(key);
    if (current === 'done') {
      return;
    }
    if (current === 'visiting') {
      const start = stack.indexOf(key);
      const cycleKeys = [...stack.slice(start), key];
      throw new DependencyCycleError(cycleKeys.map((id) => names.get(id) ?? id));
    }

    state.set(key, 'visiting');
    stack.push(key);
    if (includeDependencies) {
      for (const dependency of app.dependencies) {
        const local = byId.get(normalizeAppId(dependency.id));
        if (local) {
          visit(local);
        }
      }
    }
    stack.pop();
    state.set(key, 'done');
    ordered.push(app);
  };

  for (const app of selectedApps) {
    visit(byId.get(normalizeAppId(app.id)) ?? app);
  }

  return ordered;
}

export function dependencySummary(dependency: AppDependency): string {
  const name = dependency.name ?? dependency.id;
  return dependency.version ? `${name} ${dependency.version}` : name;
}
