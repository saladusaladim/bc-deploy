import { exec } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { findAlSourceFile, packageMatchesApp, readAppPackageInfo } from '../core/apps';
import { normalizeAppId } from '../core/dependencies';
import type { LocalApp } from '../core/types';

const SEARCH_SKIP_DIRECTORIES = new Set(['node_modules', '.git', '.snapshots', 'coverage']);
const MAX_SEARCH_DEPTH = 6;

export interface PackageContext {
  workspaceRoot: string;
  workspaceFolders: string[];
  outputDir?: string;
  commandTemplate?: string;
  log: (line: string) => void;
}

interface FoundPackage {
  filePath: string;
  mtimeMs: number;
}

function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function isDirectory(candidate: string): Promise<boolean> {
  try {
    return (await fs.stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

async function collectAppPackages(roots: string[], sinceMs: number): Promise<FoundPackage[]> {
  const resolvedRoots: string[] = [];
  for (const root of roots.map((value) => path.resolve(value))) {
    if (!resolvedRoots.some((existing) => normalizeForCompare(existing) === normalizeForCompare(root))) {
      resolvedRoots.push(root);
    }
  }
  // Drop roots that are inside another root to avoid scanning the same tree twice.
  const outerRoots = resolvedRoots.filter(
    (root, index) =>
      !resolvedRoots.some((other, otherIndex) => {
        if (index === otherIndex) {
          return false;
        }
        const relative = path.relative(other, root);
        return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
      }),
  );

  const found: FoundPackage[] = [];
  const seen = new Set<string>();
  let visitedFiles = 0;

  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > MAX_SEARCH_DEPTH || found.length > 500 || visitedFiles > 6000) {
      return;
    }
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.app')) {
        const filePath = path.join(directory, entry.name);
        const key = normalizeForCompare(filePath);
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        visitedFiles += 1;
        try {
          const stats = await fs.stat(filePath);
          if (stats.mtimeMs >= sinceMs - 3000) {
            found.push({ filePath, mtimeMs: stats.mtimeMs });
          }
        } catch {
          // Ignore files that disappear during the scan.
        }
      }
    }
    if (depth >= MAX_SEARCH_DEPTH) {
      return;
    }
    const directories = entries
      .filter((entry) => entry.isDirectory() && !SEARCH_SKIP_DIRECTORIES.has(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
    for (const child of directories) {
      await walk(path.join(directory, child), depth + 1);
    }
  };

  for (const root of outerRoots) {
    await walk(root, 0);
  }
  return found.sort((left, right) => right.mtimeMs - left.mtimeMs);
}

async function locateFreshPackage(app: LocalApp, roots: string[], sinceMs: number): Promise<string | undefined> {
  const candidates = await collectAppPackages(roots, sinceMs);
  for (const candidate of candidates) {
    const info = readAppPackageInfo(candidate.filePath);
    if (packageMatchesApp(info, app)) {
      return candidate.filePath;
    }
  }
  return undefined;
}

function expandCommand(template: string, app: LocalApp, context: PackageContext, outputDir: string): string {
  const replacements: Record<string, string> = {
    '${projectDir}': app.projectDir,
    '${appName}': app.name,
    '${appId}': app.id,
    '${appVersion}': app.version,
    '${outputDir}': outputDir,
    '${workspaceRoot}': context.workspaceRoot,
  };
  let result = template;
  for (const [token, value] of Object.entries(replacements)) {
    result = result.split(token).join(value);
  }
  return result;
}

async function runPackageCommand(app: LocalApp, context: PackageContext, outputDir: string, commandTemplate: string): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    throw new Error('Trust this workspace before BC Deploy runs the configured packaging command.');
  }
  const command = expandCommand(commandTemplate, app, context, outputDir);
  context.log(`Running package command for ${app.name}: ${command}`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BCDEPLOY_PROJECT_DIR: app.projectDir,
    BCDEPLOY_APP_ID: app.id,
    BCDEPLOY_APP_NAME: app.name,
    BCDEPLOY_APP_VERSION: app.version,
    BCDEPLOY_OUTPUT_DIR: outputDir,
    BCDEPLOY_WORKSPACE_ROOT: context.workspaceRoot,
  };

  await new Promise<void>((resolve, reject) => {
    exec(
      command,
      {
        cwd: app.projectDir,
        env,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const output = `${stdout ?? ''}${stderr ?? ''}`.trim();
        if (output) {
          for (const line of output.split(/\r?\n/).slice(-80)) {
            context.log(`  ${line}`);
          }
        }
        if (error) {
          const tail = output ? `\n${output.split(/\r?\n/).slice(-12).join('\n')}` : '';
          reject(new Error(`Packaging command failed for ${app.name}: ${error.message}${tail}`));
        } else {
          resolve();
        }
      },
    );
  });
}

async function runBuiltInAlPackage(app: LocalApp, context: PackageContext, outputDir: string): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    throw new Error('Trust this workspace before packaging AL extensions.');
  }
  const alExtension = vscode.extensions.getExtension('ms-dynamics-smb.al');
  if (!alExtension) {
    throw new Error(
      'The AL Language extension (ms-dynamics-smb.al) is required for built-in packaging. Install it, or set "bcDeploy.package.command".',
    );
  }

  const workspaceFolder = context.workspaceFolders.find(
    (folder) => normalizeForCompare(folder) === normalizeForCompare(app.projectDir),
  );
  if (!workspaceFolder) {
    throw new Error(
      `The built-in AL packager can only target a project that is a workspace folder root. Add '${app.projectDir}' as a workspace folder in a multi-root workspace, or set "bcDeploy.package.command".`,
    );
  }

  const sourceFile = (await findAlSourceFile(app.projectDir)) ?? app.manifestPath;
  await vscode.window.showTextDocument(vscode.Uri.file(sourceFile), { preview: true, preserveFocus: false });
  // Give the AL language server a moment to make this workspace folder the active project.
  await delay(250);

  let result: unknown;
  try {
    result = await vscode.commands.executeCommand('al.package');
  } catch (error) {
    throw new Error(
      `AL packaging failed for ${app.name}: ${error instanceof Error ? error.message : String(error)}. Check the AL output for build errors.`,
    );
  }
  if (result && typeof result === 'object' && 'success' in result && (result as { success?: unknown }).success === false) {
    const message = (result as { error?: unknown }).error;
    throw new Error(`AL packaging failed for ${app.name}: ${typeof message === 'string' && message ? message : 'Unknown build error'}`);
  }
  context.log(`AL package command completed for ${app.name}; looking for ${app.id} ${app.version} in ${outputDir}.`);
}

/**
 * Packages one local AL project and returns the absolute path of the matching .app file.
 * Uses bcDeploy.package.command when configured; otherwise runs the AL extension's Package command.
 */
export async function packageLocalApp(app: LocalApp, context: PackageContext): Promise<string> {
  const outputDir = context.outputDir ? path.resolve(context.outputDir) : app.projectDir;
  await fs.mkdir(outputDir, { recursive: true });

  const commandTemplate = context.commandTemplate?.trim();
  const sinceMs = Date.now();

  if (commandTemplate) {
    await runPackageCommand(app, context, outputDir, commandTemplate);
  } else {
    await runBuiltInAlPackage(app, context, outputDir);
  }

  const searchRoots = [
    outputDir,
    app.projectDir,
    ...context.workspaceFolders,
    path.dirname(app.projectDir),
  ].filter((root): root is string => Boolean(root));
  const uniqueRoots = searchRoots.filter(
    (root, index) => searchRoots.findIndex((other) => normalizeForCompare(other) === normalizeForCompare(root)) === index,
  );

  const found = await locateFreshPackage(app, uniqueRoots, sinceMs);
  if (found) {
    context.log(`Located package for ${app.name} ${app.version}: ${found}`);
    return found;
  }

  // Built-in AL packaging can copy a previously built package; retry without the timestamp filter only in the output folder.
  if (!commandTemplate && outputDir !== app.projectDir && (await isDirectory(outputDir))) {
    const candidates = await collectAppPackages([outputDir], 0);
    for (const candidate of candidates) {
      if (packageMatchesApp(readAppPackageInfo(candidate.filePath), app)) {
        context.log(`Located package for ${app.name} ${app.version}: ${candidate.filePath}`);
        return candidate.filePath;
      }
    }
  }

  throw new Error(
    `The packager finished for ${app.name}, but no fresh .app package matching app ID ${app.id} and version ${app.version} was found. Check the build output, or set "bcDeploy.package.command" and optionally "bcDeploy.package.outputDir".`,
  );
}

export function packageAppKey(app: LocalApp): string {
  return `${normalizeAppId(app.id)}@${app.version}`;
}
