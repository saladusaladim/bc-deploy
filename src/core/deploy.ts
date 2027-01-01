import * as path from 'node:path';
import { ApiError, MAX_PTE_SIZE_BYTES } from './api';
import { analyzeAppDependencies, findInstalledApp, normalizeAppId, orderLocalApps } from './dependencies';
import { buildUpdateInfoView, scheduleContinueLabel, scheduleDetail } from './scheduled';
import { getVersionState } from './status';
import type {
  AutomationExtension,
  DeploySettings,
  DeploymentSnapshot,
  DeploymentStep,
  EnvironmentConfig,
  EnvironmentUpdateInfo,
  InstalledApp,
  LocalApp,
  OperationRecord,
  PteUploadRequest,
} from './types';
import { compareVersions, isVersionAtLeast } from './version';

export interface DeploymentApi {
  listInstalledApps(environmentName: string): Promise<InstalledApp[]>;
  uploadPte(request: PteUploadRequest): Promise<OperationRecord>;
  getAppOperation(environmentName: string, appId: string, operationId: string): Promise<OperationRecord>;
  listAutomationExtensions(environmentName: string): Promise<AutomationExtension[]>;
  unpublishExtensionVersion(environmentName: string, packageId: string): Promise<void>;
}

export interface DeploymentHooks {
  packageApp(app: LocalApp): Promise<string>;
  readFile(filePath: string): Promise<Uint8Array>;
  sleep(milliseconds: number): Promise<void>;
  now(): number;
  onUpdate?: (snapshot: DeploymentSnapshot) => void;
  log?: (line: string) => void;
}

export interface DeploymentRequest {
  runId: string;
  env: EnvironmentConfig;
  selectedApps: LocalApp[];
  allLocalApps: LocalApp[];
  settings: DeploySettings;
  envLabel?: string;
  pollIntervalMs?: number;
  pollTimeoutSeconds?: number;
  /** Last known environment update window / next update, used for concrete scheduled-install messages. */
  updateInfo?: EnvironmentUpdateInfo;
}

export interface CleanupResult {
  unpublishedVersions: string[];
  warnings: string[];
}

const FAILED_OPERATION_STATUSES = new Set(['failed', 'canceled', 'skipped', 'cancelled']);
const FUTURE_SCHEDULES = new Set(['NextMinorUpdate', 'NextMajorUpdate']);

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.requirements.length > 0) {
      const lines = error.requirements.map((requirement) => {
        const type = requirement.type ? `${requirement.type}: ` : '';
        const name = requirement.name ?? requirement.appId ?? 'Unknown app';
        return `  - ${type}${name}${requirement.version ? ` ${requirement.version}` : ''}`;
      });
      return `${error.message}\nRequired dependencies:\n${lines.join('\n')}`;
    }
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

export function describeDeploymentError(error: unknown): string {
  return errorMessage(error);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function scheduleLabel(schedule: DeploySettings['deploymentSchedule']): string {
  switch (schedule) {
    case 'UpdateWindow':
      return 'the next update window';
    case 'NextMinorUpdate':
      return 'the next minor update';
    case 'NextMajorUpdate':
      return 'the next major update';
    default:
      return 'immediate installation';
  }
}

function allowsTenantUnpublish(extension: AutomationExtension): boolean {
  if (!extension.publishedAs) {
    return true;
  }
  const kind = extension.publishedAs.trim().toLowerCase();
  return kind === 'tenant' || kind === 'pte' || kind === 'pertenant' || kind === 'per-tenant';
}

function selectSameAppExtensions(extensions: AutomationExtension[], app: LocalApp): AutomationExtension[] {
  const wantedId = normalizeAppId(app.id);
  const byId = extensions.filter((extension) => normalizeAppId(extension.id) === wantedId);
  if (byId.length > 0) {
    return byId;
  }
  // Some environments expose an app-instance ID in `id`. Fall back to name + publisher only when no ID matched.
  const name = app.name.trim().toLowerCase();
  const publisher = app.publisher.trim().toLowerCase();
  return extensions.filter(
    (extension) =>
      extension.displayName.trim().toLowerCase() === name && extension.publisher.trim().toLowerCase() === publisher,
  );
}

/**
 * Unpublishes versions of the same PTE that are lower than keepVersion and are not installed.
 * Never uninstalls an app and never unpublishes global/Marketplace or DEV extensions.
 */
export async function unpublishOldVersionsForApp(
  api: Pick<DeploymentApi, 'listAutomationExtensions' | 'unpublishExtensionVersion'>,
  environmentName: string,
  app: LocalApp,
  keepVersion: string,
): Promise<CleanupResult> {
  const result: CleanupResult = { unpublishedVersions: [], warnings: [] };
  const keep = keepVersion.trim() || app.version.trim();

  let extensions: AutomationExtension[];
  try {
    extensions = await api.listAutomationExtensions(environmentName);
  } catch (error) {
    result.warnings.push(
      `Old versions were not unpublished. Unpublishing needs the Automation.ReadWrite.All application permission, Business Central 25.4 or later, and the Automation API enabled for service-to-service calls. ${errorMessage(error)}`,
    );
    return result;
  }

  const sameApp = selectSameAppExtensions(extensions, app);
  const candidates = sameApp
    .filter((extension) => !extension.isInstalled && allowsTenantUnpublish(extension))
    .filter((extension) => {
      const version = extension.version.trim();
      if (!version || !keep) {
        return false;
      }
      return version !== keep && compareVersions(version, keep) < 0;
    })
    .sort((left, right) => compareVersions(left.version, right.version));

  for (const candidate of candidates) {
    try {
      await api.unpublishExtensionVersion(environmentName, candidate.packageId);
      result.unpublishedVersions.push(candidate.version);
    } catch (error) {
      result.warnings.push(`Could not unpublish ${app.name} ${candidate.version}: ${errorMessage(error)}`);
    }
  }

  return result;
}

/**
 * Runs one dependency-ordered deployment:
 * 1. Checks versions and dependency readiness against the environment.
 * 2. Packages all needed extensions before the first upload.
 * 3. Uploads each extension and waits for its install operation. Only then does it continue.
 * 4. Optionally unpublishes earlier non-installed versions after each successful install.
 *
 * Never throws for expected deployment errors: the returned snapshot has status "failed" and an error message.
 */
export async function runDeployment(
  request: DeploymentRequest,
  api: DeploymentApi,
  hooks: DeploymentHooks,
): Promise<DeploymentSnapshot> {
  const { env, selectedApps, allLocalApps, settings } = request;
  const intervalMs = Math.max(100, request.pollIntervalMs ?? 3000);
  const timeoutMs = Math.max(1000, (request.pollTimeoutSeconds ?? 1800) * 1000);
  const logs: string[] = [];
  const steps: DeploymentStep[] = [];
  const nowIso = (): string => new Date(hooks.now()).toISOString();

  const snapshot: DeploymentSnapshot = {
    runId: request.runId,
    envId: env.id,
    envName: env.environmentName,
    envLabel: request.envLabel ?? env.profileName,
    startedAt: nowIso(),
    status: 'running',
    steps,
    logs,
  };

  const clone = (): DeploymentSnapshot => ({
    ...snapshot,
    steps: snapshot.steps.map((step) => ({
      ...step,
      cleanup: step.cleanup
        ? {
            ...step.cleanup,
            unpublishedVersions: [...step.cleanup.unpublishedVersions],
            warnings: [...step.cleanup.warnings],
          }
        : undefined,
    })),
    logs: [...logs],
  });

  const emit = (): void => {
    hooks.onUpdate?.(clone());
  };

  const addLog = (line: string): void => {
    const stamp = new Date(hooks.now()).toISOString().slice(11, 19);
    logs.push(`[${stamp}] ${line}`);
    hooks.log?.(line);
    emit();
  };

  const blockOpenSteps = (exceptIndex?: number): void => {
    steps.forEach((step, index) => {
      if (index === exceptIndex) {
        return;
      }
      if (['pending', 'packaging', 'packaged', 'uploading', 'waiting'].includes(step.status)) {
        step.status = 'blocked';
        step.message = 'Not deployed because an earlier step did not finish.';
        step.finishedAt = snapshot.finishedAt ?? nowIso();
      }
    });
  };

  const failDeployment = (message: string, failedIndex?: number): DeploymentSnapshot => {
    snapshot.status = 'failed';
    snapshot.error = message;
    snapshot.finishedAt = nowIso();
    if (failedIndex !== undefined) {
      const failedStep = steps[failedIndex];
      if (failedStep && failedStep.status !== 'failed') {
        failedStep.status = 'failed';
        failedStep.message = message;
      }
      if (failedStep && !failedStep.finishedAt) {
        failedStep.finishedAt = snapshot.finishedAt;
      }
    }
    blockOpenSteps(failedIndex);
    addLog(`Deployment failed: ${message.split('\n')[0]}`);
    return snapshot;
  };

  // Build the plan first so dependency cycles fail before any API or file work.
  let plan: LocalApp[] = [];
  try {
    plan = orderLocalApps(selectedApps, allLocalApps, settings.includeLocalDependencies);
  } catch (error) {
    return failDeployment(errorMessage(error));
  }
  if (plan.length === 0) {
    return failDeployment('Select at least one extension to deploy.');
  }
  if (!settings.acceptIsvEula) {
    return failDeployment(
      'The ISV EULA terms have not been accepted. Enable "bcDeploy.deploy.acceptIsvEula" or confirm the terms when prompted.',
    );
  }
  const requestedIds = new Set(selectedApps.map((app) => normalizeAppId(app.id)));
  plan.forEach((app, index) => {
    steps.push({
      appId: app.id,
      name: app.name,
      version: app.version,
      role: requestedIds.has(normalizeAppId(app.id)) ? 'requested' : 'dependency',
      order: index + 1,
      status: 'pending',
    });
  });
  snapshot.steps = steps;
  addLog(`Deployment started: ${plan.length} extension(s) to ${snapshot.envLabel} (${env.environmentName}).`);

  let installed: InstalledApp[];
  try {
    installed = await api.listInstalledApps(env.environmentName);
  } catch (error) {
    return failDeployment(`Could not read installed extensions: ${errorMessage(error)}`);
  }
  addLog(`Found ${installed.length} installed app(s) in ${env.environmentName}.`);

  const planIds = new Set(plan.map((app) => normalizeAppId(app.id)));
  const localById = new Map<string, LocalApp>();
  for (const local of allLocalApps) {
    localById.set(normalizeAppId(local.id), local);
  }
  for (const app of plan) {
    localById.set(normalizeAppId(app.id), app);
  }

  const blockers: string[] = [];
  const preflightWarnings: string[] = [];
  const active: Array<{ app: LocalApp; index: number }> = [];

  for (let index = 0; index < plan.length; index += 1) {
    const app = plan[index];
    const step = steps[index];
    const installedApp = findInstalledApp(installed, app.id);
    const versionState = getVersionState(app.version, installedApp?.version);

    if (versionState === 'not-installed' && FUTURE_SCHEDULES.has(settings.deploymentSchedule)) {
      blockers.push(
        `${app.name} is not installed yet. New extensions must use the Immediate or UpdateWindow schedule instead of ${settings.deploymentSchedule}.`,
      );
    }

    const analysis = analyzeAppDependencies(app, allLocalApps, installed, planIds);
    for (const dependency of analysis.unmetLocal) {
      const required = dependency.requiredVersion ? ` ${dependency.requiredVersion}` : '';
      const actual = dependency.resolvedVersion ? ` Local project version: ${dependency.resolvedVersion}.` : '';
      blockers.push(
        `${app.name} requires local extension ${dependency.name ?? dependency.id}${required}, but the requirement is not met.${actual}`,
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
        preflightWarnings.push(
          `${app.name} needs ${detail}. Business Central will try to install or update it automatically.`,
        );
      } else {
        blockers.push(
          `${app.name} needs ${detail}. Install it in the environment or enable "Auto-install external dependencies".`,
        );
      }
    }

    if (settings.checkEnvironmentVersion) {
      if (versionState === 'current') {
        step.status = 'skipped';
        step.message = `Version ${app.version} is already installed.`;
        step.finishedAt = nowIso();
        continue;
      }
      if (versionState === 'ahead') {
        if (settings.allowDowngrade) {
          preflightWarnings.push(
            `Deploying ${app.name} ${app.version} will replace the newer installed version ${installedApp?.version}.`,
          );
        } else {
          blockers.push(
            `${app.name} ${installedApp?.version} is already installed and is newer than local version ${app.version}. Bump the local version or allow downgrades.`,
          );
        }
      }
    }

    active.push({ app, index });
  }

  if (blockers.length > 0) {
    return failDeployment(`Deployment blocked:\n- ${[...new Set(blockers)].join('\n- ')}`);
  }

  for (const app of plan) {
    const step = steps.find((candidate) => candidate.appId === app.id && candidate.status === 'skipped');
    if (step) {
      addLog(`Skipping ${app.name}: ${step.message}`);
    }
  }
  for (const warning of [...new Set(preflightWarnings)]) {
    addLog(`Note: ${warning}`);
  }

  if (active.length === 0) {
    snapshot.status = 'succeeded';
    snapshot.finishedAt = nowIso();
    addLog('All selected extensions are already current. Nothing to deploy.');
    return snapshot;
  }

  // Package the whole plan before the first upload so a build error cannot leave a partial deployment.
  const packages = new Map<string, { fileName: string; content: Uint8Array }>();
  for (const { app, index } of active) {
    const step = steps[index];
    step.status = 'packaging';
    step.message = 'Packaging...';
    step.startedAt = nowIso();
    emit();
    try {
      const packagePath = await hooks.packageApp(app);
      const content = await hooks.readFile(packagePath);
      if (content.byteLength === 0) {
        throw new Error('The packaged .app file is empty.');
      }
      if (content.byteLength > MAX_PTE_SIZE_BYTES) {
        throw new Error('The .app package is larger than the 50 MB PTE upload limit.');
      }
      const fileName = path.basename(packagePath) || `${app.name}_${app.version}.app`;
      packages.set(normalizeAppId(app.id), { fileName, content });
      step.status = 'packaged';
      step.message = `Package ready: ${fileName} (${formatBytes(content.byteLength)})`;
      addLog(`Packaged ${app.name} ${app.version}: ${fileName} (${formatBytes(content.byteLength)}).`);
    } catch (error) {
      const message = `Packaging ${app.name} failed: ${errorMessage(error)}`;
      step.status = 'failed';
      step.message = message;
      return failDeployment(message, index);
    }
  }

  const installedNow = new Map<string, InstalledApp>();
  for (const app of installed) {
    installedNow.set(normalizeAppId(app.appId), app);
  }

  for (const { app, index } of active) {
    const step = steps[index];
    const appKey = normalizeAppId(app.id);

    // Verify every local dependency is already installed at the required version before this upload.
    for (const dependency of app.dependencies) {
      const local = localById.get(normalizeAppId(dependency.id));
      if (!local) {
        continue;
      }
      const installedDependency = installedNow.get(normalizeAppId(dependency.id));
      if (!installedDependency || !isVersionAtLeast(installedDependency.version, dependency.version)) {
        const required = dependency.version ? ` ${dependency.version}` : '';
        const message = `${app.name} needs local extension ${local.name}${required} installed first, but ${env.environmentName} has ${installedDependency?.version ?? 'no installed version'}.`;
        step.status = 'failed';
        step.message = message;
        return failDeployment(message, index);
      }
    }

    const pkg = packages.get(appKey);
    if (!pkg) {
      const message = `No package is available for ${app.name}.`;
      step.status = 'failed';
      step.message = message;
      return failDeployment(message, index);
    }

    step.status = 'uploading';
    step.message = 'Uploading package...';
    addLog(`Uploading ${app.name} ${app.version} (${formatBytes(pkg.content.byteLength)}).`);

    let uploadOperation: OperationRecord;
    try {
      uploadOperation = await api.uploadPte({
        environmentName: env.environmentName,
        appId: app.id,
        fileName: pkg.fileName,
        content: pkg.content,
        deploymentSchedule: settings.deploymentSchedule,
        syncMode: settings.syncMode,
        languageId: settings.languageId,
        acceptIsvEula: true,
        installOrUpdateNeededDependencies: settings.autoInstallExternalDependencies,
      });
    } catch (error) {
      const message = `Upload of ${app.name} failed: ${errorMessage(error)}`;
      step.status = 'failed';
      step.message = message;
      return failDeployment(message, index);
    } finally {
      packages.delete(appKey);
    }

    step.operationId = uploadOperation.id || step.operationId;
    let finalStatus = uploadOperation.status;
    let finalOperation: OperationRecord | undefined = uploadOperation;
    addLog(
      `${app.name}: upload accepted (operation ${uploadOperation.id || 'unknown'}, status ${finalStatus || 'unknown'}).`,
    );

    if (finalStatus === 'scheduled' && settings.deploymentSchedule !== 'Immediate') {
      const finished = nowIso();
      const update = buildUpdateInfoView(request.updateInfo, hooks.now());
      const detail = scheduleDetail(settings.deploymentSchedule, update);
      const continueLabel = scheduleContinueLabel(settings.deploymentSchedule, update);
      step.status = 'scheduled';
      step.message = `Scheduled for ${scheduleLabel(settings.deploymentSchedule)}${detail ? ` (${detail})` : ''}. Operation ${uploadOperation.id}.`;
      step.finishedAt = finished;
      snapshot.status = 'scheduled';
      snapshot.finishedAt = finished;
      for (const remaining of active) {
        if (remaining.index > index && ['pending', 'packaged'].includes(steps[remaining.index].status)) {
          steps[remaining.index].status = 'blocked';
          steps[remaining.index].message = `Waiting for ${app.name} to be installed before this extension can deploy. It can continue ${continueLabel}.`;
          steps[remaining.index].finishedAt = finished;
        }
      }
      addLog(
        `${app.name} is scheduled. Later extensions were not deployed because ${app.name} is not installed yet.`,
      );
      return snapshot;
    }

    if (FAILED_OPERATION_STATUSES.has(finalStatus)) {
      const detail = uploadOperation.errorMessage ?? `Install operation ${uploadOperation.status}.`;
      const message = `Installation of ${app.name} failed: ${detail}${uploadOperation.id ? ` (operation ${uploadOperation.id})` : ''}`;
      step.status = 'failed';
      step.message = message;
      return failDeployment(message, index);
    }

    if (finalStatus !== 'succeeded') {
      step.status = 'waiting';
      step.message = `Installing... (operation ${uploadOperation.id})`;
      emit();

      const deadline = hooks.now() + timeoutMs;
      let lastLoggedStatus = '';
      let finished = false;

      try {
        while (hooks.now() < deadline) {
          await hooks.sleep(intervalMs);
          const operation = await api.getAppOperation(env.environmentName, app.id, uploadOperation.id);
          finalOperation = operation;
          finalStatus = operation.status;
          if (finalStatus !== lastLoggedStatus) {
            lastLoggedStatus = finalStatus;
            step.message = `Installing... (${finalStatus}, operation ${uploadOperation.id})`;
            addLog(`${app.name}: operation ${uploadOperation.id} is ${finalStatus}.`);
          }

          if (finalStatus === 'succeeded') {
            finished = true;
            break;
          }
          if (FAILED_OPERATION_STATUSES.has(finalStatus)) {
            const detail = operation.errorMessage ?? `Install operation ${operation.status}.`;
            const message = `Installation of ${app.name} failed: ${detail} (operation ${uploadOperation.id})`;
            step.status = 'failed';
            step.message = message;
            return failDeployment(message, index);
          }
        }
      } catch (error) {
        const message = `Installation of ${app.name} failed while waiting for operation ${uploadOperation.id}: ${errorMessage(error)}`;
        step.status = 'failed';
        step.message = message;
        return failDeployment(message, index);
      }

      if (!finished) {
        const timeoutSeconds = Math.round(timeoutMs / 1000);
        const message = `Timed out after ${timeoutSeconds} seconds waiting for ${app.name} to install. Operation ID: ${uploadOperation.id}. The operation may still finish in Business Central; refresh the environment later.`;
        step.status = 'failed';
        step.message = message;
        return failDeployment(message, index);
      }
    }

    const installedVersion = finalOperation?.targetAppVersion?.trim() || app.version;
    const previousVersion = installedNow.get(appKey)?.version?.trim() || undefined;
    step.status = 'succeeded';
    step.message = `Installed ${installedVersion}${uploadOperation.id ? ` (operation ${uploadOperation.id})` : ''}.`;
    step.previousVersion = previousVersion;
    step.installedVersion = installedVersion;
    installedNow.set(appKey, {
      appId: app.id,
      name: app.name,
      publisher: app.publisher,
      version: installedVersion,
    });
    addLog(`${app.name} ${installedVersion} is installed in ${env.environmentName}.`);

    if (settings.unpublishOldVersions) {
      const cleanup = await unpublishOldVersionsForApp(api, env.environmentName, app, installedVersion);
      step.cleanup = {
        status: cleanup.warnings.length > 0 ? 'warning' : 'done',
        unpublishedVersions: cleanup.unpublishedVersions,
        warnings: cleanup.warnings,
      };
      if (cleanup.unpublishedVersions.length > 0) {
        addLog(`${app.name}: unpublished old version(s) ${cleanup.unpublishedVersions.join(', ')}.`);
      } else if (cleanup.warnings.length === 0) {
        addLog(`${app.name}: no earlier non-installed versions to unpublish.`);
      }
      for (const warning of cleanup.warnings) {
        addLog(`${app.name}: ${warning}`);
      }
      emit();
    }
    step.finishedAt = nowIso();
  }

  snapshot.status = 'succeeded';
  snapshot.finishedAt = nowIso();
  addLog(`Deployment finished: ${active.length} extension(s) installed in ${snapshot.envLabel} (${env.environmentName}).`);
  return snapshot;
}
