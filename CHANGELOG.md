# Changelog

## Unreleased

- Dashboard **History** tab: saves finished deployment runs per workspace with start and finish times, durations, operation IDs, errors, and cleanup results. It records installed-version changes per environment from deployments and environment syncs, exports JSON (runs and version changes) or CSV (version changes only), and clears history for an environment after confirmation. History is saved in VS Code workspace storage and keeps the last 50 runs and 500 version changes.
- Deployment steps now record start and finish times, the installed version before the step, and the installed version after it. `BC Deploy: Export Deployment History...` exports history for all environments or one environment.
- Dashboard **Scheduled installs** tab: lists pending scheduled PTE operations for the selected environment, shows blocked dependent workspace extensions (direct and indirect) and when they can continue, supports manual refresh, and cancels pending versions through the Admin Center API after a confirmation dialog.
- Scheduled operations load with each environment sync. Environment cards and tabs show pending counts, blocked deployment steps and the dependent inspector show when deployment can continue, and **Deploy** is disabled for a blocked dependent while local dependencies are included automatically.
- Scheduled PTE response normalization reads `parameters` fallbacks for app ID, source and target versions, schedule kind, name, publisher, target release, sync mode, language ID, and country code.
- Scheduled installs show the environment's actual update window date and time from `GET .../settings/upgrade`, plus the selected next environment update from `GET .../updates`. Blocked dependents, the inspector wait callout, disabled **Deploy** tooltip, scheduled deployment steps, and the cancel dialog show a concrete continue time when the environment provides one instead of only the schedule name. Times are displayed in UTC; the dashboard falls back to the schedule name when the API returns no timing.

## 0.1.0

First version.

- Dashboard webview in the activity bar and as an editor panel, with VS Code theme variables for dark and light themes.
- Discovers AL projects from `app.json` and environments from recursive `.vscode/launch.json` files and the `bcDeploy.environments` setting.
- Per-environment credentials from `.env.bcdeploy`, VS Code SecretStorage (`${secret:KEY}`), `${env:NAME}`, literals, explicit `*Var` names, or default `BCDEPLOY_<ENVKEY>_<FIELD>` variables.
- Stores secrets from the dashboard or command palette with mode `0600` and a `.gitignore` entry; resolved secrets are never sent to the webview.
- Classifies dependencies as local, external, or missing; includes local dependencies in dependency order; detects cycles and version mismatches.
- Version checks against installed apps: skip current, block newer installed versions unless downgrades are allowed, manual version increments only.
- Packages every needed `.app` before the first upload, using `bcDeploy.package.command` or `al.package`; verifies fresh packages by manifest ID and version; enforces the 50 MB PTE limit.
- Sequential PTE deployment through the Admin Center API v2.29 `pteInstall` endpoint with operation polling, timeout, failure blocking, and optional EULA confirmation.
- Optional unpublishing of older non-installed tenant/PTE versions after install through the Automation API (`bcDeploy.cleanup.unpublishOldVersions`, off by default).
- Commands for deploy, package, version bump, version check, sync, secrets, cleanup, workspace setup, and log.
- Unit tests for core logic, API client (mocked HTTP), and deployment orchestration; static preview harness for UI checks.
