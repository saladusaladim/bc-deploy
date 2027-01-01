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

export interface EnvironmentUpdateWindow {
  /** Start of the current or next update window, as returned by GET .../settings/upgrade. */
  preferredStartTimeUtc?: string;
  /** End of the current or next update window. */
  preferredEndTimeUtc?: string;
  /** Wall-clock start (HH:mm) in the environment's time zone. */
  preferredStartTime?: string;
  /** Wall-clock end (HH:mm) in the environment's time zone. */
  preferredEndTime?: string;
  /** Windows time zone identifier for the update window. */
  timeZoneId?: string;
}

export interface EnvironmentNextUpdate {
  targetVersion?: string;
  scheduledAtUtc?: string;
  status?: string;
  expectedMonth?: number;
  expectedYear?: number;
}

export interface EnvironmentUpdateInfo {
  updateWindow?: EnvironmentUpdateWindow;
  nextUpdate?: EnvironmentNextUpdate;
}

export interface UiUpdateWindowView {
  startUtc: string;
  endUtc: string;
  active: boolean;
  /** For example "1 Jan 2027, 22:00–23:00 UTC" or "open now, ends 1 Jan 2027, 23:00 UTC". */
  label: string;
  preferredStartTime?: string;
  preferredEndTime?: string;
  timeZoneId?: string;
}

export interface UiNextUpdateView {
  targetVersion?: string;
  atUtc: string;
  /** For example "15 Jan 2027, 02:00 UTC". */
  label: string;
  status?: string;
}

export interface UiEnvironmentUpdate {
  window?: UiUpdateWindowView;
  nextUpdate?: UiNextUpdateView;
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
  /** Concrete update window or next update time, when the environment provides one. */
  scheduleDetail?: string;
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
  updateInfo?: UiEnvironmentUpdate;
  updateInfoError?: string;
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
  /** ISO timestamp when work on this step started (packaging). */
  startedAt?: string;
  /** ISO timestamp when the step reached its final state. */
  finishedAt?: string;
  /** Version installed in the environment before this step ran, when an installed version existed. */
  previousVersion?: string;
  /** Version reported as installed after this step succeeded. */
  installedVersion?: string;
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

export type VersionChangeKind = 'installed' | 'updated' | 'removed';
export type VersionChangeSource = 'deployment' | 'sync';

export interface VersionChangeRecord {
  id: string;
  /** ISO timestamp when the change was recorded. */
  at: string;
  envId: string;
  envName: string;
  appId: string;
  name: string;
  publisher?: string;
  kind: VersionChangeKind;
  fromVersion?: string;
  toVersion?: string;
  source: VersionChangeSource;
  runId?: string;
}

export interface DeploymentHistoryRun {
  runId: string;
  envId: string;
  envName: string;
  envLabel: string;
  startedAt: string;
  finishedAt?: string;
  status: DeploymentRunStatus;
  error?: string;
  schedule?: DeploymentSchedule;
  syncMode?: SyncMode;
  steps: DeploymentStep[];
  installedCount: number;
  skippedCount: number;
}

export interface HistoryAppSnapshot {
  appId?: string;
  name?: string;
  publisher?: string;
  version: string;
}

/** Saved per-workspace deployment history, version changes, and the last installed-app snapshot per environment. */
export interface HistoryStore {
  version: 1;
  runs: DeploymentHistoryRun[];
  versionChanges: VersionChangeRecord[];
  /** Environment ID -> normalized app ID -> last seen installed app. */
  installedSnapshots: Record<string, Record<string, HistoryAppSnapshot>>;
}

export interface UiHistory {
  runs: DeploymentHistoryRun[];
  versionChanges: VersionChangeRecord[];
  /** True when history is saved in VS Code workspace storage. */
  persistent: boolean;
  storageError?: string;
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
  history: UiHistory;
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
  | { type: 'exportHistory'; envId?: string; format: 'json' | 'csv' }
  | { type: 'clearHistory'; envId?: string }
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
