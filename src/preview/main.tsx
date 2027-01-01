import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { DashboardState, UiSettingKey, UiSettings, WebviewToHostMessage } from '../core/types';
import { App } from '../webview/App';
import '../webview/styles.css';
import { createDemoState } from './demoState';

const params = new URLSearchParams(window.location.search);
const initialTheme: 'dark' | 'light' = params.get('theme') === 'light' ? 'light' : 'dark';
const initialMode: 'panel' | 'view' = params.get('mode') === 'view' ? 'view' : 'panel';

const toolbarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
  maxWidth: 1480,
  margin: '0 auto',
  padding: '12px clamp(14px, 2.2vw, 30px) 0',
  fontSize: 11.5,
  color: 'var(--bc-muted)',
};

const pillStyle = (active: boolean): CSSProperties => ({
  border: '1px solid var(--bc-border)',
  background: active ? 'var(--bc-accent)' : 'transparent',
  color: active ? 'var(--bc-accent-fg)' : 'var(--bc-fg)',
  borderRadius: 7,
  padding: '3px 9px',
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
});

function applySetting(settings: UiSettings, key: UiSettingKey, value: boolean | string): UiSettings {
  switch (key) {
    case 'version.checkEnvironment':
      return { ...settings, checkEnvironmentVersion: Boolean(value) };
    case 'cleanup.unpublishOldVersions':
      return { ...settings, unpublishOldVersions: Boolean(value) };
    case 'dependencies.autoInstallExternal':
      return { ...settings, autoInstallExternalDependencies: Boolean(value) };
    case 'deploy.acceptIsvEula':
      return { ...settings, acceptIsvEula: Boolean(value) };
    case 'deploy.deploymentSchedule':
      return { ...settings, deploymentSchedule: value as UiSettings['deploymentSchedule'] };
    case 'deploy.syncMode':
      return { ...settings, syncMode: value as UiSettings['syncMode'] };
    default:
      return settings;
  }
}

function PreviewRoot(): ReactNode {
  const [theme, setTheme] = useState<'dark' | 'light'>(initialTheme);
  const [mode, setMode] = useState<'panel' | 'view'>(initialMode);
  const [state, setState] = useState<DashboardState>(() => createDemoState());

  useEffect(() => {
    document.documentElement.classList.remove('preview-light', 'preview-dark');
    document.documentElement.classList.add(`preview-${theme}`);
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  const post = useCallback((message: WebviewToHostMessage): void => {
    switch (message.type) {
      case 'updateSetting':
        setState((previous) => ({ ...previous, settings: applySetting(previous.settings, message.key, message.value) }));
        break;
      case 'dismissNotice':
        setState((previous) => ({ ...previous, notice: undefined }));
        break;
      case 'syncAll':
        setState((previous) => ({
          ...previous,
          busy: { ...previous.busy, syncingAll: true },
          envs: previous.envs.map((env) => ({ ...env, syncing: env.credentialsReady })),
        }));
        window.setTimeout(() => {
          setState((previous) => ({
            ...previous,
            busy: { ...previous.busy, syncingAll: false },
            envs: previous.envs.map((env) => ({ ...env, syncing: false, syncedAt: new Date().toISOString() })),
            notice: { kind: 'info', message: 'Preview: sync is simulated. No tenant was contacted.', at: Date.now() },
          }));
        }, 900);
        break;
      case 'syncEnv':
        setState((previous) => ({
          ...previous,
          busy: { ...previous.busy, syncingEnvIds: [...previous.busy.syncingEnvIds, message.envId] },
          envs: previous.envs.map((env) => (env.id === message.envId ? { ...env, syncing: true } : env)),
        }));
        window.setTimeout(() => {
          setState((previous) => ({
            ...previous,
            busy: {
              ...previous.busy,
              syncingEnvIds: previous.busy.syncingEnvIds.filter((id) => id !== message.envId),
            },
            envs: previous.envs.map((env) =>
              env.id === message.envId ? { ...env, syncing: false, syncedAt: new Date().toISOString() } : env,
            ),
          }));
        }, 700);
        break;
      case 'refreshScheduled': {
        setState((previous) => ({
          ...previous,
          envs: previous.envs.map((env) =>
            env.id === message.envId ? { ...env, scheduledLoading: true, scheduledError: undefined } : env,
          ),
        }));
        window.setTimeout(() => {
          setState((previous) => ({
            ...previous,
            envs: previous.envs.map((env) =>
              env.id === message.envId
                ? { ...env, scheduledLoading: false, scheduledLoadedAt: new Date().toISOString() }
                : env,
            ),
            notice: {
              kind: 'info',
              message: 'Preview: scheduled installs refreshed. No tenant was contacted.',
              at: Date.now(),
            },
          }));
        }, 500);
        break;
      }
      case 'cancelScheduled': {
        const busyKey = `${message.envId}::${message.key}`;
        setState((previous) => ({
          ...previous,
          busy: {
            ...previous.busy,
            cancellingScheduledKeys: [...previous.busy.cancellingScheduledKeys, busyKey],
          },
          envs: previous.envs.map((env) =>
            env.id === message.envId
              ? {
                  ...env,
                  scheduledOperations: env.scheduledOperations.map((operation) =>
                    operation.key === message.key ? { ...operation, status: 'cancelling' } : operation,
                  ),
                }
              : env,
          ),
        }));
        window.setTimeout(() => {
          setState((previous) => {
            const env = previous.envs.find((candidate) => candidate.id === message.envId);
            const operation = env?.scheduledOperations.find((candidate) => candidate.key === message.key);
            const remaining = env
              ? env.scheduledOperations.filter((candidate) => candidate.key !== message.key)
              : [];
            const blockedNames = operation?.blockedDependents.map((dependent) => dependent.name).join(', ');
            return {
              ...previous,
              busy: {
                ...previous.busy,
                cancellingScheduledKeys: previous.busy.cancellingScheduledKeys.filter((key) => key !== busyKey),
              },
              envs: previous.envs.map((candidate) =>
                candidate.id === message.envId ? { ...candidate, scheduledOperations: remaining } : candidate,
              ),
              notice: {
                kind: 'info',
                message:
                  operation && env
                    ? `Cancelled the scheduled install of ${operation.appName}${
                        operation.targetVersion ? ` ${operation.targetVersion}` : ''
                      } in ${env.profileName}.${
                        blockedNames ? ` No longer blocked by this install: ${blockedNames}.` : ''
                      } Preview: no tenant was contacted.`
                    : 'Preview: scheduled install was removed.',
                at: Date.now(),
              },
            };
          });
        }, 600);
        break;
      }
      case 'exportHistory':
        setState((previous) => {
          const env = message.envId ? previous.envs.find((candidate) => candidate.id === message.envId) : undefined;
          return {
            ...previous,
            notice: {
              kind: 'info',
              message: `Preview: export of ${message.format.toUpperCase()} history${env ? ` for ${env.profileName}` : ' for all environments'} is simulated. No file was written.`,
              at: Date.now(),
            },
          };
        });
        break;
      case 'clearHistory':
        setState((previous) => {
          const env = message.envId ? previous.envs.find((candidate) => candidate.id === message.envId) : undefined;
          return {
            ...previous,
            history: {
              ...previous.history,
              runs: message.envId
                ? previous.history.runs.filter((run) => run.envId !== message.envId)
                : [],
              versionChanges: message.envId
                ? previous.history.versionChanges.filter((change) => change.envId !== message.envId)
                : [],
            },
            notice: {
              kind: 'info',
              message: `Preview: deployment history${env ? ` for ${env.profileName}` : ''} was cleared in this preview. No file was changed.`,
              at: Date.now(),
            },
          };
        });
        break;
      default:
        console.info('[preview] webview message', message);
    }
  }, []);

  return (
    <>
      <div style={toolbarStyle}>
        <span style={{ fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>Preview harness</span>
        <span>Theme</span>
        <button type="button" style={pillStyle(theme === 'dark')} onClick={() => setTheme('dark')}>
          Dark
        </button>
        <button type="button" style={pillStyle(theme === 'light')} onClick={() => setTheme('light')}>
          Light
        </button>
        <span style={{ marginLeft: 8 }}>Layout</span>
        <button type="button" style={pillStyle(mode === 'panel')} onClick={() => setMode('panel')}>
          Editor panel
        </button>
        <button type="button" style={pillStyle(mode === 'view')} onClick={() => setMode('view')}>
          Sidebar
        </button>
        <span style={{ marginLeft: 'auto' }}>Demo data · no tenant is contacted</span>
      </div>
      <div style={{ maxWidth: mode === 'view' ? 390 : undefined }}>
        <App state={state} mode={mode} post={post} />
      </div>
    </>
  );
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(<PreviewRoot />);
}
