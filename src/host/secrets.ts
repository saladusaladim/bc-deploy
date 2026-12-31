import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { parseDotenv, upsertDotenv } from '../core/dotenv';
import { defaultCredentialVar } from '../core/launchConfig';
import type { EnvironmentConfig } from '../core/types';

export interface SecretStorageLike {
  get(key: string): Thenable<string | undefined> | Promise<string | undefined>;
  store(key: string, value: string): Thenable<void> | Promise<void>;
}

export interface StoreSecretOptions {
  rootDir: string;
  defaultEnvFile: string;
  defaultEnvFileLabel: string;
  secretStorage: SecretStorageLike;
}

export interface StoreSecretResult {
  kind: 'dotenv' | 'secretStorage';
  label: string;
  filePath?: string;
  variable?: string;
  storageKey?: string;
}

export function resolveSecretsFile(rootDir: string, setting: string): string {
  const value = setting?.trim() || '.env.bcdeploy';
  return path.isAbsolute(value) ? value : path.resolve(rootDir, value);
}

export function envFileLabel(rootDir: string, filePath: string): string {
  const relative = path.relative(rootDir, filePath);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    return relative.split(path.sep).join('/');
  }
  return path.basename(filePath);
}

export async function readEnvFile(filePath: string): Promise<Record<string, string> | undefined> {
  try {
    return parseDotenv(await fs.readFile(filePath, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Adds an entry to .gitignore once, keeping existing content and line endings. */
export async function ensureGitignoreEntry(rootDir: string, entry: string): Promise<boolean> {
  const gitignorePath = path.join(rootDir, '.gitignore');
  const normalizedEntry = entry.replace(/\\/g, '/');
  let existing = '';
  try {
    existing = await fs.readFile(gitignorePath, 'utf8');
  } catch {
    existing = '';
  }
  const lines = existing.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes(normalizedEntry)) {
    return false;
  }
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  let next = existing;
  if (next.length > 0 && !next.endsWith('\n')) {
    next += eol;
  }
  next += `${normalizedEntry}${eol}`;
  await fs.writeFile(gitignorePath, next, 'utf8');
  return true;
}

/**
 * Stores one environment secret. The secret value is written only to .env.bcdeploy, another configured
 * env file, or VS Code SecretStorage. It is never logged or returned to the webview.
 */
export async function storeEnvironmentSecret(
  env: EnvironmentConfig,
  rawSecret: string,
  options: StoreSecretOptions,
): Promise<StoreSecretResult> {
  const secret = rawSecret.trim();
  if (!secret) {
    throw new Error('The secret cannot be empty.');
  }

  if (env.secretStorageKey) {
    await options.secretStorage.store(env.secretStorageKey, secret);
    return {
      kind: 'secretStorage',
      label: `VS Code SecretStorage (${env.secretStorageKey})`,
      storageKey: env.secretStorageKey,
    };
  }

  if (env.secretFromLiteral) {
    throw new Error(
      `The environment '${env.profileName}' reads its secret from a literal value in launch configuration. Replace it with \${env:BC_${env.envKey}_CLIENT_SECRET} or add "clientSecretVar" so BC Deploy can store it in .env.bcdeploy.`,
    );
  }

  const variable =
    env.secretEnvVar ?? env.secretVar ?? defaultCredentialVar('CLIENT_SECRET', env.envKey);
  const targetFile = env.secretEnvFile ?? options.defaultEnvFile;
  let existing = '';
  try {
    existing = await fs.readFile(targetFile, 'utf8');
  } catch {
    existing = '';
  }

  const next = upsertDotenv(existing, variable, secret);
  await fs.mkdir(path.dirname(targetFile), { recursive: true });
  await fs.writeFile(targetFile, next, { encoding: 'utf8', mode: 0o600 });
  try {
    await fs.chmod(targetFile, 0o600);
  } catch {
    // Windows and some file systems do not support POSIX modes.
  }

  const relative = path.relative(options.rootDir, targetFile);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    await ensureGitignoreEntry(options.rootDir, relative.split(path.sep).join('/'));
  }

  const label = `${envFileLabel(options.rootDir, targetFile)} (${variable})`;
  return { kind: 'dotenv', label, filePath: targetFile, variable };
}
