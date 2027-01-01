import { createHash } from 'node:crypto';
import type {
  ApiSettings,
  AutomationExtension,
  DeploymentSchedule,
  EnvironmentNextUpdate,
  EnvironmentUpdateWindow,
  InstalledApp,
  OperationRecord,
  PteUploadRequest,
  ScheduledPteOperation,
  SyncMode,
} from './types';

export const MAX_PTE_SIZE_BYTES = 50 * 1024 * 1024;

export interface ApiRequirement {
  appId?: string;
  name?: string;
  publisher?: string;
  version?: string;
  type?: string;
}

export type ApiErrorKind = 'auth' | 'api' | 'network' | 'config' | 'validation';

export class ApiError extends Error {
  public readonly status?: number;
  public readonly code?: string;
  public readonly kind: ApiErrorKind;
  public readonly requirements: ApiRequirement[];
  public readonly operationId?: string;

  constructor(
    message: string,
    options: { status?: number; code?: string; kind?: ApiErrorKind; requirements?: ApiRequirement[]; operationId?: string } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status;
    this.code = options.code;
    this.kind = options.kind ?? 'api';
    this.requirements = options.requirements ?? [];
    this.operationId = options.operationId;
  }
}

export interface EnvironmentInfo {
  name: string;
  friendlyName?: string;
  type?: string;
  status?: string;
  version?: string;
  countryCode?: string;
  aadTenantId?: string;
  webClientLoginUrl?: string;
}

export interface AdminCenterClientOptions {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  api: ApiSettings;
  fetchFn?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const TOKEN_REFRESH_MARGIN_MS = 90_000;
const tokenCache = new Map<string, CachedToken>();

/** Clears the in-memory token cache. Tokens are never written to disk. */
export function clearTokenCache(): void {
  tokenCache.clear();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    if (value.toLowerCase() === 'true') {
      return true;
    }
    if (value.toLowerCase() === 'false') {
      return false;
    }
  }
  return undefined;
}

function getField(record: Record<string, unknown>, ...names: string[]): unknown {
  const lowerKeys = new Map<string, string>();
  for (const key of Object.keys(record)) {
    lowerKeys.set(key.toLowerCase(), key);
  }
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(record, name)) {
      return record[name];
    }
    const actual = lowerKeys.get(name.toLowerCase());
    if (actual !== undefined) {
      return record[actual];
    }
  }
  return undefined;
}

function getStringField(record: Record<string, unknown>, ...names: string[]): string | undefined {
  return asString(getField(record, ...names));
}

function unwrapArray(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  if (isRecord(value)) {
    const inner = getField(value, 'value');
    if (Array.isArray(inner)) {
      return inner;
    }
  }
  return [];
}

function normalizeEnvironmentInfo(raw: unknown): EnvironmentInfo | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const name = getStringField(raw, 'name');
  if (!name) {
    return undefined;
  }
  const versionDetails = getField(raw, 'versionDetails');
  return {
    name,
    friendlyName: getStringField(raw, 'friendlyName'),
    type: getStringField(raw, 'type'),
    status: getStringField(raw, 'status'),
    version: isRecord(versionDetails) ? getStringField(versionDetails, 'version') : getStringField(raw, 'version'),
    countryCode: getStringField(raw, 'countryCode'),
    aadTenantId: getStringField(raw, 'aadTenantId'),
    webClientLoginUrl: getStringField(raw, 'webClientLoginUrl'),
  };
}

function normalizeInstalledApp(raw: unknown): InstalledApp | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const appId = getStringField(raw, 'appId', 'id');
  const name = getStringField(raw, 'name', 'displayName') ?? '';
  if (!appId) {
    return undefined;
  }
  return {
    appId,
    name,
    publisher: getStringField(raw, 'publisher') ?? '',
    version: getStringField(raw, 'version') ?? '',
    state: getStringField(raw, 'state'),
    appType: getStringField(raw, 'appType'),
    canBeUninstalled: asBoolean(getField(raw, 'canBeUninstalled')),
    lastOperationId: getStringField(raw, 'lastOperationId'),
    lastUpdateAttemptResult: getStringField(raw, 'lastUpdateAttemptResult'),
    lastUninstallOperationId: getStringField(raw, 'lastUninstallOperationId'),
    lastUninstallAttemptResult: getStringField(raw, 'lastUninstallAttemptResult'),
  };
}

export function normalizeOperation(raw: unknown, fallbackId?: string): OperationRecord {
  const record = isRecord(raw) ? raw : {};
  return {
    id: getStringField(record, 'id', 'operationId') ?? fallbackId ?? '',
    type: getStringField(record, 'type'),
    appId: getStringField(record, 'appId'),
    status: (getStringField(record, 'status') ?? 'unknown').toLowerCase(),
    sourceAppVersion: getStringField(record, 'sourceAppVersion', 'sourceVersion'),
    targetAppVersion: getStringField(record, 'targetAppVersion', 'targetVersion'),
    createdOn: getStringField(record, 'createdOn'),
    startedOn: getStringField(record, 'startedOn'),
    completedOn: getStringField(record, 'completedOn'),
    errorMessage: getStringField(record, 'errorMessage'),
    scheduleKind: getStringField(record, 'scheduleKind'),
    createdBy: getStringField(record, 'createdBy'),
  };
}

function pickOperation(raw: unknown, operationId?: string): OperationRecord {
  if (Array.isArray(raw)) {
    const match = raw.find((item) => isRecord(item) && getStringField(item, 'id') === operationId) ?? raw[0];
    return normalizeOperation(match, operationId);
  }
  if (isRecord(raw)) {
    const value = getField(raw, 'value');
    if (Array.isArray(value)) {
      const match = value.find((item) => isRecord(item) && getStringField(item, 'id') === operationId) ?? value[0];
      return normalizeOperation(match, operationId);
    }
    if (isRecord(value)) {
      return normalizeOperation(value, operationId);
    }
  }
  return normalizeOperation(raw, operationId);
}

function normalizeAutomationExtension(raw: unknown): AutomationExtension | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const packageId = getStringField(raw, 'packageId');
  if (!packageId) {
    return undefined;
  }
  const major = getStringField(raw, 'versionMajor') ?? '0';
  const minor = getStringField(raw, 'versionMinor') ?? '0';
  const build = getStringField(raw, 'versionBuild') ?? '0';
  const revision = getStringField(raw, 'versionRevision') ?? '0';
  return {
    packageId,
    id: getStringField(raw, 'id') ?? '',
    displayName: getStringField(raw, 'displayName', 'name') ?? '',
    publisher: getStringField(raw, 'publisher') ?? '',
    version: getStringField(raw, 'version') ?? `${major}.${minor}.${build}.${revision}`,
    isInstalled: asBoolean(getField(raw, 'isInstalled')) ?? false,
    publishedAs: getStringField(raw, 'publishedAs'),
  };
}

function normalizeUpdateWindow(raw: unknown): EnvironmentUpdateWindow | undefined {
  const record = Array.isArray(raw)
    ? isRecord(raw[0])
      ? raw[0]
      : undefined
    : isRecord(raw) && isRecord(raw.value)
      ? raw.value
      : isRecord(raw)
        ? raw
        : undefined;
  if (!record) {
    return undefined;
  }
  const window: EnvironmentUpdateWindow = {
    preferredStartTimeUtc: getStringField(record, 'preferredStartTimeUtc'),
    preferredEndTimeUtc: getStringField(record, 'preferredEndTimeUtc'),
    preferredStartTime: getStringField(record, 'preferredStartTime'),
    preferredEndTime: getStringField(record, 'preferredEndTime'),
    timeZoneId: getStringField(record, 'timeZoneId'),
  };
  return window.preferredStartTimeUtc || window.preferredEndTimeUtc || window.preferredStartTime || window.timeZoneId
    ? window
    : undefined;
}

function normalizeNextEnvironmentUpdate(raw: unknown): EnvironmentNextUpdate | undefined {
  const selected = unwrapArray(raw)
    .filter(isRecord)
    .find((entry) => asBoolean(getField(entry, 'selected')) === true);
  if (!selected) {
    return undefined;
  }
  const scheduleDetails = getField(selected, 'scheduleDetails');
  const schedule = isRecord(scheduleDetails) ? scheduleDetails : undefined;
  const expectedAvailability = getField(selected, 'expectedAvailability');
  const expected = isRecord(expectedAvailability) ? expectedAvailability : undefined;
  const month = expected ? Number(getField(expected, 'month')) : NaN;
  const year = expected ? Number(getField(expected, 'year')) : NaN;
  return {
    targetVersion: getStringField(selected, 'targetVersion'),
    scheduledAtUtc:
      (schedule ? getStringField(schedule, 'selectedDateTime') : undefined) ??
      getStringField(selected, 'selectedDateTime'),
    status: schedule ? getStringField(schedule, 'updateStatus') : undefined,
    expectedMonth: Number.isInteger(month) ? month : undefined,
    expectedYear: Number.isInteger(year) ? year : undefined,
  };
}

function normalizeScheduledPteOperation(raw: unknown): ScheduledPteOperation | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const operation = normalizeOperation(raw);
  const parameters = getField(raw, 'parameters');
  const params = isRecord(parameters) ? parameters : undefined;
  const paramString = (...names: string[]): string | undefined => (params ? getStringField(params, ...names) : undefined);
  return {
    ...operation,
    appId: getStringField(raw, 'appId') ?? paramString('appId') ?? '',
    scheduleKind: operation.scheduleKind ?? paramString('scheduleKind', 'deploymentSchedule'),
    sourceAppVersion: operation.sourceAppVersion ?? paramString('sourceAppVersion', 'sourceVersion'),
    targetAppVersion: operation.targetAppVersion ?? paramString('targetAppVersion', 'targetVersion'),
    name: getStringField(raw, 'name') ?? paramString('name', 'displayName'),
    publisher: getStringField(raw, 'publisher') ?? paramString('publisher'),
    targetRelease: getStringField(raw, 'targetRelease') ?? paramString('targetRelease'),
    syncMode: getStringField(raw, 'syncMode') ?? paramString('syncMode'),
    languageId: getStringField(raw, 'languageId') ?? paramString('languageId'),
    countryCode: getStringField(raw, 'countryCode') ?? paramString('countryCode'),
    parameters: params,
  };
}

function findRequirements(value: unknown, depth = 0): ApiRequirement[] {
  if (depth > 5 || value === null || value === undefined) {
    return [];
  }
  if (Array.isArray(value)) {
    const entries = value.filter(isRecord);
    if (
      entries.length > 0 &&
      entries.every((entry) => getStringField(entry, 'type') !== undefined) &&
      entries.some((entry) => getStringField(entry, 'appId') !== undefined || getStringField(entry, 'name') !== undefined)
    ) {
      return entries.map((entry) => ({
        appId: getStringField(entry, 'appId'),
        name: getStringField(entry, 'name'),
        publisher: getStringField(entry, 'publisher'),
        version: getStringField(entry, 'version'),
        type: getStringField(entry, 'type'),
      }));
    }
    for (const item of value) {
      const found = findRequirements(item, depth + 1);
      if (found.length > 0) {
        return found;
      }
    }
    return [];
  }
  if (isRecord(value)) {
    for (const key of ['requirements', 'data', 'extensionData', 'details', 'error', 'clientError']) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        const found = findRequirements(value[key], depth + 1);
        if (found.length > 0) {
          return found;
        }
      }
    }
  }
  return [];
}

function toApiError(status: number, text: string, method: string, url: string): ApiError {
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }

  const envelope = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : parsed;
  const record = isRecord(envelope) ? envelope : {};
  const code = getStringField(record, 'code') ?? (isRecord(parsed) ? getStringField(parsed, 'code') : undefined);
  let message = getStringField(record, 'message') ?? getStringField(record, 'error_description');
  const nestedErrors = getField(record, 'clientError');
  const nestedMessages: string[] = [];
  if (Array.isArray(nestedErrors)) {
    for (const item of nestedErrors) {
      if (isRecord(item)) {
        const nested = getStringField(item, 'message');
        if (nested) {
          nestedMessages.push(nested);
        }
      }
    }
  }
  if (!message) {
    const trimmed = text.trim();
    message = trimmed && !trimmed.startsWith('<') ? trimmed.slice(0, 300) : undefined;
  }
  if (!message) {
    message = `Request failed with HTTP ${status}.`;
  }
  if (nestedMessages.length > 0) {
    message = `${message} ${nestedMessages.join(' ')}`;
  }

  const requirements = findRequirements(parsed);
  const hints: string[] = [];
  if (status === 401) {
    hints.push(
      'Check that the Entra app is authorized in the Business Central admin center and that the client secret is valid.',
    );
  } else if (status === 403) {
    hints.push(
      'Check that the app has AdminCenter.ReadWrite.All (and Automation.ReadWrite.All for unpublishing old versions) with admin consent.',
    );
  } else if (status === 404) {
    hints.push('Check the environment name and API version.');
  }
  const hint = hints.length > 0 ? ` ${hints.join(' ')}` : '';
  const codeSuffix = code ? ` [${code}]` : '';
  return new ApiError(`${message}${codeSuffix} (HTTP ${status}, ${method} ${new URL(url).pathname}).${hint}`, {
    status,
    code,
    kind: 'api',
    requirements,
    operationId: getStringField(record, 'operationId'),
  });
}

function firstLine(value: string): string {
  return value.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? value.trim();
}

function describeAuthError(status: number, text: string): { code?: string; message: string } {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) {
      data = parsed;
    }
  } catch {
    // Keep an empty object.
  }
  const code = getStringField(data, 'error');
  const description = getStringField(data, 'error_description', 'error_message') ?? firstLine(text);
  const lower = description.toLowerCase();

  if (code === 'invalid_client' || lower.includes('aadsts7000215') || lower.includes('invalid client secret')) {
    return {
      code,
      message: 'Microsoft Entra rejected the client ID or client secret. Check the credentials and the secret expiry date.',
    };
  }
  if (code === 'unauthorized_client' || lower.includes('aadsts700016')) {
    return {
      code,
      message: 'Microsoft Entra could not authorize this app registration. Check the tenant ID and client ID.',
    };
  }
  if (lower.includes('aadsts90002') || (lower.includes('tenant') && lower.includes('not found'))) {
    return { code, message: 'Microsoft Entra could not find the tenant. Check the tenant ID.' };
  }
  if (lower.includes('aadsts65001') || lower.includes('consent')) {
    return {
      code,
      message: `Microsoft Entra requires admin consent for the requested permission. ${firstLine(description)}`,
    };
  }
  const shortDescription = firstLine(description).replace(/\s*Trace ID:[\s\S]*$/i, '').slice(0, 350);
  return { code, message: `Microsoft Entra token request failed (HTTP ${status}${code ? `, ${code}` : ''}): ${shortDescription}` };
}

function retryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function retryDelayMs(response: Response, attempt: number): number {
  const header = response.headers?.get?.('retry-after');
  const seconds = header ? Number(header) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 30_000);
  }
  return attempt === 0 ? 1000 : 3000;
}

const defaultSleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

export class AdminCenterClient {
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly now: () => number;
  private readonly baseUrl: string;
  private readonly loginBaseUrl: string;
  private readonly api: ApiSettings;
  private readonly tokenKey: string;
  private readonly companyIds = new Map<string, string>();

  constructor(private readonly options: AdminCenterClientOptions) {
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? (() => Date.now());
    this.api = options.api;
    this.baseUrl = options.api.baseUrl.replace(/\/+$/, '');
    this.loginBaseUrl = options.api.loginBaseUrl.replace(/\/+$/, '');
    const secretHash = createHash('sha256').update(options.clientSecret).digest('hex').slice(0, 16);
    this.tokenKey = [this.loginBaseUrl, options.tenantId, options.clientId, secretHash, options.api.scope].join('|');
  }

  private get adminRoot(): string {
    return `${this.baseUrl}/admin/${this.api.adminCenterVersion}`;
  }

  private environmentPath(environmentName: string): string {
    return `${this.adminRoot}/applications/BusinessCentral/environments/${encodeURIComponent(environmentName)}`;
  }

  private automationRoot(environmentName: string): string {
    return `${this.baseUrl}/v2.0/${encodeURIComponent(this.options.tenantId)}/${encodeURIComponent(environmentName)}/api/microsoft/automation/${this.api.automationVersion}`;
  }

  private async getAccessToken(forceRefresh = false): Promise<string> {
    const cached = tokenCache.get(this.tokenKey);
    if (!forceRefresh && cached && cached.expiresAt > this.now() + TOKEN_REFRESH_MARGIN_MS) {
      return cached.accessToken;
    }

    const tokenUrl = `${this.loginBaseUrl}/${encodeURIComponent(this.options.tenantId)}/oauth2/v2.0/token`;
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      scope: this.api.scope,
    });

    let response: Response;
    try {
      response = await this.fetchFn(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: body.toString(),
      });
    } catch (error) {
      throw new ApiError(
        `Could not reach Microsoft Entra at ${this.loginBaseUrl}. Check the network connection. (${error instanceof Error ? error.message : String(error)})`,
        { kind: 'network' },
      );
    }

    const text = await response.text();
    if (!response.ok) {
      const described = describeAuthError(response.status, text);
      throw new ApiError(described.message, { status: response.status, code: described.code, kind: 'auth' });
    }

    let data: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      data = isRecord(parsed) ? parsed : {};
    } catch {
      data = {};
    }
    const accessToken = getStringField(data, 'access_token');
    if (!accessToken) {
      throw new ApiError('Microsoft Entra returned no access token.', { status: response.status, kind: 'auth' });
    }
    const expiresIn = Number(getField(data, 'expires_in'));
    const lifetimeSeconds = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600;
    tokenCache.set(this.tokenKey, { accessToken, expiresAt: this.now() + lifetimeSeconds * 1000 });
    return accessToken;
  }

  private async request<T>(
    method: 'GET' | 'POST',
    url: string,
    options: { body?: BodyInit; headers?: Record<string, string>; retryGet?: boolean } = {},
  ): Promise<T> {
    const maxGetAttempts = options.retryGet === false ? 1 : 3;
    let getAttempt = 0;

    for (let authAttempt = 0; authAttempt < 2; authAttempt += 1) {
      const token = await this.getAccessToken(authAttempt > 0);
      let retrySameAuth = true;
      while (retrySameAuth) {
        retrySameAuth = false;
        const headers: Record<string, string> = {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...options.headers,
        };

        let response: Response;
        try {
          response = await this.fetchFn(url, { method, headers, body: options.body });
        } catch (error) {
          throw new ApiError(
            `Could not reach the Business Central API. Check the network connection. (${error instanceof Error ? error.message : String(error)})`,
            { kind: 'network' },
          );
        }

        if (response.status === 401 && authAttempt === 0) {
          tokenCache.delete(this.tokenKey);
          break;
        }

        if (!response.ok) {
          if (method === 'GET' && retryableStatus(response.status) && getAttempt < maxGetAttempts - 1) {
            const delay = retryDelayMs(response, getAttempt);
            getAttempt += 1;
            await this.sleep(delay);
            retrySameAuth = true;
            continue;
          }
          const text = await response.text();
          throw toApiError(response.status, text, method, url);
        }

        const text = await response.text();
        if (!text.trim()) {
          return undefined as T;
        }
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new ApiError(`The Business Central API returned a response that is not valid JSON (HTTP ${response.status}).`, {
            status: response.status,
            kind: 'api',
          });
        }
      }
    }

    throw new ApiError('Authentication failed after a token refresh. Check the app registration and permissions.', {
      status: 401,
      kind: 'auth',
    });
  }

  async listEnvironments(): Promise<EnvironmentInfo[]> {
    const raw = await this.request<unknown>('GET', `${this.adminRoot}/applications/BusinessCentral/environments`);
    return unwrapArray(raw)
      .map(normalizeEnvironmentInfo)
      .filter((item): item is EnvironmentInfo => item !== undefined);
  }

  async listInstalledApps(environmentName: string): Promise<InstalledApp[]> {
    const raw = await this.request<unknown>('GET', `${this.environmentPath(environmentName)}/apps`);
    return unwrapArray(raw)
      .map(normalizeInstalledApp)
      .filter((item): item is InstalledApp => item !== undefined);
  }

  async getAppOperation(environmentName: string, appId: string, operationId: string): Promise<OperationRecord> {
    const raw = await this.request<unknown>(
      'GET',
      `${this.environmentPath(environmentName)}/apps/${encodeURIComponent(appId)}/operations/${encodeURIComponent(operationId)}`,
    );
    return pickOperation(raw, operationId);
  }

  /** Uploads a PTE and schedules installation through Admin Center API v2.29+ (multipart/form-data). */
  async uploadPte(request: PteUploadRequest): Promise<OperationRecord> {
    if (request.content.byteLength === 0) {
      throw new ApiError('The .app package is empty.', { kind: 'validation' });
    }
    if (request.content.byteLength > MAX_PTE_SIZE_BYTES) {
      throw new ApiError('The .app package is larger than the 50 MB limit for PTE uploads.', { kind: 'validation' });
    }
    if (!request.acceptIsvEula) {
      throw new ApiError('The ISV EULA terms must be accepted before uploading an extension.', { kind: 'validation' });
    }

    const form = new FormData();
    form.append('extensionFile', new Blob([new Uint8Array(request.content)], { type: 'application/octet-stream' }), request.fileName);
    form.append('deploymentSchedule', request.deploymentSchedule);
    form.append('syncMode', request.syncMode);
    form.append('languageId', request.languageId);
    form.append('acceptIsvEula', String(request.acceptIsvEula));
    form.append('installOrUpdateNeededDependencies', String(request.installOrUpdateNeededDependencies));

    const raw = await this.request<unknown>('POST', `${this.environmentPath(request.environmentName)}/apps/pteInstall`, {
      body: form,
    });
    const operation = normalizeOperation(raw);
    if (!operation.id) {
      throw new ApiError('The PTE install endpoint returned no operation ID. Check the uploaded package and API version.', {
        kind: 'api',
      });
    }
    return operation;
  }

  async listScheduledPteOperations(environmentName: string): Promise<ScheduledPteOperation[]> {
    const raw = await this.request<unknown>('GET', `${this.environmentPath(environmentName)}/apps/scheduledPteOperations`);
    return unwrapArray(raw)
      .map(normalizeScheduledPteOperation)
      .filter((item): item is ScheduledPteOperation => item !== undefined);
  }

  /** Update window settings: the current or next occurrence of the environment's update window (Settings API v2.13+). */
  async getUpdateWindow(environmentName: string): Promise<EnvironmentUpdateWindow | undefined> {
    const raw = await this.request<unknown>('GET', `${this.environmentPath(environmentName)}/settings/upgrade`);
    return normalizeUpdateWindow(raw);
  }

  /** The selected target version and its scheduled date for the environment's next update, if any. */
  async getNextEnvironmentUpdate(environmentName: string): Promise<EnvironmentNextUpdate | undefined> {
    const raw = await this.request<unknown>('GET', `${this.environmentPath(environmentName)}/updates`);
    return normalizeNextEnvironmentUpdate(raw);
  }

  async cancelScheduledPteVersion(
    environmentName: string,
    appId: string,
    targetVersion: string,
    scheduleKind: Exclude<DeploymentSchedule, 'Immediate'>,
  ): Promise<OperationRecord> {
    const raw = await this.request<unknown>(
      'POST',
      `${this.environmentPath(environmentName)}/apps/${encodeURIComponent(appId)}/removeScheduledPteVersion`,
      {
        body: JSON.stringify({ targetVersion, scheduleKind }),
        headers: { 'Content-Type': 'application/json' },
      },
    );
    return normalizeOperation(raw);
  }

  private async getCompanyId(environmentName: string): Promise<string> {
    const cached = this.companyIds.get(environmentName.toLowerCase());
    if (cached) {
      return cached;
    }
    const raw = await this.request<unknown>('GET', `${this.automationRoot(environmentName)}/companies`);
    const companies = unwrapArray(raw);
    const id = companies.map((company) => (isRecord(company) ? getStringField(company, 'id') : undefined)).find(Boolean);
    if (!id) {
      throw new ApiError(
        `No company was found in environment '${environmentName}'. The Automation API needs at least one company.`,
        { kind: 'config' },
      );
    }
    this.companyIds.set(environmentName.toLowerCase(), id);
    return id;
  }

  /** Lists published extensions (installed and uninstalled) through the Automation API. */
  async listAutomationExtensions(environmentName: string): Promise<AutomationExtension[]> {
    const companyId = await this.getCompanyId(environmentName);
    const extensions: AutomationExtension[] = [];
    let nextUrl: string | undefined = `${this.automationRoot(environmentName)}/companies(${encodeURIComponent(companyId)})/extensions`;
    let page = 0;

    while (nextUrl && page < 20) {
      const raw: unknown = await this.request<unknown>('GET', nextUrl);
      for (const item of unwrapArray(raw)) {
        const normalized = normalizeAutomationExtension(item);
        if (normalized) {
          extensions.push(normalized);
        }
      }
      const nextLink = isRecord(raw) ? getStringField(raw, '@odata.nextLink') : undefined;
      if (!nextLink) {
        nextUrl = undefined;
      } else if (/^https?:\/\//i.test(nextLink)) {
        nextUrl = nextLink;
      } else {
        nextUrl = `${this.baseUrl}${nextLink.startsWith('/') ? '' : '/'}${nextLink}`;
      }
      page += 1;
    }

    return extensions;
  }

  /** Unpublishes one non-installed extension package (Business Central 25.4+, Automation.ReadWrite.All). */
  async unpublishExtensionVersion(environmentName: string, packageId: string): Promise<void> {
    const companyId = await this.getCompanyId(environmentName);
    await this.request<unknown>(
      'POST',
      `${this.automationRoot(environmentName)}/companies(${encodeURIComponent(companyId)})/extensions(${encodeURIComponent(packageId)})/Microsoft.NAV.unpublish`,
    );
  }
}
