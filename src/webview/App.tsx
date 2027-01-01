import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatDuration } from '../core/history';
import type {
  AppEnvState,
  AppEnvView,
  DashboardState,
  DeploymentRunStatus,
  DeploymentSchedule,
  DeploymentSnapshot,
  DeploymentStep,
  DeploymentStepStatus,
  InstalledApp,
  SyncMode,
  UiEnvironment,
  UiHistory,
  UiLocalApp,
  UiSettingKey,
  UiSettings,
  VersionChangeRecord,
  WebviewToHostMessage,
} from '../core/types';

export interface AppProps {
  state: DashboardState | null;
  mode: 'view' | 'panel';
  post: (message: WebviewToHostMessage) => void;
}

type ToggleKey = Extract<
  UiSettingKey,
  'version.checkEnvironment' | 'cleanup.unpublishOldVersions' | 'dependencies.autoInstallExternal' | 'deploy.acceptIsvEula'
>;

type IconName =
  | 'refresh'
  | 'play'
  | 'check'
  | 'close'
  | 'warning'
  | 'lock'
  | 'cube'
  | 'layers'
  | 'database'
  | 'clock'
  | 'history'
  | 'arrowUp'
  | 'arrowRight'
  | 'key'
  | 'trash'
  | 'file'
  | 'sliders'
  | 'info'
  | 'upload'
  | 'spinner'
  | 'dash'
  | 'terminal'
  | 'shield'
  | 'package'
  | 'external'
  | 'search';

const ICON_PATHS: Record<IconName, ReactNode> = {
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.6-3.6" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.6 3.6" />
      <path d="M20 20v-4h-4" />
    </>
  ),
  play: <path d="M8 5.2v13.6L19 12z" fill="currentColor" stroke="none" />,
  check: <path d="M4.5 12.5l4.7 4.7L19.5 6.8" />,
  close: (
    <>
      <path d="M6 6l12 12" />
      <path d="M18 6L6 18" />
    </>
  ),
  warning: (
    <>
      <path d="M12 3.8L2.8 19.5h18.4z" />
      <path d="M12 9.5v4.8" />
      <circle cx="12" cy="16.8" r=".6" fill="currentColor" stroke="none" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2" />
      <path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7" />
    </>
  ),
  cube: (
    <>
      <path d="M12 2.8l8 4.5v9.4l-8 4.5-8-4.5V7.3z" />
      <path d="M4.3 7.5L12 12l7.7-4.5" />
      <path d="M12 12v9" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3.5l9 4.7-9 4.7-9-4.7z" />
      <path d="M3 12.5l9 4.7 9-4.7" />
      <path d="M3 16.3l9 4.7 9-4.7" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="5.5" rx="7.5" ry="3" />
      <path d="M4.5 5.5v6.3c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V5.5" />
      <path d="M4.5 11.8V18c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6.2" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.2V12l3.3 2" />
    </>
  ),
  history: (
    <>
      <path d="M3.8 12a8.2 8.2 0 1 0 2.4-5.8" />
      <path d="M3.8 4.6v4.6h4.6" />
      <path d="M12 7.6V12l3 1.8" />
    </>
  ),
  arrowUp: (
    <>
      <path d="M12 19V5" />
      <path d="M6 11l6-6 6 6" />
    </>
  ),
  arrowRight: (
    <>
      <path d="M5 12h14" />
      <path d="M13 6l6 6-6 6" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l8.5-8.5" />
      <path d="M16.5 6.5l2.5 2.5" />
      <path d="M14 9l2 2" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15" />
      <path d="M9.5 7V4.8h5V7" />
      <path d="M6.5 7l.9 12.2h9.2L17.5 7" />
      <path d="M10 11v5M14 11v5" />
    </>
  ),
  file: (
    <>
      <path d="M6.5 3.5h7l4 4v13h-11z" />
      <path d="M13.5 3.5v4h4" />
      <path d="M9.5 12.5h5M9.5 16h5" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="6.3" />
      <path d="M15.5 15.5l5 5" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5" />
      <circle cx="12" cy="8" r=".7" fill="currentColor" stroke="none" />
    </>
  ),
  upload: (
    <>
      <path d="M12 15V4" />
      <path d="M7 9l5-5 5 5" />
      <path d="M4.5 15.5v3.2a1.8 1.8 0 0 0 1.8 1.8h11.4a1.8 1.8 0 0 0 1.8-1.8v-3.2" />
    </>
  ),
  spinner: <path d="M20 12a8 8 0 1 1-2.4-5.7" />,
  dash: <path d="M6 12h12" />,
  terminal: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M7.5 9.5l3 2.5-3 2.5M12.5 15h4" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l7.5 3v5.6c0 4.4-3 7.7-7.5 9.4-4.5-1.7-7.5-5-7.5-9.4V6z" />
      <path d="M8.8 12.2l2.2 2.2 4.3-4.4" />
    </>
  ),
  package: (
    <>
      <path d="M4 8.2L12 4l8 4.2v7.6L12 20l-8-4.2z" />
      <path d="M4.2 8.3L12 12.4l7.8-4.1" />
      <path d="M12 12.4V20" />
    </>
  ),
  external: (
    <>
      <path d="M13 5h6v6" />
      <path d="M19 5l-8.5 8.5" />
      <path d="M9 6.5H5.8A1.8 1.8 0 0 0 4 8.3v9.9A1.8 1.8 0 0 0 5.8 20h9.9a1.8 1.8 0 0 0 1.8-1.8V15" />
    </>
  ),
};

function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }): ReactNode {
  return (
    <svg
      className={`icon${className ? ` ${className}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

function BrandMark(): ReactNode {
  return (
    <div className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 40 40" width="40" height="40" fill="none">
        <defs>
          <linearGradient id="bc-brand-gradient" x1="4" y1="2" x2="36" y2="38" gradientUnits="userSpaceOnUse">
            <stop stopColor="#0ea5a5" />
            <stop offset="1" stopColor="#2563eb" />
          </linearGradient>
        </defs>
        <rect width="40" height="40" rx="11" fill="url(#bc-brand-gradient)" />
        <path d="M10.5 15.2L20 10l9.5 5.2v9.6L20 30l-9.5-5.2z" stroke="#fff" strokeWidth="1.9" strokeLinejoin="round" />
        <path d="M10.8 15.4L20 20.3l9.2-4.9M20 20.3V29.6" stroke="#fff" strokeWidth="1.9" strokeLinejoin="round" opacity=".85" />
        <path d="M20 8.4v5.2M17.5 10.7L20 8.2l2.5 2.5" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

function Monogram({ app }: { app: Pick<UiLocalApp, 'id' | 'name'> }): ReactNode {
  const letters = app.name
    .replace(/[^A-Za-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  let hash = 0;
  for (const char of app.id + app.name) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return <span className={`monogram tone-${hash % 5}`}>{letters || 'AL'}</span>;
}

const STATE_LABEL: Record<AppEnvState, string> = {
  current: 'Current',
  update: 'Update available',
  'not-installed': 'Not installed',
  ahead: 'Environment is newer',
  unknown: 'Not synced',
};

function shortId(value: string | undefined): string {
  if (!value) {
    return '—';
  }
  return value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

function relativeTime(iso: string | undefined): string {
  if (!iso) {
    return 'Never';
  }
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) {
    return iso;
  }
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
  if (seconds < 10) {
    return 'just now';
  }
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  return `${Math.round(hours / 24)}d ago`;
}

function clockTime(iso: string | undefined): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
}

function formatLocalDateTime(iso: string | undefined, withSeconds = false): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) {
    return iso;
  }
  return date.toLocaleString([], {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' as const } : {}),
  });
}

const HISTORY_STATUS_LABEL: Record<DeploymentRunStatus, string> = {
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  scheduled: 'Scheduled',
};

function versionChangeLabel(change: VersionChangeRecord): string {
  if (change.kind === 'installed') {
    return change.toVersion ? `Installed v${change.toVersion}` : 'Installed';
  }
  if (change.kind === 'removed') {
    return change.fromVersion ? `Removed (was v${change.fromVersion})` : 'Removed';
  }
  if (change.fromVersion && change.toVersion) {
    return `v${change.fromVersion} → v${change.toVersion}`;
  }
  return change.toVersion ? `Updated to v${change.toVersion}` : 'Updated';
}

function statusIcon(state: AppEnvState, hasBlockers: boolean): IconName {
  if (hasBlockers) {
    return 'lock';
  }
  switch (state) {
    case 'current':
      return 'check';
    case 'update':
      return 'arrowUp';
    case 'not-installed':
      return 'upload';
    case 'ahead':
      return 'warning';
    default:
      return 'dash';
  }
}

function dependencyText(app: UiLocalApp, localIds: Set<string>): string {
  const total = app.dependencies.length;
  if (total === 0) {
    return 'No dependencies';
  }
  const local = app.dependencies.filter((dependency) => localIds.has(dependency.id.toLowerCase())).length;
  const external = total - local;
  const parts: string[] = [];
  if (local > 0) {
    parts.push(`${local} local`);
  }
  if (external > 0) {
    parts.push(`${external} external`);
  }
  return `${parts.join(' · ')} dependenc${total === 1 ? 'y' : 'ies'}`;
}

function installedTypeLabel(app: InstalledApp): { label: string; className: string } {
  const type = (app.appType ?? '').toLowerCase();
  if (type === 'tenant' || type === 'pte') {
    return { label: 'PTE', className: 'type-pte' };
  }
  if (type === 'global') {
    return { label: 'Global', className: 'type-global' };
  }
  if (type === 'dev') {
    return { label: 'DEV', className: 'type-dev' };
  }
  return { label: app.appType ?? 'App', className: 'type-other' };
}

const STEP_LABEL: Record<DeploymentStepStatus, string> = {
  pending: 'Queued',
  packaging: 'Packaging',
  packaged: 'Packaged',
  uploading: 'Uploading',
  waiting: 'Installing',
  succeeded: 'Installed',
  failed: 'Failed',
  skipped: 'Skipped',
  scheduled: 'Scheduled',
  blocked: 'Waiting',
};

function stepIcon(status: DeploymentStepStatus): IconName {
  switch (status) {
    case 'packaging':
    case 'uploading':
    case 'waiting':
      return 'spinner';
    case 'packaged':
      return 'package';
    case 'succeeded':
      return 'check';
    case 'failed':
      return 'close';
    case 'skipped':
      return 'dash';
    case 'scheduled':
      return 'clock';
    case 'blocked':
      return 'lock';
    default:
      return 'clock';
  }
}

function Toggle({
  checked,
  label,
  description,
  onChange,
  disabled,
}: {
  checked: boolean;
  label: string;
  description: string;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}): ReactNode {
  return (
    <div className="toggle-row">
      <div className="toggle-copy">
        <div className="toggle-label">{label}</div>
        <div className="toggle-description">{description}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        className={`switch${checked ? ' is-on' : ''}`}
        onClick={() => onChange(!checked)}
        disabled={disabled}
      >
        <span className="switch-thumb" />
      </button>
    </div>
  );
}

function DeploymentPanel({
  snapshot,
  logsOpen,
  onToggleLogs,
  post,
}: {
  snapshot: DeploymentSnapshot;
  logsOpen: boolean;
  onToggleLogs: (open: boolean) => void;
  post: (message: WebviewToHostMessage) => void;
}): ReactNode {
  const title =
    snapshot.status === 'running'
      ? `Deploying to ${snapshot.envLabel}`
      : snapshot.status === 'succeeded'
        ? `Deployed to ${snapshot.envLabel}`
        : snapshot.status === 'scheduled'
          ? `Scheduled in ${snapshot.envLabel}`
          : 'Deployment failed';
  const finished = snapshot.steps.filter((step) => step.status === 'succeeded').length;
  const total = snapshot.steps.length;
  const headerIcon: IconName =
    snapshot.status === 'running'
      ? 'spinner'
      : snapshot.status === 'succeeded'
        ? 'check'
        : snapshot.status === 'scheduled'
          ? 'clock'
          : 'close';

  return (
    <section id="deployment-panel" className={`card deploy-panel deploy-${snapshot.status}`} aria-live="polite">
      <div className="deploy-head">
        <div className={`deploy-status-icon deploy-icon-${snapshot.status}`}>
          <Icon name={headerIcon} size={20} className={snapshot.status === 'running' ? 'spin' : undefined} />
        </div>
        <div className="deploy-heading">
          <div className="eyebrow">Deployment run</div>
          <h2>{title}</h2>
          <p>
            <span className="mono">{snapshot.envName}</span>
            {' · '}Started {clockTime(snapshot.startedAt)}
            {snapshot.finishedAt ? ` · Finished ${clockTime(snapshot.finishedAt)}` : ''}
            {total > 0 ? ` · ${finished}/${total} installed` : ''}
          </p>
        </div>
        <div className="deploy-head-actions">
          <button type="button" className="btn btn-ghost btn-small" onClick={() => post({ type: 'showLog' })}>
            <Icon name="terminal" size={14} /> Output log
          </button>
        </div>
      </div>

      {snapshot.status === 'running' && (
        <div className="deploy-progress" aria-hidden="true">
          <span />
        </div>
      )}

      {snapshot.error && (
        <div className="callout callout-error deploy-error" role="alert">
          <Icon name="warning" size={16} />
          <div>{snapshot.error}</div>
        </div>
      )}

      {snapshot.steps.length > 0 && (
        <ol className="deploy-steps">
          {snapshot.steps.map((step) => (
            <li key={`${step.appId}-${step.order}`} className={`deploy-step step-${step.status}`}>
              <span className={`step-marker marker-${step.status}`}>
                <Icon name={stepIcon(step.status)} size={15} className={['packaging', 'uploading', 'waiting'].includes(step.status) ? 'spin' : undefined} />
              </span>
              <div className="step-body">
                <div className="step-title-row">
                  <span className="step-order">{step.order}</span>
                  <span className="step-name">{step.name}</span>
                  <span className="version-chip">v{step.version}</span>
                  <span className={`role-badge role-${step.role}`}>{step.role === 'dependency' ? 'Dependency' : 'Selected'}</span>
                  <span className={`step-status step-status-${step.status}`}>{STEP_LABEL[step.status]}</span>
                </div>
                {step.message && <div className="step-message">{step.message}</div>}
                {step.operationId && (
                  <div className="step-meta">
                    Operation <span className="mono" title={step.operationId}>{step.operationId}</span>
                  </div>
                )}
                {step.cleanup && (
                  <div className={`step-cleanup cleanup-${step.cleanup.status}`}>
                    {step.cleanup.unpublishedVersions.length > 0 && (
                      <span>
                        <Icon name="trash" size={12} /> Unpublished old: {step.cleanup.unpublishedVersions.join(', ')}
                      </span>
                    )}
                    {step.cleanup.warnings.length > 0 && (
                      <span className="cleanup-warning">
                        <Icon name="warning" size={12} /> {step.cleanup.warnings[0]}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}

      {snapshot.status === 'running' && total > 1 && (
        <p className="deploy-note">
          Extensions install one at a time. BC Deploy waits for each install operation to succeed before it uploads the next
          extension.
        </p>
      )}

      {snapshot.logs.length > 0 && (
        <details
          className="deploy-logs"
          open={logsOpen}
          onToggle={(event) => onToggleLogs((event.currentTarget as HTMLDetailsElement).open)}
        >
          <summary>
            <Icon name="terminal" size={14} /> Run log <span className="count-pill">{snapshot.logs.length}</span>
          </summary>
          <pre>{snapshot.logs.slice(-250).join('\n')}</pre>
        </details>
      )}
    </section>
  );
}

function Onboarding({ post, hasWorkspace }: { post: (message: WebviewToHostMessage) => void; hasWorkspace: boolean }): ReactNode {
  return (
    <section className="card onboarding">
      <div className="onboarding-art" aria-hidden="true">
        <div className="onboarding-ring ring-one" />
        <div className="onboarding-ring ring-two" />
        <div className="onboarding-icon">
          <Icon name="package" size={30} />
        </div>
      </div>
      <div className="onboarding-copy">
        <div className="eyebrow">Getting started</div>
        <h2>{hasWorkspace ? 'Connect your Business Central environments' : 'Open your AL workspace'}</h2>
        <p>
          {hasWorkspace
            ? 'BC Deploy reads environments from .vscode/launch.json. Add one profile per environment. Each profile can use its own client ID and client secret.'
            : 'Open a folder that contains your AL project (app.json) and .vscode/launch.json. Then open the Deployment Center again.'}
        </p>
        <ol className="onboarding-steps">
          <li>
            <span>1</span> Register a Microsoft Entra app with <code>AdminCenter.ReadWrite.All</code> and authorize it in the Business Central admin center.
          </li>
          <li>
            <span>2</span> Add environments to <code>.vscode/launch.json</code> or run <strong>Set Up Workspace</strong> to create a sample.
          </li>
          <li>
            <span>3</span> Store each client secret in <code>.env.bcdeploy</code>. The file is added to <code>.gitignore</code>.
          </li>
          <li>
            <span>4</span> Sync the environment, check the dependency order, and deploy.
          </li>
        </ol>
        {hasWorkspace && (
          <div className="onboarding-actions">
            <button type="button" className="btn btn-primary" onClick={() => post({ type: 'scaffold' })}>
              <Icon name="file" size={15} /> Set up workspace
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => post({ type: 'setSecret' })}>
              <Icon name="key" size={15} /> Set a client secret
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function ScheduledInstallsPanel({
  env,
  state,
  busyKeys,
  post,
}: {
  env: UiEnvironment;
  state: DashboardState;
  busyKeys: string[];
  post: (message: WebviewToHostMessage) => void;
}): ReactNode {
  const operations = env.scheduledOperations;
  const loaded = Boolean(env.scheduledLoadedAt);
  const refreshDisabled = !env.credentialsReady || env.scheduledLoading || env.syncing;
  const blockedExtensions = new Set(
    operations.flatMap((operation) => operation.blockedDependents.map((dependent) => dependent.appId.toLowerCase())),
  );

  return (
    <div className="card scheduled-card" id="panel-scheduled" role="tabpanel" aria-labelledby="tab-scheduled">
      <div className="panel-heading scheduled-heading">
        <div>
          <h3>Scheduled installs in {env.profileName}</h3>
          <span className="panel-heading-meta">
            {env.scheduledLoading
              ? 'Refreshing scheduled operations…'
              : loaded
                ? `${operations.length} pending operation${operations.length === 1 ? '' : 's'}${
                    blockedExtensions.size > 0
                      ? ` · ${blockedExtensions.size} blocked extension${blockedExtensions.size === 1 ? '' : 's'}`
                      : ''
                  } · Refreshed ${relativeTime(env.scheduledLoadedAt)}`
                : 'Pending PTE install and update operations from the Admin Center API.'}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-small"
          onClick={() => post({ type: 'refreshScheduled', envId: env.id })}
          disabled={refreshDisabled}
          title={
            !env.credentialsReady
              ? 'Set the environment credentials first.'
              : 'Reload pending scheduled installs from the Admin Center API'
          }
        >
          <Icon name="refresh" size={14} className={env.scheduledLoading ? 'spin' : undefined} />
          {env.scheduledLoading ? 'Refreshing…' : 'Refresh scheduled'}
        </button>
      </div>

      {(loaded || env.updateInfo || env.updateInfoError) && (
        <div className="scheduled-context" role="note">
          {env.updateInfo?.window ? (
            <span className="schedule-context-item">
              <Icon name="clock" size={13} /> Update window: <strong>{env.updateInfo.window.label}</strong>
              {env.updateInfo.window.timeZoneId && (
                <span
                  className="schedule-context-note"
                  title={`Daily update window ${
                    env.updateInfo.window.preferredStartTime && env.updateInfo.window.preferredEndTime
                      ? `${env.updateInfo.window.preferredStartTime}–${env.updateInfo.window.preferredEndTime} `
                      : ''
                  }${env.updateInfo.window.timeZoneId}`}
                >
                  {' '}
                  {env.updateInfo.window.preferredStartTime && env.updateInfo.window.preferredEndTime
                    ? `(${env.updateInfo.window.preferredStartTime}–${env.updateInfo.window.preferredEndTime} ${env.updateInfo.window.timeZoneId})`
                    : `(${env.updateInfo.window.timeZoneId})`}
                </span>
              )}
            </span>
          ) : (
            <span className="schedule-context-item">
              <Icon name="clock" size={13} /> Update window:{' '}
              <strong>{env.updateInfoError ? 'timing unavailable' : 'not set for this environment'}</strong>
            </span>
          )}
          {env.updateInfo?.nextUpdate && (
            <span className="schedule-context-item">
              Next environment update:{' '}
              <strong>
                {env.updateInfo.nextUpdate.label}
                {env.updateInfo.nextUpdate.targetVersion
                  ? ` (release ${env.updateInfo.nextUpdate.targetVersion})`
                  : ''}
              </strong>
            </span>
          )}
          {env.updateInfoError && (
            <span className="schedule-context-error" title={env.updateInfoError}>
              {env.updateInfoError}
            </span>
          )}
        </div>
      )}

      {env.scheduledError && (
        <div className="callout callout-warning scheduled-callout" role="status">
          <Icon name="warning" size={16} />
          <div>
            <strong>Scheduled installs could not be loaded.</strong> {env.scheduledError}
            {env.credentialsReady && (
              <button
                type="button"
                className="inline-action"
                onClick={() => post({ type: 'refreshScheduled', envId: env.id })}
                disabled={refreshDisabled}
              >
                Try again
              </button>
            )}
          </div>
        </div>
      )}

      {!env.credentialsReady ? (
        <div className="empty-inline">
          <Icon name="key" size={20} />
          <div>
            <strong>Credentials are incomplete</strong>
            <span>Set the environment credentials and sync to list scheduled installs.</span>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              onClick={() => post({ type: 'setSecret', envId: env.id })}
            >
              <Icon name="key" size={14} /> Set client secret
            </button>
          </div>
        </div>
      ) : !loaded ? (
        env.scheduledLoading ? (
          <div className="empty-inline">
            <Icon name="spinner" size={20} className="spin" />
            <div>
              <strong>Loading scheduled installs…</strong>
              <span>Reading pending PTE operations from the Admin Center API.</span>
            </div>
          </div>
        ) : env.scheduledError ? null : (
          <div className="empty-inline">
            <Icon name="clock" size={20} />
            <div>
              <strong>No scheduled install snapshot yet</strong>
              <span>Sync this environment to list pending scheduled installs and the extensions that wait for them.</span>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => post({ type: 'syncEnv', envId: env.id })}
                disabled={env.syncing}
              >
                <Icon name="refresh" size={14} className={env.syncing ? 'spin' : undefined} /> Sync environment
              </button>
            </div>
          </div>
        )
      ) : operations.length === 0 ? (
        <div className="empty-inline">
          <Icon name="check" size={20} />
          <div>
            <strong>No scheduled installs are pending in {env.profileName}</strong>
            <span>
              Deploying with the Next update window, Next minor update, or Next major update schedule creates a pending
              operation here. You can cancel it before the install runs.
            </span>
          </div>
        </div>
      ) : (
        <ul className="scheduled-list">
          {operations.map((operation) => {
            const busyKey = `${env.id}::${operation.key}`;
            const cancelling = busyKeys.includes(busyKey);
            const directCount = operation.blockedDependents.filter((dependent) => dependent.depth === 1).length;
            const cancelDisabledReason = !state.trusted
              ? 'Trust this workspace to cancel scheduled installs.'
              : !operation.canCancel
                ? operation.cancelReason
                : state.isDeploying
                  ? 'Wait for the current deployment to finish.'
                  : undefined;
            return (
              <li key={operation.key} className={`scheduled-item${cancelling ? ' is-busy' : ''}`}>
                <div className="scheduled-row">
                  <div className="scheduled-ident">
                    <Monogram app={{ id: operation.appId || operation.appName, name: operation.appName }} />
                    <div className="scheduled-info">
                      <div className="scheduled-name-row">
                        <span className="scheduled-name">{operation.appName}</span>
                        <span className="version-chip">
                          {operation.targetVersion ? `v${operation.targetVersion}` : 'version unknown'}
                        </span>
                        <span className={`schedule-badge${operation.canCancel ? '' : ' is-locked'}`}>
                          <Icon name="clock" size={12} /> {operation.scheduleLabel}
                        </span>
                        {operation.scheduleDetail && (
                          <span className="schedule-when" title={`Runs in ${operation.scheduleDetail}`}>
                            <Icon name="clock" size={11} /> {operation.scheduleDetail}
                          </span>
                        )}
                        {operation.localAppId && <span className="local-match">Workspace app</span>}
                        {operation.status && operation.status !== 'scheduled' && (
                          <span className="state-badge is-busy">{operation.status}</span>
                        )}
                      </div>
                      <div className="scheduled-meta">
                        {operation.publisher && <span>{operation.publisher}</span>}
                        {operation.appId && (
                          <span className="mono" title={operation.appId}>
                            {shortId(operation.appId)}
                          </span>
                        )}
                        {operation.targetRelease && <span>Platform release {operation.targetRelease}</span>}
                        {operation.createdOn && (
                          <span title={operation.createdOn}>Scheduled {relativeTime(operation.createdOn)}</span>
                        )}
                        {operation.createdBy && <span title={operation.createdBy}>by {shortId(operation.createdBy)}</span>}
                        {operation.id && (
                          <span>
                            Operation{' '}
                            <span className="mono" title={operation.id}>
                              {shortId(operation.id)}
                            </span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="scheduled-actions">
                    <button
                      type="button"
                      className="btn btn-danger-quiet btn-small"
                      onClick={() => post({ type: 'cancelScheduled', envId: env.id, key: operation.key })}
                      disabled={Boolean(cancelDisabledReason) || cancelling}
                      title={
                        cancelDisabledReason ??
                        `Cancel the scheduled install of ${operation.appName}${operation.targetVersion ? ` ${operation.targetVersion}` : ''}`
                      }
                    >
                      <Icon
                        name={cancelling ? 'spinner' : 'close'}
                        size={14}
                        className={cancelling ? 'spin' : undefined}
                      />
                      {cancelling ? 'Cancelling…' : 'Cancel scheduled install'}
                    </button>
                    {!operation.canCancel && operation.cancelReason && (
                      <span className="scheduled-cancel-note">{operation.cancelReason}</span>
                    )}
                  </div>
                </div>

                {operation.blockedDependents.length > 0 ? (
                  <div className="scheduled-dependents">
                    <div className="scheduled-dependents-head">
                      <Icon name="lock" size={13} /> Blocked dependent extensions{' '}
                      <span className="count-pill">{operation.blockedDependents.length}</span>
                      <span className="scheduled-dependents-sub">
                        {directCount === operation.blockedDependents.length
                          ? 'Direct workspace dependents'
                          : directCount === 0
                            ? 'Indirect workspace dependents'
                            : `${directCount} direct · ${operation.blockedDependents.length - directCount} indirect`}
                      </span>
                    </div>
                    <div className="dependent-chips">
                      {operation.blockedDependents.map((dependent) => (
                        <span
                          key={dependent.appId}
                          className={`dependent-chip${dependent.depth > 1 ? ' is-indirect' : ''}`}
                          title={
                            dependent.depth > 1
                              ? `Indirect dependent through ${dependent.via ?? 'another workspace extension'}`
                              : `Directly depends on ${operation.appName}${dependent.requiredVersion ? ` ${dependent.requiredVersion}` : ''}`
                          }
                        >
                          <span className="dependent-name">{dependent.name}</span>
                          <span className="version-chip">v{dependent.version}</span>
                          <span className="dependent-kind">
                            {dependent.depth === 1
                              ? dependent.requiredVersion
                                ? `needs ≥ v${dependent.requiredVersion}`
                                : 'direct dependent'
                              : `via ${dependent.via ?? 'workspace app'}`}
                          </span>
                        </span>
                      ))}
                    </div>
                    <p className="scheduled-continue">
                      <Icon name="clock" size={13} />
                      <span>
                        These extensions can continue <strong>{operation.continueLabel}</strong>.
                        {operation.canCancel
                          ? ' Cancel the scheduled install if these extensions must deploy before then.'
                          : ''}
                      </span>
                    </p>
                  </div>
                ) : (
                  <p className="scheduled-continue scheduled-continue-none">
                    <Icon name="check" size={13} />
                    <span>No workspace extension depends on this app. Nothing is blocked by this scheduled install.</span>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function HistoryPanel({
  env,
  history,
  post,
}: {
  env: UiEnvironment;
  history: UiHistory;
  post: (message: WebviewToHostMessage) => void;
}): ReactNode {
  const runs = history.runs.filter((run) => run.envId === env.id);
  const changes = history.versionChanges.filter((change) => change.envId === env.id);
  const empty = runs.length === 0 && changes.length === 0;

  return (
    <div className="card history-card" id="panel-history" role="tabpanel" aria-labelledby="tab-history">
      <div className="panel-heading history-heading">
        <div>
          <h3>Deployment history in {env.profileName}</h3>
          <span className="panel-heading-meta">
            {runs.length} run{runs.length === 1 ? '' : 's'} · {changes.length} version change{changes.length === 1 ? '' : 's'} ·{' '}
            {history.persistent
              ? 'Saved in VS Code workspace storage'
              : 'Not saved: VS Code workspace storage is not available'}
          </span>
        </div>
        <div className="history-actions">
          <button
            type="button"
            className="btn btn-secondary btn-small"
            onClick={() => post({ type: 'exportHistory', envId: env.id, format: 'json' })}
            title="Save deployment runs with step timings and version changes for this environment as JSON"
          >
            <Icon name="file" size={14} /> Export JSON
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-small"
            onClick={() => post({ type: 'exportHistory', envId: env.id, format: 'csv' })}
            title="Save installed-version changes for this environment as CSV"
          >
            <Icon name="file" size={14} /> Export CSV
          </button>
          <button
            type="button"
            className="btn btn-danger-quiet btn-small"
            onClick={() => post({ type: 'clearHistory', envId: env.id })}
            disabled={empty}
            title={empty ? 'No saved history for this environment.' : `Clear saved history for ${env.profileName}`}
          >
            <Icon name="trash" size={14} /> Clear history
          </button>
        </div>
      </div>

      {history.storageError && (
        <div className="callout callout-warning history-callout" role="status">
          <Icon name="warning" size={16} />
          <div>
            <strong>History could not be saved.</strong> {history.storageError}
          </div>
        </div>
      )}

      <div className="history-note">
        <Icon name="info" size={14} />
        <span>
          BC Deploy keeps the last 50 runs and 500 version changes for this workspace. It records a version change after
          a deployment and when a sync finds a different installed version. Export JSON for full runs; export CSV for
          change records.
        </span>
      </div>

      <section className="history-section" aria-labelledby="history-changes-heading">
        <div className="history-section-head">
          <h4 id="history-changes-heading">Installed version changes</h4>
          <span className="count-pill">{changes.length}</span>
        </div>
        {changes.length === 0 ? (
          <div className="empty-inline">
            <Icon name="arrowUp" size={20} />
            <div>
              <strong>No version changes recorded yet</strong>
              <span>
                A deployment that installs a version, or a sync that finds a changed installed version, adds an entry here.
              </span>
            </div>
          </div>
        ) : (
          <ul className="history-change-list">
            {changes.map((change) => (
              <li key={change.id} className={`history-change change-${change.kind}`}>
                <span className={`history-change-icon change-icon-${change.kind}`}>
                  <Icon
                    name={change.kind === 'installed' ? 'upload' : change.kind === 'removed' ? 'trash' : 'arrowUp'}
                    size={14}
                  />
                </span>
                <div className="history-change-body">
                  <div className="history-change-top">
                    <span className="history-change-name">{change.name}</span>
                    <span className={`version-change change-text-${change.kind}`}>{versionChangeLabel(change)}</span>
                  </div>
                  <div className="history-change-meta">
                    {change.publisher && <span>{change.publisher}</span>}
                    <span className="mono" title={change.appId}>
                      {shortId(change.appId)}
                    </span>
                    <span className="history-source">{change.source === 'deployment' ? 'Deployment' : 'Sync'}</span>
                    {change.runId && (
                      <span title={`Run ${change.runId}`}>
                        Run <span className="mono">{shortId(change.runId)}</span>
                      </span>
                    )}
                    <span title={change.at}>
                      {formatLocalDateTime(change.at)} · {relativeTime(change.at)}
                    </span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="history-section" aria-labelledby="history-runs-heading">
        <div className="history-section-head">
          <h4 id="history-runs-heading">Deployment runs</h4>
          <span className="count-pill">{runs.length}</span>
        </div>
        {runs.length === 0 ? (
          <div className="empty-inline">
            <Icon name="history" size={20} />
            <div>
              <strong>No deployments recorded yet</strong>
              <span>
                Runs to {env.profileName} appear here with step timings, operation IDs, errors, and cleanup results.
              </span>
            </div>
          </div>
        ) : (
          <ul className="history-run-list">
            {runs.map((run) => {
              const duration = formatDuration(run.startedAt, run.finishedAt);
              const iconName: IconName =
                run.status === 'succeeded'
                  ? 'check'
                  : run.status === 'failed'
                    ? 'close'
                    : run.status === 'scheduled'
                      ? 'clock'
                      : 'spinner';
              const title =
                run.status === 'succeeded'
                  ? `Deployed to ${run.envLabel}`
                  : run.status === 'scheduled'
                    ? `Scheduled in ${run.envLabel}`
                    : run.status === 'failed'
                      ? 'Deployment failed'
                      : `Deploying to ${run.envLabel}`;
              return (
                <li key={run.runId}>
                  <details className={`history-run run-${run.status}`}>
                    <summary>
                      <span className={`history-run-icon run-icon-${run.status}`}>
                        <Icon name={iconName} size={15} />
                      </span>
                      <span className="history-run-summary">
                        <span className="history-run-title-row">
                          <span className="history-run-title">{title}</span>
                          <span className={`history-run-status status-${run.status}`}>
                            {HISTORY_STATUS_LABEL[run.status]}
                          </span>
                        </span>
                        <span className="history-run-meta">
                          <span title={run.startedAt}>{formatLocalDateTime(run.startedAt, true)}</span>
                          <span>{relativeTime(run.startedAt)}</span>
                          {duration && <span>Duration {duration}</span>}
                          {run.steps.length > 0 && (
                            <span>
                              {run.steps.length} step{run.steps.length === 1 ? '' : 's'} · {run.installedCount} installed
                              {run.skippedCount > 0 ? ` · ${run.skippedCount} skipped` : ''}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="history-run-chevron" aria-hidden="true">
                        <Icon name="arrowRight" size={14} />
                      </span>
                    </summary>
                    <div className="history-run-body">
                      <div className="history-run-options">
                        {run.schedule && (
                          <span>
                            Schedule: <strong>{run.schedule}</strong>
                          </span>
                        )}
                        {run.syncMode && (
                          <span>
                            Sync mode: <strong>{run.syncMode}</strong>
                          </span>
                        )}
                        <span title={run.runId}>
                          Run <span className="mono">{shortId(run.runId)}</span>
                        </span>
                      </div>
                      {run.error && (
                        <div className="callout callout-error deploy-error history-run-error" role="alert">
                          <Icon name="warning" size={16} />
                          <div>{run.error}</div>
                        </div>
                      )}
                      {run.steps.length > 0 && (
                        <ol className="deploy-steps history-steps">
                          {run.steps.map((step) => {
                            const stepDuration = formatDuration(step.startedAt, step.finishedAt);
                            return (
                              <li key={`${step.appId}-${step.order}`} className={`deploy-step step-${step.status}`}>
                                <span className={`step-marker marker-${step.status}`}>
                                  <Icon name={stepIcon(step.status)} size={15} />
                                </span>
                                <div className="step-body">
                                  <div className="step-title-row">
                                    <span className="step-order">{step.order}</span>
                                    <span className="step-name">{step.name}</span>
                                    <span className="version-chip">v{step.version}</span>
                                    <span className={`role-badge role-${step.role}`}>
                                      {step.role === 'dependency' ? 'Dependency' : 'Selected'}
                                    </span>
                                    <span className={`step-status step-status-${step.status}`}>
                                      {STEP_LABEL[step.status]}
                                    </span>
                                  </div>
                                  {step.message && <div className="step-message">{step.message}</div>}
                                  {(step.installedVersion || stepDuration || step.operationId) && (
                                    <div className="step-meta history-step-meta">
                                      {step.installedVersion && (
                                        <span>
                                          {step.previousVersion && step.previousVersion !== step.installedVersion
                                            ? `v${step.previousVersion} → v${step.installedVersion}`
                                            : `Installed v${step.installedVersion}`}
                                        </span>
                                      )}
                                      {stepDuration && (
                                        <span title={`${step.startedAt ?? ''} – ${step.finishedAt ?? ''}`}>
                                          Duration {stepDuration}
                                        </span>
                                      )}
                                      {step.operationId && (
                                        <span>
                                          Operation{' '}
                                          <span className="mono" title={step.operationId}>
                                            {step.operationId}
                                          </span>
                                        </span>
                                      )}
                                    </div>
                                  )}
                                  {step.cleanup && (
                                    <div className={`step-cleanup cleanup-${step.cleanup.status}`}>
                                      {step.cleanup.unpublishedVersions.length > 0 && (
                                        <span>
                                          <Icon name="trash" size={12} /> Unpublished old:{' '}
                                          {step.cleanup.unpublishedVersions.join(', ')}
                                        </span>
                                      )}
                                      {step.cleanup.warnings.length > 0 && (
                                        <span className="cleanup-warning">
                                          <Icon name="warning" size={12} /> {step.cleanup.warnings[0]}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ol>
                      )}
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

export function App({ state, mode, post }: AppProps): ReactNode {
  const [selectedEnvId, setSelectedEnvId] = useState('');
  const [selectedAppId, setSelectedAppId] = useState('');
  const [detailTab, setDetailTab] = useState<'workspace' | 'installed' | 'scheduled' | 'history'>('workspace');
  const [installedSearch, setInstalledSearch] = useState('');
  const [logsOpen, setLogsOpen] = useState(false);
  const detailRef = useRef<HTMLElement | null>(null);
  const lastRunId = useRef<string | undefined>(undefined);

  const envs = state?.envs ?? [];
  const apps = state?.apps ?? [];

  useEffect(() => {
    if (!state) {
      return;
    }
    if (!state.envs.some((env) => env.id === selectedEnvId)) {
      setSelectedEnvId(state.envs[0]?.id ?? '');
    }
    if (!state.apps.some((app) => app.id === selectedAppId)) {
      setSelectedAppId(state.apps[0]?.id ?? '');
    }
  }, [state, selectedEnvId, selectedAppId]);

  const runId = state?.deployment?.runId;
  const runStatus = state?.deployment?.status;
  useEffect(() => {
    if (!runId || !runStatus) {
      return;
    }
    if (runStatus === 'running' && lastRunId.current !== runId) {
      lastRunId.current = runId;
      setLogsOpen(true);
      const timer = window.setTimeout(() => {
        document.getElementById('deployment-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 80);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [runId, runStatus]);

  const selectedEnv = envs.find((env) => env.id === selectedEnvId) ?? envs[0];
  const selectedApp = apps.find((app) => app.id === selectedAppId) ?? apps[0];
  const selectedView = selectedEnv && selectedApp ? state?.appViews[selectedEnv.id]?.[selectedApp.id] : undefined;

  const scheduledBlocker =
    selectedApp && state?.settings.includeLocalDependencies
      ? selectedEnv?.scheduledOperations.find((operation) =>
          operation.blockedDependents.some(
            (dependent) => dependent.appId.toLowerCase() === selectedApp.id.toLowerCase(),
          ),
        )
      : undefined;

  const localIds = useMemo(() => new Set(apps.map((app) => app.id.toLowerCase())), [apps]);

  const stats = useMemo(() => {
    if (!state) {
      return { synced: 0, installed: 0, blockedCells: 0, readyCells: 0, missingCredentials: 0 };
    }
    let blockedCells = 0;
    let readyCells = 0;
    for (const env of state.envs) {
      for (const app of state.apps) {
        const view = state.appViews[env.id]?.[app.id];
        if (!view) {
          continue;
        }
        if (view.blockers.length > 0) {
          blockedCells += 1;
        }
        if (view.deployable && !view.skippedByDefault && (view.state === 'update' || view.state === 'not-installed')) {
          readyCells += 1;
        }
      }
    }
    const syncedEnvs = state.envs.filter((env) => env.synced);
    return {
      synced: syncedEnvs.length,
      installed: syncedEnvs.reduce((sum, env) => sum + env.installedApps.length, 0),
      blockedCells,
      readyCells,
      missingCredentials: state.envs.filter((env) => !env.credentialsReady).length,
    };
  }, [state]);

  if (!state) {
    return (
      <div className="bc-app">
        <div className="loading-shell" role="status" aria-live="polite">
          <div className="loading-mark">
            <BrandMark />
          </div>
          <div className="loading-title">Loading Deployment Center…</div>
          <div className="loading-sub">Reading AL projects and launch configurations.</div>
          <div className="skeleton-lines" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </div>
      </div>
    );
  }

  const hasWorkspace = state.workspaceName !== 'No workspace';
  const syncedEnvCount = state.envs.filter((env) => env.synced).length;

  const selectCell = (envId: string, appId: string): void => {
    setSelectedEnvId(envId);
    setSelectedAppId(appId);
    setDetailTab('workspace');
    window.setTimeout(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  const updateSetting = (key: UiSettingKey, value: boolean | string): void => {
    post({ type: 'updateSetting', key, value });
  };

  const deployDisabledReason = (() => {
    if (!selectedEnv || !selectedApp) {
      return 'Select an extension.';
    }
    if (state.isDeploying) {
      return 'A deployment is already running.';
    }
    if (!state.trusted) {
      return 'Trust this workspace to deploy.';
    }
    if (!selectedEnv.credentialsReady) {
      return 'Environment credentials are missing.';
    }
    if (selectedView?.blockers.length) {
      return selectedView.blockers[0];
    }
    if (scheduledBlocker && !selectedView?.skippedByDefault) {
      return `Waiting for ${scheduledBlocker.appName} to finish its scheduled install. This extension can continue ${scheduledBlocker.continueLabel}.`;
    }
    if (selectedView?.skippedByDefault) {
      return `Version ${selectedApp.version} is already installed. Bump the version or turn off "Check versions".`;
    }
    return undefined;
  })();

  const selectedEnvViews = selectedEnv ? state.appViews[selectedEnv.id] ?? {} : {};
  const filteredInstalled = selectedEnv
    ? selectedEnv.installedApps.filter((app) => {
        const query = installedSearch.trim().toLowerCase();
        if (!query) {
          return true;
        }
        return [app.name, app.publisher, app.version, app.appType ?? '', app.state ?? ''].some((value) =>
          value.toLowerCase().includes(query),
        );
      })
    : [];

  return (
    <div className={`bc-app mode-${mode}`}>
      <header className="topbar">
        <div className="brand-block">
          <BrandMark />
          <div className="brand-copy">
            <div className="brand-row">
              <h1>BC Deploy</h1>
              <span className="brand-tag">Deployment center</span>
            </div>
            <p className="brand-sub">
              <span>{state.workspaceName}</span>
              <span className="dot-sep">·</span>
              <span>
                {envs.length} environment{envs.length === 1 ? '' : 's'}
              </span>
              <span className="dot-sep">·</span>
              <span>
                {apps.length} extension{apps.length === 1 ? '' : 's'}
              </span>
            </p>
          </div>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => post({ type: 'showLog' })}
            title="Show the BC Deploy output log"
          >
            <Icon name="terminal" size={15} />
            <span className="hide-narrow">Log</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => post({ type: 'refreshAll' })}
            disabled={state.busy.syncingAll}
          >
            <Icon name="refresh" size={15} className={state.busy.syncingAll ? 'spin' : undefined} />
            {state.busy.syncingAll ? 'Syncing…' : 'Sync all'}
          </button>
          {mode === 'view' && (
            <button type="button" className="btn btn-secondary" onClick={() => post({ type: 'openPanel' })}>
              <Icon name="external" size={15} />
              <span className="hide-narrow">Open in editor</span>
            </button>
          )}
        </div>
      </header>

      {!state.trusted && (
        <div className="callout callout-warning" role="status">
          <Icon name="shield" size={16} />
          <div>
            <strong>Restricted Mode.</strong> Trust this workspace to deploy, package, or change environment settings.
          </div>
        </div>
      )}

      {state.notice && (
        <div className={`notice notice-${state.notice.kind}`} role={state.notice.kind === 'error' ? 'alert' : 'status'}>
          <Icon name={state.notice.kind === 'info' ? 'info' : state.notice.kind === 'warning' ? 'warning' : 'close'} size={16} />
          <div className="notice-text">{state.notice.message}</div>
          {state.notice.kind !== 'info' && (
            <button type="button" className="notice-link" onClick={() => post({ type: 'showLog' })}>
              Show log
            </button>
          )}
          <button
            type="button"
            className="icon-btn notice-dismiss"
            aria-label="Dismiss message"
            onClick={() => post({ type: 'dismissNotice' })}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      {state.warnings.length > 0 && (
        <details className="warning-details">
          <summary>
            <Icon name="warning" size={15} /> {state.warnings.length} workspace note{state.warnings.length === 1 ? '' : 's'}
          </summary>
          <ul>
            {state.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </details>
      )}

      <section className="metrics" aria-label="Workspace overview">
        <div className="metric-card">
          <span className="metric-icon tone-blue">
            <Icon name="layers" size={18} />
          </span>
          <div>
            <div className="metric-label">Environments</div>
            <div className="metric-value">{envs.length}</div>
            <div className="metric-detail">
              {envs.length === 0
                ? 'None configured'
                : `${stats.synced} synced${stats.missingCredentials > 0 ? ` · ${stats.missingCredentials} ${stats.missingCredentials === 1 ? 'needs' : 'need'} credentials` : ''}`}
            </div>
          </div>
        </div>
        <div className="metric-card">
          <span className="metric-icon tone-purple">
            <Icon name="cube" size={18} />
          </span>
          <div>
            <div className="metric-label">Workspace extensions</div>
            <div className="metric-value">{apps.length}</div>
            <div className="metric-detail">{apps.length === 0 ? 'No app.json found yet' : 'Local AL projects with app.json'}</div>
          </div>
        </div>
        <div className="metric-card">
          <span className="metric-icon tone-teal">
            <Icon name="database" size={18} />
          </span>
          <div>
            <div className="metric-label">Installed apps</div>
            <div className="metric-value">{stats.synced > 0 ? stats.installed : '—'}</div>
            <div className="metric-detail">
              {stats.synced > 0
                ? `From ${stats.synced} synced environment${stats.synced === 1 ? '' : 's'}`
                : 'Sync an environment to load apps'}
            </div>
          </div>
        </div>
        <div className={`metric-card${stats.blockedCells > 0 ? ' metric-attention' : ''}`}>
          <span className={`metric-icon ${stats.blockedCells > 0 ? 'tone-amber' : 'tone-green'}`}>
            <Icon name={stats.blockedCells > 0 ? 'warning' : 'shield'} size={18} />
          </span>
          <div>
            <div className="metric-label">Needs attention</div>
            <div className="metric-value">{stats.blockedCells}</div>
            <div className="metric-detail">
              {stats.blockedCells > 0
                ? `${stats.readyCells} ready to deploy`
                : stats.readyCells > 0
                  ? `${stats.readyCells} ready to deploy`
                  : 'No blocked combinations'}
            </div>
          </div>
        </div>
      </section>

      {state.deployment && (
        <DeploymentPanel snapshot={state.deployment} logsOpen={logsOpen} onToggleLogs={setLogsOpen} post={post} />
      )}

      {envs.length === 0 && <Onboarding post={post} hasWorkspace={hasWorkspace} />}

      {envs.length > 0 && (
        <section className="section" aria-labelledby="environments-heading">
          <div className="section-head">
            <div>
              <div className="eyebrow">Targets</div>
              <h2 id="environments-heading">Environments</h2>
              <p>Each environment can use its own tenant, client ID, and client secret from launch.json and .env.bcdeploy.</p>
            </div>
            <div className="section-head-actions">
              <button type="button" className="btn btn-secondary btn-small" onClick={() => post({ type: 'setSecret' })}>
                <Icon name="key" size={14} /> Set client secret
              </button>
            </div>
          </div>

          <div className="env-grid">
            {envs.map((env) => {
              const views = state.appViews[env.id] ?? {};
              const currentCount = env.synced ? apps.filter((app) => views[app.id]?.state === 'current').length : undefined;
              const readyCount = env.synced
                ? apps.filter((app) => {
                    const view = views[app.id];
                    return view && view.deployable && !view.skippedByDefault && (view.state === 'update' || view.state === 'not-installed');
                  }).length
                : undefined;
              const blockedCount = env.synced ? apps.filter((app) => (views[app.id]?.blockers.length ?? 0) > 0).length : undefined;
              const kind = env.isProduction ? 'production' : (env.resolvedType ?? env.environmentType ?? '').toLowerCase() === 'sandbox' ? 'sandbox' : 'neutral';
              const typeLabel = env.resolvedType ?? env.environmentType ?? 'Business Central';
              const isActive = env.id === selectedEnv?.id;
              const isSyncing = env.syncing || state.busy.syncingEnvIds.includes(env.id);

              return (
                <article
                  key={env.id}
                  className={`env-card env-${kind}${isActive ? ' is-active' : ''}`}
                  aria-label={`${env.profileName} environment`}
                >
                  <div className="env-card-top">
                    <span className={`env-kind env-kind-${kind}`}>
                      <span className="kind-dot" />
                      {typeLabel}
                    </span>
                    <button
                      type="button"
                      className="icon-btn env-sync"
                      aria-label={`Sync ${env.profileName}`}
                      title={env.credentialsReady ? `Sync ${env.profileName}` : 'Set environment credentials first'}
                      disabled={!env.credentialsReady || isSyncing}
                      onClick={() => post({ type: 'syncEnv', envId: env.id })}
                    >
                      <Icon name="refresh" size={15} className={isSyncing ? 'spin' : undefined} />
                    </button>
                  </div>

                  <button
                    type="button"
                    className="env-select"
                    aria-pressed={isActive}
                    onClick={() => setSelectedEnvId(env.id)}
                  >
                    <span className="env-name">{env.profileName}</span>
                    <span className="env-sub">
                      <span className="mono">{env.environmentName}</span>
                      {env.bcVersion ? ` · BC ${env.bcVersion}` : ''}
                      {env.status ? ` · ${env.status}` : ''}
                    </span>
                  </button>

                  <div className="env-identity" title={`Tenant: ${env.tenantId ?? 'not set'} · Client ID: ${env.clientId ?? 'not set'}`}>
                    <span>
                      <span className="identity-label">Tenant</span> <span className="mono">{shortId(env.tenantId)}</span>
                    </span>
                    <span>
                      <span className="identity-label">Client</span> <span className="mono">{shortId(env.clientId)}</span>
                    </span>
                  </div>

                  <div className={`env-creds ${env.credentialsReady ? 'creds-ok' : 'creds-missing'}`}>
                    <Icon name={env.credentialsReady ? 'shield' : 'key'} size={14} />
                    {env.credentialsReady ? (
                      <span className="cred-text" title={env.secretSource}>
                        Credentials ready{env.secretSource ? ` · ${env.secretSource}` : ''}
                      </span>
                    ) : (
                      <>
                        <span className="cred-text">Credentials incomplete</span>
                        <button type="button" className="text-btn" onClick={() => post({ type: 'setSecret', envId: env.id })}>
                          Fix
                        </button>
                      </>
                    )}
                  </div>

                  {!env.credentialsReady && env.credentialIssues.length > 0 && (
                    <div className="env-message env-message-error">{env.credentialIssues[0]}</div>
                  )}
                  {env.credentialWarnings.length > 0 && (
                    <div className="env-message env-message-warning">
                      <Icon name="warning" size={13} /> {env.credentialWarnings[0]}
                    </div>
                  )}

                  <dl className="env-facts">
                    <div>
                      <dt>Installed</dt>
                      <dd>{env.synced ? env.installedApps.length : '—'}</dd>
                    </div>
                    <div>
                      <dt>Current</dt>
                      <dd>{currentCount !== undefined ? `${currentCount}/${apps.length}` : '—'}</dd>
                    </div>
                    <div>
                      <dt>Ready</dt>
                      <dd>{readyCount !== undefined ? readyCount : '—'}</dd>
                    </div>
                  </dl>

                  <div className="env-foot">
                    <span className="env-time" title={env.syncedAt}>
                      <Icon name="clock" size={13} />
                      {isSyncing ? 'Syncing…' : env.synced ? `Synced ${relativeTime(env.syncedAt)}` : 'Not synced yet'}
                    </span>
                    {env.scheduledLoadedAt && env.scheduledOperations.length > 0 && (
                      <span
                        className="env-scheduled-count"
                        title={`${env.scheduledOperations.length} scheduled install${env.scheduledOperations.length === 1 ? '' : 's'} pending`}
                      >
                        <Icon name="clock" size={12} /> {env.scheduledOperations.length} scheduled
                      </span>
                    )}
                    {blockedCount !== undefined && blockedCount > 0 && (
                      <span className="env-blocked-count">
                        <Icon name="lock" size={12} /> {blockedCount} blocked
                      </span>
                    )}
                  </div>

                  {env.syncError && (
                    <div className="env-message env-message-error" title={env.syncError}>
                      {env.syncError}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {envs.length > 0 && (
        <section className="section" aria-labelledby="matrix-heading">
          <div className="section-head">
            <div>
              <div className="eyebrow">At a glance</div>
              <h2 id="matrix-heading">Workspace extensions</h2>
              <p>Local app.json versions compared with every environment. Select a cell to inspect dependencies and deploy.</p>
            </div>
            <div className="legend" aria-label="Status legend">
              <span className="legend-item"><i className="legend-dot dot-current" /> Current</span>
              <span className="legend-item"><i className="legend-dot dot-update" /> Update</span>
              <span className="legend-item"><i className="legend-dot dot-missing" /> Not installed</span>
              <span className="legend-item"><i className="legend-dot dot-ahead" /> Env newer</span>
              <span className="legend-item"><i className="legend-dot dot-blocked" /> Blocked</span>
              <span className="legend-item"><i className="legend-dot dot-unknown" /> Not synced</span>
            </div>
          </div>

          {apps.length === 0 ? (
            <div className="card empty-card">
              <div className="empty-icon"><Icon name="cube" size={22} /></div>
              <div>
                <h3>No AL projects found</h3>
                <p>Open a workspace that contains one or more app.json files. Each AL project appears as a row in this overview.</p>
              </div>
            </div>
          ) : (
            <div className="card matrix-card">
              <div className="table-scroll">
                <table className="matrix-table">
                  <thead>
                    <tr>
                      <th scope="col" className="sticky-col">Extension</th>
                      {envs.map((env) => (
                        <th scope="col" key={env.id} className={env.id === selectedEnv?.id ? 'is-selected-col' : undefined}>
                          <span className="matrix-env-name">{env.profileName}</span>
                          <span className="matrix-env-sub">
                            <span className="mono">{env.environmentName}</span>
                            {env.isProduction && <span className="prod-tag">PROD</span>}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {apps.map((app) => (
                      <tr key={app.id} className={app.id === selectedApp?.id ? 'is-selected-row' : undefined}>
                        <th scope="row" className="app-cell sticky-col">
                          <button
                            type="button"
                            className="app-cell-button"
                            onClick={() => {
                              setSelectedAppId(app.id);
                              setDetailTab('workspace');
                            }}
                          >
                            <Monogram app={app} />
                            <span className="app-cell-copy">
                              <span className="app-cell-name">{app.name}</span>
                              <span className="app-cell-sub">v{app.version} · {app.publisher}</span>
                              <span className="app-cell-meta">{dependencyText(app, localIds)}</span>
                            </span>
                          </button>
                        </th>
                        {envs.map((env) => {
                          const view = state.appViews[env.id]?.[app.id];
                          const hasView = Boolean(view);
                          const viewState: AppEnvState = view?.state ?? 'unknown';
                          const blocked = (view?.blockers.length ?? 0) > 0;
                          const isSelected = env.id === selectedEnv?.id && app.id === selectedApp?.id;
                          const tooltip = view
                            ? [...view.blockers, ...view.warnings].join('\n') || STATE_LABEL[view.state]
                            : 'Sync this environment to compare versions.';
                          let primary = STATE_LABEL[viewState];
                          let secondary = '';
                          let pillClass = '';
                          if (!hasView || viewState === 'unknown') {
                            primary = env.credentialsReady ? 'Not synced' : 'Credentials needed';
                            secondary = env.credentialsReady ? 'Sync to check' : 'Set a secret first';
                            pillClass = 'pill-unknown';
                          } else if (viewState === 'current') {
                            primary = 'Current';
                            secondary = `v${view?.installedVersion ?? app.version}`;
                            pillClass = 'pill-current';
                          } else if (viewState === 'update') {
                            primary = 'Update';
                            secondary = `v${view?.installedVersion ?? '?'} → v${app.version}`;
                            pillClass = 'pill-update';
                          } else if (viewState === 'not-installed') {
                            primary = 'Not installed';
                            secondary = `Install v${app.version}`;
                            pillClass = 'pill-missing';
                          } else {
                            primary = 'Env newer';
                            secondary = `Installed v${view?.installedVersion ?? '?'}`;
                            pillClass = 'pill-ahead';
                          }
                          if (blocked) {
                            pillClass += ' pill-blocked';
                          }
                          return (
                            <td key={env.id} className={env.id === selectedEnv?.id ? 'is-selected-col' : undefined}>
                              <button
                                type="button"
                                className={`matrix-cell${isSelected ? ' is-selected' : ''}${blocked ? ' is-blocked' : ''}`}
                                title={tooltip}
                                onClick={() => selectCell(env.id, app.id)}
                              >
                                <span className={`status-pill ${pillClass}`}>
                                  <Icon name={statusIcon(viewState, blocked)} size={13} />
                                  {primary}
                                </span>
                                <span className="matrix-cell-sub">{secondary}</span>
                                {blocked && <span className="matrix-cell-blocked">Blocked</span>}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

      {selectedEnv && (
        <section className="section detail-section" id="env-detail" ref={detailRef} aria-labelledby="env-detail-heading">
          <div className="detail-head">
            <div>
              <div className="eyebrow">Environment detail</div>
              <div className="detail-title-row">
                <h2 id="env-detail-heading">{selectedEnv.profileName}</h2>
                <span className={`env-kind env-kind-${selectedEnv.isProduction ? 'production' : 'sandbox'}`}>
                  <span className="kind-dot" />
                  {selectedEnv.resolvedType ?? selectedEnv.environmentType ?? 'Business Central'}
                </span>
                <span className="detail-env-name mono">{selectedEnv.environmentName}</span>
                {selectedEnv.bcVersion && <span className="version-chip">BC {selectedEnv.bcVersion}</span>}
              </div>
              <p className="detail-sub">
                Tenant <span className="mono">{shortId(selectedEnv.tenantId)}</span> · Client{' '}
                <span className="mono">{shortId(selectedEnv.clientId)}</span> ·{' '}
                {selectedEnv.syncing
                  ? 'Syncing…'
                  : selectedEnv.synced
                    ? `Last synced ${relativeTime(selectedEnv.syncedAt)}`
                    : 'Not synced yet'}
              </p>
            </div>
            <div className="detail-actions">
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => post({ type: 'syncEnv', envId: selectedEnv.id })}
                disabled={!selectedEnv.credentialsReady || selectedEnv.syncing}
              >
                <Icon name="refresh" size={14} className={selectedEnv.syncing ? 'spin' : undefined} />
                {selectedEnv.syncing ? 'Syncing…' : 'Sync'}
              </button>
              {!selectedEnv.credentialsReady && (
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={() => post({ type: 'setSecret', envId: selectedEnv.id })}
                >
                  <Icon name="key" size={14} /> Set secret
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary btn-small"
                onClick={() => post({ type: 'deployWorkspace', envId: selectedEnv.id })}
                disabled={apps.length === 0 || state.isDeploying || !state.trusted || !selectedEnv.credentialsReady}
                title={
                  apps.length === 0
                    ? 'No local AL projects found.'
                    : !selectedEnv.credentialsReady
                      ? 'Set the environment credentials first.'
                      : 'Deploy all workspace extensions in dependency order'
                }
              >
                <Icon name={state.isDeploying ? 'spinner' : 'upload'} size={14} className={state.isDeploying ? 'spin' : undefined} />
                Deploy all
              </button>
            </div>
          </div>

          {!selectedEnv.credentialsReady && (
            <div className="callout callout-warning">
              <Icon name="key" size={16} />
              <div>
                <strong>Credentials are incomplete.</strong> {selectedEnv.credentialIssues[0] ?? 'Set the client secret to continue.'}
                <button type="button" className="inline-action" onClick={() => post({ type: 'setSecret', envId: selectedEnv.id })}>
                  Set client secret
                </button>
              </div>
            </div>
          )}

          {selectedEnv.syncError && (
            <div className="callout callout-error" role="alert">
              <Icon name="warning" size={16} />
              <div>
                <strong>Sync failed.</strong> {selectedEnv.syncError}
              </div>
            </div>
          )}

          <div className="tabs" role="tablist" aria-label="Environment views">
            <button
              type="button"
              role="tab"
              id="tab-workspace"
              aria-selected={detailTab === 'workspace'}
              aria-controls="panel-workspace"
              className={`tab${detailTab === 'workspace' ? ' is-active' : ''}`}
              onClick={() => setDetailTab('workspace')}
            >
              <Icon name="cube" size={15} /> Workspace apps <span className="count-pill">{apps.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              id="tab-installed"
              aria-selected={detailTab === 'installed'}
              aria-controls="panel-installed"
              className={`tab${detailTab === 'installed' ? ' is-active' : ''}`}
              onClick={() => setDetailTab('installed')}
            >
              <Icon name="database" size={15} /> Installed in environment{' '}
              <span className="count-pill">{selectedEnv.synced ? selectedEnv.installedApps.length : '—'}</span>
            </button>
            <button
              type="button"
              role="tab"
              id="tab-scheduled"
              aria-selected={detailTab === 'scheduled'}
              aria-controls="panel-scheduled"
              className={`tab${detailTab === 'scheduled' ? ' is-active' : ''}`}
              onClick={() => setDetailTab('scheduled')}
            >
              <Icon name="clock" size={15} /> Scheduled installs{' '}
              <span className="count-pill">
                {selectedEnv.scheduledLoadedAt ? selectedEnv.scheduledOperations.length : '—'}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              id="tab-history"
              aria-selected={detailTab === 'history'}
              aria-controls="panel-history"
              className={`tab${detailTab === 'history' ? ' is-active' : ''}`}
              onClick={() => setDetailTab('history')}
            >
              <Icon name="history" size={15} /> History{' '}
              <span className="count-pill">
                {state.history.runs.filter((run) => run.envId === selectedEnv.id).length}
              </span>
            </button>
          </div>

          {detailTab === 'workspace' && (
            <div className="workspace-tab" id="panel-workspace" role="tabpanel" aria-labelledby="tab-workspace">
              <div className="card app-list-card">
                <div className="panel-heading">
                  <h3>Local extensions</h3>
                  <span className="panel-heading-meta">{apps.length} app.json project{apps.length === 1 ? '' : 's'}</span>
                </div>
                {apps.length === 0 ? (
                  <div className="empty-inline">
                    <Icon name="cube" size={20} />
                    <div>
                      <strong>No AL projects found</strong>
                      <span>Open a folder with app.json files to list workspace extensions.</span>
                    </div>
                  </div>
                ) : (
                  <div className="app-list" role="list">
                    {apps.map((app) => {
                      const view = selectedEnvViews[app.id];
                      const blocked = (view?.blockers.length ?? 0) > 0;
                      const appState = view?.state ?? 'unknown';
                      const isSelected = app.id === selectedApp?.id;
                      const label =
                        appState === 'unknown'
                          ? selectedEnv.credentialsReady
                            ? 'Not synced'
                            : 'No credentials'
                          : blocked
                            ? 'Blocked'
                            : appState === 'current'
                              ? 'Current'
                              : appState === 'update'
                                ? 'Update'
                                : appState === 'not-installed'
                                  ? 'Not installed'
                                  : 'Env newer';
                      const pill =
                        appState === 'unknown'
                          ? 'pill-unknown'
                          : blocked
                            ? 'pill-blocked'
                            : appState === 'current'
                              ? 'pill-current'
                              : appState === 'update'
                                ? 'pill-update'
                                : appState === 'not-installed'
                                  ? 'pill-missing'
                                  : 'pill-ahead';
                      return (
                        <button
                          key={app.id}
                          type="button"
                          role="listitem"
                          className={`app-row${isSelected ? ' is-selected' : ''}`}
                          onClick={() => setSelectedAppId(app.id)}
                          aria-pressed={isSelected}
                        >
                          <Monogram app={app} />
                          <span className="app-row-copy">
                            <span className="app-row-name">{app.name}</span>
                            <span className="app-row-sub">
                              v{app.version}
                              {view?.installedVersion ? ` · installed v${view.installedVersion}` : ''}
                              {app.dependencies.length > 0
                                ? ` · ${app.dependencies.length} dependenc${app.dependencies.length === 1 ? 'y' : 'ies'}`
                                : ''}
                            </span>
                          </span>
                          <span className={`status-pill ${pill}`}>
                            <Icon name={statusIcon(appState, blocked)} size={12} />
                            {label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="card inspector-card">
                {!selectedApp ? (
                  <div className="empty-inline">
                    <Icon name="info" size={20} />
                    <div>
                      <strong>Select an extension</strong>
                      <span>Choose a workspace app to inspect its dependencies and deployment order.</span>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="inspector-head">
                      <div className="inspector-title">
                        <Monogram app={selectedApp} />
                        <div>
                          <h3>{selectedApp.name}</h3>
                          <p>
                            {selectedApp.publisher} · <span className="mono">{selectedApp.projectDir}</span>
                          </p>
                        </div>
                      </div>
                      <div className="inspector-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-small"
                          onClick={() => post({ type: 'openAppJson', appId: selectedApp.id })}
                        >
                          <Icon name="file" size={14} /> app.json
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-small"
                          onClick={() => post({ type: 'bumpVersion', appId: selectedApp.id })}
                          disabled={state.isDeploying}
                          title="Increment the version in app.json manually"
                        >
                          <Icon name="arrowUp" size={14} /> Bump version
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-small"
                          onClick={() => post({ type: 'deploy', envId: selectedEnv.id, appId: selectedApp.id })}
                          disabled={Boolean(deployDisabledReason)}
                          title={deployDisabledReason ?? `Deploy ${selectedApp.name} to ${selectedEnv.profileName}`}
                        >
                          <Icon
                            name={
                              state.isDeploying
                                ? 'spinner'
                                : selectedView?.blockers.length
                                  ? 'lock'
                                  : scheduledBlocker
                                    ? 'clock'
                                    : 'play'
                            }
                            size={14}
                            className={state.isDeploying ? 'spin' : undefined}
                          />
                          {state.isDeploying
                            ? 'Deploying…'
                            : selectedView?.skippedByDefault
                              ? 'Up to date'
                              : selectedView?.blockers.length
                                ? 'Blocked'
                                : scheduledBlocker
                                  ? 'Waiting'
                                  : 'Deploy'}
                        </button>
                      </div>
                    </div>

                    {selectedApp.description && <p className="inspector-description">{selectedApp.description}</p>}

                    <div className="version-compare">
                      <div className="version-box">
                        <span className="version-box-label">Workspace app.json</span>
                        <span className="version-box-value">v{selectedApp.version}</span>
                        <span className="version-box-caption">Ready to package</span>
                      </div>
                      <span className="version-arrow" aria-hidden="true">
                        <Icon name="arrowRight" size={18} />
                      </span>
                      <div className="version-box">
                        <span className="version-box-label">{selectedEnv.profileName} environment</span>
                        <span className="version-box-value">
                          {selectedView?.installedVersion
                            ? `v${selectedView.installedVersion}`
                            : selectedEnv.synced
                              ? 'Not installed'
                              : 'Not synced'}
                        </span>
                        <span className="version-box-caption">
                          {selectedView?.state === 'current'
                            ? 'Same version installed'
                            : selectedView?.state === 'update'
                              ? 'Install will update this app'
                              : selectedView?.state === 'ahead'
                                ? 'Environment has a newer version'
                                : selectedView?.state === 'not-installed'
                                  ? 'Install will add this app'
                                  : 'Sync to read installed versions'}
                        </span>
                      </div>
                      {selectedView && selectedView.state !== 'unknown' && (
                        <span
                          className={`status-pill inspector-status ${
                            selectedView.blockers.length > 0
                              ? 'pill-blocked'
                              : selectedView.state === 'current'
                                ? 'pill-current'
                                : selectedView.state === 'update'
                                  ? 'pill-update'
                                  : selectedView.state === 'not-installed'
                                    ? 'pill-missing'
                                    : 'pill-ahead'
                          }`}
                        >
                          <Icon
                            name={statusIcon(selectedView.state, selectedView.blockers.length > 0)}
                            size={13}
                          />
                          {selectedView.blockers.length > 0 ? 'Blocked' : STATE_LABEL[selectedView.state]}
                        </span>
                      )}
                    </div>

                    {!selectedEnv.synced && selectedEnv.credentialsReady && (
                      <div className="callout callout-info">
                        <Icon name="info" size={16} />
                        <div>
                          This environment has not been synced yet. Sync it to check installed versions and resolve external
                          dependencies.
                          <button type="button" className="inline-action" onClick={() => post({ type: 'syncEnv', envId: selectedEnv.id })}>
                            Sync now
                          </button>
                        </div>
                      </div>
                    )}

                    {selectedView && selectedView.blockers.length > 0 && (
                      <div className="callout callout-error" role="alert">
                        <Icon name="lock" size={16} />
                        <div>
                          <strong>Deployment is blocked</strong>
                          <ul className="callout-list">
                            {selectedView.blockers.map((blocker, index) => (
                              <li key={index}>{blocker}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}

                    {selectedView && selectedView.warnings.length > 0 && (
                      <div className="callout callout-warning">
                        <Icon name="warning" size={16} />
                        <div>
                          <strong>Before you deploy</strong>
                          <ul className="callout-list">
                            {selectedView.warnings.map((warning, index) => (
                              <li key={index}>{warning}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}

                    {scheduledBlocker && (
                      <div className="callout callout-warning scheduled-wait-callout">
                        <Icon name="clock" size={16} />
                        <div>
                          <strong>Waiting for a scheduled install</strong>
                          <p>
                            {scheduledBlocker.appName}
                            {scheduledBlocker.targetVersion ? ` ${scheduledBlocker.targetVersion}` : ''} has a pending
                            scheduled install ({scheduledBlocker.scheduleLabel}
                            {scheduledBlocker.scheduleDetail ? `: ${scheduledBlocker.scheduleDetail}` : ''}).{' '}
                            {selectedApp.name} can continue {scheduledBlocker.continueLabel}.
                          </p>
                          <button
                            type="button"
                            className="inline-action"
                            onClick={() => setDetailTab('scheduled')}
                          >
                            Open scheduled installs
                          </button>
                        </div>
                      </div>
                    )}

                    {selectedView?.skippedByDefault && (
                      <div className="callout callout-info">
                        <Icon name="check" size={16} />
                        <div>
                          Version {selectedApp.version} is already installed in {selectedEnv.environmentName}. Use{' '}
                          <strong>Bump version</strong> above to increment it manually, or turn off{' '}
                          <strong>Check versions in environment</strong> in settings to force a redeploy.
                        </div>
                      </div>
                    )}

                    <div className="inspector-section">
                      <div className="inspector-section-head">
                        <h4>
                          <Icon name="layers" size={15} /> Dependencies
                        </h4>
                        <span className="section-count">{selectedView?.dependencies.length ?? 0}</span>
                      </div>
                      {selectedApp.dependencies.length === 0 ? (
                        <p className="muted-text">This extension declares no dependencies in app.json.</p>
                      ) : !selectedEnv.synced ? (
                        <p className="muted-text">
                          Sync {selectedEnv.profileName} to identify which dependencies are local projects, installed in the
                          environment, or missing.
                        </p>
                      ) : selectedView && selectedView.dependencies.length > 0 ? (
                        <ul className="dependency-list">
                          {selectedView.dependencies.map((dependency, index) => {
                            const kindLabel =
                              dependency.kind === 'local' ? 'Local' : dependency.kind === 'external' ? 'External' : 'Missing';
                            return (
                              <li key={`${dependency.id}-${index}`} className={`dependency-item dep-${dependency.kind}`}>
                                <span className={`dep-kind dep-kind-${dependency.kind}`}>{kindLabel}</span>
                                <div className="dep-body">
                                  <div className="dep-top">
                                    <span className="dep-name">{dependency.name ?? dependency.id}</span>
                                    {dependency.requiredVersion && (
                                      <span className="dep-required">needs ≥ v{dependency.requiredVersion}</span>
                                    )}
                                    <span className={`dep-state ${dependency.satisfied ? 'dep-ok' : 'dep-warn'}`}>
                                      <Icon name={dependency.satisfied ? 'check' : 'warning'} size={12} />
                                      {dependency.satisfied
                                        ? dependency.kind === 'local'
                                          ? `Workspace v${dependency.resolvedVersion}`
                                          : `Installed v${dependency.resolvedVersion}`
                                        : dependency.kind === 'local'
                                          ? `Local v${dependency.resolvedVersion ?? '?'} is too low`
                                          : dependency.kind === 'external'
                                            ? `Installed v${dependency.resolvedVersion ?? '?'} is too low`
                                            : 'Not found'}
                                    </span>
                                  </div>
                                  <div className="dep-meta">
                                    <span className="mono">{dependency.id}</span>
                                    {dependency.publisher ? ` · ${dependency.publisher}` : ''}
                                  </div>
                                  {dependency.note && <div className="dep-note">{dependency.note}</div>}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p className="muted-text">Dependencies could not be resolved because of the blockers above.</p>
                      )}
                    </div>

                    <div className="inspector-section">
                      <div className="inspector-section-head">
                        <h4>
                          <Icon name="sliders" size={15} /> Deployment order
                        </h4>
                        <span className="section-count">{selectedView?.plan.length ?? 0}</span>
                      </div>
                      {!selectedView || selectedView.plan.length === 0 ? (
                        <p className="muted-text">No deployment plan is available. Resolve the blockers above first.</p>
                      ) : (
                        <>
                          <ol className="plan-list">
                            {selectedView.plan.map((step, index) => (
                              <li key={`${step.appId}-${index}`} className={step.appId === selectedApp.id ? 'is-root' : undefined}>
                                <span className="plan-number">{index + 1}</span>
                                <span className="plan-name">{step.name}</span>
                                <span className="version-chip">v{step.version}</span>
                                <span className={`role-badge role-${step.role}`}>
                                  {step.role === 'requested' ? 'Selected' : 'Dependency'}
                                </span>
                                {step.appId === selectedApp.id && selectedView.skippedByDefault && (
                                  <span className="plan-skip">already current — skipped</span>
                                )}
                              </li>
                            ))}
                          </ol>
                          <p className="plan-note">
                            All needed extensions are packaged first. Then each extension is uploaded and BC Deploy waits for
                            its install operation to finish before the next upload starts.
                            {state.settings.includeLocalDependencies
                              ? ' Local workspace dependencies are included automatically.'
                              : ' Local dependencies are not added automatically (setting is off).'}
                            {state.settings.unpublishOldVersions
                              ? ' After each successful install, earlier non-installed versions of the same extension are unpublished.'
                              : ''}
                          </p>
                        </>
                      )}
                    </div>

                    {state.settings.unpublishOldVersions && selectedView?.deployable && !selectedView.skippedByDefault && (
                      <div className="inspector-foot-action">
                        <button
                          type="button"
                          className="btn btn-ghost btn-small"
                          onClick={() => post({ type: 'unpublishOld', envId: selectedEnv.id, appId: selectedApp.id })}
                          disabled={state.isDeploying || !state.trusted || !selectedEnv.credentialsReady}
                        >
                          <Icon name="trash" size={14} /> Unpublish old versions now
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {detailTab === 'scheduled' && (
            <ScheduledInstallsPanel
              env={selectedEnv}
              state={state}
              busyKeys={state.busy.cancellingScheduledKeys}
              post={post}
            />
          )}

          {detailTab === 'history' && (
            <HistoryPanel env={selectedEnv} history={state.history} post={post} />
          )}

          {detailTab === 'installed' && (
            <div className="card installed-card" id="panel-installed" role="tabpanel" aria-labelledby="tab-installed">
              <div className="panel-heading installed-heading">
                <div>
                  <h3>Installed in {selectedEnv.profileName}</h3>
                  <span className="panel-heading-meta">
                    {selectedEnv.synced
                      ? `${selectedEnv.installedApps.length} app${selectedEnv.installedApps.length === 1 ? '' : 's'} from the Admin Center API${selectedEnv.bcVersion ? ` · Business Central ${selectedEnv.bcVersion}` : ''}`
                      : 'Sync the environment to load installed apps.'}
                  </span>
                </div>
                {selectedEnv.synced && (
                  <div className="search-box">
                    <Icon name="search" size={14} />
                    <input
                      type="search"
                      value={installedSearch}
                      onChange={(event) => setInstalledSearch(event.target.value)}
                      placeholder="Filter by name, publisher, version…"
                      aria-label="Filter installed apps"
                    />
                  </div>
                )}
              </div>

              {!selectedEnv.synced ? (
                <div className="empty-inline">
                  <Icon name="database" size={20} />
                  <div>
                    <strong>No installed app snapshot yet</strong>
                    <span>
                      {selectedEnv.credentialsReady
                        ? 'Sync this environment to list its installed apps and identify external dependencies.'
                        : 'Set the environment credentials, then sync to list installed apps.'}
                    </span>
                    {selectedEnv.credentialsReady && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-small"
                        onClick={() => post({ type: 'syncEnv', envId: selectedEnv.id })}
                        disabled={selectedEnv.syncing}
                      >
                        <Icon name="refresh" size={14} className={selectedEnv.syncing ? 'spin' : undefined} /> Sync environment
                      </button>
                    )}
                  </div>
                </div>
              ) : filteredInstalled.length === 0 ? (
                <div className="empty-inline">
                  <Icon name="database" size={20} />
                  <div>
                    <strong>{installedSearch ? 'No installed apps match your filter' : 'No installed apps returned'}</strong>
                    <span>
                      {installedSearch
                        ? 'Clear the filter to see all installed apps.'
                        : 'The Admin Center API returned no installed apps for this environment.'}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="table-scroll installed-scroll">
                  <table className="installed-table">
                    <thead>
                      <tr>
                        <th scope="col">Extension</th>
                        <th scope="col">Publisher</th>
                        <th scope="col">Version</th>
                        <th scope="col">Type</th>
                        <th scope="col">State</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredInstalled.map((app) => {
                        const type = installedTypeLabel(app);
                        const localMatch = apps.some((local) => local.id.toLowerCase() === app.appId.toLowerCase());
                        return (
                          <tr key={app.appId}>
                            <td>
                              <div className="installed-name-cell">
                                <span className="installed-name">{app.name || '(unnamed app)'}</span>
                                <span className="installed-id mono">{app.appId}</span>
                              </div>
                              {localMatch && <span className="local-match">Workspace app</span>}
                            </td>
                            <td>{app.publisher || '—'}</td>
                            <td className="mono nowrap">v{app.version || '—'}</td>
                            <td>
                              <span className={`type-badge ${type.className}`}>{type.label}</span>
                            </td>
                            <td>
                              <span className={`state-badge${app.state && app.state !== 'Installed' ? ' is-busy' : ''}`}>
                                {app.state || 'Installed'}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <section className="section settings-section" aria-labelledby="settings-heading">
        <div className="section-head">
          <div>
            <div className="eyebrow">Behaviour</div>
            <h2 id="settings-heading">Deployment settings</h2>
            <p>Changes apply to this workspace and are saved in VS Code settings.</p>
          </div>
        </div>
        <div className="settings-layout">
          <div className="card settings-card">
            <div className="settings-toggles">
              <Toggle
                label="Check versions in environment"
                description="Compare app.json with the installed version. Current apps are skipped; a newer installed version blocks deployment."
                checked={state.settings.checkEnvironmentVersion}
                onChange={(next) => updateSetting('version.checkEnvironment', next)}
              />
              <Toggle
                label="Unpublish earlier versions"
                description="After a successful install, unpublish older versions of the same PTE that are not installed. Needs Automation.ReadWrite.All and Business Central 25.4 or later."
                checked={state.settings.unpublishOldVersions}
                onChange={(next) => updateSetting('cleanup.unpublishOldVersions', next)}
              />
              <Toggle
                label="Auto-install external dependencies"
                description="Let Business Central install or update dependencies that are not in the workspace. When off, missing or outdated external dependencies block deployment."
                checked={state.settings.autoInstallExternalDependencies}
                onChange={(next) => updateSetting('dependencies.autoInstallExternal', next)}
              />
              <Toggle
                label="Accept ISV terms automatically"
                description="Skip the terms dialog. The ISV end-user license terms and Microsoft API install terms still apply to every deployment."
                checked={state.settings.acceptIsvEula}
                onChange={(next) => updateSetting('deploy.acceptIsvEula', next)}
              />
            </div>
            <div className="settings-selects">
              <label className="select-field">
                <span className="select-label">Deployment schedule</span>
                <select
                  value={state.settings.deploymentSchedule}
                  onChange={(event) => updateSetting('deploy.deploymentSchedule', event.target.value as DeploymentSchedule)}
                >
                  <option value="Immediate">Immediate — install now and wait</option>
                  <option value="UpdateWindow">Next update window</option>
                  <option value="NextMinorUpdate">Next minor update — updates only</option>
                  <option value="NextMajorUpdate">Next major update — updates only</option>
                </select>
                <span className="select-help">
                  New extensions need Immediate or UpdateWindow. With a deferred schedule, dependent extensions wait until the
                  install finishes.
                </span>
              </label>
              <label className="select-field">
                <span className="select-label">Schema sync mode</span>
                <select
                  value={state.settings.syncMode}
                  onChange={(event) => updateSetting('deploy.syncMode', event.target.value as SyncMode)}
                >
                  <option value="Add">Add — keep existing data</option>
                  <option value="ForceSync">ForceSync — can remove data</option>
                </select>
                <span className="select-help">
                  ForceSync can delete data in tables or fields that were removed from the extension. Use Add for normal
                  deployments.
                </span>
              </label>
            </div>
          </div>

          <aside className="card flow-card">
            <h3>How a deployment runs</h3>
            <ol className="flow-list">
              <li>
                <span className="flow-num">1</span>
                <div>
                  <strong>Check</strong>
                  <p>Reads installed apps from the environment, compares versions, and resolves each dependency as local, external, or missing.</p>
                </div>
              </li>
              <li>
                <span className="flow-num">2</span>
                <div>
                  <strong>Package</strong>
                  <p>Builds every needed .app first, in dependency order. A build error stops the run before any upload.</p>
                </div>
              </li>
              <li>
                <span className="flow-num">3</span>
                <div>
                  <strong>Deploy asynchronously</strong>
                  <p>Uploads one PTE at a time and polls its operation. The next extension starts only after the earlier one is installed.</p>
                </div>
              </li>
              <li>
                <span className="flow-num">4</span>
                <div>
                  <strong>Clean up</strong>
                  <p>Optionally unpublishes earlier non-installed versions of the same extension. Installed apps and data are not touched.</p>
                </div>
              </li>
            </ol>
            <div className="flow-foot">
              <Icon name="key" size={14} />
              <span>
                Secrets live in <code>{state.settings.secretsFile}</code> or VS Code SecretStorage. They are never shown in this
                dashboard. More options are in <strong>Settings → BC Deploy</strong>.
              </span>
            </div>
          </aside>
        </div>
      </section>

      <footer className="app-footer">
        <span>
          BC Deploy 0.1.0 · Admin Center API v2.29 · Automation API v2.0
        </span>
        <span>
          {syncedEnvCount} of {envs.length} environment{envs.length === 1 ? '' : 's'} synced · {state.settings.askBeforeDeploy ? 'Version prompt on' : 'Version prompt off'}
        </span>
      </footer>
    </div>
  );
}
