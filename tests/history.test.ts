import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HistoryFileStore } from '../src/host/historyStore';
import {
  HISTORY_MAX_RUNS,
  HISTORY_MAX_VERSION_CHANGES,
  clearHistory,
  createEmptyHistoryStore,
  detectVersionChanges,
  filterHistory,
  formatDuration,
  historyExportJson,
  normalizeHistoryStore,
  recordDeploymentRun,
  versionChangesToCsv,
} from '../src/core/history';
import type {
  DeploymentHistoryRun,
  DeploymentSnapshot,
  DeploymentStep,
  HistoryStore,
  InstalledApp,
  VersionChangeRecord,
} from '../src/core/types';

function step(overrides: Partial<DeploymentStep> = {}): DeploymentStep {
  return {
    appId: 'core',
    name: 'Core',
    version: '2.3.0.0',
    role: 'requested',
    order: 1,
    status: 'succeeded',
    ...overrides,
  };
}

function snapshot(overrides: Partial<DeploymentSnapshot> = {}): DeploymentSnapshot {
  return {
    runId: 'run-1',
    envId: 'env-1',
    envName: 'SANDBOX',
    envLabel: 'Sandbox DK',
    startedAt: '2027-01-01T10:00:00.000Z',
    finishedAt: '2027-01-01T10:00:20.000Z',
    status: 'succeeded',
    steps: [],
    logs: [],
    ...overrides,
  };
}

function installed(appId: string, name: string, version: string, publisher = 'Contoso'): InstalledApp {
  return { appId, name, publisher, version };
}

const env = { id: 'env-1', envName: 'SANDBOX' };

describe('recordDeploymentRun', () => {
  it('stores the run with step timings, counts, schedule, and version changes', () => {
    const store = recordDeploymentRun(
      createEmptyHistoryStore(),
      snapshot({
        steps: [
          step({
            startedAt: '2027-01-01T10:00:01.000Z',
            finishedAt: '2027-01-01T10:00:18.000Z',
            previousVersion: '2.2.0.0',
            installedVersion: '2.3.0.0',
            operationId: 'op-1',
          }),
          step({
            appId: 'finance',
            name: 'Finance',
            version: '1.4.2.0',
            order: 2,
            status: 'skipped',
            message: 'Version 1.4.2.0 is already installed.',
          }),
        ],
      }),
      { schedule: 'Immediate', syncMode: 'Add' },
    );

    expect(store.runs).toHaveLength(1);
    expect(store.runs[0]).toMatchObject({
      runId: 'run-1',
      envId: 'env-1',
      envLabel: 'Sandbox DK',
      status: 'succeeded',
      schedule: 'Immediate',
      syncMode: 'Add',
      installedCount: 1,
      skippedCount: 1,
    });
    expect(store.runs[0].steps[0]).toMatchObject({
      startedAt: '2027-01-01T10:00:01.000Z',
      finishedAt: '2027-01-01T10:00:18.000Z',
      previousVersion: '2.2.0.0',
      installedVersion: '2.3.0.0',
    });
    expect(store.versionChanges).toEqual([
      {
        id: '2027-01-01T10:00:20.000Z|env-1|core|updated|2.3.0.0',
        at: '2027-01-01T10:00:20.000Z',
        envId: 'env-1',
        envName: 'SANDBOX',
        appId: 'core',
        name: 'Core',
        kind: 'updated',
        fromVersion: '2.2.0.0',
        toVersion: '2.3.0.0',
        source: 'deployment',
        runId: 'run-1',
      },
    ]);
    expect(store.installedSnapshots['env-1']).toEqual({
      core: { appId: 'core', name: 'Core', version: '2.3.0.0' },
    });
  });

  it('records a new install without a previous version and ignores unchanged or scheduled steps', () => {
    const first = recordDeploymentRun(
      createEmptyHistoryStore(),
      snapshot({
        runId: 'run-new',
        steps: [step({ previousVersion: undefined, installedVersion: '1.0.0.0' })],
      }),
    );
    expect(first.versionChanges).toHaveLength(1);
    expect(first.versionChanges[0]).toMatchObject({
      kind: 'installed',
      fromVersion: undefined,
      toVersion: '1.0.0.0',
    });

    const same = recordDeploymentRun(
      first,
      snapshot({
        runId: 'run-same',
        steps: [step({ previousVersion: '1.0.0.0', installedVersion: '1.0.0.0' })],
      }),
    );
    expect(same.versionChanges).toHaveLength(1);

    const scheduled = recordDeploymentRun(
      same,
      snapshot({
        runId: 'run-scheduled',
        status: 'scheduled',
        steps: [step({ status: 'scheduled', version: '2.0.0.0' })],
      }),
    );
    expect(scheduled.versionChanges).toHaveLength(1);
    expect(scheduled.runs[0].status).toBe('scheduled');
    expect(scheduled.installedSnapshots['env-1'].core.version).toBe('1.0.0.0');
  });

  it('records failed runs without changes and does not create an empty snapshot for a new environment', () => {
    const store = recordDeploymentRun(
      createEmptyHistoryStore(),
      snapshot({
        status: 'failed',
        error: 'Deployment blocked:\n- Missing dependency',
        steps: [step({ status: 'blocked', message: 'Not deployed because an earlier step did not finish.' })],
      }),
    );
    expect(store.runs[0]).toMatchObject({ status: 'failed', error: 'Deployment blocked:\n- Missing dependency' });
    expect(store.versionChanges).toEqual([]);
    expect(store.installedSnapshots['env-1']).toBeUndefined();
  });

  it('replaces an earlier run with the same ID and trims old runs and changes', () => {
    const repeated = recordDeploymentRun(
      recordDeploymentRun(createEmptyHistoryStore(), snapshot({ steps: [step()] })),
      snapshot({ status: 'failed', error: 'retry', steps: [] }),
    );
    expect(repeated.runs).toHaveLength(1);
    expect(repeated.runs[0].status).toBe('failed');

    let store: HistoryStore = createEmptyHistoryStore();
    for (let index = 0; index < HISTORY_MAX_RUNS + 5; index += 1) {
      store = recordDeploymentRun(
        store,
        snapshot({
          runId: `run-${index}`,
          finishedAt: `2027-01-01T10:${String(index % 60).padStart(2, '0')}:00.000Z`,
        }),
      );
    }
    expect(store.runs).toHaveLength(HISTORY_MAX_RUNS);
    expect(store.runs[0].runId).toBe(`run-${HISTORY_MAX_RUNS + 4}`);
    expect(store.runs[HISTORY_MAX_RUNS - 1].runId).toBe('run-5');

    let changesStore: HistoryStore = createEmptyHistoryStore();
    for (let index = 0; index < HISTORY_MAX_VERSION_CHANGES + 3; index += 1) {
      changesStore = recordDeploymentRun(
        changesStore,
        snapshot({
          runId: `changes-${index}`,
          envId: `env-${index}`,
          steps: [step({ appId: `app-${index}`, version: '1.0.0.0', installedVersion: '1.0.0.0' })],
        }),
      );
    }
    expect(changesStore.versionChanges).toHaveLength(HISTORY_MAX_VERSION_CHANGES);
  });

  it('uses unique IDs when two changes share the same timestamp and version', () => {
    const store = recordDeploymentRun(
      createEmptyHistoryStore(),
      snapshot({
        steps: [
          step({ appId: 'core', name: 'Core', previousVersion: '1.0.0.0', installedVersion: '2.0.0.0', order: 1 }),
          step({ appId: 'core', name: 'Core', previousVersion: '1.0.0.0', installedVersion: '2.0.0.0', order: 2 }),
        ],
      }),
    );
    expect(store.versionChanges).toHaveLength(2);
    expect(new Set(store.versionChanges.map((change) => change.id)).size).toBe(2);
  });
});

describe('detectVersionChanges', () => {
  it('creates a baseline on the first sync without recording changes', () => {
    const result = detectVersionChanges(
      createEmptyHistoryStore(),
      env,
      [installed('core', 'Core', '1.0.0.0'), installed('finance', 'Finance', '2.0.0.0')],
      '2027-01-01T10:00:00.000Z',
    );
    expect(result.changed).toBe(true);
    expect(result.changes).toEqual([]);
    expect(result.store.versionChanges).toEqual([]);
    expect(result.store.installedSnapshots['env-1']).toEqual({
      core: { appId: 'core', name: 'Core', publisher: 'Contoso', version: '1.0.0.0' },
      finance: { appId: 'finance', name: 'Finance', publisher: 'Contoso', version: '2.0.0.0' },
    });
  });

  it('detects installed, updated, and removed apps and leaves unchanged syncs alone', () => {
    const baseline = detectVersionChanges(
      createEmptyHistoryStore(),
      env,
      [installed('core', 'Core', '1.0.0.0'), installed('finance', 'Finance', '2.0.0.0')],
      '2027-01-01T10:00:00.000Z',
    ).store;

    const unchanged = detectVersionChanges(
      baseline,
      env,
      [installed('core', 'Core', '1.0.0.0'), installed('finance', 'Finance', '2.0.0.0')],
      '2027-01-01T10:05:00.000Z',
    );
    expect(unchanged.changed).toBe(false);
    expect(unchanged.changes).toEqual([]);
    expect(unchanged.store).toBe(baseline);

    const detected = detectVersionChanges(
      baseline,
      env,
      [installed('core', 'Core', '1.1.0.0'), installed('sales', 'Sales', '3.0.0.0')],
      '2027-01-01T11:00:00.000Z',
    );
    expect(detected.changed).toBe(true);
    expect(detected.changes).toHaveLength(3);
    expect(detected.changes.find((change) => change.appId === 'core')).toMatchObject({
      name: 'Core',
      publisher: 'Contoso',
      kind: 'updated',
      fromVersion: '1.0.0.0',
      toVersion: '1.1.0.0',
      source: 'sync',
      at: '2027-01-01T11:00:00.000Z',
      envId: 'env-1',
      envName: 'SANDBOX',
    });
    const salesChange = detected.changes.find((change) => change.appId === 'sales');
    expect(salesChange).toMatchObject({ kind: 'installed', toVersion: '3.0.0.0' });
    expect(salesChange?.fromVersion).toBeUndefined();
    const financeChange = detected.changes.find((change) => change.appId === 'finance');
    expect(financeChange).toMatchObject({ name: 'Finance', kind: 'removed', fromVersion: '2.0.0.0' });
    expect(financeChange?.toVersion).toBeUndefined();
    expect(detected.store.versionChanges).toHaveLength(3);
    expect(detected.store.installedSnapshots['env-1'].finance).toBeUndefined();
  });

  it('does not record a deployment install again on the next sync', () => {
    const baseline = detectVersionChanges(
      createEmptyHistoryStore(),
      env,
      [installed('core', 'Core', '1.0.0.0'), installed('finance', 'Finance', '1.0.0.0')],
      '2027-01-01T10:00:00.000Z',
    ).store;
    const afterDeploy = recordDeploymentRun(
      baseline,
      snapshot({
        runId: 'run-deploy',
        finishedAt: '2027-01-01T10:10:00.000Z',
        steps: [step({ previousVersion: '1.0.0.0', installedVersion: '2.0.0.0' })],
      }),
      { schedule: 'Immediate', syncMode: 'Add' },
    );

    const sync = detectVersionChanges(
      afterDeploy,
      env,
      [installed('core', 'Core', '2.0.0.0'), installed('finance', 'Finance', '1.0.0.0')],
      '2027-01-01T10:11:00.000Z',
    );
    expect(sync.changed).toBe(false);
    expect(sync.changes).toEqual([]);
    expect(sync.store.versionChanges).toHaveLength(1);
    expect(sync.store.versionChanges[0]).toMatchObject({ source: 'deployment', runId: 'run-deploy' });
  });
});

describe('normalizeHistoryStore', () => {
  it('round-trips a saved store and recomputes counts', () => {
    const store = recordDeploymentRun(
      createEmptyHistoryStore(),
      snapshot({
        steps: [
          step({ previousVersion: '1.0.0.0', installedVersion: '2.0.0.0' }),
          step({
            appId: 'finance',
            name: 'Finance',
            status: 'failed',
            message: 'failed',
            cleanup: { status: 'warning', unpublishedVersions: ['0.9.0.0'], warnings: ['not allowed'] },
          }),
        ],
      }),
    );
    const parsed = normalizeHistoryStore(JSON.parse(JSON.stringify(store)));
    expect(parsed).toEqual(store);
  });

  it('drops invalid entries and returns an empty store for corrupt or unsupported data', () => {
    expect(normalizeHistoryStore(undefined)).toEqual(createEmptyHistoryStore());
    expect(normalizeHistoryStore('oops')).toEqual(createEmptyHistoryStore());
    expect(normalizeHistoryStore({ version: 2, runs: [{ runId: 'x' }] })).toEqual(createEmptyHistoryStore());

    const sanitized = normalizeHistoryStore({
      version: 1,
      runs: [
        { runId: 'bad' },
        {
          runId: 'ok',
          envId: 'env-1',
          envName: 'SANDBOX',
          startedAt: '2027-01-01T10:00:00.000Z',
          status: 'succeeded',
          steps: [
            { appId: 'core', name: 'Core', version: '1.0.0.0', order: 1, status: 'succeeded', role: 'requested' },
            { appId: 'core', name: 'Core', version: '1.0.0.0', order: 2, status: 'made-up', role: 'requested' },
          ],
        },
      ],
      versionChanges: [
        { id: 'bad' },
        {
          id: 'change-1',
          at: '2027-01-01T10:00:00.000Z',
          envId: 'env-1',
          envName: 'SANDBOX',
          appId: 'core',
          name: 'Core',
          kind: 'updated',
          fromVersion: '0.9.0.0',
          toVersion: '1.0.0.0',
          source: 'sync',
        },
      ],
      installedSnapshots: {
        'env-1': { core: { version: '1.0.0.0', name: 'Core' }, broken: { name: 'No version' } },
        'env-2': 'nope',
      },
    });
    expect(sanitized.runs).toHaveLength(1);
    expect(sanitized.runs[0].envLabel).toBe('SANDBOX');
    expect(sanitized.runs[0].steps).toHaveLength(1);
    expect(sanitized.runs[0].installedCount).toBe(1);
    expect(sanitized.runs[0].skippedCount).toBe(0);
    expect(sanitized.versionChanges).toHaveLength(1);
    expect(sanitized.installedSnapshots['env-1']).toEqual({
      core: { appId: undefined, name: 'Core', publisher: undefined, version: '1.0.0.0' },
    });
    expect(sanitized.installedSnapshots['env-2']).toBeUndefined();
  });
});

describe('history exports and clearing', () => {
  const run: DeploymentHistoryRun = {
    runId: 'run-1',
    envId: 'env-1',
    envName: 'SANDBOX',
    envLabel: 'Sandbox DK',
    startedAt: '2027-01-01T10:00:00.000Z',
    finishedAt: '2027-01-01T10:00:20.000Z',
    status: 'succeeded',
    steps: [step()],
    installedCount: 1,
    skippedCount: 0,
  };
  const otherRun: DeploymentHistoryRun = { ...run, runId: 'run-2', envId: 'env-2', envName: 'PROD', envLabel: 'Production' };
  const change: VersionChangeRecord = {
    id: 'change-1',
    at: '2027-01-02T09:00:00.000Z',
    envId: 'env-1',
    envName: 'SANDBOX',
    appId: 'core',
    name: 'Core',
    publisher: 'Contoso',
    kind: 'updated',
    fromVersion: '1.0.0.0',
    toVersion: '2.0.0.0',
    source: 'deployment',
    runId: 'run-1',
  };
  const otherChange: VersionChangeRecord = {
    ...change,
    id: 'change-2',
    at: '2027-01-01T09:00:00.000Z',
    envId: 'env-2',
    envName: 'PROD',
    appId: 'sales',
    name: 'Sales, "Quoted"',
    publisher: 'Line\nBreak',
    kind: 'installed',
    fromVersion: undefined,
    toVersion: '1.0.0.0',
    source: 'sync',
    runId: undefined,
  };
  const store: HistoryStore = {
    version: 1,
    runs: [run, otherRun],
    versionChanges: [change, otherChange],
    installedSnapshots: { 'env-1': { core: { version: '2.0.0.0' } }, 'env-2': {} },
  };

  it('filters runs and changes by environment', () => {
    expect(filterHistory(store, 'env-1')).toEqual({ runs: [run], versionChanges: [change] });
    expect(filterHistory(store)).toEqual({ runs: [run, otherRun], versionChanges: [change, otherChange] });
  });

  it('builds a JSON export with metadata and an environment filter', () => {
    const parsed = JSON.parse(
      historyExportJson(store, {
        envId: 'env-1',
        envName: 'SANDBOX',
        workspace: 'Contoso AL Workspace',
        exportedAt: '2027-01-03T12:00:00.000Z',
      }),
    ) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      exportedAt: '2027-01-03T12:00:00.000Z',
      workspace: 'Contoso AL Workspace',
      environment: { id: 'env-1', environmentName: 'SANDBOX' },
      runs: [run],
      versionChanges: [change],
    });
    const all = JSON.parse(historyExportJson(store, { exportedAt: '2027-01-03T12:00:00.000Z' })) as Record<string, unknown>;
    expect(all.environment).toBeUndefined();
    expect(all.runs).toHaveLength(2);
    expect(all.versionChanges).toHaveLength(2);
  });

  it('builds a CSV of version changes sorted oldest first with proper escaping', () => {
    const csv = versionChangesToCsv([change, otherChange]);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(
      'Time,Environment,Extension,Publisher,App ID,Change,From version,To version,Source,Run ID',
    );
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(lines[1]).toBe('2027-01-01T09:00:00.000Z,PROD,"Sales, ""Quoted""","Line\nBreak",sales,Installed,,1.0.0.0,Sync,');
    // The quoted publisher contains a newline, so the header and the first data row do not align by line index.
    expect(csv).toContain('2027-01-02T09:00:00.000Z,SANDBOX,Core,Contoso,core,Updated,1.0.0.0,2.0.0.0,Deployment,run-1\r\n');
    expect(versionChangesToCsv([])).toBe(
      'Time,Environment,Extension,Publisher,App ID,Change,From version,To version,Source,Run ID\r\n',
    );
  });

  it('clears history for one environment or all environments and keeps snapshots', () => {
    const one = clearHistory(store, 'env-1');
    expect(one.runs).toEqual([otherRun]);
    expect(one.versionChanges).toEqual([otherChange]);
    expect(one.installedSnapshots).toEqual(store.installedSnapshots);

    const all = clearHistory(store);
    expect(all.runs).toEqual([]);
    expect(all.versionChanges).toEqual([]);
    expect(all.installedSnapshots).toEqual(store.installedSnapshots);
  });
});

describe('formatDuration', () => {
  it('formats milliseconds, seconds, minutes, and hours', () => {
    expect(formatDuration(undefined, undefined)).toBe('');
    expect(formatDuration('bad', '2027-01-01T10:00:00.000Z')).toBe('');
    expect(formatDuration('2027-01-01T10:00:01.000Z', '2027-01-01T10:00:00.000Z')).toBe('');
    expect(formatDuration('2027-01-01T10:00:00.000Z', '2027-01-01T10:00:00.250Z')).toBe('250 ms');
    expect(formatDuration('2027-01-01T10:00:00.000Z', '2027-01-01T10:00:12.400Z')).toBe('12.4 s');
    expect(formatDuration('2027-01-01T10:00:00.000Z', '2027-01-01T10:02:05.000Z')).toBe('2m 5s');
    expect(formatDuration('2027-01-01T10:00:00.000Z', '2027-01-01T10:04:00.000Z')).toBe('4m');
    expect(formatDuration('2027-01-01T10:00:00.000Z', '2027-01-01T11:03:00.000Z')).toBe('1h 3m');
  });
});

describe('HistoryFileStore', () => {
  it('returns an empty store when the file does not exist and persists a round trip', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bc-history-'));
    try {
      const file = path.join(dir, 'nested', 'history.json');
      const store = new HistoryFileStore(file);
      expect(store.persistent).toBe(true);
      expect(await store.load()).toEqual({ store: createEmptyHistoryStore() });

      const saved = recordDeploymentRun(
        createEmptyHistoryStore(),
        snapshot({ steps: [step({ previousVersion: '1.0.0.0', installedVersion: '2.0.0.0' })] }),
      );
      expect(await store.save(saved)).toBeUndefined();
      expect(await new HistoryFileStore(file).load()).toEqual({ store: saved });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reports unreadable files and keeps history in memory when no path is available', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bc-history-'));
    try {
      const file = path.join(dir, 'history.json');
      await writeFile(file, '{not valid json', 'utf8');
      const load = await new HistoryFileStore(file).load();
      expect(load.store).toEqual(createEmptyHistoryStore());
      expect(load.error).toContain('Could not read history.json');

      const memory = new HistoryFileStore(undefined);
      expect(memory.persistent).toBe(false);
      expect(await memory.load()).toEqual({ store: createEmptyHistoryStore() });
      expect(await memory.save(createEmptyHistoryStore())).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
