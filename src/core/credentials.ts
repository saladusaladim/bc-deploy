import { defaultCredentialVar } from './launchConfig';
import type { EnvironmentConfig } from './types';

export interface DotenvSource {
  filePath: string;
  label: string;
  values: Record<string, string>;
}

export interface CredentialContext {
  /** .env sources in precedence order, highest first. */
  dotenvSources: DotenvSource[];
  processEnv: Record<string, string | undefined>;
  getSecret?: (key: string) => PromiseLike<string | undefined> | string | undefined;
  /** File to write when a missing secret is set from the UI or command palette. */
  defaultEnvFile: string;
  defaultEnvFileLabel: string;
}

interface LookupResult {
  value?: string;
  source?: string;
  envFile?: string;
}

interface ResolvedRef {
  value?: string;
  source?: string;
  issue?: string;
  secretStorageKey?: string;
  secretEnvVar?: string;
  secretEnvFile?: string;
  literal: boolean;
}

function findEnvValue(name: string, context: CredentialContext): LookupResult {
  for (const source of context.dotenvSources) {
    if (Object.prototype.hasOwnProperty.call(source.values, name)) {
      return { value: source.values[name], source: source.label, envFile: source.filePath };
    }
  }
  const processValue = context.processEnv[name];
  if (typeof processValue === 'string') {
    return { value: processValue, source: 'process environment' };
  }
  return {};
}

function refName(raw: string, prefix: 'env' | 'secret'): string | undefined {
  const match = new RegExp(`^\\$\\{${prefix}:([^}]+)\\}$`).exec(raw.trim());
  return match ? match[1].trim() : undefined;
}

function unresolvedExpression(raw: string): boolean {
  return /\$\{[^}]+\}/.test(raw);
}

async function resolveEnvVar(name: string, context: CredentialContext, missingMessage: string): Promise<ResolvedRef> {
  const found = findEnvValue(name, context);
  if (found.value === undefined || found.value === '') {
    return { issue: missingMessage, secretEnvVar: name, literal: false };
  }
  return { value: found.value, source: found.source, secretEnvVar: name, secretEnvFile: found.envFile, literal: false };
}

async function resolveRef(
  raw: string | undefined,
  varName: string | undefined,
  context: CredentialContext,
  labels: { value: string; variable: string; secret?: boolean },
): Promise<ResolvedRef> {
  if (varName) {
    return resolveEnvVar(varName, context, `${labels.value} is not set. Add ${varName} to ${context.defaultEnvFileLabel}.`);
  }
  if (raw !== undefined) {
    const secretKey = refName(raw, 'secret');
    if (secretKey) {
      const secret = context.getSecret ? await context.getSecret(secretKey) : undefined;
      if (!secret) {
        return {
          issue: `${labels.value} is not stored in VS Code SecretStorage under '${secretKey}'. Run "BC Deploy: Set Environment Secret" to store it.`,
          secretStorageKey: secretKey,
          literal: false,
        };
      }
      return { value: secret, source: `VS Code SecretStorage (${secretKey})`, secretStorageKey: secretKey, literal: false };
    }

    const envName = refName(raw, 'env');
    if (envName) {
      return resolveEnvVar(
        envName,
        context,
        `${labels.value} is not set. Add ${envName} to ${context.defaultEnvFileLabel} or define it in the process environment.`,
      );
    }

    if (unresolvedExpression(raw)) {
      return {
        issue: `${labels.variable} uses an unsupported expression. Use \${env:NAME} or \${secret:NAME}.`,
        literal: false,
      };
    }

    return { value: raw, source: labels.secret ? 'launch configuration (literal)' : 'launch configuration', literal: true };
  }

  return { literal: false };
}

function fallbackVar(spec: EnvironmentConfig, kind: 'CLIENT_ID' | 'CLIENT_SECRET' | 'TENANT_ID'): string {
  return defaultCredentialVar(kind, spec.envKey);
}

/**
 * Resolves tenant ID, client ID, and client secret for one environment profile.
 * Different profiles can use different variables, .env files, or SecretStorage keys.
 */
export async function resolveEnvironmentCredentials(spec: EnvironmentConfig, context: CredentialContext): Promise<EnvironmentConfig> {
  const env: EnvironmentConfig = {
    ...spec,
    credentialIssues: [],
    credentialWarnings: [],
  };
  const issues: string[] = [];

  // Tenant ID
  const tenant = await resolveRef(spec.tenantIdRef, spec.tenantIdVar, context, {
    value: 'Tenant ID',
    variable: 'tenantId',
  });
  if (tenant.value) {
    env.tenantId = tenant.value;
    env.tenantIdSource = tenant.source;
  } else if (tenant.issue) {
    issues.push(tenant.issue);
  } else if (spec.tenantIdRef === undefined && spec.tenantIdVar === undefined) {
    // No tenant was configured on the environment: use the per-environment default variable.
    const varName = fallbackVar(spec, 'TENANT_ID');
    const fallback = await resolveEnvVar(
      varName,
      context,
      `Tenant ID is not set. Add tenantId to the environment in launch.json, or add ${varName} to ${context.defaultEnvFileLabel}.`,
    );
    env.tenantId = fallback.value;
    env.tenantIdSource = fallback.source;
    env.tenantIdVar = varName;
    if (fallback.issue) {
      issues.push(fallback.issue);
    }
  }

  // Client ID
  const client = await resolveRef(spec.clientIdRef, spec.clientIdVar, context, {
    value: 'Client ID',
    variable: 'clientId',
  });
  if (client.value) {
    env.clientId = client.value;
    env.clientIdSource = client.source;
  } else if (client.issue) {
    issues.push(client.issue);
  } else if (spec.clientIdRef === undefined && spec.clientIdVar === undefined) {
    // No client ID was configured on the environment: use the per-environment default variable.
    const varName = fallbackVar(spec, 'CLIENT_ID');
    const fallback = await resolveEnvVar(
      varName,
      context,
      `Client ID is not set. Add clientId to the environment in launch.json, or add ${varName} to ${context.defaultEnvFileLabel}.`,
    );
    env.clientId = fallback.value;
    env.clientIdSource = fallback.source;
    env.clientIdVar = varName;
    if (fallback.issue) {
      issues.push(fallback.issue);
    }
  }

  // Client secret
  const secret = await resolveRef(spec.secretRef, spec.secretVar, context, {
    value: 'Client secret',
    variable: 'clientSecret',
    secret: true,
  });
  if (secret.value) {
    env.clientSecret = secret.value;
    env.secretSource = secret.source;
    env.secretStorageKey = secret.secretStorageKey;
    env.secretEnvVar = secret.secretEnvVar;
    env.secretEnvFile = secret.secretEnvFile;
    env.secretFromLiteral = secret.literal;
    if (secret.literal) {
      env.credentialWarnings.push(
        'The client secret is stored directly in launch configuration. Move it to .env.bcdeploy or VS Code SecretStorage and use ${env:NAME} or ${secret:NAME}.',
      );
    }
  } else if (secret.issue || secret.secretStorageKey) {
    // An explicit reference is present but unresolved. Do not fall back to another variable.
    issues.push(secret.issue ?? 'Client secret is not set.');
    env.secretStorageKey = secret.secretStorageKey;
    env.secretEnvVar = secret.secretEnvVar;
    env.secretEnvFile = secret.secretEnvFile ?? context.defaultEnvFile;
  } else {
    const varName = fallbackVar(spec, 'CLIENT_SECRET');
    const fallback = await resolveEnvVar(
      varName,
      context,
      `Client secret is not set. Run "BC Deploy: Set Environment Secret", or add ${varName} to ${context.defaultEnvFileLabel}.`,
    );
    env.secretEnvVar = varName;
    env.secretEnvFile = fallback.secretEnvFile ?? context.defaultEnvFile;
    if (fallback.issue) {
      issues.push(fallback.issue);
    } else {
      env.clientSecret = fallback.value;
      env.secretSource = fallback.source;
    }
  }

  env.credentialIssues = [...new Set(issues)];
  return env;
}
