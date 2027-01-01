import { normalizeAppId } from './dependencies';
import type {
  DeferredDeploymentSchedule,
  InstalledApp,
  LocalApp,
  ScheduledDependentView,
  ScheduledPteOperation,
  UiScheduledOperation,
} from './types';

const PENDING_STATUSES = new Set(['scheduled', 'pending', 'queued', 'running', 'inprogress', 'in progress']);
const MAX_DEPENDENT_DEPTH = 20;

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
      continueLabel: scheduleContinuePhrase(operation.scheduleKind),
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
