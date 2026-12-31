import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { discoverLocalApps } from '../core/apps';
import { resolveEnvironmentCredentials, type CredentialContext, type DotenvSource } from '../core/credentials';
import { parseLaunchEnvironments, parseSettingsEnvironments } from '../core/launchConfig';
import type {
  ApiSettings,
  DeploymentSchedule,
  EnvironmentConfig,
  HostSettings,
  LocalApp,
  SyncMode,
  UiSettings,
} from '../core/types';
import { envFileLabel, readEnvFile, resolveSecretsFile, type SecretStorageLike } from './secrets';

const LAUNCH_SCAN_SKIP = new Set(['node_modules', '.git', '.alpackages', '.snapshots', 'dist', 'out', 'coverage', '.bcdeploy', 'bin', 'obj']);
const MAX_LAUNCH_DEPTH = 4;

export interface WorkspacePaths {
  rootDir: string;
  folders: string[];
  name: string;
}

export interface WorkspaceModel {
  apps: LocalApp[];
  envs: EnvironmentConfig[];
  hostSettings: HostSettings;
  warnings: string[];
  paths: WorkspacePaths;
}

export function getWorkspacePaths(): WorkspacePaths | undefined {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    return undefined;
  }
  const paths = folders.map((folder) => folder.uri.fsPath);
  return {
    rootDir: paths[0],
    folders: paths,
    name: vscode.workspace.name ?? path.basename(paths[0]) ?? 'workspace',
  };
}

function pickSchedule(value: unknown): DeploymentSchedule {
  return value === 'UpdateWindow' || value === 'NextMinorUpdate' || value === 'NextMajorUpdate' ? value : 'Immediate';
}

function pickSyncMode(value: unknown): SyncMode {
  return value === 'ForceSync' ? 'ForceSync' : 'Add';
}

function pickString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function pickNumber(value: unknown, fallback: number, minimum: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(minimum, value) : fallback;
}

export function readHostSettings(): HostSettings {
  const config = vscode.workspace.getConfiguration('bcDeploy');
  const api: ApiSettings = {
    baseUrl: pickString(config.get('api.baseUrl'), 'https://api.businesscentral.dynamics.com').replace(/\/+$/, ''),
    loginBaseUrl: pickString(config.get('api.loginBaseUrl'), 'https://login.microsoftonline.com').replace(/\/+$/, ''),
    scope: pickString(config.get('api.scope'), 'https://api.businesscentral.dynamics.com/.default'),
    adminCenterVersion: pickString(config.get('api.adminCenterVersion'), 'v2.29'),
    automationVersion: pickString(config.get('api.automationVersion'), 'v2.0'),
  };

  return {
    checkEnvironmentVersion: pickBoolean(config.get('version.checkEnvironment'), true),
    allowDowngrade: pickBoolean(config.get('version.allowDowngrade'), false),
    askBeforeDeploy: pickBoolean(config.get('version.askBeforeDeploy'), false),
    autoInstallExternalDependencies: pickBoolean(config.get('dependencies.autoInstallExternal'), true),
    includeLocalDependencies: pickBoolean(config.get('deploy.includeLocalDependencies'), true),
    acceptIsvEula: pickBoolean(config.get('deploy.acceptIsvEula'), false),
    unpublishOldVersions: pickBoolean(config.get('cleanup.unpublishOldVersions'), false),
    deploymentSchedule: pickSchedule(config.get('deploy.deploymentSchedule')),
    syncMode: pickSyncMode(config.get('deploy.syncMode')),
    languageId: pickString(config.get('deploy.languageId'), 'en-US'),
    secretsFile: pickString(config.get('secrets.file'), '.env.bcdeploy'),
    packageCommand: typeof config.get('package.command') === 'string' ? (config.get('package.command') as string) : '',
    packageOutputDir: typeof config.get('package.outputDir') === 'string' ? (config.get('package.outputDir') as string).trim() : '',
    pollIntervalMs: pickNumber(config.get('poll.intervalMs'), 3000, 500),
    pollTimeoutSeconds: pickNumber(config.get('poll.timeoutSeconds'), 1800, 30),
    api,
  };
}

export function toUiSettings(settings: HostSettings): UiSettings {
  return {
    checkEnvironmentVersion: settings.checkEnvironmentVersion,
    allowDowngrade: settings.allowDowngrade,
    askBeforeDeploy: settings.askBeforeDeploy,
    autoInstallExternalDependencies: settings.autoInstallExternalDependencies,
    includeLocalDependencies: settings.includeLocalDependencies,
    acceptIsvEula: settings.acceptIsvEula,
    unpublishOldVersions: settings.unpublishOldVersions,
    deploymentSchedule: settings.deploymentSchedule,
    syncMode: settings.syncMode,
    languageId: settings.languageId,
    secretsFile: settings.secretsFile,
  };
}

async function findLaunchFiles(rootDir: string): Promise<string[]> {
  const results: string[] = [];

  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > MAX_LAUNCH_DEPTH || results.length >= 50) {
      return;
    }
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    const sorted = entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of sorted) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (entry.name === '.vscode') {
        const candidate = path.join(directory, '.vscode', 'launch.json');
        try {
          if ((await fs.stat(candidate)).isFile()) {
            results.push(candidate);
          }
        } catch {
          // No launch.json in this .vscode folder.
        }
        continue;
      }
      if (LAUNCH_SCAN_SKIP.has(entry.name)) {
        continue;
      }
      await walk(path.join(directory, entry.name), depth + 1);
    }
  };

  await walk(rootDir, 0);
  return results;
}

function dedupeEnvironmentIds(envs: EnvironmentConfig[]): EnvironmentConfig[] {
  const counts = new Map<string, number>();
  return envs.map((env) => {
    const count = (counts.get(env.id) ?? 0) + 1;
    counts.set(env.id, count);
    return count === 1 ? env : { ...env, id: `${env.id}#${count}` };
  });
}

/**
 * Loads apps, environment definitions (launch.json files and settings), and resolves one set of
 * credentials per environment. Secrets stay in the extension host and are never put in model.warnings.
 */
export async function loadWorkspaceModel(secretStorage: SecretStorageLike): Promise<WorkspaceModel> {
  const paths = getWorkspacePaths();
  if (!paths) {
    throw new Error('Open a folder that contains your Business Central AL workspace first.');
  }

  const hostSettings = readHostSettings();
  const warnings: string[] = [];

  const appResult = await discoverLocalApps(paths.folders);
  warnings.push(...appResult.warnings);

  const envSpecs: EnvironmentConfig[] = [];
  for (const folder of paths.folders) {
    const launchFiles = await findLaunchFiles(folder);
    for (const launchFile of launchFiles) {
      let content: string;
      try {
        content = await fs.readFile(launchFile, 'utf8');
      } catch (error) {
        warnings.push(`Could not read ${launchFile}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const parsed = parseLaunchEnvironments(content, launchFile, folder);
      if (parsed.length === 0 && /"environmentName"\s*:/.test(content)) {
        warnings.push(`No deployable environments were found in ${launchFile}. Check the JSON syntax and configuration type.`);
      }
      envSpecs.push(...parsed);
    }
  }

  const config = vscode.workspace.getConfiguration('bcDeploy');
  envSpecs.push(...parseSettingsEnvironments(config.get('environments'), paths.rootDir));

  const uniqueSpecs = dedupeEnvironmentIds(envSpecs);
  const rootEnvFile = resolveSecretsFile(paths.rootDir, hostSettings.secretsFile);
  const envFileCache = new Map<string, DotenvSource | undefined>();

  const loadSource = async (filePath: string): Promise<DotenvSource | undefined> => {
    if (envFileCache.has(filePath)) {
      return envFileCache.get(filePath);
    }
    const values = await readEnvFile(filePath);
    const source: DotenvSource | undefined =
      values === undefined ? undefined : { filePath, label: envFileLabel(paths.rootDir, filePath), values };
    envFileCache.set(filePath, source);
    return source;
  };

  const envs: EnvironmentConfig[] = [];
  for (const spec of uniqueSpecs) {
    const candidateFiles: string[] = [];
    if (!path.isAbsolute(hostSettings.secretsFile)) {
      candidateFiles.push(path.resolve(spec.workspaceFolder, hostSettings.secretsFile));
    }
    candidateFiles.push(rootEnvFile);

    const dotenvSources: DotenvSource[] = [];
    const seenFiles = new Set<string>();
    for (const candidate of candidateFiles) {
      if (seenFiles.has(candidate)) {
        continue;
      }
      seenFiles.add(candidate);
      const source = await loadSource(candidate);
      if (source) {
        dotenvSources.push(source);
      }
    }

    const context: CredentialContext = {
      dotenvSources,
      processEnv: process.env,
      getSecret: (key) => secretStorage.get(key),
      defaultEnvFile: rootEnvFile,
      defaultEnvFileLabel: envFileLabel(paths.rootDir, rootEnvFile),
    };
    envs.push(await resolveEnvironmentCredentials(spec, context));
  }

  return {
    apps: appResult.apps,
    envs,
    hostSettings,
    warnings,
    paths,
  };
}

/** Replaces each API setting's credentials with a separate AdminCenterClient in the caller. */
export function isProductionType(environmentType: string | undefined): boolean {
  return (environmentType ?? '').trim().toLowerCase() === 'production';
}
