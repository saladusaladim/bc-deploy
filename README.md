# BC Deploy

Package and deploy Business Central per-tenant extensions (PTEs) from VS Code. BC Deploy gives you one dashboard for every extension and environment in your workspace, resolves dependencies before anything is uploaded, and deploys extensions one at a time so each dependency is installed before the next extension starts.

![BC Deploy dashboard in dark mode](docs/screenshots/dark-panel.png)

<details>
<summary>More screenshots: light mode, dependency inspector, installed apps, sidebar view</summary>

![BC Deploy dashboard in light mode](docs/screenshots/light-panel.png)

![Dependency inspector with blockers and deployment order](docs/screenshots/light-inspector.png)

![Installed apps in an environment](docs/screenshots/light-installed.png)

![Scheduled installs with blocked dependent extensions](docs/screenshots/light-scheduled.png)

![Deployment history in light mode](docs/screenshots/light-history.png)

![Deployment history in dark mode](docs/screenshots/dark-history.png)

![BC Deploy in the activity bar sidebar](docs/screenshots/light-sidebar.png)

</details>

> **Status:** version 0.1.0. The extension builds, its unit tests pass, and the dashboard was checked in a static preview harness with demo data (dark/light, editor panel and sidebar). It has **not** been run against a real Business Central tenant or inside a running VS Code extension host yet. See [Status, verified behaviour, and limitations](#status-verified-behaviour-and-limitations).

## What it does

- **Multi-environment overview**: every AL project in the workspace is compared with every Business Central environment found in `.vscode/launch.json` files (recursively) and the `bcDeploy.environments` setting.
- **Per-environment credentials**: each environment can use its own tenant ID, client ID, and client secret from `.env.bcdeploy`, VS Code SecretStorage, or the launch configuration. Secrets never reach the dashboard webview.
- **Dependency analysis**: each dependency is classified as **local** (another AL project in the workspace), **external** (installed in the environment), or **missing**. Local version requirements, outdated installed versions, missing dependencies, and dependency cycles are reported before deployment.
- **Dependency-ordered, asynchronous deployment**: local dependencies are included automatically, all needed `.app` files are packaged first, and each extension is uploaded and polled to completion before the next one starts.
- **Version checks**: apps already at the installed version are skipped; a newer installed version blocks deployment unless downgrades are allowed. Version increments are always manual.
- **Optional cleanup**: after a successful install, unpublish older versions of the same PTE that are no longer installed (off by default).
- **Scheduled installs**: list pending scheduled PTE operations for each environment, show the environment's next update window date and time, see which workspace extensions wait for them and when they can continue, and cancel pending versions through the Admin Center API.
- **Deployment history**: every finished deployment run is saved per workspace with step timings, operation IDs, errors, and cleanup results. Installed-version changes are recorded after deployments and detected on environment syncs. The **History** tab shows them per environment and exports JSON or CSV change records.
- **Dark and light themes**: the dashboard uses VS Code theme CSS variables, so it follows the active color theme.
- **Safe by default**: workspace trust is required to package, deploy, or change settings; EULA terms are confirmed before a deployment; client secrets in logs are redacted.

## Install

BC Deploy is not published to the VS Code Marketplace yet. Build the VSIX with `npm run package` (see [Development](#development)), then install it:

1. In VS Code, open Extensions (`Ctrl+Shift+X`), open the `...` menu, and choose **Install from VSIX...**. Select `bc-deploy.vsix`.
2. Reload the window. The BC Deploy icon appears in the activity bar.

Or from a terminal: `code --install-extension bc-deploy.vsix`.

## Requirements

- VS Code 1.95 or later.
- One or more AL projects with an `app.json` in the workspace.
- For the built-in packager: the AL Language extension (`ms-dynamics-smb.al`), with each AL project as a workspace folder root. For projects nested inside a workspace folder, set `bcDeploy.package.command` (see [Packaging](#packaging)).
- A Microsoft Entra app registration with the **application** permission `AdminCenter.ReadWrite.All` and admin consent granted. The app must also be authorized for the Business Central Admin Center API in the Business Central admin center.
- Optional, only for unpublishing old versions: `Automation.ReadWrite.All` application permission with admin consent, Business Central 25.4 or later, and service-to-service calls enabled for the Automation API.
- No Business Central environment or credentials are included with this repository.

## Getting started

### 1. Register the Microsoft Entra app

1. Create an app registration in Microsoft Entra ID (Azure portal → App registrations).
2. Add the application permission `AdminCenter.ReadWrite.All` (Business Central) and grant admin consent. Add `Automation.ReadWrite.All` only if you plan to unpublish old versions.
3. Create a client secret and copy the tenant ID, application (client) ID, and secret value.
4. Authorize the app for API access in the Business Central admin center.

Every environment can use a different app registration (different client ID and secret), or the same one.

### 2. Define environments in `launch.json`

Environments are read from any `.vscode/launch.json` in the workspace (up to four folder levels deep, maximum 50 files). A configuration is used when its `type` is `al` (or omitted, or `bcdeploy`) and it has an `environmentName`.

```jsonc
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Sandbox DK",
      "type": "al",
      "request": "launch",
      "environmentType": "Sandbox",
      "environmentName": "SANDBOX-DK",
      "bcDeploy": {
        "tenantId": "${env:BC_SANDBOX_TENANT_ID}",
        "clientId": "${env:BC_SANDBOX_CLIENT_ID}",
        "clientSecret": "${env:BC_SANDBOX_CLIENT_SECRET}"
      }
    },
    {
      "name": "Production EU",
      "type": "al",
      "request": "launch",
      "environmentType": "Production",
      "environmentName": "PROD-EU",
      "bcDeploy": {
        "tenantId": "${env:BC_PRODUCTION_TENANT_ID}",
        "clientId": "${env:BC_PRODUCTION_CLIENT_ID}",
        "clientSecret": "${secret:bcdeploy.prod.clientSecret}"
      }
    },
    {
      "name": "Sandbox US",
      "type": "al",
      "request": "launch",
      "environmentType": "Sandbox",
      "environmentName": "SANDBOX-US"
    }
  ]
}
```

- The `bcDeploy` block is optional. Fields can also be placed directly on the launch configuration, but `bcDeploy` keeps them out of the way of the AL debugger.
- Supported fields: `name`, `environmentType`, `envKey`, `tenantId`, `clientId`, `clientSecret`, `tenantIdVar`, `clientIdVar`, `clientSecretVar` (also accepts `clientSecretEnv` at configuration level), `credentialKey`.
- `${env:NAME}` reads a dotenv variable or process environment variable. `${secret:KEY}` reads VS Code SecretStorage.
- **Sandbox US** in the example sets no credentials, so BC Deploy looks for the default variables `BCDEPLOY_SANDBOX_US_TENANT_ID`, `BCDEPLOY_SANDBOX_US_CLIENT_ID`, and `BCDEPLOY_SANDBOX_US_CLIENT_SECRET`. The key comes from `envKey` or the environment name converted to upper snake case.
- Environments can also be defined in the `bcDeploy.environments` setting with the same fields.

Run **BC Deploy: Set Up Workspace** to create a sample `.vscode/launch.json` (only if none exists), a `.env.bcdeploy.example`, and a `.gitignore` entry for `.env.bcdeploy`.

### 3. Store the client secrets

Copy `.env.bcdeploy.example` to `.env.bcdeploy`:

```dotenv
BC_SANDBOX_TENANT_ID=00000000-0000-0000-0000-000000000000
BC_SANDBOX_CLIENT_ID=00000000-0000-0000-0000-000000000000
BC_SANDBOX_CLIENT_SECRET=replace-me

BC_PRODUCTION_TENANT_ID=00000000-0000-0000-0000-000000000000
BC_PRODUCTION_CLIENT_ID=00000000-0000-0000-0000-000000000000
BC_PRODUCTION_CLIENT_SECRET=replace-me
```

- `.env.bcdeploy` is read from the environment's workspace folder first, then the workspace root, then the process environment.
- Writing a secret from the dashboard or from **BC Deploy: Set Environment Secret** updates the key in place, keeps comments, writes the file with mode `0600` where supported, and adds the file to `.gitignore`.
- Secrets resolved from `${secret:KEY}` are stored with VS Code SecretStorage and are never written to disk by BC Deploy.
- Literal secrets in `launch.json` still work but produce a warning. Prefer `${env:NAME}` or `${secret:NAME}`.
- Resolved secrets stay in the extension host. The webview only receives booleans such as `hasClientSecret` and a description of the secret source.

Credential lookup order per field: explicit `*Var` name → literal or `${env:NAME}`/`${secret:KEY}` reference → default `BCDEPLOY_<ENVKEY>_<FIELD>` variable. An explicit reference that cannot be resolved is reported as an error and does not silently fall back.

### 4. Open the Deployment Center

Open the BC Deploy icon in the activity bar, or run **BC Deploy: Open Deployment Center** to open the full-width editor panel. Use **Sync all** to read the environments, or sync each environment card individually.

Requirements for a successful sync: complete credentials, an environment name that exists in the tenant, and the app authorized in the Business Central admin center.

## Using the dashboard

- **Metrics**: number of environments, synced environments with missing credentials, local workspace extensions, installed apps in synced environments, blocked cells, and cells ready to deploy.
- **Environments**: one card per environment with profile name, environment name, type, tenant and client ID, credential status, installed/current/ready counts, sync time, and errors. Select an environment to show its detail section.
- **Workspace extensions matrix**: rows are AL projects, columns are environments. Each cell shows one of:
  - **Current** — local version equals installed version (skipped by default).
  - **Update** — local version is newer than the installed version.
  - **Not installed** — the app is not in the environment yet.
  - **Env newer** — the installed version is newer than the local version (blocked unless downgrades are allowed).
  - **Blocked** — a blocker exists; select the cell to read the details.
- **Environment detail**: workspace apps, installed apps, and scheduled installs tabs, version comparison, blockers and warnings, dependency list, deployment plan with roles (`requested` / `dependency`), quick actions **app.json**, **Bump version**, **Deploy**, and **Unpublish old versions now**.
- **Scheduled installs**: lists pending PTE operations for the selected environment from `GET .../apps/scheduledPteOperations`: extension, target version, schedule, platform release when returned, creation time, and operation ID. The panel also shows the environment's current or next update window date and time in UTC from `GET .../settings/upgrade`, plus the selected next environment update from `GET .../updates` when one is scheduled. Each row shows the workspace extensions that depend on the scheduled app, directly or through another workspace app, and says when they can continue, with a concrete time when the environment provides one (for example, after the install runs in the next update window on 1 Jan 2027, 22:00–23:00 UTC, or in the next major update on 15 Jan 2027, 02:00 UTC). If the API returns no timing for the schedule, the text falls back to the schedule name. The inspector for a blocked dependent shows the same concrete wait, blocked deployment steps use the same wording, and **Deploy** is disabled while local dependencies are included automatically. Use **Refresh scheduled** to reload the list and **Cancel scheduled install** to cancel a pending version after a confirmation dialog. Environment cards and tabs show the number of pending scheduled installs.
- **History**: the selected environment's saved deployment runs and installed-version changes. Each run shows start and finish time, total duration, status, schedule and sync mode, error message, and every step with its duration, operation ID, version change, and cleanup result. Version changes show installed, updated, and removed apps with the time, source (Deployment or Sync), and run ID. **Export JSON** saves the environment's runs and version changes with step timings; **Export CSV** saves only the environment's version changes as one row per change. **Clear history** removes saved runs and version changes for the environment after a confirmation dialog and keeps the last installed-version snapshot, so future changes are still detected. History is saved in VS Code workspace storage, keeps the last 50 runs and 500 version changes, and contains no secrets. Past run logs are not saved; step messages, timings, and errors are.
- **Deployment progress**: the latest run stays visible with every step's status, operation ID, error message, cleanup result, and a collapsible run log.
- **Settings**: toggles for version checks, old-version cleanup, external dependency auto-install, and EULA acceptance, plus schedule and schema sync mode selectors. These write to VS Code settings for the workspace.

### Version rules

Version increments are never automatic. Use **Bump version** in the inspector or **BC Deploy: Increment Extension Version** and choose major, minor, build, or revision. The command updates `version` in `app.json` while keeping formatting. Optionally, `bcDeploy.version.askBeforeDeploy` offers to bump the version before deploying when the environment already has the same or a newer version.

With `bcDeploy.version.checkEnvironment` enabled:

- **Current** apps are skipped.
- **Update** and **Not installed** apps deploy.
- **Env newer** apps are blocked unless `bcDeploy.version.allowDowngrade` is enabled, in which case the run continues with a warning.

With the check disabled, every selected app and its included local dependencies is deployed regardless of version.

### Dependencies

Dependencies come from `dependencies` in each `app.json`.

| Dependency kind | Meaning | When satisfied | When not satisfied |
| --- | --- | --- | --- |
| Local | Another AL project in the workspace | The local project is in the deployment plan and its version meets the required version | Blocked before packaging; cycles are blocked |
| External | Not local, installed in the environment | Installed version meets the required version | With auto-install on: warning, and Business Central is asked to install or update needed dependencies. With auto-install off: blocked |
| Missing | Not local and not installed | — | Same as an unsatisfied external dependency |

- Local dependencies are included automatically and deployed before the apps that need them. Disable `bcDeploy.deploy.includeLocalDependencies` to deploy only the selected apps; then local dependencies are checked against the installed versions instead.
- After each install operation succeeds, BC Deploy re-checks that every local dependency is installed at the required version (using the operation's target version, or the local version when the API does not return one) before uploading the dependent extension.

### Packaging

- If `bcDeploy.package.command` is set, BC Deploy runs that shell command with the project folder as the working directory. Placeholders: `${projectDir}`, `${appName}`, `${appId}`, `${appVersion}`, `${outputDir}`, `${workspaceRoot}`. The same values are available as `BCDEPLOY_PROJECT_DIR`, `BCDEPLOY_APP_NAME`, `BCDEPLOY_APP_ID`, `BCDEPLOY_APP_VERSION`, `BCDEPLOY_OUTPUT_DIR`, and `BCDEPLOY_WORKSPACE_ROOT`.
- Otherwise BC Deploy runs the AL extension's `al.package` command. This only works when the AL project is a workspace folder root; in a single-folder or nested workspace, set `bcDeploy.package.command` or add the project as a workspace folder.
- The package must be a fresh `.app` whose manifest app ID and version match the local `app.json`. BC Deploy reads `NavxManifest.xml` (or `SymbolReference.json`) inside the package to verify this.
- All apps in the plan are packaged before the first upload. A build failure stops the run before anything is uploaded.
- Packages larger than 50 MB, empty packages, and empty files are rejected.
- `bcDeploy.package.outputDir` controls where the command writes packages and where BC Deploy searches first. Without a custom command, leave it empty to search the project folder and workspace.

### Deployment sequence

1. Build the dependency-ordered plan and reject cycles.
2. Require EULA acceptance. Unless `bcDeploy.deploy.acceptIsvEula` is enabled, a modal dialog asks you to confirm the ISV end-user license terms and Microsoft's terms for API installs for each run.
3. Read installed apps from the environment.
4. Check versions, local dependencies, and external dependencies for every app in the plan. Any blocker stops the whole run before packaging.
5. Package every app in the plan.
6. For each app in order:
   1. Verify that local dependencies are installed at the required version.
   2. Upload the `.app` with `POST .../apps/pteInstall` (`multipart/form-data` with `extensionFile`, `deploymentSchedule`, `syncMode`, `languageId`, `acceptIsvEula`, `installOrUpdateNeededDependencies`).
   3. If the operation is not already finished, poll `GET .../apps/{appId}/operations/{operationId}` until it succeeds, fails, or the timeout expires.
   4. On success, continue to the next app. On failure, timeout, cancellation, or skipped status, mark the step failed, block all remaining steps, and stop.
   5. If old-version cleanup is enabled, unpublish eligible earlier versions of the same app.
7. Mark the run succeeded.

Deployment schedules:

- **Immediate**: upload, wait for the install to finish, then continue.
- **UpdateWindow**: allowed for new and existing extensions. Because the install is deferred, the upload response has status `scheduled`; the run stops with status **scheduled** and dependent extensions remain blocked until the extension is actually installed. The **Scheduled installs** tab shows the pending operation, the environment's next update window date and time, when blocked dependents can continue, and lets you cancel the scheduled version.
- **NextMinorUpdate** and **NextMajorUpdate**: only valid for extensions that are already installed. New extensions are blocked in preflight. When the environment's selected next update matches the operation's target release, the dashboard shows its scheduled date and time.

### Unpublishing old versions

After a successful install, with `bcDeploy.cleanup.unpublishOldVersions` enabled, BC Deploy unpublishes versions of the same extension when all of these are true:

- The version is lower than the version just installed.
- The version is not installed.
- The entry is scoped as a tenant/PTE extension (`publishedAs` is `Tenant`, `PTE`, `PerTenant`, `Per-tenant`, or not set).

Installed apps, newer versions, and Global/Marketplace/DEV entries are never unpublished. Cleanup uses the Automation API. Permission errors, unsupported versions, missing companies, and individual unpublish failures are reported as warnings in the step and the log; they do not fail the deployment. **Unpublish old versions now** in the inspector and the corresponding command run the same check on demand.

## Commands

| Command | ID | Description |
| --- | --- | --- |
| BC Deploy: Open Deployment Center | `bcDeploy.openDashboard` | Opens the dashboard as a full-width editor panel. |
| BC Deploy: Refresh Dashboard | `bcDeploy.refreshDashboard` | Reloads the workspace and syncs all environments. Also on the view title bar. |
| BC Deploy: Deploy Extension for Active Project... | `bcDeploy.deployCurrentApp` | Picks an environment, uses the active AL project (or asks), and deploys it. |
| BC Deploy: Deploy Extensions... | `bcDeploy.deployWorkspace` | Picks an environment and one or more extensions; local dependencies are included. |
| BC Deploy: Package Workspace Extensions | `bcDeploy.packageWorkspace` | Packages all workspace extensions without uploading. |
| BC Deploy: Increment Extension Version... | `bcDeploy.incrementVersion` | Manually bumps major, minor, build, or revision in `app.json`. |
| BC Deploy: Check Versions Against Environment... | `bcDeploy.checkVersions` | Syncs one environment and reports current/update/not installed/newer/blocked counts and details. |
| BC Deploy: Sync All Environments | `bcDeploy.syncAll` | Syncs every environment. |
| BC Deploy: Set Environment Secret... | `bcDeploy.setEnvironmentSecret` | Prompts for a secret without echo and stores it in `.env.bcdeploy` or SecretStorage. |
| BC Deploy: Unpublish Old Extension Versions... | `bcDeploy.unpublishOldVersions` | Runs the cleanup check for one app in one environment. |
| BC Deploy: Export Deployment History... | `bcDeploy.exportHistory` | Exports saved deployment runs and version changes as JSON, or version changes only as CSV, for all environments or one environment. |
| BC Deploy: Set Up Workspace... | `bcDeploy.scaffoldWorkspace` | Creates sample `launch.json`, `.env.bcdeploy.example`, and `.gitignore` entry; opens `launch.json`. |
| BC Deploy: Show Log | `bcDeploy.showLog` | Shows the **BC Deploy** output channel. |

Deploy, package, secret storage, workspace setup, and cancelling scheduled installs require a trusted workspace. Deployment also requires another deployment not to be running.

## Settings

| Setting | Default | Scope | Description |
| --- | --- | --- | --- |
| `bcDeploy.environments` | `[]` | resource | Environments not defined in `launch.json`. Entries support `name`, `environmentName`, `environmentType`, `tenantId`, `clientId`, `clientSecret`, `clientSecretVar`, `clientIdVar`, `tenantIdVar`, and `envKey`. |
| `bcDeploy.secrets.file` | `.env.bcdeploy` | resource | Secrets file relative to the workspace root. Also read from each environment's workspace folder. |
| `bcDeploy.package.command` | empty | resource | Custom packaging shell command. Empty uses `al.package`. |
| `bcDeploy.package.outputDir` | empty | resource | Output folder for the packaging command, relative to the workspace root. |
| `bcDeploy.version.checkEnvironment` | `true` | resource | Compare local versions with installed versions; skip current apps and block newer installed versions. |
| `bcDeploy.version.askBeforeDeploy` | `false` | resource | Offer to increment the version before deploying a current or older app. |
| `bcDeploy.version.allowDowngrade` | `false` | resource | Allow deploying a local version lower than the installed version. |
| `bcDeploy.dependencies.autoInstallExternal` | `true` | resource | Ask Business Central to install or update external dependencies. When off, unmet external dependencies block deployment. |
| `bcDeploy.deploy.includeLocalDependencies` | `true` | resource | Automatically include local workspace dependencies in the plan. |
| `bcDeploy.deploy.deploymentSchedule` | `Immediate` | resource | `Immediate`, `UpdateWindow`, `NextMinorUpdate`, or `NextMajorUpdate`. |
| `bcDeploy.deploy.syncMode` | `Add` | resource | `Add` keeps data; `ForceSync` can remove data in removed tables or fields. |
| `bcDeploy.deploy.languageId` | `en-US` | resource | Language ID sent with the PTE install request. |
| `bcDeploy.deploy.acceptIsvEula` | `false` | resource | Skip the terms dialog. When enabled, you accept the ISV end-user license terms and Microsoft's terms for API installs for every deployment. |
| `bcDeploy.cleanup.unpublishOldVersions` | `false` | resource | Unpublish earlier non-installed versions of the same PTE after a successful install. |
| `bcDeploy.poll.intervalMs` | `3000` | window | Delay between install operation polls (minimum 500 ms). |
| `bcDeploy.poll.timeoutSeconds` | `1800` | window | Maximum wait for one install operation (minimum 30 s). A timeout fails the run and leaves later steps blocked. |
| `bcDeploy.api.baseUrl` | `https://api.businesscentral.dynamics.com` | window | Base URL for the Admin Center and Automation APIs. |
| `bcDeploy.api.loginBaseUrl` | `https://login.microsoftonline.com` | window | Microsoft Entra login base URL. |
| `bcDeploy.api.scope` | `https://api.businesscentral.dynamics.com/.default` | window | OAuth scope for the client credentials flow. |
| `bcDeploy.api.adminCenterVersion` | `v2.29` | window | Admin Center API version. PTE upload needs v2.29 or later. |
| `bcDeploy.api.automationVersion` | `v2.0` | window | Automation API version used for unpublishing. |

## API notes

These are the endpoints BC Deploy calls. They are based on the public Microsoft Learn documentation for the Business Central Admin Center API and Automation API; verify them against your tenant and Business Central version before relying on them in production.

- **Token**: `POST {loginBaseUrl}/{tenantId}/oauth2/v2.0/token` with `grant_type=client_credentials`, `client_id`, `client_secret`, `scope`. Tokens are cached in memory only, keyed by login URL, tenant, client, a hash of the secret, and scope, and refreshed when they enter a 90-second expiry margin or on HTTP 401.
- **List environments**: `GET {baseUrl}/admin/{adminCenterVersion}/applications/BusinessCentral/environments`.
- **List installed apps**: `GET {baseUrl}/admin/{adminCenterVersion}/applications/BusinessCentral/environments/{environmentName}/apps`.
- **Upload PTE**: `POST .../environments/{environmentName}/apps/pteInstall` as `multipart/form-data`.
- **Poll operation**: `GET .../environments/{environmentName}/apps/{appId}/operations/{operationId}`.
- **Scheduled PTE operations**: `GET .../environments/{environmentName}/apps/scheduledPteOperations` lists pending PTE operations (status `scheduled`, `scheduleKind`, source and target versions, and a `parameters` snapshot with name, publisher, target release, sync mode, language ID, and country code). `POST .../apps/{appId}/removeScheduledPteVersion` with `{ targetVersion, scheduleKind }` cancels one pending version and permanently removes its staged `.app` file from environment storage. The dashboard loads scheduled operations with each environment sync and on demand through **Refresh scheduled**. The app ID, versions, schedule kind, and metadata fields are also read from `parameters` when the top-level field is missing.
- **Update window**: `GET .../environments/{environmentName}/settings/upgrade` returns the environment's update window. `preferredStartTimeUtc` and `preferredEndTimeUtc` identify the current or next occurrence of the window; the dashboard formats them in UTC for scheduled installs. `preferredStartTime`, `preferredEndTime`, and `timeZoneId` are shown as a note. Past windows are not shown.
- **Next environment update**: `GET .../environments/{environmentName}/updates` returns target versions. The entry with `selected: true` supplies `scheduleDetails.selectedDateTime` and `targetVersion`. For `NextMinorUpdate` and `NextMajorUpdate` operations, the dashboard shows this time only when the target release matches the operation's `targetRelease` (or the operation has no `targetRelease`).
- **Automation API**: company ID `GET {baseUrl}/v2.0/{tenantId}/{environmentName}/api/microsoft/automation/{automationVersion}/companies`, extensions list with `@odata.nextLink` paging, and unpublish `POST .../companies({companyId})/extensions({packageId})/Microsoft.NAV.unpublish`.
- **Errors**: API errors include HTTP status, API code, and hints for 401/403/404. Dependency requirement lists in error payloads are extracted and shown in the deployment log and error message.
- **Transient failures**: GET requests are retried up to three times on 429/502/503/504, honoring `Retry-After` (capped at 30 seconds). POST requests are not retried automatically.

All API calls use Node's built-in `fetch`, `FormData`, and `Blob`; no HTTP library is bundled.

## Security

- Workspace Trust is required for deployment, packaging, workspace setup, and cancelling scheduled installs. Cancelling asks for confirmation in a modal dialog.
- Client secrets are resolved only in the extension host. Dashboard state contains `hasClientSecret` and the secret source, not the value.
- The output channel redacts `client_secret=...`, `"client_secret": "..."`, and `Bearer ...` patterns. Request bodies and tokens are never logged.
- `.env.bcdeploy` is created or updated with mode `0600` where supported and added to `.gitignore`.
- The dashboard webview runs with a Content Security Policy: no inline or remote scripts, styles limited to the webview source and inline styles, images limited to the webview source and data URLs. A per-load nonce protects the script tag.
- `bcDeploy.package.command` executes a shell command from workspace settings. Only open trusted workspaces, and review that setting before running package or deploy.

## Status, verified behaviour, and limitations

Checked locally on 2027-01-01:

- `npm run typecheck` (TypeScript strict mode) passes.
- `npm test` passes: 10 test files, 150 tests covering versions, dotenv parsing/writing, launch.json parsing, credential resolution, dependency classification and ordering, environment evaluation, the Admin Center/Automation API client with mocked HTTP responses, deployment sequencing/failures/cleanup with a fake API, scheduled PTE operation views, update window timing, cancellation readiness, blocked dependent extensions, deployment step timings, and history recording, version-change detection, normalization, exports, clearing, and the history file store with temporary files.
- `npm run build` produces `dist/extension.js`, `dist/webview.js`, and `dist/webview.css`.
- The dashboard was rendered in a static preview harness with demo data and inspected in a browser at 1024 px width: dark theme, light theme, editor-panel layout, sidebar layout, the extension matrix, the dependency inspector, the installed-apps table, theme switching, the **Scheduled installs** tab, the environment update window date/time context, the concrete continue times for update window and next major update schedules, the blocked-dependent callout, the simulated cancel and refresh actions, the disabled **Waiting** deploy button with its concrete continue time, and the **History** tab with version changes, expanded run steps and timings, a failed run with its error message, and the simulated export and clear actions were checked. The History tab was also checked in the 390 px sidebar layout without horizontal overflow. A mobile-width test of the webview was not performed. The preview harness is not the VS Code webview host, so CSP behavior, VS Code theme variables, and VS Code API calls were not exercised there.
- `npm run package` produces `bc-deploy.vsix` with the extension and webview bundles, icons, README, changelog, and license. Installing the VSIX into VS Code was not tested.

Not verified:

- **No live Business Central calls.** There was no tenant, environment, or client secret available. Token acquisition, environment listing, installed-app listing, PTE upload, operation polling, scheduled PTE operations, update window and next update reads, error payloads, and unpublish calls are tested only against mocked responses that follow the documentation. Real behavior, response shapes, permissions, and API version availability can differ.
- **No VS Code extension-host run.** Activation, the webview view provider, editor panel, CSP in the real webview, SecretStorage, the AL `al.package` command, quick picks, modal dialogs, file watchers, configuration writes, the VS Code workspace storage location for deployment history, and the history export save dialog were not exercised in VS Code. The history file store is tested with temporary files in Node only.
- **Packaging was not tested with a real AL build.** The package discovery logic and `.app` manifest reader are unit-testable but were not part of the test suite, and no real AL project was compiled.
- **Windows and macOS were not tested.** POSIX file modes are best-effort; the platform-specific path handling in the host modules was not run on those systems.

Known limitations:

- The built-in packager only works when the AL project is a workspace folder root. Use `bcDeploy.package.command` for nested projects.
- A deferred scheduled install stops the run at `scheduled`; BC Deploy does not wait for the update window or resume automatically. The **Scheduled installs** tab shows pending operations, the environment's next update window date and time, blocked dependent extensions, when they can continue, and lets you cancel a pending version. After the install runs or after you cancel, sync and deploy again. Cancelling permanently removes the staged `.app` file from environment storage.
- Update timing comes from the Admin Center API and is displayed in UTC. It is read during environment sync and **Refresh scheduled**. If the API does not return an update window or selected next update, blocked dependents fall back to the schedule name without a date or time.
- Deployment history is saved in VS Code workspace storage, not in the repository. It keeps the last 50 runs and 500 version changes. Past run logs are not stored; step messages, timings, operation IDs, errors, cleanup results, and error messages are. Installs made outside BC Deploy are detected on the next successful environment sync; the first sync of an environment only saves a baseline and records no changes. Clearing history keeps the installed-version snapshot, so future changes are still detected.
- A timed-out install is reported as failed. The operation may still finish in Business Central; the UI does not resume polling after the timeout.
- Unpublishing old versions needs Business Central 25.4 or later and the Automation API; without those, cleanup is reported as a warning.
- Secret values are held in memory in the extension host and in VS Code SecretStorage or `.env.bcdeploy`; no external vault is integrated.
- No telemetry is collected.

## Suggestions for further improvements

1. **Publish to the VS Code Marketplace and Open VSX** with a signed release pipeline, and add a `@vscode/test-electron` integration job.
2. **Live integration tests** against a disposable Business Central sandbox and a test-only service principal, so upload, polling, and unpublish behavior is verified against a real tenant and API version.
3. **Automate AL packaging for arbitrary workspace layouts** by downloading symbols and invoking the AL compiler through the AL extension's own tooling, instead of depending on `al.package` for workspace-root projects. Add optional `.app` signing.
4. **Automatic resume for scheduled installs**: detect when a scheduled dependency is installed and continue the remaining plan after the update window or next environment update passes.
5. **Pre/post deployment hooks**: optional commands before upload and after install for smoke tests, telemetry event checks, or notifications to Teams/Slack.
6. **Cancellable deployments**: pass an `AbortSignal` through token, upload, and poll requests so a running deployment can be stopped from the dashboard.
7. **Secret providers**: Azure Key Vault, GitHub Codespaces secrets, or 1Password references alongside `.env.bcdeploy` and SecretStorage, plus a reminder when the Entra client secret is close to expiry.
8. **Smarter dependency resolution**: detect dependencies provided by installed apps that are not discoverable by ID, show a dependency graph, and suggest which missing external apps to install first.
9. **More host and UI tests**: VS Code extension-host tests for workspace scanning, secret storage, and scaffolding; webview component tests for the matrix, inspector, and deployment panel; and accessibility checks.
10. **Localization** of the dashboard and command strings, starting with Danish.
11. **Selective deployment cache**: reuse packages that have not changed since the last run, while still validating app version and manifest identity.

## Development

```bash
npm install
npm run typecheck   # tsc --noEmit
npm test            # vitest run
npm run build       # production bundles in dist/
npm run package     # builds and writes bc-deploy.vsix
npm run preview:build
```

The preview harness bundles `src/preview/main.tsx` to `preview/` with demo data. Serve the `preview/` folder over HTTP and open `index.html`; add `?theme=light|dark&mode=panel|view` and use the toolbar buttons to switch theme and layout. It is for visual checks only and is not included in the VSIX.

To run the extension in VS Code, open this repository and start the **Run Extension** launch configuration (it runs `npm: build:dev` first). That opens an Extension Development Host; use **Developer: Reload Window** there after a rebuild.

### Project layout

```text
src/core/        platform-independent logic: versions, dotenv, launch.json parsing,
                 credentials, AL app discovery, dependencies, status, API client, deployment
src/host/        VS Code integration: workspace loading, secrets, packaging, scaffolding,
                 dashboard webview, commands, output channel
src/webview/     React 19 dashboard (App.tsx, main.tsx, styles.css)
src/preview/     static preview harness with demo data
src/types/       local type declarations for adm-zip
tests/           Vitest unit tests
media/           activity bar icon, extension icon
scripts/         preview build script
docs/screenshots/ README screenshots
```

## License

MIT © 2026 Daniel Wedenborg. See [LICENSE](LICENSE).
