import * as vscode from 'vscode';
import { registerCommands } from './host/commands';
import { DashboardManager } from './host/dashboard';
import { OutputLogger } from './host/output';

export function activate(context: vscode.ExtensionContext): void {
  const logger = new OutputLogger();
  const manager = new DashboardManager(context, logger);

  context.subscriptions.push(logger, manager);
  context.subscriptions.push(...manager.register());
  context.subscriptions.push(...registerCommands(context, manager, logger));

  let reloadTimer: NodeJS.Timeout | undefined;
  const scheduleReload = (): void => {
    if (reloadTimer) {
      clearTimeout(reloadTimer);
    }
    reloadTimer = setTimeout(() => {
      reloadTimer = undefined;
      void manager.handleFilesChanged();
    }, 500);
  };

  const watchers = [
    vscode.workspace.createFileSystemWatcher('**/.vscode/launch.json'),
    vscode.workspace.createFileSystemWatcher('**/app.json'),
    vscode.workspace.createFileSystemWatcher('**/.env*'),
  ];
  for (const watcher of watchers) {
    context.subscriptions.push(
      watcher,
      watcher.onDidChange(scheduleReload),
      watcher.onDidCreate(scheduleReload),
      watcher.onDidDelete(scheduleReload),
    );
  }

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('bcDeploy')) {
        void manager.handleConfigurationChanged();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      scheduleReload();
    }),
    {
      dispose: () => {
        if (reloadTimer) {
          clearTimeout(reloadTimer);
          reloadTimer = undefined;
        }
      },
    },
  );

  logger.log('BC Deploy activated. Open the Deployment Center from the activity bar or the command palette.');
}

export function deactivate(): void {
  // Resources are registered in context.subscriptions and disposed by VS Code.
}
