import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import AdmZip from 'adm-zip';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import type { AppDependency, LocalApp } from './types';
import { isValidVersion } from './version';

const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', 'out', 'bin', 'obj', 'coverage']);
const MAX_APP_SCAN_DEPTH = 6;

function shouldSkipDirectory(name: string): boolean {
  return name.startsWith('.') || SKIP_DIRECTORIES.has(name);
}

interface ParseManifestResult {
  app?: LocalApp;
  warning?: string;
}

function parseAppManifest(content: string, manifestPath: string, workspaceFolder: string): ParseManifestResult {
  const errors: ParseError[] = [];
  const raw: unknown = parseJsonc(content, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length > 0 || typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { warning: `Skipped ${manifestPath}: it is not valid JSON.` };
  }
  const data = raw as Record<string, unknown>;
  const readText = (key: string): string => (typeof data[key] === 'string' ? (data[key] as string).trim() : '');
  const id = readText('id');
  const name = readText('name');
  const publisher = readText('publisher');
  const version = readText('version');

  if (!id || !name || !publisher) {
    return { warning: `Skipped ${manifestPath}: id, name, and publisher are required.` };
  }
  if (!isValidVersion(version)) {
    return { warning: `Skipped ${manifestPath}: version '${version}' is not a four-part version.` };
  }

  const dependencies: AppDependency[] = [];
  if (Array.isArray(data.dependencies)) {
    for (const entry of data.dependencies) {
      if (typeof entry !== 'object' || entry === null) {
        continue;
      }
      const dep = entry as Record<string, unknown>;
      const depId = typeof dep.id === 'string' ? dep.id.trim() : '';
      if (!depId) {
        continue;
      }
      dependencies.push({
        id: depId,
        name: typeof dep.name === 'string' && dep.name.trim() ? dep.name.trim() : undefined,
        publisher: typeof dep.publisher === 'string' && dep.publisher.trim() ? dep.publisher.trim() : undefined,
        version: typeof dep.version === 'string' && dep.version.trim() ? dep.version.trim() : undefined,
      });
    }
  }

  return {
    app: {
      id,
      name,
      publisher,
      version,
      projectDir: path.dirname(manifestPath),
      manifestPath,
      workspaceFolder,
      dependencies,
      description: typeof data.description === 'string' && data.description.trim() ? data.description.trim() : undefined,
    },
  };
}

async function scanForApps(
  directory: string,
  workspaceFolder: string,
  depth: number,
  apps: LocalApp[],
  warnings: string[],
): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }

  const manifestEntry = entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === 'app.json');
  if (manifestEntry) {
    const manifestPath = path.join(directory, manifestEntry.name);
    try {
      const content = await fs.readFile(manifestPath, 'utf8');
      const parsed = parseAppManifest(content, manifestPath, workspaceFolder);
      if (parsed.app) {
        apps.push(parsed.app);
      } else if (parsed.warning) {
        warnings.push(parsed.warning);
      }
    } catch (error) {
      warnings.push(`Could not read ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    // An AL project is a leaf in the workspace scan. Nested test apps are not deployed as workspace extensions.
    return;
  }

  if (depth >= MAX_APP_SCAN_DEPTH) {
    return;
  }

  const directories = entries
    .filter((entry) => entry.isDirectory() && !shouldSkipDirectory(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));

  for (const child of directories) {
    await scanForApps(path.join(directory, child), workspaceFolder, depth + 1, apps, warnings);
  }
}

/** Finds AL projects by scanning workspace folders for app.json files. */
export async function discoverLocalApps(workspaceFolders: string[]): Promise<{ apps: LocalApp[]; warnings: string[] }> {
  const apps: LocalApp[] = [];
  const warnings: string[] = [];
  const seenManifests = new Set<string>();

  for (const folder of workspaceFolders) {
    const found: LocalApp[] = [];
    await scanForApps(folder, folder, 0, found, warnings);
    for (const app of found) {
      const key = path.resolve(app.manifestPath);
      if (!seenManifests.has(key)) {
        seenManifests.add(key);
        apps.push(app);
      }
    }
  }

  apps.sort((left, right) => left.name.localeCompare(right.name) || left.projectDir.localeCompare(right.projectDir));
  return { apps, warnings };
}

/** Returns the app whose project folder contains the given file, choosing the deepest project. */
export function findAppForFile(apps: LocalApp[], filePath: string): LocalApp | undefined {
  const target = path.resolve(filePath);
  let match: LocalApp | undefined;
  for (const app of apps) {
    const relative = path.relative(path.resolve(app.projectDir), target);
    if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
      if (!match || app.projectDir.length > match.projectDir.length) {
        match = app;
      }
    }
  }
  return match;
}

/** Finds a shallow .al file to activate so the AL extension targets the right workspace folder. */
export async function findAlSourceFile(projectDir: string): Promise<string | undefined> {
  const candidates: string[] = [];

  async function walk(directory: string, depth: number): Promise<void> {
    if (depth > 3) {
      return;
    }
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.al')) {
        candidates.push(path.join(directory, entry.name));
      }
    }
    if (candidates.length > 0) {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !shouldSkipDirectory(entry.name)) {
        await walk(path.join(directory, entry.name), depth + 1);
        if (candidates.length > 0) {
          return;
        }
      }
    }
  }

  await walk(projectDir, 0);
  return candidates.sort((left, right) => left.length - right.length || left.localeCompare(right))[0];
}

export interface AppPackageInfo {
  id?: string;
  name?: string;
  publisher?: string;
  version?: string;
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function readXmlTag(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<(?:[A-Za-z0-9_]+:)?${tag}>([^<]+)</(?:[A-Za-z0-9_]+:)?${tag}>`, 'i').exec(xml);
  return match ? unescapeXml(match[1].trim()) : undefined;
}

/** Reads identity metadata from a compiled AL .app package (a ZIP with NavxManifest.xml). */
export function readAppPackageInfo(appPath: string): AppPackageInfo | undefined {
  try {
    const zip = new AdmZip(appPath);
    const entries = zip.getEntries();
    const manifest = entries.find((entry) => /(^|\/)navxmanifest\.xml$/i.test(entry.entryName));
    if (manifest) {
      const xml = manifest.getData().toString('utf8');
      return {
        id: readXmlTag(xml, 'AppId'),
        name: readXmlTag(xml, 'Name'),
        publisher: readXmlTag(xml, 'Publisher'),
        version: readXmlTag(xml, 'Version'),
      };
    }
    const symbol = entries.find((entry) => /(^|\/)symbolreference\.json$/i.test(entry.entryName));
    if (symbol) {
      const data = JSON.parse(symbol.getData().toString('utf8')) as Record<string, unknown>;
      return {
        id: typeof data.AppId === 'string' ? data.AppId : undefined,
        name: typeof data.Name === 'string' ? data.Name : undefined,
        publisher: typeof data.Publisher === 'string' ? data.Publisher : undefined,
        version: typeof data.Version === 'string' ? data.Version : undefined,
      };
    }
  } catch {
    // Not a readable .app package.
  }
  return undefined;
}

function normalizeId(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/** True when the compiled package has the same app ID and version as the local project. */
export function packageMatchesApp(info: AppPackageInfo | undefined, app: LocalApp): boolean {
  if (!info) {
    return false;
  }
  const idMatches = info.id ? normalizeId(info.id) === normalizeId(app.id) : false;
  const versionMatches = info.version ? info.version.trim() === app.version.trim() : false;
  return idMatches && versionMatches;
}
