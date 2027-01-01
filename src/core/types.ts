export type DeploymentSchedule = 'Immediate' | 'UpdateWindow' | 'NextMinorUpdate' | 'NextMajorUpdate';
export type DeferredDeploymentSchedule = Exclude<DeploymentSchedule, 'Immediate'>;
export type SyncMode = 'Add' | 'ForceSync';
export type VersionBumpPart = 'major' | 'minor' | 'build' | 'revision';
export type AppEnvState = 'current' | 'update' | 'not-installed' | 'ahead' | 'unknown';

export interface AppDependency {
  id: string;
  name?: string;
  publisher?: string;
  version?: string;
}

export interface LocalApp {
  id: string;
  name: string;
  publisher: string;
  version: string;
  projectDir: string;
  manifestPath: string;
  workspaceFolder?: string;
  dependencies: AppDependency[];
  description?: string;
}

export interface InstalledApp {
  appId: string;
  name: string;
  publisher: string;
  version: string;
  state?: string;
  appType?: string;
  canBeUninstalled?: boolean;
  lastOperationId?: string;
  lastUpdateAttemptResult?: string;
  lastUninstallOperationId?: string;
  lastUninstallAttemptResult?: string;
}

export interface OperationRecord {
  id: string;
  type?: string;
  appId?: string;
  status: string;
  sourceAppVersion?: string;
  targetAppVersion?: string;
  createdOn?: string;
  startedOn?: string;
  completedOn?: string;
  errorMessage?: string;
  scheduleKind?: string;
  createdBy?: string;
}

export interface ScheduledPteOperation extends OperationRecord {
  appId: string;
  scheduleKind?: string;
  name?: string;
  publisher?: string;
  targetRelease?: string;
  syncMode?: string;
  languageId?: string;
  countryCode?: string;
  parameters?: Record<string, unknown>;
}

export interface ScheduledDependentView {
  appId: string;
  name: string;
  version: string;
  /** 1 = direct dependency on the scheduled app; 2 or more = indirect workspace dependent. */
  depth: number;
  /** Required version of the scheduled app for direct dependents. */
  requiredVersion?: string;
  /** Name of the dependent extension one step closer to the scheduled app (indirect dependents only). */
  via?: string;
}

export interface UiScheduledOperation {
  key: string;
  id: string;
  appId: string;
  appName: string;
  publisher?: string;
  targetVersion?: string;
  sourceVersion?: string;
  scheduleKind?: string;
  scheduleLabel: string;
  continueLabel: string;
  targetRelease?: string;
  status: string;
  createdOn?: string;
  createdBy?: string;
  localAppId?: string;
  canCancel: boolean;
  cancelReason?: string;
  blockedDependents: ScheduledDependentView[];
}

export interface AutomationExtension {
  packageId: string;
  id: string;
  displayName: string;
  publisher: string;
  version: string;
  isInstalled: boolean;
  publishedAs?: string;
}

export interface PteUploadRequest {
  environmentName: string;
  appId: string;
  fileName: string;
  content: Uint8Array;
  deploymentSchedule: DeploymentSchedule;
  syncMode: SyncMode;
  languageId: string;
  acceptIsvEula: boolean;
  installOrUpdateNeededDependencies: boolean;
}

export interface EnvironmentConfig {
  id: string;
  profileName: string;
  environmentName: string;
  environmentType?: string;
  workspaceFolder: string;
  source: 'launch' | 'settings';
  sourceFile?: string;
  envKey: string;

  tenantId?: string;
  clientId?: string;
  clientSecret?: string;

  tenantIdRef?: string;
  tenantIdVar?: string;
  clientIdRef?: string;
  clientIdVar?: string;
  secretRef?: string;
  secretVar?: string;

  /** Set when the secret is stored in VS Code SecretStorage (${secret:key}). */
  secretStorageKey?: string;
  /** Set when the secret is read from an environment variable or .env file. */
  secretEnvVar?: string;
  /** The .env file that currently provides the secret, or the file to write to. */
  secretEnvFile?: string;
  /** True when a literal secret was written directly in launch.json or settings. */
  secretFromLiteral?: boolean;

  secretSource?: string;
  clientIdSource?: string;
  tenantIdSource?: string;

  credentialIssues: string[];
  credentialWarnings: string[];
}

export interface ApiSettings {
  baseUrl: string;
  loginBaseUrl: string;
  scope: string;
  adminCenterVersion: string;
  automationVersion: string;
}

export interface DeploySettings {
  checkEnvironmentVersion: boolean;
  allowDowngrade: boolean;
  autoInstallExternalDependencies: boolean;
  includeLocalDependencies: boolean;
  acceptIsvEula: boolean;
  unpublishOldVersions: boolean;
  deploymentSchedule: DeploymentSchedule;
  syncMode: SyncMode;
  languageId: string;
}

export interface UiSettings extends DeploySettings {
  askBeforeDeploy: boolean;
  secretsFile: string;
}

export interface HostSettings extends UiSettings {
  packageCommand: string;
  packageOutputDir: string;
  pollIntervalMs: number;
  pollTimeoutSeconds: number;
  api: ApiSettings;
}

export type UiSettingKey =
  | 'version.checkEnvironment'
  | 'cleanup.unpublishOldVersions'
  | 'dependencies.autoInstallExternal'
  | 'deploy.acceptIsvEula'
  | 'deploy.deploymentSchedule'
  | 'deploy.syncMode';

export interface DependencyView {
  id: string;
  name?: string;
  publisher?: string;
  requiredVersion?: string;
  kind: 'local' | 'external' | 'missing';
  resolvedVersion?: string;
  satisfied: boolean;
  note?: string;
}

export interface PlanStepView {
  appId: string;
  name: string;
  version: string;
  role: 'requested' | 'dependency';
}

export interface AppEnvView {
  state: AppEnvState;
  installedVersion?: string;
  dependencies: DependencyView[];
  blockers: string[];
  warnings: string[];
  deployable: boolean;
  skippedByDefault: boolean;
  plan: PlanStepView[];
}

export interface UiLocalApp {
  id: string;
  name: string;
  publisher: string;
  version: string;
  projectDir: string;
  dependencies: AppDependency[];
  description?: string;
}

export interface UiEnvironment {
  id: string;
  profileName: string;
  environmentName: string;
  environmentType?: string;
  resolvedType?: string;
  isProduction: boolean;
  tenantId?: string;
  clientId?: string;
  hasClientSecret: boolean;
  secretSource?: string;
  credentialIssues: string[];
  credentialWarnings: string[];
  credentialsReady: boolean;
  source: 'launch' | 'settings';
  sourceFile?: string;
  synced: boolean;
  syncing: boolean;
  syncedAt?: string;
  syncError?: string;
  scheduledOperations: UiScheduledOperation[];
  scheduledLoadedAt?: string;
  scheduledError?: string;
  scheduledLoading: boolean;
  bcVersion?: string;
  status?: string;
  friendlyName?: string;
  installedApps: InstalledApp[];
}

export type DeploymentStepStatus =
  | 'pending'
  | 'packaging'
  | 'packaged'
  | 'uploading'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'scheduled'
  | 'blocked';

export interface DeploymentStepCleanup {
  status: 'done' | 'warning';
  unpublishedVersions: string[];
  warnings: string[];
}

export interface DeploymentStep {
  appId: string;
  name: string;
  version: string;
  role: 'requested' | 'dependency';
  order: number;
  status: DeploymentStepStatus;
  message?: string;
  operationId?: string;
  cleanup?: DeploymentStepCleanup;
}

export type DeploymentRunStatus = 'running' | 'succeeded' | 'failed' | 'scheduled';

export interface DeploymentSnapshot {
  runId: string;
  envId: string;
  envName: string;
  envLabel: string;
  startedAt: string;
  finishedAt?: string;
  status: DeploymentRunStatus;
  steps: DeploymentStep[];
  logs: string[];
  error?: string;
}

export interface Notice {
  kind: 'info' | 'warning' | 'error';
  message: string;
  at: number;
}

export interface DashboardState {
  workspaceName: string;
  loadedAt: string;
  trusted: boolean;
  settings: UiSettings;
  envs: UiEnvironment[];
  apps: UiLocalApp[];
  appViews: Record<string, Record<string, AppEnvView>>;
  deployment?: DeploymentSnapshot;
  isDeploying: boolean;
  busy: {
    syncingAll: boolean;
    syncingEnvIds: string[];
    /** Entries have the form `<envId>::<operation key>`. */
    cancellingScheduledKeys: string[];
  };
  warnings: string[];
  notice?: Notice;
}

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'refreshAll' }
  | { type: 'syncAll' }
  | { type: 'syncEnv'; envId: string }
  | { type: 'deploy'; envId: string; appId: string }
  | { type: 'deployWorkspace'; envId: string }
  | { type: 'bumpVersion'; appId: string }
  | { type: 'setSecret'; envId?: string }
  | { type: 'unpublishOld'; envId: string; appId: string }
  | { type: 'refreshScheduled'; envId: string }
  | { type: 'cancelScheduled'; envId: string; key: string }
  | { type: 'updateSetting'; key: UiSettingKey; value: boolean | string }
  | { type: 'openPanel' }
  | { type: 'openAppJson'; appId: string }
  | { type: 'scaffold' }
  | { type: 'showLog' }
  | { type: 'dismissNotice' };

export type HostToWebviewMessage = {
  type: 'state';
  state: DashboardState;
  mode: 'view' | 'panel';
};
