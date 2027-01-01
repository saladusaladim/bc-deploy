import { normalizeAppId } from './dependencies';
import type {
  DeploymentHistoryRun,
  DeploymentRunStatus,
  DeploymentSchedule,
  DeploymentSnapshot,
  DeploymentStep,
  DeploymentStepStatus,
  HistoryAppSnapshot,
  HistoryStore,
  InstalledApp,
  SyncMode,
  VersionChangeKind,
  VersionChangeRecord,
  VersionChangeSource,
} from './types';

export const HISTORY_MAX_RUNS = 50;
export const HISTORY_MAX_VERSION_CHANGES = 500;

const RUN_STATUSES: readonly DeploymentRunStatus[] = ['running', 'succeeded', 'failed', 'scheduled'];
const STEP_STATUSES: readonly DeploymentStepStatus[] = [
  'pending',
  'packaging',
  'packaged',
  'uploading',
  'waiting',
  'succeeded',
  'failed',
  'skipped',
  'scheduled',
  'blocked',
];
const CHANGE_KINDS: readonly VersionChangeKind[] = ['installed', 'updated', 'removed'];
const CHANGE_SOURCES: readonly VersionChangeSource[] = ['deployment', 'sync'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function cloneStep(step: DeploymentStep): DeploymentStep {
  return {
    ...step,
    cleanup: step.cleanup
      ? {
          ...step.cleanup,
          unpublishedVersions: [...step.cleanup.unpublishedVersions],
          warnings: [...step.cleanup.warnings],
        }
      : undefined,
  };
}

/** Empty history store used on first run and when the saved file is missing or invalid. */
export function createEmptyHistoryStore(): HistoryStore {
  return { version: 1, runs: [], versionChanges: [], installedSnapshots: {} };
}

function uniqueChangeId(used: Set<string>, base: string): string {
  let id = base;
  let counter = 2;
  while (used.has(id)) {
    id = `${base}#${counter}`;
    counter += 1;
  }
  used.add(id);
  return id;
}

export interface RecordDeploymentOptions {
  schedule?: DeploymentSchedule;
  syncMode?: SyncMode;
}

/**
 * Adds one finished deployment run to the history and records a version change for every step that installed a
 * different version. Replaces an earlier entry with the same run ID and trims old entries.
 */
export function recordDeploymentRun(
  store: HistoryStore,
  snapshot: DeploymentSnapshot,
  options: RecordDeploymentOptions = {},
): HistoryStore {
  const steps = snapshot.steps.map(cloneStep);
  const run: DeploymentHistoryRun = {
    runId: snapshot.runId,
    envId: snapshot.envId,
    envName: snapshot.envName,
    envLabel: snapshot.envLabel,
    startedAt: snapshot.startedAt,
    finishedAt: snapshot.finishedAt,
    status: snapshot.status,
    error: snapshot.error,
    schedule: options.schedule,
    syncMode: options.syncMode,
    steps,
    installedCount: steps.filter((step) => step.status === 'succeeded').length,
    skippedCount: steps.filter((step) => step.status === 'skipped').length,
  };

  const runs = [run, ...store.runs.filter((existing) => existing.runId !== snapshot.runId)].slice(0, HISTORY_MAX_RUNS);
  const versionChanges = [...store.versionChanges];
  const usedIds = new Set(versionChanges.map((change) => change.id));
  const at = snapshot.finishedAt ?? snapshot.startedAt;
  const installedSnapshots: HistoryStore['installedSnapshots'] = { ...store.installedSnapshots };
  const envSnapshot: Record<string, HistoryAppSnapshot> = { ...(installedSnapshots[snapshot.envId] ?? {}) };

  for (const step of steps) {
    if (step.status !== 'succeeded') {
      continue;
    }
    const toVersion = text(step.installedVersion) ?? text(step.version);
    if (!toVersion) {
      continue;
    }
    const fromVersion = text(step.previousVersion);
    if (fromVersion === toVersion) {
      continue;
    }
    const appKey = normalizeAppId(step.appId);
    if (!appKey) {
      continue;
    }
    const kind: VersionChangeKind = fromVersion ? 'updated' : 'installed';
    versionChanges.unshift({
      id: uniqueChangeId(usedIds, `${at}|${snapshot.envId}|${appKey}|${kind}|${toVersion}`),
      at,
      envId: snapshot.envId,
      envName: snapshot.envName,
      appId: step.appId,
      name: step.name,
      kind,
      fromVersion,
      toVersion,
      source: 'deployment',
      runId: snapshot.runId,
    });
    envSnapshot[appKey] = { ...envSnapshot[appKey], appId: step.appId, name: step.name, version: toVersion };
  }
  if (installedSnapshots[snapshot.envId] !== undefined || Object.keys(envSnapshot).length > 0) {
    installedSnapshots[snapshot.envId] = envSnapshot;
  }

  return {
    version: 1,
    runs,
    versionChanges: versionChanges.slice(0, HISTORY_MAX_VERSION_CHANGES),
    installedSnapshots,
  };
}

function toInstalledSnapshot(installedApps: readonly InstalledApp[]): Record<string, HistoryAppSnapshot> {
  const snapshot: Record<string, HistoryAppSnapshot> = {};
  for (const app of installedApps) {
    const key = normalizeAppId(app.appId ?? '');
    if (!key) {
      continue;
    }
    snapshot[key] = {
      appId: text(app.appId),
      name: text(app.name),
      publisher: text(app.publisher),
      version: app.version?.trim() ?? '',
    };
  }
  return snapshot;
}

function sameSnapshot(
  left: Record<string, HistoryAppSnapshot>,
  right: Record<string, HistoryAppSnapshot>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  return rightKeys.every((key) => {
    const before = left[key];
    const after = right[key];
    return (
      before !== undefined &&
      before.version === after.version &&
      (before.appId ?? '') === (after.appId ?? '') &&
      (before.name ?? '') === (after.name ?? '') &&
      (before.publisher ?? '') === (after.publisher ?? '')
    );
  });
}

export interface EnvironmentHistoryRef {
  id: string;
  envName: string;
}

export interface DetectVersionChangesResult {
  store: HistoryStore;
  changes: VersionChangeRecord[];
  /** True when the stored installed-app snapshot was created or updated. */
  changed: boolean;
}

/**
 * Compares installed apps with the last saved snapshot for the environment. The first sync of an environment only
 * saves a baseline. Later syncs record installed, updated, and removed apps. Deployment records update the snapshot
 * too, so an install made by BC Deploy is not recorded again on the next sync.
 */
export function detectVersionChanges(
  store: HistoryStore,
  env: EnvironmentHistoryRef,
  installedApps: readonly InstalledApp[],
  at: string,
  options: { source?: VersionChangeSource } = {},
): DetectVersionChangesResult {
  const current = toInstalledSnapshot(installedApps);
  const previous = store.installedSnapshots[env.id];
  if (!previous) {
    return {
      store: { ...store, installedSnapshots: { ...store.installedSnapshots, [env.id]: current } },
      changes: [],
      changed: true,
    };
  }
  if (sameSnapshot(previous, current)) {
    return { store, changes: [], changed: false };
  }

  const source = options.source ?? 'sync';
  const changes: VersionChangeRecord[] = [];
  const usedIds = new Set(store.versionChanges.map((change) => change.id));
  const pushChange = (
    input: Pick<VersionChangeRecord, 'appId' | 'name' | 'publisher' | 'kind' | 'fromVersion' | 'toVersion'>,
  ): void => {
    changes.push({
      id: uniqueChangeId(
        usedIds,
        `${at}|${env.id}|${normalizeAppId(input.appId)}|${input.kind}|${input.toVersion ?? input.fromVersion ?? ''}`,
      ),
      at,
      envId: env.id,
      envName: env.envName,
      source,
      ...input,
    });
  };

  for (const [key, app] of Object.entries(current)) {
    const before = previous[key];
    const appId = app.appId ?? before?.appId ?? key;
    const name = app.name ?? before?.name ?? appId;
    const publisher = app.publisher ?? before?.publisher;
    if (!before) {
      if (app.version) {
        pushChange({ appId, name, publisher, kind: 'installed', toVersion: app.version });
      }
    } else if (before.version !== app.version && app.version) {
      pushChange({
        appId,
        name,
        publisher,
        kind: 'updated',
        fromVersion: before.version || undefined,
        toVersion: app.version,
      });
    }
  }
  for (const [key, before] of Object.entries(previous)) {
    if (current[key] === undefined) {
      const appId = before.appId ?? key;
      const name = before.name ?? appId;
      pushChange({
        appId,
        name,
        publisher: before.publisher,
        kind: 'removed',
        fromVersion: before.version || undefined,
      });
    }
  }

  return {
    store: {
      ...store,
      installedSnapshots: { ...store.installedSnapshots, [env.id]: current },
      versionChanges: [...changes, ...store.versionChanges].slice(0, HISTORY_MAX_VERSION_CHANGES),
    },
    changes,
    changed: true,
  };
}

/** Removes runs and version changes for one environment, or for all environments when envId is omitted. Keeps snapshots. */
export function clearHistory(store: HistoryStore, envId?: string): HistoryStore {
  if (!envId) {
    return { ...store, runs: [], versionChanges: [] };
  }
  return {
    ...store,
    runs: store.runs.filter((run) => run.envId !== envId),
    versionChanges: store.versionChanges.filter((change) => change.envId !== envId),
  };
}

export interface HistoryFilter {
  envId?: string;
  envName?: string;
  workspace?: string;
  exportedAt: string;
}

export interface HistoryExport {
  exportedAt: string;
  workspace?: string;
  environment?: { id: string; environmentName: string };
  runs: DeploymentHistoryRun[];
  versionChanges: VersionChangeRecord[];
}

export function filterHistory(
  store: HistoryStore,
  envId?: string,
): { runs: DeploymentHistoryRun[]; versionChanges: VersionChangeRecord[] } {
  if (!envId) {
    return { runs: [...store.runs], versionChanges: [...store.versionChanges] };
  }
  return {
    runs: store.runs.filter((run) => run.envId === envId),
    versionChanges: store.versionChanges.filter((change) => change.envId === envId),
  };
}

/** JSON export for change records and deployment runs. The result is pretty-printed with a trailing newline. */
export function historyExportJson(store: HistoryStore, options: HistoryFilter): string {
  const filtered = filterHistory(store, options.envId);
  const payload: HistoryExport = {
    exportedAt: options.exportedAt,
    ...(options.workspace ? { workspace: options.workspace } : {}),
    ...(options.envId
      ? { environment: { id: options.envId, environmentName: options.envName ?? options.envId } }
      : {}),
    runs: filtered.runs,
    versionChanges: filtered.versionChanges,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

function csvCell(value: string | undefined): string {
  const content = value ?? '';
  if (/[",\r\n]/.test(content)) {
    return `"${content.replace(/"/g, '""')}"`;
  }
  return content;
}

/** CSV export of version changes, oldest first, with one row per change. */
export function versionChangesToCsv(changes: readonly VersionChangeRecord[]): string {
  const header = [
    'Time',
    'Environment',
    'Extension',
    'Publisher',
    'App ID',
    'Change',
    'From version',
    'To version',
    'Source',
    'Run ID',
  ];
  const rows = [...changes]
    .sort((left, right) => left.at.localeCompare(right.at))
    .map((change) => [
      change.at,
      change.envName,
      change.name,
      change.publisher ?? '',
      change.appId,
      change.kind === 'installed' ? 'Installed' : change.kind === 'updated' ? 'Updated' : 'Removed',
      change.fromVersion ?? '',
      change.toVersion ?? '',
      change.source === 'deployment' ? 'Deployment' : 'Sync',
      change.runId ?? '',
    ]);
  return `${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

function normalizeStep(value: unknown): DeploymentStep | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const appId = text(value.appId);
  const name = text(value.name);
  const version = text(value.version);
  const status = text(value.status);
  if (!appId || !name || !version || !status || !(STEP_STATUSES as readonly string[]).includes(status)) {
    return undefined;
  }
  const role = value.role === 'dependency' ? 'dependency' : 'requested';
  const order = typeof value.order === 'number' && Number.isFinite(value.order) ? value.order : 1;
  const cleanupRaw = isRecord(value.cleanup) ? value.cleanup : undefined;
  const cleanup = cleanupRaw
    ? {
        status: cleanupRaw.status === 'warning' ? ('warning' as const) : ('done' as const),
        unpublishedVersions: Array.isArray(cleanupRaw.unpublishedVersions)
          ? cleanupRaw.unpublishedVersions.filter((item): item is string => typeof item === 'string')
          : [],
        warnings: Array.isArray(cleanupRaw.warnings)
          ? cleanupRaw.warnings.filter((item): item is string => typeof item === 'string')
          : [],
      }
    : undefined;
  return {
    appId,
    name,
    version,
    role,
    order,
    status: status as DeploymentStepStatus,
    message: text(value.message),
    operationId: text(value.operationId),
    cleanup,
    startedAt: text(value.startedAt),
    finishedAt: text(value.finishedAt),
    previousVersion: text(value.previousVersion),
    installedVersion: text(value.installedVersion),
  };
}

function normalizeRun(value: unknown): DeploymentHistoryRun | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const runId = text(value.runId);
  const envId = text(value.envId);
  const envName = text(value.envName);
  const startedAt = text(value.startedAt);
  const status = text(value.status);
  if (!runId || !envId || !envName || !startedAt || !status || !(RUN_STATUSES as readonly string[]).includes(status)) {
    return undefined;
  }
  const steps = Array.isArray(value.steps)
    ? value.steps.map(normalizeStep).filter((step): step is DeploymentStep => step !== undefined)
    : [];
  return {
    runId,
    envId,
    envName,
    envLabel: text(value.envLabel) ?? envName,
    startedAt,
    finishedAt: text(value.finishedAt),
    status: status as DeploymentRunStatus,
    error: text(value.error),
    schedule: text(value.schedule) as DeploymentSchedule | undefined,
    syncMode: text(value.syncMode) as SyncMode | undefined,
    steps,
    installedCount: steps.filter((step) => step.status === 'succeeded').length,
    skippedCount: steps.filter((step) => step.status === 'skipped').length,
  };
}

function normalizeChange(value: unknown): VersionChangeRecord | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = text(value.id);
  const at = text(value.at);
  const envId = text(value.envId);
  const envName = text(value.envName);
  const appId = text(value.appId);
  const name = text(value.name);
  const kind = text(value.kind);
  const source = text(value.source);
  if (
    !id ||
    !at ||
    !envId ||
    !envName ||
    !appId ||
    !name ||
    !kind ||
    !source ||
    !(CHANGE_KINDS as readonly string[]).includes(kind) ||
    !(CHANGE_SOURCES as readonly string[]).includes(source)
  ) {
    return undefined;
  }
  return {
    id,
    at,
    envId,
    envName,
    appId,
    name,
    publisher: text(value.publisher),
    kind: kind as VersionChangeKind,
    fromVersion: text(value.fromVersion),
    toVersion: text(value.toVersion),
    source: source as VersionChangeSource,
    runId: text(value.runId),
  };
}

/**
 * Reads a saved history file defensively. Invalid entries are dropped; invalid JSON or an unknown schema version
 * yields an empty store. Never throws.
 */
export function normalizeHistoryStore(value: unknown): HistoryStore {
  if (!isRecord(value)) {
    return createEmptyHistoryStore();
  }
  if (value.version !== undefined && value.version !== 1) {
    return createEmptyHistoryStore();
  }
  const runs = Array.isArray(value.runs)
    ? value.runs
        .map(normalizeRun)
        .filter((run): run is DeploymentHistoryRun => run !== undefined)
        .slice(0, HISTORY_MAX_RUNS)
    : [];
  const versionChanges = Array.isArray(value.versionChanges)
    ? value.versionChanges
        .map(normalizeChange)
        .filter((change): change is VersionChangeRecord => change !== undefined)
        .slice(0, HISTORY_MAX_VERSION_CHANGES)
    : [];

  const installedSnapshots: HistoryStore['installedSnapshots'] = {};
  if (isRecord(value.installedSnapshots)) {
    for (const [envId, rawSnapshot] of Object.entries(value.installedSnapshots)) {
      if (!isRecord(rawSnapshot)) {
        continue;
      }
      const snapshot: Record<string, HistoryAppSnapshot> = {};
      for (const [appKey, rawApp] of Object.entries(rawSnapshot)) {
        if (!isRecord(rawApp) || typeof rawApp.version !== 'string') {
          continue;
        }
        snapshot[appKey] = {
          appId: text(rawApp.appId),
          name: text(rawApp.name),
          publisher: text(rawApp.publisher),
          version: rawApp.version.trim(),
        };
      }
      installedSnapshots[envId] = snapshot;
    }
  }

  return { version: 1, runs, versionChanges, installedSnapshots };
}

/** Formats the duration between two ISO timestamps, for example "12.4 s", "2m 5s", or "1h 3m". */
export function formatDuration(startIso: string | undefined, endIso: string | undefined): string {
  if (!startIso || !endIso) {
    return '';
  }
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return '';
  }
  const ms = end - start;
  if (ms < 1000) {
    return `${ms} ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)} s`;
  }
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
}

/** True when a value is a valid history export format. */
export function isHistoryExportFormat(value: unknown): value is 'json' | 'csv' {
  return value === 'json' || value === 'csv';
}
