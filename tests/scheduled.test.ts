import { describe, expect, it } from 'vitest';
import {
  buildScheduledOperations,
  buildUpdateInfoView,
  findDependentExtensions,
  isPendingScheduledStatus,
  scheduleContinueLabel,
  scheduleContinuePhrase,
  scheduleDetail,
  scheduleShortLabel,
  scheduledOperationKey,
  toDeferredSchedule,
} from '../src/core/scheduled';
import type { InstalledApp, LocalApp, ScheduledPteOperation } from '../src/core/types';

function app(id: string, name: string, version = '1.0.0.0', deps: LocalApp['dependencies'] = []): LocalApp {
  return {
    id,
    name,
    publisher: 'Contoso',
    version,
    projectDir: `/ws/${name}`,
    manifestPath: `/ws/${name}/app.json`,
    dependencies: deps,
  };
}

function op(overrides: Partial<ScheduledPteOperation> = {}): ScheduledPteOperation {
  return {
    id: 'op-1',
    appId: 'core',
    status: 'scheduled',
    scheduleKind: 'UpdateWindow',
    targetAppVersion: '2.0.0.0',
    sourceAppVersion: '1.0.0.0',
    createdOn: '2026-12-31T10:00:00.000Z',
    ...overrides,
  };
}

describe('scheduled PTE schedule helpers', () => {
  it('maps API schedule kinds case-insensitively and rejects Immediate', () => {
    expect(toDeferredSchedule('UpdateWindow')).toBe('UpdateWindow');
    expect(toDeferredSchedule('updatewindow')).toBe('UpdateWindow');
    expect(toDeferredSchedule(' NextMinorUpdate ')).toBe('NextMinorUpdate');
    expect(toDeferredSchedule('NextMajorUpdate')).toBe('NextMajorUpdate');
    expect(toDeferredSchedule('Immediate')).toBeUndefined();
    expect(toDeferredSchedule(undefined)).toBeUndefined();
  });

  it('returns short labels and continue phrases for each schedule', () => {
    expect(scheduleShortLabel('UpdateWindow')).toBe('Next update window');
    expect(scheduleShortLabel('NextMinorUpdate')).toBe('Next minor update');
    expect(scheduleShortLabel('NextMajorUpdate')).toBe('Next major update');
    expect(scheduleShortLabel('Immediate')).toBe('Immediate');
    expect(scheduleShortLabel('Custom')).toBe('Custom');
    expect(scheduleShortLabel(undefined)).toBe('Scheduled');

    expect(scheduleContinuePhrase('UpdateWindow')).toBe('after the install runs in the next update window');
    expect(scheduleContinuePhrase('NextMinorUpdate')).toBe('after the install runs in the next minor update');
    expect(scheduleContinuePhrase('NextMajorUpdate')).toBe('after the install runs in the next major update');
    expect(scheduleContinuePhrase('Immediate')).toBe('after the install finishes');
    expect(scheduleContinuePhrase(undefined)).toBe('after the scheduled install finishes');
  });

  it('uses a concrete update window or next update time when provided', () => {
    const update = buildUpdateInfoView(
      {
        updateWindow: {
          preferredStartTimeUtc: '2027-01-01T22:00:00Z',
          preferredEndTimeUtc: '2027-01-01T23:00:00Z',
        },
        nextUpdate: { targetVersion: '27.0', scheduledAtUtc: '2027-01-15T02:00:00Z' },
      },
      Date.parse('2026-12-31T20:00:00Z'),
    );
    expect(scheduleDetail('UpdateWindow', update)).toBe('1 Jan 2027, 22:00–23:00 UTC');
    expect(scheduleContinueLabel('UpdateWindow', update)).toBe(
      'after the install runs in the next update window (1 Jan 2027, 22:00–23:00 UTC)',
    );
    expect(scheduleDetail('NextMajorUpdate', update, '27.0.0.0')).toBe('15 Jan 2027, 02:00 UTC');
    expect(scheduleContinueLabel('NextMajorUpdate', update, '27.0.0.0')).toBe(
      'after the install runs in the next major update on 15 Jan 2027, 02:00 UTC',
    );
    expect(scheduleDetail('NextMinorUpdate', update, '26.1.0.0')).toBeUndefined();
    expect(scheduleContinueLabel('NextMinorUpdate', update, '26.1.0.0')).toBe(
      'after the install runs in the next minor update',
    );
    expect(scheduleDetail('UpdateWindow', undefined)).toBeUndefined();
    expect(scheduleContinueLabel('UpdateWindow', undefined)).toBe(
      'after the install runs in the next update window',
    );
  });

  it('detects pending statuses and treats finished statuses as terminal', () => {
    expect(isPendingScheduledStatus('scheduled')).toBe(true);
    expect(isPendingScheduledStatus('Scheduled')).toBe(true);
    expect(isPendingScheduledStatus('InProgress')).toBe(true);
    for (const status of ['succeeded', 'failed', 'canceled', 'cancelled', 'skipped', '']) {
      expect(isPendingScheduledStatus(status)).toBe(false);
    }
  });
});

describe('findDependentExtensions', () => {
  const core = app('core', 'Core');
  const finance = app('finance', 'Finance', '1.3.0.0', [{ id: 'core', name: 'Core', version: '2.0.0.0' }]);
  const sales = app('sales', 'Sales', '1.0.0.0', [{ id: 'core', name: 'Core' }]);
  const reporting = app('reporting', 'Reporting', '2.0.0.0', [{ id: 'finance', name: 'Finance', version: '1.0.0.0' }]);
  const unrelated = app('other', 'Other');

  it('finds direct dependents and records the required version', () => {
    expect(findDependentExtensions('core', [core, finance, sales, reporting, unrelated])).toEqual([
      { appId: 'finance', name: 'Finance', version: '1.3.0.0', depth: 1, requiredVersion: '2.0.0.0' },
      { appId: 'sales', name: 'Sales', version: '1.0.0.0', depth: 1, requiredVersion: undefined },
      { appId: 'reporting', name: 'Reporting', version: '2.0.0.0', depth: 2, via: 'Finance' },
    ]);
  });

  it('finds indirect workspace dependents with the path and never returns the scheduled app', () => {
    expect(findDependentExtensions('CORE', [core, finance, sales, reporting, unrelated])).toEqual([
      { appId: 'finance', name: 'Finance', version: '1.3.0.0', depth: 1, requiredVersion: '2.0.0.0' },
      { appId: 'sales', name: 'Sales', version: '1.0.0.0', depth: 1, requiredVersion: undefined },
      { appId: 'reporting', name: 'Reporting', version: '2.0.0.0', depth: 2, via: 'Finance' },
    ]);
    expect(findDependentExtensions('finance', [finance])).toEqual([]);
  });

  it('finds workspace dependents of a scheduled external app', () => {
    const extUser = app('ext-user', 'Ext User', '1.0.0.0', [{ id: 'external', name: 'External' }]);
    expect(findDependentExtensions('external', [extUser])).toEqual([
      { appId: 'ext-user', name: 'Ext User', version: '1.0.0.0', depth: 1, requiredVersion: undefined },
    ]);
  });

  it('returns nothing for unknown apps and handles dependency cycles', () => {
    const a = app('a', 'A', '1.0.0.0', [{ id: 'b', name: 'B' }]);
    const b = app('b', 'B', '1.0.0.0', [{ id: 'a', name: 'A' }, { id: 'target', name: 'Target' }]);
    expect(findDependentExtensions('missing', [a, b])).toEqual([]);
    expect(findDependentExtensions('', [a, b])).toEqual([]);
    expect(findDependentExtensions('target', [a, b])).toEqual([
      { appId: 'b', name: 'B', version: '1.0.0.0', depth: 1, requiredVersion: undefined },
      { appId: 'a', name: 'A', version: '1.0.0.0', depth: 2, via: 'B' },
    ]);
  });
});

describe('buildUpdateInfoView', () => {
  const now = Date.parse('2026-12-31T20:00:00Z');

  it('formats a future same-day update window in UTC', () => {
    const view = buildUpdateInfoView(
      {
        updateWindow: {
          preferredStartTimeUtc: '2027-01-01T22:00:00Z',
          preferredEndTimeUtc: '2027-01-01T23:00:00Z',
          preferredStartTime: '22:00',
          preferredEndTime: '23:00',
          timeZoneId: 'Romance Standard Time',
        },
      },
      now,
    );
    expect(view).toEqual({
      window: {
        startUtc: '2027-01-01T22:00:00.000Z',
        endUtc: '2027-01-01T23:00:00.000Z',
        active: false,
        label: '1 Jan 2027, 22:00–23:00 UTC',
        preferredStartTime: '22:00',
        preferredEndTime: '23:00',
        timeZoneId: 'Romance Standard Time',
      },
    });
  });

  it('shows an active window with its end time and drops stale windows', () => {
    const active = buildUpdateInfoView(
      {
        updateWindow: {
          preferredStartTimeUtc: '2026-12-31T19:00:00Z',
          preferredEndTimeUtc: '2026-12-31T23:00:00Z',
        },
      },
      now,
    );
    expect(active?.window).toMatchObject({
      active: true,
      label: 'open now, ends 31 Dec 2026, 23:00 UTC',
    });
    expect(
      buildUpdateInfoView(
        {
          updateWindow: {
            preferredStartTimeUtc: '2026-12-30T22:00:00Z',
            preferredEndTimeUtc: '2026-12-30T23:00:00Z',
          },
        },
        now,
      ),
    ).toBeUndefined();
  });

  it('formats multi-day windows and next updates, and ignores invalid data', () => {
    const view = buildUpdateInfoView(
      {
        updateWindow: {
          preferredStartTimeUtc: '2027-01-01T23:30:00Z',
          preferredEndTimeUtc: '2027-01-02T00:30:00Z',
        },
        nextUpdate: { targetVersion: '27.0', scheduledAtUtc: '2027-01-15T02:00:00Z', status: 'scheduled' },
      },
      now,
    );
    expect(view?.window?.label).toBe('1 Jan 2027, 23:30 UTC – 2 Jan 2027, 00:30 UTC');
    expect(view?.nextUpdate).toEqual({
      targetVersion: '27.0',
      atUtc: '2027-01-15T02:00:00.000Z',
      label: '15 Jan 2027, 02:00 UTC',
      status: 'scheduled',
    });
    expect(buildUpdateInfoView(undefined, now)).toBeUndefined();
    expect(buildUpdateInfoView({ updateWindow: { preferredStartTimeUtc: 'not-a-date' } }, now)).toBeUndefined();
    expect(buildUpdateInfoView({ nextUpdate: { scheduledAtUtc: '2026-12-01T00:00:00Z' } }, now)).toBeUndefined();
  });
});

describe('buildScheduledOperations', () => {
  const core = app('core', 'Core');
  const finance = app('finance', 'Finance', '1.3.0.0', [{ id: 'core', name: 'Core', version: '2.0.0.0' }]);
  const reporting = app('reporting', 'Reporting', '2.0.0.0', [{ id: 'finance', name: 'Finance', version: '1.0.0.0' }]);
  const localApps = [core, finance, reporting];
  const installedApps: InstalledApp[] = [
    { appId: 'core', name: 'Core', publisher: 'Contoso', version: '1.0.0.0' },
  ];

  it('maps a pending local operation with labels, cancellation readiness, and blocked dependents', () => {
    const [view] = buildScheduledOperations({
      operations: [
        op({
          appId: 'core',
          name: 'Core from package',
          publisher: 'Contoso',
          createdBy: 'app-principal-1',
          targetRelease: '26.3.0.0',
        }),
      ],
      localApps,
      installedApps,
    });

    expect(view).toMatchObject({
      key: 'core|2.0.0.0|updatewindow|op-1',
      id: 'op-1',
      appId: 'core',
      appName: 'Core',
      publisher: 'Contoso',
      targetVersion: '2.0.0.0',
      sourceVersion: '1.0.0.0',
      scheduleKind: 'UpdateWindow',
      scheduleLabel: 'Next update window',
      continueLabel: 'after the install runs in the next update window',
      targetRelease: '26.3.0.0',
      localAppId: 'core',
      createdBy: 'app-principal-1',
      canCancel: true,
      cancelReason: undefined,
    });
    expect(view.blockedDependents).toEqual([
      { appId: 'finance', name: 'Finance', version: '1.3.0.0', depth: 1, requiredVersion: '2.0.0.0' },
      { appId: 'reporting', name: 'Reporting', version: '2.0.0.0', depth: 2, via: 'Finance' },
    ]);
  });

  it('falls back to package metadata or installed app names for apps outside the workspace', () => {
    const [fromPackage] = buildScheduledOperations({
      operations: [
        op({
          appId: 'external',
          name: 'External App',
          publisher: 'ISV',
          scheduleKind: 'NextMajorUpdate',
          targetRelease: '27.0.0.0',
        }),
      ],
      localApps,
    });
    expect(fromPackage).toMatchObject({
      appName: 'External App',
      publisher: 'ISV',
      localAppId: undefined,
      scheduleLabel: 'Next major update',
      continueLabel: 'after the install runs in the next major update',
      targetRelease: '27.0.0.0',
      canCancel: true,
    });

    const [fromInstalled] = buildScheduledOperations({
      operations: [op({ appId: 'core', name: undefined, publisher: undefined })],
      localApps: [],
      installedApps,
    });
    expect(fromInstalled).toMatchObject({ appName: 'Core', publisher: 'Contoso', localAppId: undefined });
  });

  it('explains why an operation cannot be cancelled', () => {
    const views = buildScheduledOperations({
      operations: [
        op({ id: 'done', status: 'succeeded' }),
        op({ id: 'no-app', appId: '' }),
        op({ id: 'no-version', targetAppVersion: undefined }),
        op({ id: 'immediate', scheduleKind: 'Immediate' }),
        op({ id: 'unknown-schedule', scheduleKind: undefined }),
      ],
      localApps,
    });

    expect(views.map((view) => view.canCancel)).toEqual([false, false, false, false, false]);
    expect(views[0].cancelReason).toContain('succeeded');
    expect(views[1].cancelReason).toContain('app ID');
    expect(views[2].cancelReason).toContain('target version');
    expect(views[3].cancelReason).toContain('Immediate');
    expect(views[4].cancelReason).toContain('UpdateWindow');
  });

  it('shows concrete continue times from the update window and next update schedule', () => {
    const now = Date.parse('2026-12-31T20:00:00Z');
    const windowUpdate = buildUpdateInfoView(
      {
        updateWindow: {
          preferredStartTimeUtc: '2027-01-01T22:00:00Z',
          preferredEndTimeUtc: '2027-01-01T23:00:00Z',
        },
      },
      now,
    );
    const [futureOp] = buildScheduledOperations({
      operations: [op({ appId: 'core' })],
      localApps,
      update: windowUpdate,
    });
    expect(futureOp).toMatchObject({
      scheduleLabel: 'Next update window',
      scheduleDetail: '1 Jan 2027, 22:00–23:00 UTC',
      continueLabel: 'after the install runs in the next update window (1 Jan 2027, 22:00–23:00 UTC)',
    });

    const activeUpdate = buildUpdateInfoView(
      {
        updateWindow: {
          preferredStartTimeUtc: '2026-12-31T19:00:00Z',
          preferredEndTimeUtc: '2026-12-31T23:00:00Z',
        },
      },
      now,
    );
    const [activeOp] = buildScheduledOperations({
      operations: [op({ appId: 'core' })],
      localApps,
      update: activeUpdate,
    });
    expect(activeOp).toMatchObject({
      scheduleDetail: 'open now, ends 31 Dec 2026, 23:00 UTC',
      continueLabel: 'after the install runs in the current update window (open now, ends 31 Dec 2026, 23:00 UTC)',
    });

    const nextUpdate = buildUpdateInfoView(
      { nextUpdate: { targetVersion: '27.0', scheduledAtUtc: '2027-01-15T02:00:00Z' } },
      now,
    );
    const [majorOp, minorOp, majorWithoutRelease] = buildScheduledOperations({
      operations: [
        op({ id: 'major', appId: 'external', scheduleKind: 'NextMajorUpdate', targetRelease: '27.0.0.0' }),
        op({ id: 'minor', appId: 'external-2', scheduleKind: 'NextMinorUpdate', targetRelease: '26.1.0.0' }),
        op({ id: 'major-no-release', appId: 'external-3', scheduleKind: 'NextMajorUpdate' }),
      ],
      localApps,
      update: nextUpdate,
    });
    expect(majorOp).toMatchObject({
      scheduleDetail: '15 Jan 2027, 02:00 UTC',
      continueLabel: 'after the install runs in the next major update on 15 Jan 2027, 02:00 UTC',
    });
    expect(minorOp).toMatchObject({
      scheduleDetail: undefined,
      continueLabel: 'after the install runs in the next minor update',
    });
    expect(majorWithoutRelease).toMatchObject({
      scheduleDetail: '15 Jan 2027, 02:00 UTC (release 27.0)',
      continueLabel: 'after the install runs in the next major update on 15 Jan 2027, 02:00 UTC',
    });
  });

  it('builds stable keys from app, version, schedule, and operation id', () => {
    expect(scheduledOperationKey(op())).toBe('core|2.0.0.0|updatewindow|op-1');
    expect(scheduledOperationKey(op({ appId: ' CORE ', id: 'op-1' }))).toBe('core|2.0.0.0|updatewindow|op-1');
    expect(scheduledOperationKey(op({ id: 'op-2' }))).not.toBe(scheduledOperationKey(op()));
  });
});
