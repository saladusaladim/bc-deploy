import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { applyEdits, modify } from 'jsonc-parser';
import * as vscode from 'vscode';
import { AdminCenterClient, type EnvironmentInfo } from '../core/api';
import { findAppForFile } from '../core/apps';
import { findInstalledApp, normalizeAppId, orderLocalApps } from '../core/dependencies';
import {
  describeDeploymentError,
  runDeployment,
  unpublishOldVersionsForApp,
  type CleanupResult,
  type DeploymentHooks,
} from '../core/deploy';
import {
  clearHistory,
  createEmptyHistoryStore,
  detectVersionChanges,
  filterHistory,
  historyExportJson,
  isHistoryExportFormat,
  recordDeploymentRun,
  versionChangesToCsv,
} from '../core/history';
import { evaluateAppForEnvironment } from '../core/status';
import { buildScheduledOperations, buildUpdateInfoView, scheduledOperationKey, toDeferredSchedule } from '../core/scheduled';
import type {
  AppEnvState,
  DashboardState,
  DeploySettings,
  DeploymentSchedule,
  DeploymentSnapshot,
  EnvironmentConfig,
  EnvironmentNextUpdate,
  EnvironmentUpdateInfo,
  EnvironmentUpdateWindow,
  HistoryStore,
  HostSettings,
  InstalledApp,
  LocalApp,
  Notice,
  OperationRecord,
  ScheduledPteOperation,
  SyncMode,
  UiEnvironment,
  UiLocalApp,
  UiSettingKey,
  UiSettings,
  VersionBumpPart,
} from '../core/types';
import { compareVersions, incrementVersion, isValidVersion } from '../core/version';
import type { OutputLogger } from './output';
import { HistoryFileStore } from './historyStore';
import { packageLocalApp } from './packaging';
import { scaffoldWorkspace, type ScaffoldResult } from './scaffold';
import { envFileLabel, resolveSecretsFile, storeEnvironmentSecret } from './secrets';
import { loadWorkspaceModel, readHostSettings, toUiSettings, type WorkspaceModel } from './workspace';

interface EnvRuntime {
  fingerprint: string;
  installedApps?: InstalledApp[];
  envInfo?: EnvironmentInfo;
  syncedAt?: string;
  syncError?: string;
  syncing: boolean;
  scheduledOperations?: ScheduledPteOperation[];
  scheduledLoadedAt?: string;
  scheduledError?: string;
  scheduledLoading: boolean;
  updateInfo?: EnvironmentUpdateInfo;
  updateInfoError?: string;
}

interface DashboardSession {
  webview: vscode.Webview;
  mode: 'view' | 'panel';
  disposables: vscode.Disposable[];
}

export interface EnvVersionSummary {
  total: number;
  current: number;
  update: number;
  notInstalled: number;
  ahead: number;
  unknown: number;
  blocked: number;
  details: Array<{
    appId: string;
    name: string;
    localVersion: string;
    installedVersion?: string;
    state: AppEnvState;
    blockers: string[];
    warnings: string[];
  }>;
}

const UI_SETTING_KEYS: readonly UiSettingKey[] = [
  'version.checkEnvironment',
  'cleanup.unpublishOldVersions',
  'dependencies.autoInstallExternal',
  'deploy.acceptIsvEula',
  'deploy.deploymentSchedule',
  'deploy.syncMode',
];

const SCHEDULES: readonly DeploymentSchedule[] = ['Immediate', 'UpdateWindow', 'NextMinorUpdate', 'NextMajorUpdate'];
const SYNC_MODES: readonly SyncMode[] = ['Add', 'ForceSync'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUiSettingKey(value: string): value is UiSettingKey {
  return (UI_SETTING_KEYS as readonly string[]).includes(value);
}

function firstLine(value: string): string {
  return value.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? value.trim();
}

function relativeDisplay(rootDir: string, target: string): string {
  const relative = path.relative(rootDir, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return target;
  }
  return relative.split(path.sep).join('/');
}

function envFingerprint(env: EnvironmentConfig): string {
  return [
    env.environmentName,
    env.tenantId ?? '',
    env.clientId ?? '',
    env.secretStorageKey ?? '',
    env.secretEnvVar ?? '',
    env.secretSource ?? '',
    env.workspaceFolder,
    env.credentialIssues.join('|'),
  ].join('::');
}

/**
 * Owns the Deployment Center webview(s), environment snapshots, deployment runs, and host-side actions.
 * Resolved client secrets live only in EnvironmentConfig inside the extension host and are never sent to the webview.
 */
export class DashboardManager {
  private readonly sessions = new Set<DashboardSession>();
  private readonly envStates = new Map<string, EnvRuntime>();
  private readonly syncingEnvPromises = new Map<string, Promise<void>>();
  private readonly loadingScheduledPromises = new Map<string, Promise<void>>();
  private readonly cancellingScheduledKeys = new Set<string>();
  private model?: WorkspaceModel;
  private modelError?: string;
  private loaded = false;
  private loadedAt = new Date().toISOString();
  private initialLoad?: Promise<void>;
  private reloadChain: Promise<void> = Promise.resolve();

  private panel?: vscode.WebviewPanel;
  private deployment?: DeploymentSnapshot;
  private currentRun?: Promise<void>;
  private historyFile?: HistoryFileStore;
  private history: HistoryStore = createEmptyHistoryStore();
  private historyStorageKey?: string;
  private historyStorageError?: string;
  private syncingAll = false;
  private autoSyncStarted = false;
  private notice?: Notice;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly logger: OutputLogger,
  ) {}

  private get distRoot(): vscode.Uri {
    return vscode.Uri.joinPath(this.context.extensionUri, 'dist');
  }

  private get mediaRoot(): vscode.Uri {
    return vscode.Uri.joinPath(this.context.extensionUri, 'media');
  }

  /** Registers the activity bar webview view. */
  register(): vscode.Disposable[] {
    const provider: vscode.WebviewViewProvider = {
      resolveWebviewView: (view) => {
        view.webview.options = {
          enableScripts: true,
          localResourceRoots: [this.distRoot, this.mediaRoot],
        };
        const session = this.attach(view.webview, 'view');
        const subscription = view.onDidDispose(() => this.detach(session));
        session.disposables.push(subscription);
      },
    };
    const registration = vscode.window.registerWebviewViewProvider('bcDeploy.overview', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    });
    return [registration];
  }

  openPanel(): void {
    if (this.panel) {
      this.panel.reveal(undefined, false);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'bcDeploy.dashboard',
      'BC Deploy — Deployment Center',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this.distRoot, this.mediaRoot],
      },
    );
    panel.iconPath = vscode.Uri.joinPath(this.mediaRoot, 'icon.png');
    this.panel = panel;
    const session = this.attach(panel.webview, 'panel');
    panel.onDidDispose(() => {
      this.detach(session);
      if (this.panel === panel) {
        this.panel = undefined;
      }
    });
    this.logger.log('Opened Deployment Center.');
  }

  private attach(webview: vscode.Webview, mode: 'view' | 'panel'): DashboardSession {
    const session: DashboardSession = { webview, mode, disposables: [] };
    session.disposables.push(
      webview.onDidReceiveMessage((message: unknown) => {
        void this.handleMessage(session, message);
      }),
    );
    webview.html = this.getHtml(webview);
    this.sessions.add(session);
    return session;
  }

  private detach(session: DashboardSession): void {
    this.sessions.delete(session);
    for (const disposable of session.disposables.splice(0)) {
      disposable.dispose();
    }
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString('base64');
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.distRoot, 'webview.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.distRoot, 'webview.css'));
    const contentSecurityPolicy = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy}" />
  <link rel="stylesheet" href="${styleUri.toString()}" />
  <title>BC Deploy</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
  }

  private sendState(session: DashboardSession): void {
    const message = { type: 'state' as const, state: this.buildState(), mode: session.mode };
    void Promise.resolve(session.webview.postMessage(message)).catch(() => undefined);
  }

  private broadcast(): void {
    if (this.sessions.size === 0) {
      return;
    }
    const state = this.buildState();
    for (const session of this.sessions) {
      const message = { type: 'state' as const, state, mode: session.mode };
      void Promise.resolve(session.webview.postMessage(message)).catch(() => undefined);
    }
  }

  private setNotice(kind: Notice['kind'], message: string): void {
    this.notice = { kind, message: firstLine(message), at: Date.now() };
  }

  private getRuntime(env: EnvironmentConfig): EnvRuntime {
    let runtime = this.envStates.get(env.id);
    if (!runtime) {
      runtime = { fingerprint: envFingerprint(env), syncing: false, scheduledLoading: false };
      this.envStates.set(env.id, runtime);
    }
    return runtime;
  }

  /** Loads the workspace model, local apps, environments, and settings. Never throws; errors are shown in state.warnings. */
  private async loadModelInternal(): Promise<void> {
    try {
      const model = await loadWorkspaceModel(this.context.secrets);
      const nextStates = new Map<string, EnvRuntime>();
      for (const env of model.envs) {
        const fingerprint = envFingerprint(env);
        const previous = this.envStates.get(env.id);
        if (previous && previous.fingerprint === fingerprint) {
          nextStates.set(env.id, previous);
        } else {
          nextStates.set(env.id, { fingerprint, syncing: false, scheduledLoading: false });
        }
      }
      this.envStates.clear();
      for (const [id, runtime] of nextStates) {
        this.envStates.set(id, runtime);
      }
      this.model = model;
      this.modelError = undefined;
      this.loadedAt = new Date().toISOString();
      this.loaded = true;
      await this.ensureHistoryLoaded();
      for (const warning of model.warnings) {
        this.logger.log(`Workspace: ${warning}`);
      }
    } catch (error) {
      this.modelError = error instanceof Error ? error.message : String(error);
      this.loaded = true;
      this.logger.log(`Workspace load failed: ${this.modelError}`);
    }
  }

  private async reloadModel(): Promise<void> {
    const run = async (): Promise<void> => {
      await this.loadModelInternal();
    };
    const next = this.reloadChain.catch(() => undefined).then(run);
    this.reloadChain = next;
    await next;
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) {
      return;
    }
    if (!this.initialLoad) {
      this.initialLoad = this.reloadModel().finally(() => {
        this.initialLoad = undefined;
      });
    }
    await this.initialLoad;
  }

  async handleConfigurationChanged(): Promise<void> {
    await this.reloadModel();
    this.broadcast();
  }

  async handleFilesChanged(): Promise<void> {
    await this.reloadModel();
    this.broadcast();
  }

  async refreshAll(manual = true): Promise<void> {
    await this.reloadModel();
    this.broadcast();
    await this.syncAll(manual);
  }

  private findEnv(envId: string): EnvironmentConfig | undefined {
    return this.model?.envs.find((env) => env.id === envId);
  }

  private findApp(appId: string): LocalApp | undefined {
    return this.model?.apps.find((app) => normalizeAppId(app.id) === normalizeAppId(appId));
  }

  getEnvironments(): EnvironmentConfig[] {
    return this.model?.envs ?? [];
  }

  getApps(): LocalApp[] {
    return this.model?.apps ?? [];
  }

  getActiveApp(): LocalApp | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !this.model) {
      return undefined;
    }
    return findAppForFile(this.model.apps, editor.document.uri.fsPath);
  }

  getWorkspaceRoot(): string | undefined {
    return this.model?.paths.rootDir;
  }

  getSettings(): HostSettings {
    return this.model?.hostSettings ?? readHostSettings();
  }

  private createApi(env: EnvironmentConfig): AdminCenterClient {
    if (!this.model) {
      throw new Error('The workspace is not loaded.');
    }
    if (env.credentialIssues.length > 0 || !env.tenantId || !env.clientId || !env.clientSecret) {
      throw new Error(
        `Credentials are not ready for ${env.profileName}. ${env.credentialIssues[0] ?? 'Run "BC Deploy: Set Environment Secret".'}`,
      );
    }
    return new AdminCenterClient({
      tenantId: env.tenantId,
      clientId: env.clientId,
      clientSecret: env.clientSecret,
      api: this.model.hostSettings.api,
    });
  }

  private currentSettings(): UiSettings {
    return toUiSettings(this.model?.hostSettings ?? readHostSettings());
  }

  buildState(): DashboardState {
    const model = this.model;
    const settings = this.currentSettings();
    const rootDir = model?.paths.rootDir ?? '';
    const apps = model?.apps ?? [];
    const envs: UiEnvironment[] = [];
    const appViews: Record<string, Record<string, ReturnType<typeof evaluateAppForEnvironment>>> = {};

    const now = Date.now();

    const uiApps: UiLocalApp[] = apps.map((app) => ({
      id: app.id,
      name: app.name,
      publisher: app.publisher,
      version: app.version,
      projectDir: rootDir ? relativeDisplay(rootDir, app.projectDir) : app.projectDir,
      dependencies: app.dependencies,
      description: app.description,
    }));

    for (const env of model?.envs ?? []) {
      const runtime = this.getRuntime(env);
      const credentialsReady = env.credentialIssues.length === 0;
      const resolvedType = runtime.envInfo?.type ?? env.environmentType;
      const isProduction = (resolvedType ?? '').trim().toLowerCase() === 'production';
      const installedApps = credentialsReady && runtime.installedApps !== undefined ? runtime.installedApps : undefined;
      const updateInfo = credentialsReady ? buildUpdateInfoView(runtime.updateInfo, now) : undefined;

      envs.push({
        id: env.id,
        profileName: env.profileName,
        environmentName: env.environmentName,
        environmentType: env.environmentType,
        resolvedType,
        isProduction,
        tenantId: env.tenantId,
        clientId: env.clientId,
        hasClientSecret: Boolean(env.clientSecret),
        secretSource: env.secretSource,
        credentialIssues: env.credentialIssues,
        credentialWarnings: env.credentialWarnings,
        credentialsReady,
        source: env.source,
        sourceFile: env.sourceFile,
        synced: runtime.installedApps !== undefined && credentialsReady,
        syncing: runtime.syncing,
        syncedAt: runtime.syncedAt,
        syncError: runtime.syncError,
        updateInfo,
        updateInfoError: credentialsReady ? runtime.updateInfoError : undefined,
        scheduledOperations: credentialsReady
          ? buildScheduledOperations({
              operations: runtime.scheduledOperations ?? [],
              localApps: apps,
              installedApps: runtime.installedApps,
              update: updateInfo,
            })
          : [],
        scheduledLoadedAt: credentialsReady ? runtime.scheduledLoadedAt : undefined,
        scheduledError: credentialsReady ? runtime.scheduledError : undefined,
        scheduledLoading: runtime.scheduledLoading,
        bcVersion: runtime.envInfo?.version,
        status: runtime.envInfo?.status,
        friendlyName: runtime.envInfo?.friendlyName,
        installedApps: runtime.installedApps ?? [],
      });

      appViews[env.id] = {};
      for (const app of apps) {
        appViews[env.id][app.id] = evaluateAppForEnvironment({
          app,
          localApps: apps,
          installedApps,
          settings,
          credentialsReady,
          credentialIssues: env.credentialIssues,
        });
      }
    }

    const warnings = [...(model?.warnings ?? []), ...(this.modelError ? [this.modelError] : [])];
    const history = {
      runs: this.history.runs,
      versionChanges: this.history.versionChanges,
      persistent: Boolean(this.historyFile?.persistent),
      storageError: this.historyStorageError,
    };

    return {
      workspaceName: model?.paths.name ?? 'No workspace',
      loadedAt: this.loadedAt,
      trusted: vscode.workspace.isTrusted,
      settings,
      envs,
      apps: uiApps,
      appViews,
      deployment: this.deployment,
      history,
      isDeploying: Boolean(this.currentRun),
      busy: {
        syncingAll: this.syncingAll,
        syncingEnvIds: [...this.syncingEnvPromises.keys()],
        cancellingScheduledKeys: [...this.cancellingScheduledKeys],
      },
      warnings,
      notice: this.notice,
    };
  }

  private async ensureHistoryLoaded(): Promise<void> {
    const storageDir = this.context.storageUri?.fsPath;
    const key = storageDir ?? '';
    if (this.historyStorageKey === key && this.historyFile) {
      return;
    }
    this.historyStorageKey = key;
    this.historyFile = new HistoryFileStore(storageDir ? path.join(storageDir, 'history.json') : undefined);
    const loaded = await this.historyFile.load();
    this.history = loaded.store;
    this.historyStorageError = loaded.error;
    if (loaded.error) {
      this.logger.log(`Deployment history: ${loaded.error}`);
    }
  }

  private async persistHistory(): Promise<void> {
    if (!this.historyFile) {
      return;
    }
    const error = await this.historyFile.save(this.history);
    if (error !== this.historyStorageError) {
      this.historyStorageError = error;
      if (error) {
        this.logger.log(`Deployment history: ${error}`);
      }
    }
  }

  private applyUpdateInfo(
    env: EnvironmentConfig,
    runtime: EnvRuntime,
    updateWindowResult: PromiseSettledResult<EnvironmentUpdateWindow | undefined>,
    nextUpdateResult: PromiseSettledResult<EnvironmentNextUpdate | undefined>,
  ): void {
    const info: EnvironmentUpdateInfo = {};
    const errors: string[] = [];
    if (updateWindowResult.status === 'fulfilled') {
      info.updateWindow = updateWindowResult.value;
    } else {
      info.updateWindow = runtime.updateInfo?.updateWindow;
      errors.push(`update window: ${firstLine(describeDeploymentError(updateWindowResult.reason))}`);
    }
    if (nextUpdateResult.status === 'fulfilled') {
      info.nextUpdate = nextUpdateResult.value;
    } else {
      info.nextUpdate = runtime.updateInfo?.nextUpdate;
      errors.push(`next update: ${firstLine(describeDeploymentError(nextUpdateResult.reason))}`);
    }
    runtime.updateInfo = info.updateWindow || info.nextUpdate ? info : undefined;
    runtime.updateInfoError = errors.length > 0 ? errors.join('; ') : undefined;
    if (errors.length > 0) {
      this.logger.log(
        `Could not load update timing for ${env.profileName} (${env.environmentName}): ${runtime.updateInfoError}`,
      );
    }
  }

  async syncEnv(envId: string, manual = false): Promise<void> {
    await this.ensureLoaded();
    const env = this.findEnv(envId);
    if (!env) {
      if (manual) {
        this.setNotice('warning', 'Environment not found. Refresh the dashboard and try again.');
        this.broadcast();
      }
      return;
    }

    const existing = this.syncingEnvPromises.get(envId);
    if (existing) {
      await existing;
      return;
    }

    const runtime = this.getRuntime(env);
    if (env.credentialIssues.length > 0 || !env.clientSecret || !env.tenantId || !env.clientId) {
      runtime.syncing = false;
      runtime.syncError = env.credentialIssues[0] ?? 'Client secret is missing.';
      if (manual) {
        this.setNotice('warning', `Cannot sync ${env.profileName}: credentials are incomplete.`);
      }
      this.broadcast();
      return;
    }

    runtime.syncing = true;
    runtime.syncError = undefined;
    this.broadcast();

    const promise = (async (): Promise<void> => {
      try {
        const api = this.createApi(env);
        const [environmentsResult, appsResult, scheduledResult, updateWindowResult, nextUpdateResult] =
          await Promise.allSettled([
            api.listEnvironments(),
            api.listInstalledApps(env.environmentName),
            api.listScheduledPteOperations(env.environmentName),
            api.getUpdateWindow(env.environmentName),
            api.getNextEnvironmentUpdate(env.environmentName),
          ]);
        if (environmentsResult.status === 'rejected') {
          throw environmentsResult.reason;
        }
        if (appsResult.status === 'rejected') {
          throw appsResult.reason;
        }
        const environments = environmentsResult.value;
        const apps = appsResult.value;
        const info = environments.find(
          (candidate) => candidate.name.toLowerCase() === env.environmentName.toLowerCase(),
        );
        runtime.installedApps = apps;
        runtime.envInfo = info;
        const syncedAt = new Date().toISOString();
        runtime.syncedAt = syncedAt;
        runtime.syncError = undefined;
        const historyResult = detectVersionChanges(
          this.history,
          { id: env.id, envName: env.environmentName },
          apps,
          syncedAt,
        );
        if (historyResult.changed) {
          this.history = historyResult.store;
          await this.persistHistory();
        }
        if (historyResult.changes.length > 0) {
          this.logger.log(
            `Version changes in ${env.environmentName}: ${historyResult.changes
              .map((change) => `${change.name} (${change.kind}${change.toVersion ? ` ${change.toVersion}` : ''})`)
              .join(', ')}.`,
          );
        }
        if (scheduledResult.status === 'fulfilled') {
          runtime.scheduledOperations = scheduledResult.value;
          runtime.scheduledLoadedAt = new Date().toISOString();
          runtime.scheduledError = undefined;
        } else {
          runtime.scheduledError = describeDeploymentError(scheduledResult.reason);
          this.logger.log(
            `Could not read scheduled installs for ${env.profileName} (${env.environmentName}): ${runtime.scheduledError}`,
          );
        }
        this.applyUpdateInfo(env, runtime, updateWindowResult, nextUpdateResult);
        const scheduledSummary =
          scheduledResult.status === 'fulfilled'
            ? `, ${runtime.scheduledOperations?.length ?? 0} scheduled install(s)`
            : ', scheduled installs unavailable';
        const updateView = buildUpdateInfoView(runtime.updateInfo);
        const windowSummary = updateView?.window ? `, update window ${updateView.window.label}` : '';
        this.logger.log(
          `Synced ${env.profileName} (${env.environmentName}): ${apps.length} installed extension(s)${
            info?.version ? `, BC ${info.version}` : ''
          }${scheduledSummary}${windowSummary}.`,
        );
      } catch (error) {
        runtime.syncError = describeDeploymentError(error);
        this.logger.log(`Sync failed for ${env.profileName} (${env.environmentName}): ${runtime.syncError}`);
        if (manual) {
          this.setNotice('error', `Could not sync ${env.profileName}: ${firstLine(runtime.syncError)}`);
        }
      } finally {
        runtime.syncing = false;
        this.syncingEnvPromises.delete(envId);
        this.broadcast();
      }
    })();

    this.syncingEnvPromises.set(envId, promise);
    await promise;
  }

  /** Reloads only the pending scheduled PTE operations for one environment. Errors are kept in state.scheduledError. */
  async refreshScheduled(envId: string, manual = false): Promise<void> {
    await this.ensureLoaded();
    const env = this.findEnv(envId);
    if (!env) {
      if (manual) {
        this.setNotice('warning', 'Environment not found. Refresh the dashboard and try again.');
        this.broadcast();
      }
      return;
    }
    if (env.credentialIssues.length > 0 || !env.clientSecret || !env.tenantId || !env.clientId) {
      const reason = env.credentialIssues[0] ?? 'Client secret is missing.';
      if (manual) {
        this.setNotice('warning', `Cannot load scheduled installs for ${env.profileName}: ${reason}`);
        this.broadcast();
      }
      return;
    }

    const existing = this.loadingScheduledPromises.get(envId);
    if (existing) {
      await existing;
      return;
    }

    const runtime = this.getRuntime(env);
    runtime.scheduledLoading = true;
    this.broadcast();

    const promise = (async (): Promise<void> => {
      try {
        const api = this.createApi(env);
        const [operationsResult, updateWindowResult, nextUpdateResult] = await Promise.allSettled([
          api.listScheduledPteOperations(env.environmentName),
          api.getUpdateWindow(env.environmentName),
          api.getNextEnvironmentUpdate(env.environmentName),
        ]);
        this.applyUpdateInfo(env, runtime, updateWindowResult, nextUpdateResult);
        if (operationsResult.status === 'rejected') {
          throw operationsResult.reason;
        }
        const operations = operationsResult.value;
        runtime.scheduledOperations = operations;
        runtime.scheduledLoadedAt = new Date().toISOString();
        runtime.scheduledError = undefined;
        this.logger.log(
          `Scheduled installs in ${env.profileName} (${env.environmentName}): ${operations.length} pending operation(s).`,
        );
        if (manual) {
          const updateView = buildUpdateInfoView(runtime.updateInfo);
          const windowText = updateView?.window ? ` Next update window: ${updateView.window.label}.` : '';
          this.setNotice(
            'info',
            (operations.length === 0
              ? `No scheduled installs are pending in ${env.profileName}.`
              : `${env.profileName} has ${operations.length} scheduled install${operations.length === 1 ? '' : 's'} pending.`) + windowText,
          );
        }
      } catch (error) {
        runtime.scheduledError = describeDeploymentError(error);
        this.logger.log(
          `Could not read scheduled installs for ${env.profileName} (${env.environmentName}): ${runtime.scheduledError}`,
        );
        if (manual) {
          this.setNotice(
            'error',
            `Could not load scheduled installs for ${env.profileName}: ${firstLine(runtime.scheduledError)}`,
          );
        }
      } finally {
        runtime.scheduledLoading = false;
        this.loadingScheduledPromises.delete(envId);
        this.broadcast();
      }
    })();

    this.loadingScheduledPromises.set(envId, promise);
    await promise;
  }

  async syncAll(manual = false): Promise<void> {
    await this.ensureLoaded();
    const envs = this.model?.envs ?? [];
    if (envs.length === 0) {
      if (manual) {
        this.setNotice(
          'warning',
          'No environments found. Add Business Central environments to .vscode/launch.json or run "BC Deploy: Set Up Workspace".',
        );
        this.broadcast();
      }
      return;
    }
    if (this.syncingAll) {
      await Promise.allSettled([...this.syncingEnvPromises.values()]);
      return;
    }

    this.syncingAll = true;
    this.broadcast();
    try {
      await Promise.all(envs.map((env) => this.syncEnv(env.id, false)));
    } finally {
      this.syncingAll = false;
    }

    if (manual) {
      const failed = envs.filter((env) => this.getRuntime(env).syncError);
      const ok = envs.length - failed.length;
      if (failed.length === 0) {
        this.setNotice('info', `Synced ${ok} environment${ok === 1 ? '' : 's'}.`);
      } else {
        this.setNotice(
          'warning',
          `Synced ${ok} of ${envs.length} environments. Could not sync: ${failed.map((env) => env.profileName).join(', ')}.`,
        );
      }
    }
    this.broadcast();
  }

  async getVersionSummary(envId: string): Promise<EnvVersionSummary> {
    await this.ensureLoaded();
    const env = this.findEnv(envId);
    if (!env || !this.model) {
      throw new Error('Environment not found. Refresh the dashboard.');
    }
    const runtime = this.getRuntime(env);
    const credentialsReady = env.credentialIssues.length === 0;
    const installed = credentialsReady ? runtime.installedApps : undefined;
    const settings = toUiSettings(this.model.hostSettings);
    const summary: EnvVersionSummary = {
      total: this.model.apps.length,
      current: 0,
      update: 0,
      notInstalled: 0,
      ahead: 0,
      unknown: 0,
      blocked: 0,
      details: [],
    };
    for (const app of this.model.apps) {
      const view = evaluateAppForEnvironment({
        app,
        localApps: this.model.apps,
        installedApps: installed,
        settings,
        credentialsReady,
        credentialIssues: env.credentialIssues,
      });
      switch (view.state) {
        case 'current':
          summary.current += 1;
          break;
        case 'update':
          summary.update += 1;
          break;
        case 'not-installed':
          summary.notInstalled += 1;
          break;
        case 'ahead':
          summary.ahead += 1;
          break;
        default:
          summary.unknown += 1;
          break;
      }
      if (view.blockers.length > 0) {
        summary.blocked += 1;
      }
      summary.details.push({
        appId: app.id,
        name: app.name,
        localVersion: app.version,
        installedVersion: view.installedVersion,
        state: view.state,
        blockers: view.blockers,
        warnings: view.warnings,
      });
    }
    return summary;
  }

  private requireEnv(envId: string): EnvironmentConfig {
    const env = this.findEnv(envId);
    if (!env) {
      throw new Error('Environment not found. Refresh the dashboard.');
    }
    return env;
  }

  private requireCredentials(env: EnvironmentConfig): void {
    if (env.credentialIssues.length > 0 || !env.tenantId || !env.clientId || !env.clientSecret) {
      throw new Error(
        `Credentials are not ready for ${env.profileName}. ${env.credentialIssues[0] ?? 'Run "BC Deploy: Set Environment Secret".'}`,
      );
    }
  }

  async deployApps(envId: string, appIds: string[] | 'all'): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      throw new Error('Trust this workspace before deploying extensions.');
    }
    if (this.currentRun) {
      throw new Error('A deployment is already running. Wait for it to finish.');
    }
    await this.ensureLoaded();
    const env = this.requireEnv(envId);
    this.requireCredentials(env);
    const model = this.model;
    if (!model) {
      throw new Error('The workspace is not loaded.');
    }

    let selected = appIds === 'all' ? [...model.apps] : model.apps.filter((app) => appIds.includes(app.id));
    if (selected.length === 0) {
      throw new Error(appIds === 'all' ? 'No AL projects were found in the workspace.' : 'The selected extension is no longer in the workspace.');
    }

    if (model.hostSettings.askBeforeDeploy && model.hostSettings.checkEnvironmentVersion && appIds !== 'all' && selected.length === 1) {
      await this.syncEnv(env.id, false);
      const runtime = this.getRuntime(env);
      const app = selected[0];
      const remote = runtime.installedApps ? findInstalledApp(runtime.installedApps, app.id) : undefined;
      if (remote && compareVersions(remote.version, app.version) >= 0) {
        const choice = await vscode.window.showWarningMessage(
          `${app.name} ${remote.version} is already in ${env.environmentName}`,
          {
            modal: true,
            detail: `Local version is ${app.version}. Increment the version manually before deploying?`,
          },
          'Increment version...',
          'Deploy without increment',
          'Cancel',
        );
        if (!choice || choice === 'Cancel') {
          this.setNotice('info', 'Deployment cancelled.');
          this.broadcast();
          return;
        }
        if (choice === 'Increment version...') {
          const newVersion = await this.incrementVersionFlow(app.id);
          if (!newVersion) {
            this.setNotice('info', 'Deployment cancelled.');
            this.broadcast();
            return;
          }
          const updatedApp = this.findApp(app.id);
          if (!updatedApp) {
            throw new Error('The extension was removed from the workspace.');
          }
          selected = [updatedApp];
        }
      }
    }

    // Prompts above can run reloads (after a version bump), so read the model again.
    const currentModel = this.model;
    if (!currentModel) {
      throw new Error('The workspace is not loaded.');
    }
    const currentEnv = this.requireEnv(envId);
    this.requireCredentials(currentEnv);
    const currentSelected = selected.map((app) => this.findApp(app.id) ?? app);
    if (currentSelected.length === 0) {
      throw new Error('The selected extension is no longer in the workspace.');
    }

    let plan: LocalApp[];
    try {
      plan = orderLocalApps(currentSelected, currentModel.apps, currentModel.hostSettings.includeLocalDependencies);
    } catch (error) {
      throw new Error(describeDeploymentError(error));
    }

    const requestedIds = new Set(currentSelected.map((app) => normalizeAppId(app.id)));
    const planLines = plan
      .map(
        (app, index) =>
          `${index + 1}. ${app.name} ${app.version}${requestedIds.has(normalizeAppId(app.id)) ? '' : ' (dependency)'}`,
      )
      .join('\n');
    const runtime = this.getRuntime(currentEnv);
    const resolvedType = runtime.envInfo?.type ?? currentEnv.environmentType ?? 'Business Central';
    const production = resolvedType.trim().toLowerCase() === 'production';
    const hostSettings = currentModel.hostSettings;
    const summaryLines = [
      `Environment: ${currentEnv.profileName} (${currentEnv.environmentName}, ${resolvedType})`,
      `Tenant: ${currentEnv.tenantId}`,
      'Order:',
      planLines,
      `Schedule: ${hostSettings.deploymentSchedule} · Sync mode: ${hostSettings.syncMode}`,
    ];
    if (hostSettings.unpublishOldVersions) {
      summaryLines.push('After install: unpublish earlier non-installed versions of the same extension');
    }
    const summary = summaryLines.join('\n');

    let acceptTerms = hostSettings.acceptIsvEula;
    const eulaText =
      'By deploying, you agree to the ISV end-user license terms and privacy policy for this extension and its dependencies, and to the Microsoft terms for installing apps through the API.';

    if (!acceptTerms) {
      const title = production ? 'Accept terms and deploy to production?' : 'Accept terms and deploy?';
      const button = production ? 'Accept & Deploy to Production' : 'Accept & Deploy';
      const choice = await vscode.window.showWarningMessage(
        title,
        { modal: true, detail: `${summary}\n\n${eulaText}` },
        button,
      );
      if (!choice) {
        this.setNotice('info', 'Deployment cancelled.');
        this.broadcast();
        return;
      }
      acceptTerms = true;
    } else if (production || plan.length > 1) {
      const title = production ? 'Deploy to production?' : `Deploy ${plan.length} extensions?`;
      const button = production ? 'Deploy to Production' : `Deploy ${plan.length} extensions`;
      const choice = await vscode.window.showWarningMessage(title, { modal: true, detail: summary }, button);
      if (!choice) {
        this.setNotice('info', 'Deployment cancelled.');
        this.broadcast();
        return;
      }
    }

    if (this.currentRun) {
      throw new Error('A deployment is already running. Wait for it to finish.');
    }
    this.logger.log(`Deployment confirmed for ${currentEnv.profileName} (${currentEnv.environmentName}), ${plan.length} extension(s).`);
    await this.startDeployment(currentEnv, currentSelected, acceptTerms);
  }

  private async startDeployment(env: EnvironmentConfig, selectedApps: LocalApp[], acceptTerms: boolean): Promise<void> {
    const model = this.model;
    if (!model) {
      throw new Error('The workspace is not loaded.');
    }
    const api = this.createApi(env);
    const settings: HostSettings = model.hostSettings;
    const outputDir = settings.packageOutputDir
      ? path.resolve(model.paths.rootDir, settings.packageOutputDir)
      : undefined;
    const packageContext = {
      workspaceRoot: model.paths.rootDir,
      workspaceFolders: model.paths.folders,
      outputDir,
      commandTemplate: settings.packageCommand,
      log: (line: string): void => this.logger.log(`[package] ${line}`),
    };
    const hooks: DeploymentHooks = {
      packageApp: (app) => packageLocalApp(app, packageContext),
      readFile: async (filePath) => new Uint8Array(await fs.readFile(filePath)),
      sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
      now: () => Date.now(),
      log: (line) => this.logger.log(`[${env.environmentName}] ${line}`),
      onUpdate: (snapshot) => {
        this.deployment = snapshot;
        this.broadcast();
      },
    };

    const runId = randomUUID();
    const deploySettings: DeploySettings = {
      checkEnvironmentVersion: settings.checkEnvironmentVersion,
      allowDowngrade: settings.allowDowngrade,
      autoInstallExternalDependencies: settings.autoInstallExternalDependencies,
      includeLocalDependencies: settings.includeLocalDependencies,
      acceptIsvEula: acceptTerms,
      unpublishOldVersions: settings.unpublishOldVersions,
      deploymentSchedule: settings.deploymentSchedule,
      syncMode: settings.syncMode,
      languageId: settings.languageId,
    };

    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    this.currentRun = done;
    this.broadcast();
    this.logger.log(`Starting deployment run ${runId} to ${env.profileName} (${env.environmentName}).`);

    let result: DeploymentSnapshot;
    try {
      result = await runDeployment(
        {
          runId,
          env,
          selectedApps,
          allLocalApps: model.apps,
          settings: deploySettings,
          envLabel: env.profileName,
          pollIntervalMs: settings.pollIntervalMs,
          pollTimeoutSeconds: settings.pollTimeoutSeconds,
          updateInfo: this.getRuntime(env).updateInfo,
        },
        api,
        hooks,
      );
    } catch (error) {
      const message = describeDeploymentError(error);
      this.logger.log(`Deployment run failed unexpectedly: ${message}`);
      result = {
        runId,
        envId: env.id,
        envName: env.environmentName,
        envLabel: env.profileName,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        status: 'failed',
        steps: [],
        logs: [],
        error: message,
      };
    }

    this.deployment = result;
    this.currentRun = undefined;
    resolveDone();
    this.history = recordDeploymentRun(this.history, result, {
      schedule: deploySettings.deploymentSchedule,
      syncMode: deploySettings.syncMode,
    });
    await this.persistHistory();

    const installed = result.steps.filter((step) => step.status === 'succeeded').length;
    const skipped = result.steps.filter((step) => step.status === 'skipped').length;
    if (result.status === 'succeeded') {
      const parts = [`${installed} installed`, ...(skipped > 0 ? [`${skipped} already current`] : [])];
      this.setNotice('info', `Deployment to ${env.profileName} finished: ${parts.join(', ')}.`);
      void vscode.window.showInformationMessage(`BC Deploy: ${this.notice?.message ?? 'Deployment finished.'}`);
    } else if (result.status === 'scheduled') {
      this.setNotice(
        'warning',
        `Deployment to ${env.profileName} is scheduled. Open Scheduled installs to cancel it or see when blocked dependent extensions can continue.`,
      );
      void vscode.window.showWarningMessage(`BC Deploy: ${this.notice?.message ?? 'Deployment scheduled.'}`);
    } else {
      const reason = firstLine(result.error ?? 'Unknown deployment error');
      this.setNotice('error', `Deployment to ${env.profileName} failed: ${reason}`);
      void vscode.window.showErrorMessage(`BC Deploy: Deployment failed. ${reason}`);
    }
    this.logger.log(`Deployment run ${runId} finished with status ${result.status}.`);
    this.broadcast();
    await this.syncEnv(env.id, false);
  }

  /** Manually increments app.json. Never called automatically unless the user picked an increment. */
  async incrementVersionFlow(
    appId?: string,
    presetPart?: VersionBumpPart | 'custom',
    silent = false,
  ): Promise<string | undefined> {
    await this.ensureLoaded();
    const apps = this.model?.apps ?? [];
    if (apps.length === 0) {
      throw new Error('No AL projects with an app.json file were found in the workspace.');
    }

    let app: LocalApp | undefined;
    if (appId) {
      app = this.findApp(appId);
      if (!app) {
        throw new Error('The selected extension is no longer in the workspace.');
      }
    } else {
      app = this.getActiveApp();
      if (!app) {
        const picked = await vscode.window.showQuickPick(
          apps.map((candidate) => ({
            label: candidate.name,
            description: `v${candidate.version}`,
            detail: `${candidate.publisher} · ${relativeDisplay(this.model?.paths.rootDir ?? '', candidate.projectDir)}`,
            appId: candidate.id,
          })),
          { placeHolder: 'Select the extension to version' },
        );
        if (!picked) {
          return undefined;
        }
        app = this.findApp(picked.appId);
      }
    }
    if (!app) {
      return undefined;
    }

    let part: VersionBumpPart | 'custom' | undefined = presetPart;
    if (!part) {
      interface VersionPick extends vscode.QuickPickItem {
        part: VersionBumpPart | 'custom';
      }
      const picks: VersionPick[] = [
        { label: 'Major', description: incrementVersion(app.version, 'major'), detail: 'Breaking changes. Resets minor, build, and revision.', part: 'major' },
        { label: 'Minor', description: incrementVersion(app.version, 'minor'), detail: 'New features. Resets build and revision.', part: 'minor' },
        { label: 'Build', description: incrementVersion(app.version, 'build'), detail: 'Build number. Resets revision.', part: 'build' },
        { label: 'Revision', description: incrementVersion(app.version, 'revision'), detail: 'Small fix or rebuild.', part: 'revision' },
        { label: 'Custom version...', description: app.version, detail: 'Type a four-part version number.', part: 'custom' },
      ];
      const picked = await vscode.window.showQuickPick(picks, {
        placeHolder: `Version for ${app.name} (current: ${app.version})`,
      });
      if (!picked) {
        return undefined;
      }
      part = picked.part;
    }

    let newVersion: string;
    if (part === 'custom') {
      const input = await vscode.window.showInputBox({
        title: `New version for ${app.name}`,
        prompt: 'Enter a four-part version: major.minor.build.revision',
        value: app.version,
        validateInput: (value) => (isValidVersion(value) ? undefined : 'Use four numbers separated by dots, for example 1.2.0.0.'),
      });
      if (input === undefined) {
        return undefined;
      }
      newVersion = input.trim();
    } else {
      newVersion = incrementVersion(app.version, part);
    }

    if (newVersion === app.version) {
      if (!silent) {
        this.setNotice('info', `${app.name} is already version ${newVersion}.`);
        this.broadcast();
      }
      return newVersion;
    }

    await this.writeAppVersion(app, newVersion);
    this.logger.log(`Incremented ${app.name} version: ${app.version} -> ${newVersion}.`);
    await this.reloadModel();
    if (!silent) {
      this.setNotice('info', `${app.name} version updated to ${newVersion}.`);
    }
    this.broadcast();
    return newVersion;
  }

  private async writeAppVersion(app: LocalApp, newVersion: string): Promise<void> {
    const uri = vscode.Uri.file(app.manifestPath);
    const document = await vscode.workspace.openTextDocument(uri);
    const content = document.getText();
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const edits = modify(content, ['version'], newVersion, {
      formattingOptions: { insertSpaces: true, tabSize: 2, eol },
    });
    const updated = applyEdits(content, edits);
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(content.length)), updated);
    const applied = await vscode.workspace.applyEdit(workspaceEdit);
    if (!applied) {
      throw new Error(`Could not update ${app.manifestPath}.`);
    }
    const saved = await document.save();
    if (!saved) {
      throw new Error(`Could not save ${app.manifestPath}.`);
    }
  }

  async setSecretFlow(
    envId?: string,
    presetSecret?: string,
  ): Promise<{ envLabel: string; label: string; kind: 'dotenv' | 'secretStorage' } | undefined> {
    await this.ensureLoaded();
    const model = this.model;
    if (!model) {
      throw new Error(this.modelError ?? 'The workspace is not loaded.');
    }
    if (model.envs.length === 0) {
      throw new Error('No environments found. Add a Business Central environment to .vscode/launch.json first.');
    }

    let env = envId ? this.findEnv(envId) : undefined;
    if (envId && !env) {
      throw new Error('Environment not found. Refresh the dashboard.');
    }
    if (!env) {
      const picked = await vscode.window.showQuickPick(
        model.envs.map((candidate) => ({
          label: candidate.profileName,
          description: `${candidate.environmentName}${candidate.environmentType ? ` · ${candidate.environmentType}` : ''}`,
          detail:
            candidate.credentialIssues.length > 0
              ? candidate.credentialIssues[0]
              : candidate.secretSource
                ? `Secret from ${candidate.secretSource}`
                : 'Credentials ready',
          envId: candidate.id,
        })),
        { placeHolder: 'Select the environment to store a client secret for' },
      );
      if (!picked) {
        return undefined;
      }
      env = this.findEnv(picked.envId);
    }
    if (!env) {
      return undefined;
    }
    if (env.secretFromLiteral) {
      throw new Error(
        `The environment '${env.profileName}' reads a literal secret from launch configuration. Replace it with \${env:BC_${env.envKey}_CLIENT_SECRET} or add "clientSecretVar" so BC Deploy can store it safely.`,
      );
    }

    let secret = presetSecret;
    if (secret === undefined) {
      secret = await vscode.window.showInputBox({
        title: `Client secret for ${env.profileName}`,
        prompt: `Stored in ${env.secretStorageKey ? `VS Code SecretStorage (${env.secretStorageKey})` : envFileLabel(model.paths.rootDir, env.secretEnvFile ?? resolveSecretsFile(model.paths.rootDir, model.hostSettings.secretsFile))}. The value is never shown again.`,
        password: true,
        ignoreFocusOut: true,
        validateInput: (value) => (value.trim() ? undefined : 'Enter a client secret.'),
      });
      if (secret === undefined) {
        return undefined;
      }
    }

    const envLabel = env.profileName;
    const defaultEnvFile = resolveSecretsFile(model.paths.rootDir, model.hostSettings.secretsFile);
    const result = await storeEnvironmentSecret(env, secret, {
      rootDir: model.paths.rootDir,
      defaultEnvFile,
      defaultEnvFileLabel: envFileLabel(model.paths.rootDir, defaultEnvFile),
      secretStorage: this.context.secrets,
    });
    this.logger.log(`Stored client secret for ${envLabel} in ${result.label}.`);
    await this.reloadModel();
    this.setNotice('info', `Stored the client secret for ${envLabel} in ${result.label}.`);
    this.broadcast();
    return { envLabel, label: result.label, kind: result.kind };
  }

  async scaffoldFlow(): Promise<ScaffoldResult> {
    await this.ensureLoaded();
    const rootDir = this.model?.paths.rootDir;
    if (!rootDir) {
      throw new Error(this.modelError ?? 'Open a folder before setting up the workspace.');
    }
    const result = await scaffoldWorkspace(rootDir);
    this.logger.log(
      `Workspace setup: launch.json ${result.launchCreated ? 'created' : 'left unchanged'}, .env.bcdeploy.example ${result.envExampleCreated ? 'created' : 'left unchanged'}, .gitignore ${result.gitignoreUpdated ? 'updated' : 'unchanged'}.`,
    );
    await this.reloadModel();
    this.setNotice(
      'info',
      result.launchCreated
        ? 'Created a sample .vscode/launch.json and .env.bcdeploy.example. Fill in the values in .env.bcdeploy, then refresh.'
        : 'Existing .vscode/launch.json was not changed. Added .env.bcdeploy.example if it was missing.',
    );
    this.broadcast();
    return result;
  }

  async unpublishOldFlow(envId: string, appId: string): Promise<CleanupResult | undefined> {
    if (!vscode.workspace.isTrusted) {
      throw new Error('Trust this workspace before changing extensions in an environment.');
    }
    await this.ensureLoaded();
    const env = this.requireEnv(envId);
    this.requireCredentials(env);
    const app = this.findApp(appId);
    if (!app) {
      throw new Error('The selected extension is no longer in the workspace.');
    }

    const runtime = this.getRuntime(env);
    if (!runtime.installedApps) {
      await this.syncEnv(env.id, false);
    }
    const installed = runtime.installedApps ? findInstalledApp(runtime.installedApps, app.id) : undefined;
    const keepVersion = installed?.version ?? app.version;
    const choice = await vscode.window.showWarningMessage(
      `Unpublish old versions of ${app.name}?`,
      {
        modal: true,
        detail: `Environment: ${env.profileName} (${env.environmentName})\nVersions lower than ${keepVersion} that are not installed will be unpublished. Installed extensions and data are not changed.\n\nThis uses the Automation API and needs the Automation.ReadWrite.All permission.`,
      },
      'Unpublish Old Versions',
    );
    if (!choice) {
      return undefined;
    }

    const api = this.createApi(env);
    this.logger.log(`Unpublishing old non-installed versions of ${app.name} in ${env.environmentName} (keeping ${keepVersion}).`);
    const result = await unpublishOldVersionsForApp(api, env.environmentName, app, keepVersion);
    if (result.warnings.length > 0) {
      if (result.unpublishedVersions.length > 0) {
        this.setNotice(
          'warning',
          `Unpublished ${result.unpublishedVersions.join(', ')}. ${result.warnings.length} version(s) could not be unpublished. See the log for details.`,
        );
      } else {
        this.setNotice('warning', `No versions were unpublished. ${firstLine(result.warnings[0])}`);
      }
      for (const warning of result.warnings) {
        this.logger.log(`Cleanup warning: ${warning}`);
      }
    } else if (result.unpublishedVersions.length > 0) {
      this.setNotice(
        'info',
        `Unpublished ${result.unpublishedVersions.length} old version${result.unpublishedVersions.length === 1 ? '' : 's'} of ${app.name}: ${result.unpublishedVersions.join(', ')}.`,
      );
    } else {
      this.setNotice('info', `No earlier non-installed versions of ${app.name} were found.`);
    }
    this.logger.log(
      `Cleanup for ${app.name}: unpublished [${result.unpublishedVersions.join(', ')}], warnings ${result.warnings.length}.`,
    );
    this.broadcast();
    return result;
  }

  async cancelScheduledFlow(envId: string, operationKey: string): Promise<boolean> {
    if (!vscode.workspace.isTrusted) {
      throw new Error('Trust this workspace before cancelling scheduled installs.');
    }
    await this.ensureLoaded();
    const env = this.requireEnv(envId);
    this.requireCredentials(env);
    const runtime = this.getRuntime(env);
    const view = buildScheduledOperations({
      operations: runtime.scheduledOperations ?? [],
      localApps: this.model?.apps ?? [],
      installedApps: runtime.installedApps,
    }).find((candidate) => candidate.key === operationKey);
    if (!view) {
      throw new Error('The scheduled install is no longer in the list. Refresh the environment and try again.');
    }
    if (!view.canCancel) {
      throw new Error(view.cancelReason ?? 'This scheduled install cannot be cancelled from the dashboard.');
    }
    const targetVersion = view.targetVersion;
    const scheduleKind = toDeferredSchedule(view.scheduleKind);
    if (!targetVersion || !scheduleKind) {
      throw new Error('The scheduled install is missing the target version or schedule kind, so it cannot be cancelled.');
    }

    const busyKey = `${env.id}::${view.key}`;
    if (this.cancellingScheduledKeys.has(busyKey)) {
      return false;
    }

    const dependentNames = view.blockedDependents.map((dependent) => `${dependent.name} ${dependent.version}`);
    const details = [
      `Environment: ${env.profileName} (${env.environmentName})`,
      `Extension: ${view.appName}${view.publisher ? ` (${view.publisher})` : ''}`,
      `Version: ${targetVersion}${view.sourceVersion && view.sourceVersion !== targetVersion ? ` (installed: ${view.sourceVersion})` : ''}`,
      `Schedule: ${view.scheduleLabel}${view.scheduleDetail ? ` (${view.scheduleDetail})` : ''}${
        view.targetRelease ? ` for platform release ${view.targetRelease}` : ''
      }`,
    ];
    if (dependentNames.length > 0) {
      details.push(
        `Waiting on this install: ${dependentNames.join(', ')}.`,
        'These workspace extensions are no longer blocked by this install after it is cancelled.',
      );
    }
    details.push(
      '',
      'Cancelling permanently removes the uploaded .app file for this version from environment storage. Installed extensions and data are not changed.',
    );

    const choice = await vscode.window.showWarningMessage(
      `Cancel scheduled install of ${view.appName} ${targetVersion}?`,
      { modal: true, detail: details.join('\n') },
      'Cancel Scheduled Install',
    );
    if (!choice) {
      return false;
    }

    this.cancellingScheduledKeys.add(busyKey);
    this.broadcast();
    let result: OperationRecord;
    try {
      const api = this.createApi(env);
      this.logger.log(
        `Cancelling the scheduled ${view.scheduleLabel.toLowerCase()} install of ${view.appName} ${targetVersion} in ${env.environmentName} (operation ${view.id || 'unknown'}).`,
      );
      result = await api.cancelScheduledPteVersion(env.environmentName, view.appId, targetVersion, scheduleKind);
    } catch (error) {
      const text = `Could not cancel the scheduled install of ${view.appName} ${targetVersion} in ${env.profileName}: ${firstLine(describeDeploymentError(error))}`;
      this.logger.log(text);
      throw new Error(text);
    } finally {
      this.cancellingScheduledKeys.delete(busyKey);
    }

    runtime.scheduledOperations = (runtime.scheduledOperations ?? []).filter(
      (operation) => scheduledOperationKey(operation) !== view.key,
    );
    const resultDetail = result.id
      ? ` Cancel operation ${result.id}${result.status ? ` (${result.status})` : ''}.`
      : '';
    let notice = `Cancelled the scheduled install of ${view.appName} ${targetVersion} in ${env.profileName}.${resultDetail}`;
    if (dependentNames.length > 0) {
      notice += ` No longer blocked by this install: ${dependentNames.join(', ')}.`;
    }
    this.logger.log(notice);
    await this.refreshScheduled(env.id, false);
    this.setNotice('info', notice);
    this.broadcast();
    return true;
  }

  /** Exports saved runs and version changes as JSON or version changes as CSV. Returns the saved path, or undefined when cancelled. */
  async exportHistoryFlow(envId?: string, format: 'json' | 'csv' = 'json'): Promise<string | undefined> {
    await this.ensureLoaded();
    const env = envId ? this.findEnv(envId) : undefined;
    if (envId && !env) {
      throw new Error('Environment not found. Refresh the dashboard and try again.');
    }
    const exportedAt = new Date().toISOString();
    const stamp = exportedAt.slice(0, 10);
    const slug = env
      ? `-${env.profileName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'environment'}`
      : '';
    const fileName = `bc-deploy-history${slug}-${stamp}.${format}`;
    const rootDir = this.model?.paths.rootDir;
    const defaultUri = rootDir ? vscode.Uri.file(path.join(rootDir, fileName)) : vscode.Uri.file(fileName);
    const target = await vscode.window.showSaveDialog({
      title: `Export deployment history as ${format.toUpperCase()}`,
      defaultUri,
      filters: format === 'csv' ? { CSV: ['csv'] } : { JSON: ['json'] },
    });
    if (!target) {
      return undefined;
    }
    const content =
      format === 'csv'
        ? versionChangesToCsv(filterHistory(this.history, env?.id).versionChanges)
        : historyExportJson(this.history, {
            envId: env?.id,
            envName: env?.environmentName,
            workspace: this.model?.paths.name,
            exportedAt,
          });
    try {
      await vscode.workspace.fs.writeFile(target, Buffer.from(content, 'utf8'));
    } catch (error) {
      throw new Error(`Could not write the history export: ${firstLine(describeDeploymentError(error))}`);
    }
    const label = format === 'csv' ? 'version changes (CSV)' : 'deployment history (JSON)';
    const savedPath = target.fsPath || target.toString();
    this.logger.log(
      `Exported ${label}${env ? ` for ${env.profileName} (${env.environmentName})` : ' for all environments'} to ${savedPath}.`,
    );
    this.setNotice(
      'info',
      `Exported ${label}${env ? ` for ${env.profileName}` : ' for all environments'}${
        target.fsPath ? ` to ${path.basename(target.fsPath)}` : ''
      }.`,
    );
    this.broadcast();
    return savedPath;
  }

  /** Clears saved runs and version changes for one environment, or for all environments. Keeps version snapshots. */
  async clearHistoryFlow(envId?: string): Promise<boolean> {
    await this.ensureLoaded();
    const env = envId ? this.findEnv(envId) : undefined;
    if (envId && !env) {
      throw new Error('Environment not found. Refresh the dashboard and try again.');
    }
    const scope = env ? `for ${env.profileName} (${env.environmentName})` : 'for all environments';
    const choice = await vscode.window.showWarningMessage(
      `Clear deployment history ${scope}?`,
      {
        modal: true,
        detail:
          'Saved deployment runs and installed-version changes for this scope are deleted from the workspace history file. Version snapshots that detect future changes are kept. This cannot be undone.',
      },
      'Clear History',
    );
    if (!choice) {
      return false;
    }
    this.history = clearHistory(this.history, env?.id);
    await this.persistHistory();
    this.logger.log(`Cleared deployment history ${scope}.`);
    this.setNotice('info', `Cleared deployment history ${scope}.`);
    this.broadcast();
    return true;
  }

  async openAppJson(appId?: string): Promise<void> {
    await this.ensureLoaded();
    let app = appId ? this.findApp(appId) : this.getActiveApp();
    if (!app && this.model && this.model.apps.length === 1) {
      app = this.model.apps[0];
    }
    if (!app && this.model && this.model.apps.length > 1) {
      const picked = await vscode.window.showQuickPick(
        this.model.apps.map((candidate) => ({
          label: candidate.name,
          description: `v${candidate.version}`,
          appId: candidate.id,
        })),
        { placeHolder: 'Select the app.json to open' },
      );
      if (picked) {
        app = this.findApp(picked.appId);
      }
    }
    if (!app) {
      throw new Error('Select an AL project first.');
    }
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(app.manifestPath));
    await vscode.window.showTextDocument(document, { preview: false });
  }

  private async updateUiSetting(key: unknown, value: unknown): Promise<void> {
    if (typeof key !== 'string' || !isUiSettingKey(key)) {
      throw new Error('Unknown setting.');
    }
    if (key === 'deploy.deploymentSchedule') {
      if (typeof value !== 'string' || !(SCHEDULES as readonly string[]).includes(value)) {
        throw new Error('Invalid deployment schedule.');
      }
    } else if (key === 'deploy.syncMode') {
      if (typeof value !== 'string' || !(SYNC_MODES as readonly string[]).includes(value)) {
        throw new Error('Invalid sync mode.');
      }
    } else if (typeof value !== 'boolean') {
      throw new Error('This setting needs a true or false value.');
    }

    const configuration = vscode.workspace.getConfiguration('bcDeploy');
    await configuration.update(key, value, vscode.ConfigurationTarget.Workspace);
    this.logger.log(`Updated setting bcDeploy.${key} to ${String(value)}.`);
    await this.reloadModel();
    this.broadcast();
  }

  private async handleReady(session: DashboardSession): Promise<void> {
    await this.ensureLoaded();
    this.sendState(session);
    if (!this.autoSyncStarted) {
      this.autoSyncStarted = true;
      void this.syncAll(false);
    }
  }

  private async handleMessage(session: DashboardSession, raw: unknown): Promise<void> {
    if (!isRecord(raw) || typeof raw.type !== 'string') {
      return;
    }
    const message = raw;
    try {
      switch (message.type) {
        case 'ready':
          await this.handleReady(session);
          break;
        case 'refreshAll':
          await this.refreshAll(true);
          break;
        case 'syncAll':
          await this.syncAll(true);
          break;
        case 'syncEnv':
          if (typeof message.envId === 'string') {
            await this.syncEnv(message.envId, true);
          }
          break;
        case 'deploy':
          if (typeof message.envId === 'string' && typeof message.appId === 'string') {
            await this.deployApps(message.envId, [message.appId]);
          }
          break;
        case 'deployWorkspace':
          if (typeof message.envId === 'string') {
            await this.deployApps(message.envId, 'all');
          }
          break;
        case 'bumpVersion':
          if (typeof message.appId === 'string') {
            await this.incrementVersionFlow(message.appId);
          }
          break;
        case 'setSecret':
          await this.setSecretFlow(typeof message.envId === 'string' ? message.envId : undefined);
          break;
        case 'unpublishOld':
          if (typeof message.envId === 'string' && typeof message.appId === 'string') {
            await this.unpublishOldFlow(message.envId, message.appId);
          }
          break;
        case 'refreshScheduled':
          if (typeof message.envId === 'string') {
            await this.refreshScheduled(message.envId, true);
          }
          break;
        case 'cancelScheduled':
          if (typeof message.envId === 'string' && typeof message.key === 'string') {
            await this.cancelScheduledFlow(message.envId, message.key);
          }
          break;
        case 'exportHistory':
          if (message.envId === undefined || typeof message.envId === 'string') {
            await this.exportHistoryFlow(
              typeof message.envId === 'string' ? message.envId : undefined,
              isHistoryExportFormat(message.format) ? message.format : 'json',
            );
          }
          break;
        case 'clearHistory':
          if (message.envId === undefined || typeof message.envId === 'string') {
            await this.clearHistoryFlow(typeof message.envId === 'string' ? message.envId : undefined);
          }
          break;
        case 'updateSetting':
          await this.updateUiSetting(message.key, message.value);
          break;
        case 'openPanel':
          this.openPanel();
          break;
        case 'openAppJson':
          await this.openAppJson(typeof message.appId === 'string' ? message.appId : undefined);
          break;
        case 'scaffold':
          await this.scaffoldFlow();
          break;
        case 'showLog':
          this.logger.show();
          break;
        case 'dismissNotice':
          this.notice = undefined;
          this.broadcast();
          break;
        default:
          break;
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.logger.log(`Action failed (${message.type}): ${text}`);
      this.setNotice('error', text);
      this.broadcast();
    }
  }

  dispose(): void {
    this.panel?.dispose();
    this.panel = undefined;
    for (const session of [...this.sessions]) {
      this.detach(session);
    }
    this.sessions.clear();
  }
}
