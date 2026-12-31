import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { ensureGitignoreEntry } from './secrets';

const SAMPLE_LAUNCH = {
  version: '0.2.0',
  configurations: [
    {
      name: 'Sandbox',
      type: 'al',
      request: 'launch',
      environmentType: 'Sandbox',
      environmentName: 'sandbox',
      bcDeploy: {
        tenantId: '${env:BC_SANDBOX_TENANT_ID}',
        clientId: '${env:BC_SANDBOX_CLIENT_ID}',
        clientSecret: '${env:BC_SANDBOX_CLIENT_SECRET}',
      },
    },
    {
      name: 'Production',
      type: 'al',
      request: 'launch',
      environmentType: 'Production',
      environmentName: 'production',
      bcDeploy: {
        tenantId: '${env:BC_PRODUCTION_TENANT_ID}',
        clientId: '${env:BC_PRODUCTION_CLIENT_ID}',
        clientSecret: '${env:BC_PRODUCTION_CLIENT_SECRET}',
      },
    },
  ],
};

const SAMPLE_ENV_EXAMPLE = `# Copy this file to .env.bcdeploy and fill in the real values.
# .env.bcdeploy is ignored by Git. Never commit client secrets.
#
# Each environment can use its own Microsoft Entra app registration (client ID and secret).
# The Admin Center API needs AdminCenter.ReadWrite.All with admin consent.
# To unpublish old versions, also grant Automation.ReadWrite.All.
#
# The sample launch.json references these variables. You can also omit the bcDeploy
# block from a launch configuration and use BCDEPLOY_<ENVKEY>_CLIENT_ID,
# BCDEPLOY_<ENVKEY>_CLIENT_SECRET, and BCDEPLOY_<ENVKEY>_TENANT_ID instead.

BC_SANDBOX_TENANT_ID=00000000-0000-0000-0000-000000000000
BC_SANDBOX_CLIENT_ID=00000000-0000-0000-0000-000000000000
BC_SANDBOX_CLIENT_SECRET=replace-me

BC_PRODUCTION_TENANT_ID=00000000-0000-0000-0000-000000000000
BC_PRODUCTION_CLIENT_ID=00000000-0000-0000-0000-000000000000
BC_PRODUCTION_CLIENT_SECRET=replace-me
`;

export interface ScaffoldResult {
  launchPath: string;
  launchCreated: boolean;
  envExamplePath: string;
  envExampleCreated: boolean;
  gitignoreUpdated: boolean;
}

/**
 * Creates a sample launch.json only when none exists, creates .env.bcdeploy.example,
 * and adds .env.bcdeploy to .gitignore. Never overwrites an existing launch.json or env file.
 */
export async function scaffoldWorkspace(rootDir: string): Promise<ScaffoldResult> {
  const vscodeDir = path.join(rootDir, '.vscode');
  const launchPath = path.join(vscodeDir, 'launch.json');
  let launchCreated = false;
  try {
    await fs.access(launchPath);
  } catch {
    await fs.mkdir(vscodeDir, { recursive: true });
    await fs.writeFile(launchPath, `${JSON.stringify(SAMPLE_LAUNCH, null, 2)}\n`, 'utf8');
    launchCreated = true;
  }

  const envExamplePath = path.join(rootDir, '.env.bcdeploy.example');
  let envExampleCreated = false;
  try {
    await fs.access(envExamplePath);
  } catch {
    await fs.writeFile(envExamplePath, SAMPLE_ENV_EXAMPLE, { encoding: 'utf8', mode: 0o644 });
    envExampleCreated = true;
  }

  const gitignoreUpdated = await ensureGitignoreEntry(rootDir, '.env.bcdeploy');

  return { launchPath, launchCreated, envExamplePath, envExampleCreated, gitignoreUpdated };
}
