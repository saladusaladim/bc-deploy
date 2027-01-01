import { buildScheduledOperations, buildUpdateInfoView } from '../core/scheduled';
import { evaluateAppForEnvironment } from '../core/status';
import type {
  AppEnvView,
  DashboardState,
  DeploymentHistoryRun,
  DeploymentSnapshot,
  EnvironmentNextUpdate,
  EnvironmentUpdateInfo,
  EnvironmentUpdateWindow,
  InstalledApp,
  LocalApp,
  ScheduledPteOperation,
  UiEnvironment,
  UiLocalApp,
  UiSettings,
  VersionChangeRecord,
} from '../core/types';

const now = Date.now();
const minutesAgo = (minutes: number): string => new Date(now - minutes * 60_000).toISOString();

export const demoSettings: UiSettings = {
  checkEnvironmentVersion: true,
  allowDowngrade: false,
  autoInstallExternalDependencies: true,
  includeLocalDependencies: true,
  acceptIsvEula: false,
  unpublishOldVersions: true,
  deploymentSchedule: 'Immediate',
  syncMode: 'Add',
  languageId: 'en-US',
  askBeforeDeploy: false,
  secretsFile: '.env.bcdeploy',
};

const CORE_ID = '8f0c1a10-3d5e-4a7b-9c21-5e6f7a8b9c01';
const FINANCE_ID = '8f0c1a10-3d5e-4a7b-9c21-5e6f7a8b9c02';
const SALES_ID = '8f0c1a10-3d5e-4a7b-9c21-5e6f7a8b9c03';
const LEGACY_ID = '8f0c1a10-3d5e-4a7b-9c21-5e6f7a8b9c04';
const REPORTING_ID = '8f0c1a10-3d5e-4a7b-9c21-5e6f7a8b9c05';

const localApps: LocalApp[] = [
  {
    id: CORE_ID,
    name: 'Contoso Core',
    publisher: 'Contoso',
    version: '2.3.0.0',
    projectDir: '/work/contoso/extensions/core',
    manifestPath: '/work/contoso/extensions/core/app.json',
    dependencies: [],
    description: 'Shared tables, enums, and helper code used by every Contoso extension.',
  },
  {
    id: FINANCE_ID,
    name: 'Contoso Finance',
    publisher: 'Contoso',
    version: '1.4.2.0',
    projectDir: '/work/contoso/extensions/finance',
    manifestPath: '/work/contoso/extensions/finance/app.json',
    dependencies: [
      { id: CORE_ID, name: 'Contoso Core', publisher: 'Contoso', version: '2.0.0.0' },
      { id: REPORTING_ID, name: 'Contoso Reporting', publisher: 'Contoso', version: '1.0.0.0' },
    ],
    description: 'General ledger extensions, approval workflows, and period-end helpers.',
  },
  {
    id: SALES_ID,
    name: 'Contoso Sales',
    publisher: 'Contoso',
    version: '1.0.0.0',
    projectDir: '/work/contoso/extensions/sales',
    manifestPath: '/work/contoso/extensions/sales/app.json',
    dependencies: [{ id: CORE_ID, name: 'Contoso Core', publisher: 'Contoso', version: '2.0.0.0' }],
    description: 'Quote calculators and sales order validation for the Contoso product catalogue.',
  },
  {
    id: LEGACY_ID,
    name: 'Contoso Legacy Bridge',
    publisher: 'Contoso',
    version: '1.2.0.0',
    projectDir: '/work/contoso/extensions/legacy',
    manifestPath: '/work/contoso/extensions/legacy/app.json',
    dependencies: [],
    description: 'Compatibility layer for the old item numbering scheme.',
  },
];

function installed(appId: string, name: string, publisher: string, version: string, extra: Partial<InstalledApp> = {}): InstalledApp {
  return { appId, name, publisher, version, state: 'Installed', appType: 'PTE', canBeUninstalled: true, ...extra };
}

const globalApps: InstalledApp[] = [
  installed('437dbf0e-84ff-417a-965d-ed2bb9650972', 'Base Application', 'Microsoft', '25.4.21541.0', {
    appType: 'Global',
    state: 'Installed',
  }),
  installed('63ca2fa4-4f03-4f2b-a480-5d0b2b1e2c1e', 'System Application', 'Microsoft', '25.4.21541.0', {
    appType: 'Global',
    state: 'Installed',
  }),
  installed('d6f3a8f0-6f2f-4f3e-9a3e-1c9f0b8a7d11', 'Business Central Cloud Migration', 'Microsoft', '25.4.21541.0', {
    appType: 'Global',
    state: 'Installed',
  }),
];

type DemoEnvironmentBase = Omit<
  UiEnvironment,
  | 'scheduledOperations'
  | 'scheduledLoadedAt'
  | 'scheduledError'
  | 'scheduledLoading'
  | 'updateInfo'
  | 'updateInfoError'
>;

const baseEnvs: DemoEnvironmentBase[] = [
  {
    id: 'env-dk',
    profileName: 'Sandbox DK',
    environmentName: 'SANDBOX-DK',
    environmentType: 'Sandbox',
    resolvedType: 'Sandbox',
    isProduction: false,
    tenantId: 'contoso.onmicrosoft.com',
    clientId: 'b1f0c2d3-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    hasClientSecret: true,
    secretSource: '.env.bcdeploy',
    credentialIssues: [],
    credentialWarnings: [],
    credentialsReady: true,
    source: 'launch',
    sourceFile: '.vscode/launch.json',
    synced: true,
    syncing: false,
    syncedAt: minutesAgo(2),
    bcVersion: '25.4.21541.0',
    status: 'Active',
    friendlyName: 'Contoso Sandbox DK',
    installedApps: [
      ...globalApps,
      installed(CORE_ID, 'Contoso Core', 'Contoso', '2.2.0.0'),
      installed(FINANCE_ID, 'Contoso Finance', 'Contoso', '1.4.2.0'),
      installed(REPORTING_ID, 'Contoso Reporting', 'Contoso', '1.2.0.0', { canBeUninstalled: false }),
      installed(LEGACY_ID, 'Contoso Legacy Bridge', 'Contoso', '1.2.0.0'),
    ],
  },
  {
    id: 'env-us',
    profileName: 'Sandbox US',
    environmentName: 'SANDBOX-US',
    environmentType: 'Sandbox',
    resolvedType: 'Sandbox',
    isProduction: false,
    tenantId: 'contoso.onmicrosoft.com',
    clientId: 'c2e1d3c4-5f6a-4b7c-9d8e-0f1a2b3c4d5e',
    hasClientSecret: true,
    secretSource: `VS Code SecretStorage (bcdeploy.us.clientSecret)`,
    credentialIssues: [],
    credentialWarnings: [],
    credentialsReady: true,
    source: 'launch',
    sourceFile: 'us/.vscode/launch.json',
    synced: true,
    syncing: false,
    syncedAt: minutesAgo(11),
    bcVersion: '25.3.20412.0',
    status: 'Active',
    friendlyName: 'Contoso Sandbox US',
    installedApps: [
      ...globalApps.slice(0, 2),
      installed(CORE_ID, 'Contoso Core', 'Contoso', '2.3.0.0'),
      installed(FINANCE_ID, 'Contoso Finance', 'Contoso', '1.3.0.0'),
      installed(REPORTING_ID, 'Contoso Reporting', 'Contoso', '1.2.0.0', { canBeUninstalled: false }),
      installed(LEGACY_ID, 'Contoso Legacy Bridge', 'Contoso', '2.0.0.0'),
    ],
  },
  {
    id: 'env-prod',
    profileName: 'Production EU',
    environmentName: 'PROD-EU',
    environmentType: 'Production',
    resolvedType: 'Production',
    isProduction: true,
    tenantId: 'contoso.onmicrosoft.com',
    clientId: 'd3f2e4d5-6a7b-4c8d-8e9f-1a2b3c4d5e6f',
    hasClientSecret: false,
    credentialIssues: [
      'Client secret is not set. Run "BC Deploy: Set Environment Secret", or add BCDEPLOY_PROD_EU_CLIENT_SECRET to .env.bcdeploy.',
    ],
    credentialWarnings: [],
    credentialsReady: false,
    source: 'settings',
    synced: false,
    syncing: false,
    installedApps: [],
  },
];

const scheduledRaw: Record<string, ScheduledPteOperation[]> = {
  'env-dk': [
    {
      id: '2b7c9e4f-1a2b-4c3d-8e9f-0a1b2c3d4e5f',
      appId: CORE_ID,
      name: 'Contoso Core',
      publisher: 'Contoso',
      type: 'install',
      status: 'scheduled',
      scheduleKind: 'UpdateWindow',
      targetAppVersion: '2.3.0.0',
      sourceAppVersion: '2.2.0.0',
      createdOn: minutesAgo(18),
      createdBy: 'b1f0c2d3-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    },
  ],
  'env-us': [
    {
      id: '9c1d2e3f-4a5b-4c6d-8e7f-1a2b3c4d5e6f',
      appId: REPORTING_ID,
      name: 'Contoso Reporting',
      publisher: 'Contoso',
      type: 'install',
      status: 'scheduled',
      scheduleKind: 'NextMajorUpdate',
      targetAppVersion: '1.5.0.0',
      sourceAppVersion: '1.2.0.0',
      targetRelease: '27.0.0.0',
      createdOn: minutesAgo(60 * 26),
      createdBy: 'c2e1d3c4-5f6a-4b7c-9d8e-0f1a2b3c4d5e',
    },
  ],
};

function nextDemoWindow(nowMs: number, startHour: number, endHour: number, timeZoneId: string): EnvironmentUpdateWindow {
  const dayStart = new Date(nowMs);
  dayStart.setUTCHours(0, 0, 0, 0);
  let start = dayStart.getTime() + startHour * 3_600_000;
  // Keep the demo window in the future so the screenshot always shows a concrete next date and time.
  if (start <= nowMs + 3_600_000) {
    start += 24 * 3_600_000;
  }
  const end = start + (endHour - startHour) * 3_600_000;
  return {
    preferredStartTimeUtc: new Date(start).toISOString(),
    preferredEndTimeUtc: new Date(end).toISOString(),
    preferredStartTime: `${String(startHour).padStart(2, '0')}:00`,
    preferredEndTime: `${String(endHour).padStart(2, '0')}:00`,
    timeZoneId,
  };
}

function demoNextUpdate(nowMs: number): EnvironmentNextUpdate {
  const dayStart = new Date(nowMs);
  dayStart.setUTCHours(0, 0, 0, 0);
  const at = dayStart.getTime() + 14 * 86_400_000 + 2 * 3_600_000;
  return { targetVersion: '27.0', scheduledAtUtc: new Date(at).toISOString(), status: 'scheduled' };
}

const demoUpdateInfo: Record<string, EnvironmentUpdateInfo> = {
  'env-dk': { updateWindow: nextDemoWindow(now, 22, 23, 'Romance Standard Time') },
  'env-us': {
    updateWindow: nextDemoWindow(now, 7, 8, 'Pacific Standard Time'),
    nextUpdate: demoNextUpdate(now),
  },
};

const envs: UiEnvironment[] = baseEnvs.map((env) => {
  const updateInfo = buildUpdateInfoView(demoUpdateInfo[env.id], now);
  return {
    ...env,
    updateInfo,
    updateInfoError: undefined,
    scheduledOperations: buildScheduledOperations({
      operations: scheduledRaw[env.id] ?? [],
      localApps,
      installedApps: env.installedApps,
      update: updateInfo,
    }),
    scheduledLoadedAt: scheduledRaw[env.id] ? env.syncedAt : undefined,
    scheduledLoading: false,
  };
});

const appViews: Record<string, Record<string, AppEnvView>> = {};
for (const env of envs) {
  appViews[env.id] = {};
  for (const app of localApps) {
    appViews[env.id][app.id] = evaluateAppForEnvironment({
      app,
      localApps,
      installedApps: env.synced && env.credentialsReady ? env.installedApps : undefined,
      settings: demoSettings,
      credentialsReady: env.credentialsReady,
      credentialIssues: env.credentialIssues,
    });
  }
}

const deployment: DeploymentSnapshot = {
  runId: 'demo-run-1',
  envId: 'env-dk',
  envName: 'SANDBOX-DK',
  envLabel: 'Sandbox DK',
  startedAt: minutesAgo(4),
  finishedAt: minutesAgo(3),
  status: 'succeeded',
  steps: [
    {
      appId: CORE_ID,
      name: 'Contoso Core',
      version: '2.3.0.0',
      role: 'requested',
      order: 1,
      status: 'succeeded',
      operationId: '6f2a9c1d-8b3e-4c7a-9d1e-2f3a4b5c6d7e',
      message: 'Installed 2.3.0.0 (operation 6f2a9c1d-8b3e-4c7a-9d1e-2f3a4b5c6d7e).',
      cleanup: { status: 'done', unpublishedVersions: ['2.2.0.0'], warnings: [] },
    },
    {
      appId: FINANCE_ID,
      name: 'Contoso Finance',
      version: '1.4.2.0',
      role: 'requested',
      order: 2,
      status: 'skipped',
      message: 'Version 1.4.2.0 is already installed.',
    },
  ],
  logs: [
    '[10:42:01] Deployment started: 2 extension(s) to Sandbox DK (SANDBOX-DK).',
    '[10:42:02] Found 7 installed app(s) in SANDBOX-DK.',
    '[10:42:02] Skipping Contoso Finance: Version 1.4.2.0 is already installed.',
    '[10:42:02] Packaged Contoso Core 2.3.0.0: Contoso_Core_2.3.0.0.app (1.84 MB).',
    '[10:42:03] Uploading Contoso Core 2.3.0.0 (1.84 MB).',
    '[10:42:05] Contoso Core: upload accepted (operation 6f2a9c1d-8b3e-4c7a-9d1e-2f3a4b5c6d7e, status inprogress).',
    '[10:42:14] Contoso Core 2.3.0.0 is installed in SANDBOX-DK.',
    '[10:42:16] Contoso Core: unpublished old version(s) 2.2.0.0.',
    '[10:42:16] Deployment finished: 1 extension(s) installed in Sandbox DK (SANDBOX-DK).',
  ],
};

const demoHistoryRuns: DeploymentHistoryRun[] = [
  {
    runId: 'demo-run-1',
    envId: 'env-dk',
    envName: 'SANDBOX-DK',
    envLabel: 'Sandbox DK',
    startedAt: minutesAgo(4),
    finishedAt: minutesAgo(3),
    status: 'succeeded',
    schedule: 'Immediate',
    syncMode: 'Add',
    steps: [
      {
        appId: CORE_ID,
        name: 'Contoso Core',
        version: '2.3.0.0',
        role: 'requested',
        order: 1,
        status: 'succeeded',
        operationId: '6f2a9c1d-8b3e-4c7a-9d1e-2f3a4b5c6d7e',
        message: 'Installed 2.3.0.0 (operation 6f2a9c1d-8b3e-4c7a-9d1e-2f3a4b5c6d7e).',
        cleanup: { status: 'done', unpublishedVersions: ['2.2.0.0'], warnings: [] },
        startedAt: minutesAgo(4),
        finishedAt: minutesAgo(3),
        previousVersion: '2.2.0.0',
        installedVersion: '2.3.0.0',
      },
      {
        appId: FINANCE_ID,
        name: 'Contoso Finance',
        version: '1.4.2.0',
        role: 'requested',
        order: 2,
        status: 'skipped',
        message: 'Version 1.4.2.0 is already installed.',
        finishedAt: minutesAgo(4),
      },
    ],
    installedCount: 1,
    skippedCount: 1,
  },
  {
    runId: 'demo-run-0',
    envId: 'env-us',
    envName: 'SANDBOX-US',
    envLabel: 'Sandbox US',
    startedAt: minutesAgo(2 * 24 * 60 + 3),
    finishedAt: minutesAgo(2 * 24 * 60 + 2),
    status: 'failed',
    schedule: 'Immediate',
    syncMode: 'Add',
    error:
      'Installation of Contoso Finance failed: Dependency version mismatch (operation 1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d)',
    steps: [
      {
        appId: CORE_ID,
        name: 'Contoso Core',
        version: '2.3.0.0',
        role: 'dependency',
        order: 1,
        status: 'succeeded',
        operationId: '7a3b1c2d-9e8f-4a6b-8c7d-6e5f4a3b2c1d',
        message: 'Installed 2.3.0.0 (operation 7a3b1c2d-9e8f-4a6b-8c7d-6e5f4a3b2c1d).',
        startedAt: minutesAgo(2 * 24 * 60 + 3),
        finishedAt: minutesAgo(2 * 24 * 60 + 2),
        previousVersion: '2.2.0.0',
        installedVersion: '2.3.0.0',
      },
      {
        appId: FINANCE_ID,
        name: 'Contoso Finance',
        version: '1.4.2.0',
        role: 'requested',
        order: 2,
        status: 'failed',
        operationId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
        message:
          'Installation of Contoso Finance failed: Dependency version mismatch (operation 1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d)',
        startedAt: minutesAgo(2 * 24 * 60 + 3),
        finishedAt: minutesAgo(2 * 24 * 60 + 2),
      },
      {
        appId: SALES_ID,
        name: 'Contoso Sales',
        version: '1.0.0.0',
        role: 'requested',
        order: 3,
        status: 'blocked',
        message: 'Not deployed because an earlier step did not finish.',
        finishedAt: minutesAgo(2 * 24 * 60 + 2),
      },
    ],
    installedCount: 1,
    skippedCount: 0,
  },
];

const demoHistoryChanges: VersionChangeRecord[] = [
  {
    id: 'demo-change-2',
    at: minutesAgo(2),
    envId: 'env-dk',
    envName: 'SANDBOX-DK',
    appId: LEGACY_ID,
    name: 'Contoso Legacy Bridge',
    publisher: 'Contoso',
    kind: 'updated',
    fromVersion: '1.1.0.0',
    toVersion: '1.2.0.0',
    source: 'sync',
  },
  {
    id: 'demo-change-1',
    at: minutesAgo(3),
    envId: 'env-dk',
    envName: 'SANDBOX-DK',
    appId: CORE_ID,
    name: 'Contoso Core',
    publisher: 'Contoso',
    kind: 'updated',
    fromVersion: '2.2.0.0',
    toVersion: '2.3.0.0',
    source: 'deployment',
    runId: 'demo-run-1',
  },
  {
    id: 'demo-change-3',
    at: minutesAgo(2 * 24 * 60 + 2),
    envId: 'env-us',
    envName: 'SANDBOX-US',
    appId: CORE_ID,
    name: 'Contoso Core',
    publisher: 'Contoso',
    kind: 'updated',
    fromVersion: '2.2.0.0',
    toVersion: '2.3.0.0',
    source: 'deployment',
    runId: 'demo-run-0',
  },
];

const uiApps: UiLocalApp[] = localApps.map((app) => ({
  id: app.id,
  name: app.name,
  publisher: app.publisher,
  version: app.version,
  projectDir: app.projectDir.replace('/work/contoso/', ''),
  dependencies: app.dependencies,
  description: app.description,
}));

export function createDemoState(): DashboardState {
  return {
    workspaceName: 'Contoso AL Workspace',
    loadedAt: new Date(now).toISOString(),
    trusted: true,
    settings: { ...demoSettings },
    envs,
    apps: uiApps,
    appViews,
    deployment,
    history: {
      runs: demoHistoryRuns,
      versionChanges: demoHistoryChanges,
      persistent: true,
    },
    isDeploying: false,
    busy: { syncingAll: false, syncingEnvIds: [], cancellingScheduledKeys: [] },
    warnings: [],
  };
}
