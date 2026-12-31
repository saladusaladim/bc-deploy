import { parse as parseJsonc } from 'jsonc-parser';
import type { EnvironmentConfig } from './types';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function pickText(...values: unknown[]): string | undefined {
  for (const value of values) {
    const result = text(value);
    if (result !== undefined) {
      return result;
    }
  }
  return undefined;
}

/** Builds the uppercase key part used in default credential variable names. */
export function normalizeEnvKey(input: string): string {
  const normalized = input
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  return normalized || 'DEFAULT';
}

export function defaultCredentialVar(prefix: 'CLIENT_ID' | 'CLIENT_SECRET' | 'TENANT_ID', envKey: string): string {
  return `BCDEPLOY_${envKey}_${prefix}`;
}

interface ExtractedFields {
  profileName: string;
  environmentName: string;
  environmentType?: string;
  envKey: string;
  tenantIdRef?: string;
  tenantIdVar?: string;
  clientIdRef?: string;
  clientIdVar?: string;
  secretRef?: string;
  secretVar?: string;
}

function extractFields(config: UnknownRecord, fallbackName: string): ExtractedFields | undefined {
  const nested = isRecord(config.bcDeploy) ? config.bcDeploy : {};
  const environmentName = pickText(
    nested.environmentName,
    config.environmentName,
    typeof config.environment === 'string' ? config.environment : undefined,
  );
  if (!environmentName) {
    return undefined;
  }

  const profileName = pickText(config.name, nested.name, environmentName) ?? fallbackName;
  const environmentType = pickText(nested.environmentType, config.environmentType);
  const envKey = normalizeEnvKey(
    pickText(nested.envKey, nested.credentialKey, config.envKey, config.credentialKey, environmentName) ?? environmentName,
  );

  return {
    profileName,
    environmentName,
    environmentType,
    envKey,
    tenantIdRef: pickText(nested.tenantId, config.tenantId, config.aadTenantId, config.environmentTenantId, config.tenant),
    tenantIdVar: pickText(nested.tenantIdVar, config.tenantIdVar),
    clientIdRef: pickText(nested.clientId, config.clientId),
    clientIdVar: pickText(nested.clientIdVar, config.clientIdVar),
    secretRef: pickText(nested.clientSecret, config.clientSecret),
    secretVar: pickText(nested.clientSecretVar, config.clientSecretEnv, config.clientSecretVar),
  };
}

function makeSpec(
  fields: ExtractedFields,
  base: Pick<EnvironmentConfig, 'id' | 'workspaceFolder' | 'source' | 'sourceFile'>,
): EnvironmentConfig {
  return {
    ...base,
    profileName: fields.profileName,
    environmentName: fields.environmentName,
    environmentType: fields.environmentType,
    envKey: fields.envKey,
    tenantIdRef: fields.tenantIdRef,
    tenantIdVar: fields.tenantIdVar,
    clientIdRef: fields.clientIdRef,
    clientIdVar: fields.clientIdVar,
    secretRef: fields.secretRef,
    secretVar: fields.secretVar,
    credentialIssues: [],
    credentialWarnings: [],
  };
}

/**
 * Extracts deployable environments from launch.json text.
 * Configurations with an `environmentName` are included. Non-AL configurations without one are ignored.
 */
export function parseLaunchEnvironments(
  launchJsonText: string,
  sourceFile: string,
  workspaceFolder: string,
): EnvironmentConfig[] {
  let parsed: unknown;
  try {
    parsed = parseJsonc(launchJsonText, [], { allowTrailingComma: true, disallowComments: false });
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.configurations)) {
    return [];
  }

  const environments: EnvironmentConfig[] = [];
  const seenIds = new Map<string, number>();

  parsed.configurations.forEach((entry, index) => {
    if (!isRecord(entry)) {
      return;
    }
    const type = text(entry.type)?.toLowerCase();
    if (type && type !== 'al' && type !== 'bcdeploy') {
      return;
    }
    const fields = extractFields(entry, `Environment ${index + 1}`);
    if (!fields) {
      return;
    }
    const baseId = `launch::${workspaceFolder}::${fields.profileName}`;
    const count = (seenIds.get(baseId) ?? 0) + 1;
    seenIds.set(baseId, count);
    const id = count === 1 ? baseId : `${baseId}#${count}`;
    environments.push(
      makeSpec(fields, {
        id,
        workspaceFolder,
        source: 'launch',
        sourceFile,
      }),
    );
  });

  return environments;
}

/** Builds environment specs from the `bcDeploy.environments` setting. */
export function parseSettingsEnvironments(entries: unknown, workspaceFolder: string): EnvironmentConfig[] {
  if (!Array.isArray(entries)) {
    return [];
  }
  const environments: EnvironmentConfig[] = [];
  entries.forEach((entry, index) => {
    if (!isRecord(entry)) {
      return;
    }
    const fields = extractFields(entry, `Environment ${index + 1}`);
    if (!fields) {
      return;
    }
    environments.push(
      makeSpec(fields, {
        id: `settings::${index}::${fields.profileName}`,
        workspaceFolder,
        source: 'settings',
      }),
    );
  });
  return environments;
}
