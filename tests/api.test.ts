import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AdminCenterClient,
  ApiError,
  clearTokenCache,
  MAX_PTE_SIZE_BYTES,
  normalizeOperation,
} from '../src/core/api';
import type { ApiSettings, PteUploadRequest } from '../src/core/types';

const apiSettings: ApiSettings = {
  baseUrl: 'https://api.businesscentral.dynamics.com',
  loginBaseUrl: 'https://login.microsoftonline.com',
  scope: 'https://api.businesscentral.dynamics.com/.default',
  adminCenterVersion: 'v2.29',
  automationVersion: 'v2.0',
};

const TOKEN_URL = 'https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token';
const ADMIN_ROOT = 'https://api.businesscentral.dynamics.com/admin/v2.29/applications/BusinessCentral/environments';
const AUTOMATION_ROOT =
  'https://api.businesscentral.dynamics.com/v2.0/tenant-1/SANDBOX/api/microsoft/automation/v2.0';

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: BodyInit | undefined;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function tokenResponse(token = 'token-1', expiresIn = 3600): Response {
  return jsonResponse({ access_token: token, expires_in: expiresIn, token_type: 'Bearer' });
}

function mockFetch(handler: (call: RecordedCall, index: number) => Response | Promise<Response> | undefined): {
  fetchFn: typeof fetch;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const call: RecordedCall = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
      body: init?.body ?? undefined,
    };
    calls.push(call);
    const response = await handler(call, calls.length - 1);
    if (!response) {
      throw new Error(`Unexpected request: ${call.method} ${call.url}`);
    }
    return response;
  }) as typeof fetch;
  return { fetchFn, calls };
}

function makeClient(
  fetchFn: typeof fetch,
  overrides: { now?: () => number; sleep?: (ms: number) => Promise<void>; clientSecret?: string; tenantId?: string } = {},
): AdminCenterClient {
  return new AdminCenterClient({
    tenantId: overrides.tenantId ?? 'tenant-1',
    clientId: 'client-1',
    clientSecret: overrides.clientSecret ?? 'secret-1',
    api: apiSettings,
    fetchFn,
    now: overrides.now,
    sleep: overrides.sleep,
  });
}

function uploadRequest(overrides: Partial<PteUploadRequest> = {}): PteUploadRequest {
  const content = new TextEncoder().encode('fake-app-package');
  return {
    environmentName: 'SANDBOX',
    appId: '11111111-1111-1111-1111-111111111111',
    fileName: 'Contoso_Base_1.0.0.0.app',
    content,
    deploymentSchedule: 'Immediate',
    syncMode: 'Add',
    languageId: 'en-US',
    acceptIsvEula: true,
    installOrUpdateNeededDependencies: true,
    ...overrides,
  };
}

beforeEach(() => {
  clearTokenCache();
});

describe('AdminCenterClient authentication', () => {
  it('requests a client-credentials token and reuses it for later calls', async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse('token-1');
      }
      if (call.url === `${ADMIN_ROOT}`) {
        return jsonResponse({
          value: [
            {
              name: 'SANDBOX',
              friendlyName: 'My Sandbox',
              type: 'Sandbox',
              status: 'Active',
              versionDetails: { version: '25.4.12345.0' },
              countryCode: 'US',
            },
            { friendlyName: 'Missing name' },
          ],
        });
      }
      if (call.url === `${ADMIN_ROOT}/SANDBOX/apps`) {
        return jsonResponse({
          value: [
            {
              appId: 'aaaa',
              name: 'Contoso Base',
              publisher: 'Contoso',
              version: '1.2.0.0',
              state: 'Installed',
              appType: 'PTE',
              canBeUninstalled: true,
            },
            { name: 'No id' },
          ],
        });
      }
      return undefined;
    });

    const client = makeClient(fetchFn);
    const environments = await client.listEnvironments();
    const apps = await client.listInstalledApps('SANDBOX');

    expect(environments).toEqual([
      {
        name: 'SANDBOX',
        friendlyName: 'My Sandbox',
        type: 'Sandbox',
        status: 'Active',
        version: '25.4.12345.0',
        countryCode: 'US',
        aadTenantId: undefined,
        webClientLoginUrl: undefined,
      },
    ]);
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({
      appId: 'aaaa',
      name: 'Contoso Base',
      publisher: 'Contoso',
      version: '1.2.0.0',
      state: 'Installed',
      appType: 'PTE',
      canBeUninstalled: true,
    });

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST ${TOKEN_URL}`,
      `GET ${ADMIN_ROOT}`,
      `GET ${ADMIN_ROOT}/SANDBOX/apps`,
    ]);
    const tokenCall = calls[0];
    expect(tokenCall.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    const form = new URLSearchParams(String(tokenCall.body));
    expect(form.get('grant_type')).toBe('client_credentials');
    expect(form.get('client_id')).toBe('client-1');
    expect(form.get('client_secret')).toBe('secret-1');
    expect(form.get('scope')).toBe(apiSettings.scope);
    expect(calls[1].headers.Authorization).toBe('Bearer token-1');
    expect(calls[2].headers.Authorization).toBe('Bearer token-1');
  });

  it('refreshes the token once when the API returns 401', async () => {
    let tokenCount = 0;
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        tokenCount += 1;
        return tokenResponse(`token-${tokenCount}`);
      }
      if (call.url === `${ADMIN_ROOT}`) {
        if (calls.filter((item) => item.url === `${ADMIN_ROOT}`).length === 1) {
          return jsonResponse({ error: { message: 'Expired token' } }, 401);
        }
        return jsonResponse({ value: [] });
      }
      return undefined;
    });

    const client = makeClient(fetchFn);
    await expect(client.listEnvironments()).resolves.toEqual([]);
    expect(tokenCount).toBe(2);
    const apiCalls = calls.filter((call) => call.url === `${ADMIN_ROOT}`);
    expect(apiCalls).toHaveLength(2);
    expect(apiCalls[0].headers.Authorization).toBe('Bearer token-1');
    expect(apiCalls[1].headers.Authorization).toBe('Bearer token-2');
    expect(calls.filter((call) => call.url === TOKEN_URL)).toHaveLength(2);
  });

  it('refreshes an expired cached token based on expires_in', async () => {
    let now = 1_000_000;
    let tokenCount = 0;
    const { fetchFn } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        tokenCount += 1;
        return tokenResponse(`token-${tokenCount}`, 100);
      }
      return jsonResponse({ value: [] });
    });
    const client = makeClient(fetchFn, { now: () => now });
    await client.listEnvironments();
    now += 20_000; // Inside the 90 second refresh margin.
    await client.listEnvironments();
    expect(tokenCount).toBe(2);
  });

  it('maps Entra authentication failures to clear errors', async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return jsonResponse(
          { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.' },
          401,
        );
      }
      return undefined;
    });
    const client = makeClient(fetchFn);
    const error = await client.listEnvironments().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).kind).toBe('auth');
    expect((error as ApiError).code).toBe('invalid_client');
    expect((error as ApiError).message).toContain('rejected the client ID or client secret');
    expect(calls).toHaveLength(1);
  });

  it('reports network failures as ApiError with kind network', async () => {
    const fetchFn = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const client = makeClient(fetchFn);
    const error = await client.listEnvironments().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).kind).toBe('network');
    expect((error as ApiError).message).toContain('Could not reach Microsoft Entra');
  });
});

describe('AdminCenterClient PTE upload and polling', () => {
  it('uploads a PTE as multipart/form-data with all install fields', async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      if (call.url === `${ADMIN_ROOT}/SANDBOX/apps/pteInstall`) {
        return jsonResponse({
          id: 'op-42',
          type: 'PteInstall',
          appId: 'app-1',
          status: 'InProgress',
          targetAppVersion: '1.3.0.0',
        });
      }
      return undefined;
    });

    const client = makeClient(fetchFn);
    const request = uploadRequest({ deploymentSchedule: 'UpdateWindow', syncMode: 'ForceSync', languageId: 'da-DK' });
    const operation = await client.uploadPte(request);

    expect(operation).toMatchObject({
      id: 'op-42',
      type: 'PteInstall',
      appId: 'app-1',
      status: 'inprogress',
      targetAppVersion: '1.3.0.0',
    });

    const uploadCall = calls.find((call) => call.url.endsWith('/apps/pteInstall'));
    expect(uploadCall?.method).toBe('POST');
    expect(uploadCall?.headers['Content-Type']).toBeUndefined();
    expect(uploadCall?.headers.Authorization).toBe('Bearer token-1');
    const form = uploadCall?.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('deploymentSchedule')).toBe('UpdateWindow');
    expect(form.get('syncMode')).toBe('ForceSync');
    expect(form.get('languageId')).toBe('da-DK');
    expect(form.get('acceptIsvEula')).toBe('true');
    expect(form.get('installOrUpdateNeededDependencies')).toBe('true');
    const file = form.get('extensionFile');
    expect(file).toBeInstanceOf(Blob);
    expect((file as File).name).toBe('Contoso_Base_1.0.0.0.app');
    expect(await (file as Blob).text()).toBe('fake-app-package');
  });

  it('encodes environment names in URLs', async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      return jsonResponse({ id: 'op-1', status: 'Succeeded' });
    });
    const client = makeClient(fetchFn);
    await client.uploadPte(uploadRequest({ environmentName: 'SANDBOX DK/01' }));
    const uploadCall = calls.find((call) => call.method === 'POST' && call.url !== TOKEN_URL);
    expect(uploadCall?.url).toBe(`${ADMIN_ROOT}/SANDBOX%20DK%2F01/apps/pteInstall`);
  });

  it('rejects invalid uploads before calling the API', async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    const client = makeClient(fetchFn);

    const empty = await client.uploadPte(uploadRequest({ content: new Uint8Array() })).catch((error: unknown) => error);
    expect(empty).toBeInstanceOf(ApiError);
    expect((empty as ApiError).kind).toBe('validation');

    const noEula = await client.uploadPte(uploadRequest({ acceptIsvEula: false })).catch((error: unknown) => error);
    expect((noEula as ApiError).kind).toBe('validation');
    expect((noEula as ApiError).message).toContain('EULA');

    const tooLarge = await client
      .uploadPte(uploadRequest({ content: { byteLength: MAX_PTE_SIZE_BYTES + 1 } as unknown as Uint8Array }))
      .catch((error: unknown) => error);
    expect((tooLarge as ApiError).kind).toBe('validation');
    expect((tooLarge as ApiError).message).toContain('50 MB');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('fails when the upload response has no operation id', async () => {
    const { fetchFn } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      return jsonResponse({ status: 'InProgress' });
    });
    const client = makeClient(fetchFn);
    const error = await client.uploadPte(uploadRequest()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toContain('no operation ID');
  });

  it('polls an app operation and unwraps value envelopes', async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      if (call.url === `${ADMIN_ROOT}/SANDBOX/apps/app%2F1/operations/op%2042`) {
        return jsonResponse({
          value: [
            { id: 'other', status: 'Succeeded' },
            { id: 'op 42', status: 'InProgress', targetAppVersion: '2.0.0.0' },
          ],
        });
      }
      return undefined;
    });
    const client = makeClient(fetchFn);
    const operation = await client.getAppOperation('SANDBOX', 'app/1', 'op 42');
    expect(operation).toMatchObject({ id: 'op 42', status: 'inprogress', targetAppVersion: '2.0.0.0' });
    expect(calls[1].url).toBe(`${ADMIN_ROOT}/SANDBOX/apps/app%2F1/operations/op%2042`);
  });

  it('lists and cancels scheduled PTE versions', async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      if (call.url === `${ADMIN_ROOT}/SANDBOX/apps/scheduledPteOperations`) {
        return jsonResponse({
          value: [
            {
              id: 'op-9',
              appId: 'app-9',
              status: 'Scheduled',
              scheduleKind: 'UpdateWindow',
              targetAppVersion: '3.0.0.0',
              parameters: { syncMode: 'Add' },
            },
            { status: 'Scheduled' },
          ],
        });
      }
      if (call.url === `${ADMIN_ROOT}/SANDBOX/apps/app-9/removeScheduledPteVersion`) {
        return jsonResponse({ id: 'op-10', status: 'Succeeded' });
      }
      return undefined;
    });
    const client = makeClient(fetchFn);
    const scheduled = await client.listScheduledPteOperations('SANDBOX');
    expect(scheduled).toHaveLength(2);
    expect(scheduled[0]).toMatchObject({
      id: 'op-9',
      appId: 'app-9',
      status: 'scheduled',
      scheduleKind: 'UpdateWindow',
      parameters: { syncMode: 'Add' },
    });
    expect(scheduled[1].id).toBe('');

    const cancel = await client.cancelScheduledPteVersion('SANDBOX', 'app-9', '3.0.0.0', 'UpdateWindow');
    expect(cancel).toMatchObject({ id: 'op-10', status: 'succeeded' });
    const cancelCall = calls.find((call) => call.url.endsWith('/removeScheduledPteVersion'));
    expect(cancelCall?.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(cancelCall?.body))).toEqual({ targetVersion: '3.0.0.0', scheduleKind: 'UpdateWindow' });
  });

  it('reads the environment update window and next selected update schedule', async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      if (call.url === `${ADMIN_ROOT}/SANDBOX/settings/upgrade`) {
        return jsonResponse({
          preferredStartTime: '22:00',
          preferredEndTime: '23:00',
          timeZoneId: 'Romance Standard Time',
          preferredStartTimeUtc: '2027-01-01T22:00:00Z',
          preferredEndTimeUtc: '2027-01-01T23:00:00Z',
        });
      }
      if (call.url === `${ADMIN_ROOT}/SANDBOX/updates`) {
        return jsonResponse({
          value: [
            {
              targetVersion: '26.2',
              available: true,
              selected: false,
              scheduleDetails: { selectedDateTime: '2026-12-15T02:00:00Z', updateStatus: 'scheduled' },
            },
            {
              targetVersion: '27.0',
              available: true,
              selected: true,
              scheduleDetails: {
                selectedDateTime: '2027-01-15T02:00:00Z',
                updateStatus: 'scheduled',
                ignoreUpdateWindow: false,
                rolloutStatus: 'Active',
              },
              targetVersionType: 'GA',
            },
            {
              targetVersion: '27.1',
              available: false,
              selected: false,
              expectedAvailability: { month: 4, year: 2027 },
            },
          ],
        });
      }
      return undefined;
    });
    const client = makeClient(fetchFn);
    await expect(client.getUpdateWindow('SANDBOX')).resolves.toEqual({
      preferredStartTimeUtc: '2027-01-01T22:00:00Z',
      preferredEndTimeUtc: '2027-01-01T23:00:00Z',
      preferredStartTime: '22:00',
      preferredEndTime: '23:00',
      timeZoneId: 'Romance Standard Time',
    });
    await expect(client.getNextEnvironmentUpdate('SANDBOX')).resolves.toEqual({
      targetVersion: '27.0',
      scheduledAtUtc: '2027-01-15T02:00:00Z',
      status: 'scheduled',
      expectedMonth: undefined,
      expectedYear: undefined,
    });
    expect(calls.map((call) => call.url)).toContain(`${ADMIN_ROOT}/SANDBOX/settings/upgrade`);
    expect(calls.map((call) => call.url)).toContain(`${ADMIN_ROOT}/SANDBOX/updates`);
  });

  it('returns no update timing when settings are null or no update is selected', async () => {
    const { fetchFn } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      if (call.url === `${ADMIN_ROOT}/SANDBOX/settings/upgrade`) {
        return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (call.url === `${ADMIN_ROOT}/SANDBOX/updates`) {
        return jsonResponse({ value: [{ targetVersion: '26.2', selected: false }] });
      }
      return undefined;
    });
    const client = makeClient(fetchFn);
    await expect(client.getUpdateWindow('SANDBOX')).resolves.toBeUndefined();
    await expect(client.getNextEnvironmentUpdate('SANDBOX')).resolves.toBeUndefined();
  });

  it('normalizes scheduled PTE operation fields and parameter fallbacks', async () => {
    const { fetchFn } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      if (call.url === `${ADMIN_ROOT}/SANDBOX/apps/scheduledPteOperations`) {
        return jsonResponse({
          value: [
            {
              id: 'op-11',
              status: 'Scheduled',
              createdOn: '2026-12-31T10:00:00Z',
              createdBy: 'app-principal-1',
              parameters: {
                appId: 'app-11',
                targetAppVersion: '4.0.0.0',
                sourceAppVersion: '3.0.0.0',
                scheduleKind: 'NextMajorUpdate',
                name: 'Contoso Reporting',
                publisher: 'Contoso',
                targetRelease: '29.0.0.0',
                syncMode: 'Add',
                languageId: 'en-US',
                countryCode: 'US',
              },
            },
          ],
        });
      }
      return undefined;
    });
    const client = makeClient(fetchFn);
    const [operation] = await client.listScheduledPteOperations('SANDBOX');
    expect(operation).toMatchObject({
      id: 'op-11',
      appId: 'app-11',
      status: 'scheduled',
      scheduleKind: 'NextMajorUpdate',
      targetAppVersion: '4.0.0.0',
      sourceAppVersion: '3.0.0.0',
      name: 'Contoso Reporting',
      publisher: 'Contoso',
      targetRelease: '29.0.0.0',
      syncMode: 'Add',
      languageId: 'en-US',
      countryCode: 'US',
      createdOn: '2026-12-31T10:00:00Z',
      createdBy: 'app-principal-1',
    });
    expect(operation.parameters).toMatchObject({ targetRelease: '29.0.0.0' });
  });
});

describe('AdminCenterClient errors and retries', () => {
  it('extracts API error details, hints, and dependency requirements', async () => {
    const { fetchFn } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      return jsonResponse(
        {
          error: {
            code: 'ExtensionDependenciesNotMet',
            message: 'The extension has dependencies that are not installed.',
            data: {
              requirements: [
                { type: 'Extension', appId: 'dep-1', name: 'Base App', publisher: 'Contoso', version: '1.0.0.0' },
                { type: 'Extension', appId: 'dep-2', name: 'Other App', version: '2.0.0.0' },
              ],
            },
          },
        },
        403,
      );
    });
    const client = makeClient(fetchFn);
    const error = await client.listInstalledApps('SANDBOX').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(403);
    expect(apiError.code).toBe('ExtensionDependenciesNotMet');
    expect(apiError.message).toContain('The extension has dependencies that are not installed.');
    expect(apiError.message).toContain('[ExtensionDependenciesNotMet]');
    expect(apiError.message).toContain('HTTP 403, GET');
    expect(apiError.message).toContain('/apps');
    expect(apiError.message).toContain('AdminCenter.ReadWrite.All');
    expect(apiError.requirements).toHaveLength(2);
    expect(apiError.requirements[0]).toEqual({
      appId: 'dep-1',
      name: 'Base App',
      publisher: 'Contoso',
      version: '1.0.0.0',
      type: 'Extension',
    });
  });

  it('includes operationId from API errors', async () => {
    const { fetchFn } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      return jsonResponse(
        { error: { code: 'InstallFailed', message: 'Install failed.', operationId: 'op-77' } },
        400,
      );
    });
    const client = makeClient(fetchFn);
    const error = (await client.listInstalledApps('SANDBOX').catch((caught: unknown) => caught)) as ApiError;
    expect(error.operationId).toBe('op-77');
    expect(error.message).toContain('(HTTP 400');
  });

  it('handles non-JSON error bodies without leaking HTML', async () => {
    const { fetchFn } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      return new Response('<html><body>Bad gateway</body></html>', { status: 500 });
    });
    const client = makeClient(fetchFn);
    const error = (await client.listEnvironments().catch((caught: unknown) => caught)) as ApiError;
    expect(error.message).toContain('Request failed with HTTP 500.');
    expect(error.message).not.toContain('<html>');
  });

  it('retries GET requests on 429 using Retry-After', async () => {
    const sleep = vi.fn(async () => undefined);
    let attempts = 0;
    const { fetchFn } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      attempts += 1;
      if (attempts === 1) {
        return jsonResponse({ error: { message: 'Too many requests' } }, 429, { 'Retry-After': '2' });
      }
      return jsonResponse({ value: [] });
    });
    const client = makeClient(fetchFn, { sleep });
    await expect(client.listEnvironments()).resolves.toEqual([]);
    expect(attempts).toBe(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it('does not retry POST requests on 503', async () => {
    const sleep = vi.fn(async () => undefined);
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      return jsonResponse({ error: { message: 'Service unavailable' } }, 503);
    });
    const client = makeClient(fetchFn, { sleep });
    await expect(
      client.cancelScheduledPteVersion('SANDBOX', 'app-1', '1.0.0.0', 'UpdateWindow'),
    ).rejects.toBeInstanceOf(ApiError);
    expect(calls.filter((call) => call.url !== TOKEN_URL)).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe('AdminCenterClient Automation API', () => {
  it('lists automation extensions across pages and unpublishes with a cached company id', async () => {
    const nextLink = `${AUTOMATION_ROOT}/companies(company-1)/extensions?$skiptoken=page2`;
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      if (call.url === `${AUTOMATION_ROOT}/companies`) {
        return jsonResponse({ value: [{ id: 'company-1', name: 'CRONUS' }] });
      }
      if (call.url === `${AUTOMATION_ROOT}/companies(company-1)/extensions`) {
        return jsonResponse({
          value: [
            {
              packageId: 'pkg-old',
              id: 'app-1',
              displayName: 'Contoso Base',
              publisher: 'Contoso',
              versionMajor: 1,
              versionMinor: 2,
              versionBuild: 3,
              versionRevision: 4,
              isInstalled: false,
              publishedAs: 'Tenant',
            },
            { displayName: 'No package id' },
          ],
          '@odata.nextLink': nextLink,
        });
      }
      if (call.url === nextLink) {
        return jsonResponse({
          value: [
            {
              packageId: 'pkg-current',
              id: 'app-1',
              displayName: 'Contoso Base',
              publisher: 'Contoso',
              version: '2.0.0.0',
              isInstalled: true,
              publishedAs: 'Tenant',
            },
          ],
        });
      }
      if (call.url === `${AUTOMATION_ROOT}/companies(company-1)/extensions(pkg-old)/Microsoft.NAV.unpublish`) {
        return new Response(null, { status: 204 });
      }
      return undefined;
    });

    const client = makeClient(fetchFn);
    const extensions = await client.listAutomationExtensions('SANDBOX');
    expect(extensions).toEqual([
      {
        packageId: 'pkg-old',
        id: 'app-1',
        displayName: 'Contoso Base',
        publisher: 'Contoso',
        version: '1.2.3.4',
        isInstalled: false,
        publishedAs: 'Tenant',
      },
      {
        packageId: 'pkg-current',
        id: 'app-1',
        displayName: 'Contoso Base',
        publisher: 'Contoso',
        version: '2.0.0.0',
        isInstalled: true,
        publishedAs: 'Tenant',
      },
    ]);

    await client.unpublishExtensionVersion('SANDBOX', 'pkg-old');
    const companyCalls = calls.filter((call) => call.url === `${AUTOMATION_ROOT}/companies`);
    expect(companyCalls).toHaveLength(1);
    const unpublishCall = calls.find((call) => call.url.endsWith('/Microsoft.NAV.unpublish'));
    expect(unpublishCall?.method).toBe('POST');
    expect(unpublishCall?.url).toBe(
      `${AUTOMATION_ROOT}/companies(company-1)/extensions(pkg-old)/Microsoft.NAV.unpublish`,
    );
  });

  it('reports a clear config error when no company exists', async () => {
    const { fetchFn } = mockFetch((call) => {
      if (call.url === TOKEN_URL) {
        return tokenResponse();
      }
      if (call.url === `${AUTOMATION_ROOT}/companies`) {
        return jsonResponse({ value: [] });
      }
      return undefined;
    });
    const client = makeClient(fetchFn);
    const error = (await client.listAutomationExtensions('SANDBOX').catch((caught: unknown) => caught)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.kind).toBe('config');
    expect(error.message).toContain('No company was found');
  });
});

describe('normalizeOperation', () => {
  it('normalizes common field shapes', () => {
    expect(
      normalizeOperation({ operationId: 'op-1', Status: 'SUCCEEDED', targetVersion: '1.0.0.0', errorMessage: 'none' }),
    ).toEqual({
      id: 'op-1',
      type: undefined,
      appId: undefined,
      status: 'succeeded',
      sourceAppVersion: undefined,
      targetAppVersion: '1.0.0.0',
      createdOn: undefined,
      startedOn: undefined,
      completedOn: undefined,
      errorMessage: 'none',
      scheduleKind: undefined,
      createdBy: undefined,
    });
    expect(normalizeOperation(undefined, 'fallback').id).toBe('fallback');
    expect(normalizeOperation({}).status).toBe('unknown');
  });
});
