import { normalizeAppId } from './dependencies';
import type {
  DeferredDeploymentSchedule,
  EnvironmentUpdateInfo,
  InstalledApp,
  LocalApp,
  ScheduledDependentView,
  ScheduledPteOperation,
  UiEnvironmentUpdate,
  UiNextUpdateView,
  UiScheduledOperation,
} from './types';

const PENDING_STATUSES = new Set(['scheduled', 'pending', 'queued', 'running', 'inprogress', 'in progress']);
const MAX_DEPENDENT_DEPTH = 20;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function parseTimestamp(value: string | undefined): number | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatUtcDate(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCDate()} ${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

function formatUtcDateTime(ms: number): string {
  const date = new Date(ms);
  const seconds = date.getUTCSeconds();
  const time = `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}${seconds ? `:${pad2(seconds)}` : ''}`;
  return `${formatUtcDate(ms)}, ${time} UTC`;
}

function sameUtcDay(left: number, right: number): boolean {
  const a = new Date(left);
  const b = new Date(right);
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

function formatUtcWindow(startMs: number, endMs: number): string {
  if (sameUtcDay(startMs, endMs)) {
    const start = new Date(startMs);
    const end = new Date(endMs);
    return `${formatUtcDate(startMs)}, ${pad2(start.getUTCHours())}:${pad2(start.getUTCMinutes())}–${pad2(end.getUTCHours())}:${pad2(end.getUTCMinutes())} UTC`;
  }
  return `${formatUtcDateTime(startMs)} – ${formatUtcDateTime(endMs)}`;
}

/**
 * Builds display labels for the environment's update window and next environment update. Past timestamps are dropped
 * so the dashboard never shows a stale window as the next one.
 */
export function buildUpdateInfoView(
  info: EnvironmentUpdateInfo | undefined,
  nowMs: number = Date.now(),
): UiEnvironmentUpdate | undefined {
  if (!info) {
    return undefined;
  }
  const view: UiEnvironmentUpdate = {};

  const startMs = parseTimestamp(info.updateWindow?.preferredStartTimeUtc);
  const endMs = parseTimestamp(info.updateWindow?.preferredEndTimeUtc);
  if (startMs !== undefined && endMs !== undefined && endMs > startMs && endMs > nowMs) {
    const active = startMs <= nowMs;
    view.window = {
      startUtc: new Date(startMs).toISOString(),
      endUtc: new Date(endMs).toISOString(),
      active,
      label: active ? `open now, ends ${formatUtcDateTime(endMs)}` : formatUtcWindow(startMs, endMs),
      preferredStartTime: info.updateWindow?.preferredStartTime,
      preferredEndTime: info.updateWindow?.preferredEndTime,
      timeZoneId: info.updateWindow?.timeZoneId,
    };
  }

  const atMs = parseTimestamp(info.nextUpdate?.scheduledAtUtc);
  if (atMs !== undefined && atMs > nowMs) {
    view.nextUpdate = {
      targetVersion: info.nextUpdate?.targetVersion?.trim() || undefined,
      atUtc: new Date(atMs).toISOString(),
      label: formatUtcDateTime(atMs),
      status: info.nextUpdate?.status?.trim() || undefined,
    };
  }

  return view.window || view.nextUpdate ? view : undefined;
}

function releaseMatches(targetRelease: string | undefined, targetVersion: string | undefined): boolean {
  if (!targetRelease) {
    return true;
  }
  const release = targetRelease.match(/\d+/g);
  const version = targetVersion?.match(/\d+/g);
  if (!release || !version || release.length < 2 || version.length < 2) {
    return false;
  }
  return Number(release[0]) === Number(version[0]) && Number(release[1]) === Number(version[1]);
}

function nextUpdateDetail(next: UiNextUpdateView, targetRelease?: string): string {
  return next.targetVersion && !targetRelease ? `${next.label} (release ${next.targetVersion})` : next.label;
}

/** Concrete time label for the operation's update window or next update, when it is known. */
export function scheduleDetail(
  scheduleKind: string | undefined,
  update: UiEnvironmentUpdate | undefined,
  targetRelease?: string,
): string | undefined {
  const deferred = toDeferredSchedule(scheduleKind);
  if (deferred === 'UpdateWindow' && update?.window) {
    return update.window.label;
  }
  if (
    (deferred === 'NextMinorUpdate' || deferred === 'NextMajorUpdate') &&
    update?.nextUpdate &&
    releaseMatches(targetRelease, update.nextUpdate.targetVersion)
  ) {
    return nextUpdateDetail(update.nextUpdate, targetRelease);
  }
  return undefined;
}

/** Maps an API scheduleKind value to a cancellable deferred schedule. Returns undefined for Immediate or unknown values. */
export function toDeferredSchedule(value: string | undefined): DeferredDeploymentSchedule | undefined {
  switch ((value ?? '').trim().toLowerCase()) {
    case 'updatewindow':
      return 'UpdateWindow';
    case 'nextminorupdate':
      return 'NextMinorUpdate';
    case 'nextmajorupdate':
      return 'NextMajorUpdate';
    default:
      return undefined;
  }
}

/** Short label shown on a schedule badge, for example "Next update window". */
export function scheduleShortLabel(scheduleKind: string | undefined): string {
  const deferred = toDeferredSchedule(scheduleKind);
  if (deferred === 'UpdateWindow') {
    return 'Next update window';
  }
  if (deferred === 'NextMinorUpdate') {
    return 'Next minor update';
  }
  if (deferred === 'NextMajorUpdate') {
    return 'Next major update';
  }
  if ((scheduleKind ?? '').trim().toLowerCase() === 'immediate') {
    return 'Immediate';
  }
  return scheduleKind?.trim() || 'Scheduled';
}

/** Phrase that completes "These extensions can continue ...". */
export function scheduleContinuePhrase(scheduleKind: string | undefined): string {
  const deferred = toDeferredSchedule(scheduleKind);
  if (deferred === 'UpdateWindow') {
    return 'after the install runs in the next update window';
  }
  if (deferred === 'NextMinorUpdate') {
    return 'after the install runs in the next minor update';
  }
  if (deferred === 'NextMajorUpdate') {
    return 'after the install runs in the next major update';
  }
  if ((scheduleKind ?? '').trim().toLowerCase() === 'immediate') {
    return 'after the install finishes';
  }
  return 'after the scheduled install finishes';
}

/** Phrase that completes "These extensions can continue ...", including a concrete time when the environment provides one. */
export function scheduleContinueLabel(
  scheduleKind: string | undefined,
  update?: UiEnvironmentUpdate,
  targetRelease?: string,
): string {
  const deferred = toDeferredSchedule(scheduleKind);
  if (deferred === 'UpdateWindow' && update?.window) {
    const window = update.window;
    return window.active
      ? `after the install runs in the current update window (${window.label})`
      : `after the install runs in the next update window (${window.label})`;
  }
  if (
    (deferred === 'NextMinorUpdate' || deferred === 'NextMajorUpdate') &&
    update?.nextUpdate &&
    releaseMatches(targetRelease, update.nextUpdate.targetVersion)
  ) {
    const noun = deferred === 'NextMinorUpdate' ? 'next minor update' : 'next major update';
    return `after the install runs in the ${noun} on ${update.nextUpdate.label}`;
  }
  return scheduleContinuePhrase(scheduleKind);
}

/** True when a scheduled operation has not reached a terminal state yet. */
export function isPendingScheduledStatus(status: string | undefined): boolean {
  return PENDING_STATUSES.has((status ?? '').trim().toLowerCase());
}

/** Stable identifier for one scheduled PTE operation within an environment. */
export function scheduledOperationKey(
  operation: Pick<ScheduledPteOperation, 'id' | 'appId' | 'targetAppVersion' | 'scheduleKind'>,
): string {
  return [
    normalizeAppId(operation.appId),
    operation.targetAppVersion?.trim() ?? '',
    (operation.scheduleKind ?? '').trim().toLowerCase(),
    operation.id?.trim() ?? '',
  ].join('|');
}

/**
 * Finds workspace extensions that depend on the scheduled app.
 * Direct dependents declare a dependency on the app (local or external). Indirect dependents depend on a workspace
 * extension that is already a dependent. The scheduled app itself is never returned.
 */
export function findDependentExtensions(
  scheduledAppId: string,
  localApps: readonly LocalApp[],
): ScheduledDependentView[] {
  const target = normalizeAppId(scheduledAppId);
  if (!target) {
    return [];
  }

  const byId = new Map<string, LocalApp>();
  for (const app of localApps) {
    byId.set(normalizeAppId(app.id), app);
  }

  const results: ScheduledDependentView[] = [];
  const seen = new Set<string>([target]);
  let frontier: string[] = [];

  for (const app of localApps) {
    const appKey = normalizeAppId(app.id);
    if (seen.has(appKey)) {
      continue;
    }
    const dependency = app.dependencies.find((candidate) => normalizeAppId(candidate.id) === target);
    if (!dependency) {
      continue;
    }
    seen.add(appKey);
    const requiredVersion = dependency.version?.trim() || undefined;
    results.push({
      appId: app.id,
      name: app.name,
      version: app.version,
      depth: 1,
      requiredVersion,
    });
    frontier.push(appKey);
  }

  let depth = 2;
  while (frontier.length > 0 && depth <= MAX_DEPENDENT_DEPTH) {
    const next: string[] = [];
    for (const app of localApps) {
      const appKey = normalizeAppId(app.id);
      if (seen.has(appKey)) {
        continue;
      }
      for (const parentKey of frontier) {
        const parent = byId.get(parentKey);
        if (!parent) {
          continue;
        }
        if (app.dependencies.some((dependency) => normalizeAppId(dependency.id) === parentKey)) {
          seen.add(appKey);
          results.push({
            appId: app.id,
            name: app.name,
            version: app.version,
            depth,
            via: parent.name,
          });
          next.push(appKey);
          break;
        }
      }
    }
    frontier = next;
    depth += 1;
  }

  return results.sort((left, right) => left.depth - right.depth || left.name.localeCompare(right.name));
}

export interface BuildScheduledOptions {
  operations: readonly ScheduledPteOperation[];
  localApps: readonly LocalApp[];
  installedApps?: readonly InstalledApp[];
  update?: UiEnvironmentUpdate;
}

/**
 * Builds the dashboard view of pending scheduled PTE operations: display names, cancellation readiness
 * (including the API fields needed by removeScheduledPteVersion), and blocked workspace dependents.
 */
export function buildScheduledOperations(options: BuildScheduledOptions): UiScheduledOperation[] {
  const localById = new Map<string, LocalApp>();
  for (const app of options.localApps) {
    localById.set(normalizeAppId(app.id), app);
  }
  const installedById = new Map<string, InstalledApp>();
  for (const app of options.installedApps ?? []) {
    const key = normalizeAppId(app.appId);
    if (!installedById.has(key)) {
      installedById.set(key, app);
    }
  }

  return options.operations.map((operation) => {
    const appKey = normalizeAppId(operation.appId);
    const local = localById.get(appKey);
    const installed = installedById.get(appKey);
    const appName =
      local?.name ??
      (operation.name?.trim() || installed?.name?.trim() || operation.appId?.trim() || 'Unknown extension');
    const publisher =
      local?.publisher ?? (operation.publisher?.trim() || installed?.publisher?.trim() || undefined);
    const targetVersion = operation.targetAppVersion?.trim() || undefined;
    const sourceVersion = operation.sourceAppVersion?.trim() || undefined;
    const deferredSchedule = toDeferredSchedule(operation.scheduleKind);

    let canCancel = true;
    let cancelReason: string | undefined;
    if (!isPendingScheduledStatus(operation.status)) {
      canCancel = false;
      cancelReason = `This operation is ${operation.status?.trim() || 'not pending'} and cannot be cancelled.`;
    } else if (!operation.appId?.trim()) {
      canCancel = false;
      cancelReason = 'The API response did not include an app ID for this operation.';
    } else if (!targetVersion) {
      canCancel = false;
      cancelReason = 'The API response did not include a target version for this operation.';
    } else if (!deferredSchedule) {
      canCancel = false;
      const kind = operation.scheduleKind?.trim() ?? '';
      cancelReason =
        kind.toLowerCase() === 'immediate'
          ? 'Immediate installs cannot be cancelled.'
          : 'Only UpdateWindow, NextMinorUpdate, and NextMajorUpdate schedules can be cancelled.';
    }

    return {
      key: scheduledOperationKey(operation),
      id: operation.id ?? '',
      appId: operation.appId ?? '',
      appName,
      publisher,
      targetVersion,
      sourceVersion,
      scheduleKind: operation.scheduleKind,
      scheduleLabel: scheduleShortLabel(operation.scheduleKind),
      scheduleDetail: scheduleDetail(operation.scheduleKind, options.update, operation.targetRelease),
      continueLabel: scheduleContinueLabel(operation.scheduleKind, options.update, operation.targetRelease),
      targetRelease: operation.targetRelease?.trim() || undefined,
      status: operation.status,
      createdOn: operation.createdOn,
      createdBy: operation.createdBy,
      localAppId: local?.id,
      canCancel,
      cancelReason,
      blockedDependents: findDependentExtensions(operation.appId ?? '', options.localApps),
    };
  });
}
