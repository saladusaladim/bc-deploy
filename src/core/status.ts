import { analyzeAppDependencies, findInstalledApp, normalizeAppId, orderLocalApps } from './dependencies';
import type {
  AppEnvState,
  AppEnvView,
  DeploySettings,
  InstalledApp,
  LocalApp,
  PlanStepView,
} from './types';
import { compareVersions } from './version';

export function getVersionState(localVersion: string, installedVersion: string | undefined): AppEnvState {
  if (!installedVersion) {
    return 'not-installed';
  }
  const comparison = compareVersions(localVersion, installedVersion);
  if (comparison === 0) {
    return 'current';
  }
  return comparison > 0 ? 'update' : 'ahead';
}

export interface EvaluateAppArgs {
  app: LocalApp;
  localApps: LocalApp[];
  installedApps?: InstalledApp[];
  settings: DeploySettings;
  credentialsReady: boolean;
  credentialIssues?: string[];
}

function pushUnique(target: string[], message: string): void {
  if (!target.includes(message)) {
    target.push(message);
  }
}

/**
 * Evaluates one workspace app against one environment: version state, direct dependency resolution,
 * blockers, warnings, and the dependency-ordered deployment plan.
 */
export function evaluateAppForEnvironment(args: EvaluateAppArgs): AppEnvView {
  const { app, localApps, installedApps, settings } = args;
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (!args.credentialsReady) {
    const issues = args.credentialIssues?.length ? args.credentialIssues : ['Environment credentials are not ready.'];
    for (const issue of issues) {
      pushUnique(blockers, issue);
    }
  }

  let plan: LocalApp[] = [];
  try {
    plan = orderLocalApps([app], localApps, settings.includeLocalDependencies);
  } catch (error) {
    pushUnique(blockers, error instanceof Error ? error.message : String(error));
  }

  const installed = installedApps !== undefined;
  const installedRoot = installed && installedApps ? findInstalledApp(installedApps, app.id) : undefined;
  const state: AppEnvState = installed ? getVersionState(app.version, installedRoot?.version) : 'unknown';

  let dependencies: AppEnvView['dependencies'] = [];
  const planIds = new Set(plan.map((item) => normalizeAppId(item.id)));

  if (installed && plan.length > 0 && installedApps) {
    const rootAnalysis = analyzeAppDependencies(app, localApps, installedApps, planIds);
    dependencies = rootAnalysis.dependencies;

    for (const planApp of plan) {
      const analysis = analyzeAppDependencies(planApp, localApps, installedApps, planIds);

      for (const dependency of analysis.unmetLocal) {
        const required = dependency.requiredVersion ? ` ${dependency.requiredVersion}` : '';
        const actual = dependency.resolvedVersion ? ` (local: ${dependency.resolvedVersion})` : '';
        pushUnique(
          blockers,
          `${planApp.name} requires local extension ${dependency.name ?? dependency.id}${required}, but the requirement is not met${actual}.`,
        );
      }

      for (const dependency of analysis.externalUnmet) {
        const required = dependency.requiredVersion ? ` ${dependency.requiredVersion}` : '';
        const label = dependency.name ?? dependency.id;
        const detail =
          dependency.kind === 'missing'
            ? `${label}${required} is not installed`
            : `${label}${required} is installed at ${dependency.resolvedVersion ?? 'an unknown version'}`;
        if (settings.autoInstallExternalDependencies) {
          pushUnique(
            warnings,
            `${planApp.name} needs ${detail}. Business Central will try to install or update it automatically.`,
          );
        } else {
          pushUnique(
            blockers,
            `${planApp.name} needs ${detail}. Install it in the environment or enable "Auto-install external dependencies".`,
          );
        }
      }
    }

    for (const planApp of plan) {
      const installedPlanApp = findInstalledApp(installedApps, planApp.id);
      const planState = getVersionState(planApp.version, installedPlanApp?.version);

      if (
        planState === 'not-installed' &&
        (settings.deploymentSchedule === 'NextMinorUpdate' || settings.deploymentSchedule === 'NextMajorUpdate')
      ) {
        pushUnique(
          blockers,
          `${planApp.name} is not installed yet. New extensions must use the Immediate or UpdateWindow schedule.`,
        );
      }

      if (!settings.checkEnvironmentVersion) {
        continue;
      }

      if (planState === 'ahead') {
        if (settings.allowDowngrade) {
          pushUnique(
            warnings,
            `Deploying ${planApp.name} ${planApp.version} will replace the newer installed version ${installedPlanApp?.version}.`,
          );
        } else {
          pushUnique(
            blockers,
            `${planApp.name} ${installedPlanApp?.version} is already installed and is newer than local version ${planApp.version}. Bump the local version or allow downgrades.`,
          );
        }
      }
    }
  }

  const rootInstalled = installedRoot?.version;
  const skippedByDefault =
    installed &&
    settings.checkEnvironmentVersion &&
    state === 'current' &&
    blockers.length === 0;

  const planSteps: PlanStepView[] = plan.map((item) => ({
    appId: item.id,
    name: item.name,
    version: item.version,
    role: normalizeAppId(item.id) === normalizeAppId(app.id) ? 'requested' : 'dependency',
  }));

  return {
    state,
    installedVersion: rootInstalled,
    dependencies,
    blockers,
    warnings,
    deployable: blockers.length === 0,
    skippedByDefault,
    plan: planSteps,
  };
}
