import * as path from 'node:path';
import * as vscode from 'vscode';
import type { EnvironmentConfig, LocalApp } from '../core/types';
import type { DashboardManager } from './dashboard';
import type { OutputLogger } from './output';
import { packageLocalApp } from './packaging';

interface EnvironmentPick extends vscode.QuickPickItem {
  envId: string;
}

interface AppPick extends vscode.QuickPickItem {
  appId: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function firstLine(value: string): string {
  return value.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? value.trim();
}

function registerSafe(
  context: vscode.ExtensionContext,
  logger: OutputLogger,
  commandId: string,
  handler: (...args: unknown[]) => Promise<void> | void,
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(commandId, async (...args: unknown[]) => {
      try {
        await handler(...args);
      } catch (error) {
        const message = errorText(error);
        logger.log(`Command ${commandId} failed: ${message}`);
        void vscode.window.showErrorMessage(`BC Deploy: ${firstLine(message)}`);
        if (message.includes('\n')) {
          logger.show();
        }
      }
    }),
  );
}

async function pickEnvironment(
  manager: DashboardManager,
  options: { requireCredentials: boolean; placeHolder: string },
): Promise<EnvironmentConfig | undefined> {
  await manager.ensureLoaded();
  const all = manager.getEnvironments();
  if (all.length === 0) {
    void vscode.window.showWarningMessage(
      'BC Deploy: No environments found. Add Business Central environments to .vscode/launch.json, or run "BC Deploy: Set Up Workspace".',
    );
    return undefined;
  }
  const candidates = options.requireCredentials
    ? all.filter((env) => env.credentialIssues.length === 0)
    : all;
  if (candidates.length === 0) {
    void vscode.window.showWarningMessage(
      'BC Deploy: No environment has complete credentials. Run "BC Deploy: Set Environment Secret" first.',
    );
    return undefined;
  }
  if (candidates.length === 1) {
    return candidates[0];
  }
  const picks: EnvironmentPick[] = candidates.map((env) => ({
    label: env.profileName,
    description: `${env.environmentName}${env.environmentType ? ` · ${env.environmentType}` : ''}`,
    detail:
      env.credentialIssues.length > 0
        ? env.credentialIssues[0]
        : env.secretSource
          ? `Secret from ${env.secretSource}`
          : `${env.environmentName} · credentials ready`,
    envId: env.id,
  }));
  const picked = await vscode.window.showQuickPick(picks, { placeHolder: options.placeHolder });
  return picked ? manager.getEnvironments().find((env) => env.id === picked.envId) : undefined;
}

async function pickApp(
  manager: DashboardManager,
  options: { preferActive: boolean; placeHolder: string; allowAutoSingle?: boolean },
): Promise<LocalApp | undefined> {
  await manager.ensureLoaded();
  const apps = manager.getApps();
  if (apps.length === 0) {
    void vscode.window.showWarningMessage('BC Deploy: No AL projects with an app.json file were found in the workspace.');
    return undefined;
  }
  if (options.preferActive) {
    const active = manager.getActiveApp();
    if (active) {
      return active;
    }
  }
  if (options.allowAutoSingle && apps.length === 1) {
    return apps[0];
  }
  const rootDir = manager.getWorkspaceRoot() ?? '';
  const picks: AppPick[] = apps.map((app) => {
    const relative = path.relative(rootDir, app.projectDir);
    return {
      label: app.name,
      description: `v${app.version}`,
      detail: `${app.publisher}${relative && !relative.startsWith('..') ? ` · ${relative.split(path.sep).join('/')}` : ''}`,
      appId: app.id,
    };
  });
  const picked = await vscode.window.showQuickPick(picks, { placeHolder: options.placeHolder });
  return picked ? manager.getApps().find((app) => app.id === picked.appId) : undefined;
}

export function registerCommands(
  context: vscode.ExtensionContext,
  manager: DashboardManager,
  logger: OutputLogger,
): vscode.Disposable[] {
  const registrations: vscode.Disposable[] = [];
  const before = context.subscriptions.length;
  const loggerAdapter = logger;

  registerSafe(context, loggerAdapter, 'bcDeploy.openDashboard', () => {
    manager.openPanel();
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.refreshDashboard', async () => {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'BC Deploy: Syncing all environments...' },
      () => manager.refreshAll(true),
    );
    const notice = manager.buildState().notice;
    if (notice) {
      if (notice.kind === 'warning') {
        void vscode.window.showWarningMessage(`BC Deploy: ${notice.message}`);
      } else if (notice.kind === 'error') {
        void vscode.window.showErrorMessage(`BC Deploy: ${notice.message}`);
      }
    }
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.syncAll', async () => {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'BC Deploy: Syncing all environments...' },
      () => manager.refreshAll(true),
    );
    const notice = manager.buildState().notice;
    if (notice?.kind === 'warning') {
      void vscode.window.showWarningMessage(`BC Deploy: ${notice.message}`);
    } else if (notice?.kind === 'error') {
      void vscode.window.showErrorMessage(`BC Deploy: ${notice.message}`);
    } else {
      void vscode.window.showInformationMessage(`BC Deploy: ${notice?.message ?? 'Environments synced.'}`);
    }
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.deployCurrentApp', async () => {
    await manager.ensureLoaded();
    const env = await pickEnvironment(manager, {
      requireCredentials: true,
      placeHolder: 'Select the environment to deploy the active extension to',
    });
    if (!env) {
      return;
    }
    const app = await pickApp(manager, {
      preferActive: true,
      placeHolder: 'Select the extension to deploy',
      allowAutoSingle: true,
    });
    if (!app) {
      return;
    }
    await manager.deployApps(env.id, [app.id]);
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.deployWorkspace', async () => {
    await manager.ensureLoaded();
    const env = await pickEnvironment(manager, {
      requireCredentials: true,
      placeHolder: 'Select the environment to deploy to',
    });
    if (!env) {
      return;
    }
    const apps = manager.getApps();
    if (apps.length === 0) {
      void vscode.window.showWarningMessage('BC Deploy: No AL projects with an app.json file were found in the workspace.');
      return;
    }
    const picks = await vscode.window.showQuickPick(
      apps.map((app) => ({
        label: app.name,
        description: `v${app.version}`,
        detail: app.publisher,
        picked: true,
        appId: app.id,
      })),
      { canPickMany: true, placeHolder: 'Select extensions to deploy. Local dependencies are included automatically.' },
    );
    if (!picks || picks.length === 0) {
      return;
    }
    await manager.deployApps(
      env.id,
      picks.map((pick) => pick.appId),
    );
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.packageWorkspace', async () => {
    if (!vscode.workspace.isTrusted) {
      throw new Error('Trust this workspace before packaging AL extensions.');
    }
    await manager.ensureLoaded();
    const apps = manager.getApps();
    if (apps.length === 0) {
      void vscode.window.showWarningMessage('BC Deploy: No AL projects with an app.json file were found in the workspace.');
      return;
    }
    const rootDir = manager.getWorkspaceRoot();
    if (!rootDir) {
      throw new Error('Open a folder that contains your AL workspace first.');
    }
    const settings = manager.getSettings();
    const outputDir = settings.packageOutputDir ? path.resolve(rootDir, settings.packageOutputDir) : undefined;
    const failures: string[] = [];
    let packaged = 0;

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'BC Deploy: Packaging extensions...' },
      async (progress) => {
        for (const app of apps) {
          progress.report({ message: app.name });
          try {
            const packagePath = await packageLocalApp(app, {
              workspaceRoot: rootDir,
              workspaceFolders: vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? [rootDir],
              outputDir,
              commandTemplate: settings.packageCommand,
              log: (line) => logger.log(`[package] ${line}`),
            });
            packaged += 1;
            logger.log(`Packaged ${app.name} ${app.version}: ${packagePath}`);
          } catch (error) {
            const message = errorText(error);
            failures.push(`${app.name}: ${firstLine(message)}`);
            logger.log(`Packaging ${app.name} failed: ${message}`);
          }
        }
      },
    );

    if (failures.length === 0) {
      void vscode.window.showInformationMessage(`BC Deploy: Packaged ${packaged} extension${packaged === 1 ? '' : 's'}. See the BC Deploy log for package paths.`);
    } else {
      const summary = `BC Deploy: Packaged ${packaged} of ${apps.length} extensions. ${failures.length} failed: ${failures[0]}`;
      const choice = await vscode.window.showWarningMessage(summary, 'Show Log');
      if (choice === 'Show Log') {
        logger.show();
      }
    }
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.incrementVersion', async (appId?: unknown) => {
    const newVersion = await manager.incrementVersionFlow(typeof appId === 'string' ? appId : undefined);
    if (newVersion) {
      void vscode.window.showInformationMessage(`BC Deploy: Version updated to ${newVersion}.`);
    }
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.checkVersions', async () => {
    const env = await pickEnvironment(manager, {
      requireCredentials: true,
      placeHolder: 'Select the environment to check versions against',
    });
    if (!env) {
      return;
    }
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `BC Deploy: Checking versions in ${env.environmentName}...` },
      () => manager.syncEnv(env.id, false),
    );
    const envState = manager.buildState().envs.find((candidate) => candidate.id === env.id);
    if (envState?.syncError) {
      throw new Error(`Could not check versions in ${env.environmentName}: ${envState.syncError}`);
    }
    const summary = await manager.getVersionSummary(env.id);
    logger.log(
      `Version check for ${env.profileName} (${env.environmentName}): ${summary.current} current, ${summary.update} can update, ${summary.notInstalled} not installed, ${summary.ahead} newer in environment, ${summary.blocked} blocked.`,
    );
    for (const detail of summary.details) {
      logger.log(
        `  ${detail.name}: local ${detail.localVersion}, installed ${detail.installedVersion ?? 'none'} (${detail.state})${
          detail.blockers.length > 0 ? ` — blocked: ${detail.blockers.join(' ')}` : ''
        }`,
      );
    }
    const message = `${env.profileName}: ${summary.current} up to date, ${summary.update} can be updated, ${summary.notInstalled} not installed, ${summary.ahead} newer in the environment, ${summary.blocked} blocked.`;
    if (summary.blocked > 0 || summary.ahead > 0) {
      const choice = await vscode.window.showWarningMessage(`BC Deploy: ${message}`, 'Open Deployment Center');
      if (choice === 'Open Deployment Center') {
        manager.openPanel();
      }
    } else {
      const choice = await vscode.window.showInformationMessage(`BC Deploy: ${message}`, 'Open Deployment Center');
      if (choice === 'Open Deployment Center') {
        manager.openPanel();
      }
    }
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.setEnvironmentSecret', async () => {
    const result = await manager.setSecretFlow();
    if (result) {
      void vscode.window.showInformationMessage(`BC Deploy: Stored the client secret for ${result.envLabel} in ${result.label}.`);
    }
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.unpublishOldVersions', async () => {
    const env = await pickEnvironment(manager, {
      requireCredentials: true,
      placeHolder: 'Select the environment to clean up',
    });
    if (!env) {
      return;
    }
    const app = await pickApp(manager, {
      preferActive: false,
      placeHolder: 'Select the extension whose old versions should be unpublished',
    });
    if (!app) {
      return;
    }
    const result = await manager.unpublishOldFlow(env.id, app.id);
    if (!result) {
      return;
    }
    if (result.warnings.length > 0 && result.unpublishedVersions.length === 0) {
      const choice = await vscode.window.showWarningMessage(
        `BC Deploy: No versions were unpublished for ${app.name}. ${firstLine(result.warnings[0])}`,
        'Show Log',
      );
      if (choice === 'Show Log') {
        logger.show();
      }
    } else if (result.warnings.length > 0) {
      const choice = await vscode.window.showWarningMessage(
        `BC Deploy: Unpublished ${result.unpublishedVersions.join(', ')} for ${app.name}. ${result.warnings.length} version(s) could not be unpublished.`,
        'Show Log',
      );
      if (choice === 'Show Log') {
        logger.show();
      }
    } else if (result.unpublishedVersions.length > 0) {
      void vscode.window.showInformationMessage(
        `BC Deploy: Unpublished ${result.unpublishedVersions.join(', ')} for ${app.name}.`,
      );
    } else {
      void vscode.window.showInformationMessage(`BC Deploy: No earlier non-installed versions of ${app.name} were found.`);
    }
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.scaffoldWorkspace', async () => {
    const result = await manager.scaffoldFlow();
    const message = result.launchCreated
      ? 'BC Deploy: Created a sample .vscode/launch.json and .env.bcdeploy.example. Copy the example to .env.bcdeploy and fill in your credentials.'
      : 'BC Deploy: Existing .vscode/launch.json was not changed. Added .env.bcdeploy.example if it was missing. Add your environments to launch.json.';
    void vscode.window.showInformationMessage(message);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(result.launchPath));
    await vscode.window.showTextDocument(document, { preview: false });
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.exportHistory', async () => {
    await manager.ensureLoaded();
    interface ScopePick extends vscode.QuickPickItem {
      envId: string;
    }
    interface FormatPick extends vscode.QuickPickItem {
      format: 'json' | 'csv';
    }
    const scopePicks: ScopePick[] = [
      {
        label: 'All environments',
        description: 'Deployment runs and version changes for every environment',
        envId: '',
      },
      ...manager.getEnvironments().map((env) => ({
        label: env.profileName,
        description: env.environmentName,
        envId: env.id,
      })),
    ];
    const scope = await vscode.window.showQuickPick(scopePicks, {
      placeHolder: 'Select the environments to export history for',
    });
    if (!scope) {
      return;
    }
    const formatPicks: FormatPick[] = [
      {
        label: 'JSON',
        description: 'Deployment runs with step timings and version changes',
        format: 'json',
      },
      { label: 'CSV', description: 'Version changes only, one row per change', format: 'csv' },
    ];
    const format = await vscode.window.showQuickPick(formatPicks, {
      placeHolder: 'Select the export format',
    });
    if (!format) {
      return;
    }
    const savedPath = await manager.exportHistoryFlow(scope.envId || undefined, format.format);
    if (savedPath) {
      void vscode.window.showInformationMessage('BC Deploy: Deployment history exported.');
    }
  });

  registerSafe(context, loggerAdapter, 'bcDeploy.showLog', () => {
    logger.show();
  });

  registrations.push(...context.subscriptions.splice(before));
  return registrations;
}
