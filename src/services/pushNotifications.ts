export type PushRoleScope = 'customer' | 'admin';

export interface ServerPushSubscriptionSummary {
  id: string;
  roleScope: PushRoleScope;
  endpoint: string;
  deviceLabel: string;
  userAgent: string | null;
  isActive: boolean;
  lastSuccessAt: string | null;
  createdAt: string;
}

export interface CustomerPushPreferences {
  orderUpdates: boolean;
  paymentAlerts: boolean;
  shippingUpdates: boolean;
}

export interface AdminPushPreferences {
  newOrders: boolean;
  enquiriesAndQuotes: boolean;
  paymentsAndDisputes: boolean;
  inventoryAlerts: boolean;
}

export type PushPreferencesMap = CustomerPushPreferences | AdminPushPreferences;

export const DEFAULT_CUSTOMER_PUSH_PREFERENCES: CustomerPushPreferences = {
  orderUpdates: true,
  paymentAlerts: true,
  shippingUpdates: true,
};

export const DEFAULT_ADMIN_PUSH_PREFERENCES: AdminPushPreferences = {
  newOrders: true,
  enquiriesAndQuotes: true,
  paymentsAndDisputes: true,
  inventoryAlerts: true,
};

export interface BrowserPushSupportState {
  supported: boolean;
  secureContext: boolean;
  permission: NotificationPermission | 'unsupported';
  requiresIosHomeScreen: boolean;
  isEmbeddedIframe?: boolean;
  reason?: string;
}

export function detectWebPushSupport(): BrowserPushSupportState {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      supported: false,
      secureContext: false,
      permission: 'unsupported',
      requiresIosHomeScreen: false,
      reason: 'Browser notifications are only available in an interactive browser window.',
    };
  }

  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone =
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);

  if (isIos && !isStandalone) {
    return {
      supported: false,
      secureContext: Boolean(window.isSecureContext),
      permission: 'Notification' in window ? Notification.permission : 'unsupported',
      requiresIosHomeScreen: true,
      reason:
        'On iPhone and iPad, tap Share → Add to Home Screen first, then open the installed MK Traders app to enable push notifications.',
    };
  }

  if (!window.isSecureContext) {
    return {
      supported: false,
      secureContext: false,
      permission: 'Notification' in window ? Notification.permission : 'unsupported',
      requiresIosHomeScreen: false,
      reason: 'Web Push notifications require a secure HTTPS connection.',
    };
  }

  const hasApis =
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;

  if (!hasApis) {
    return {
      supported: false,
      secureContext: true,
      permission: 'unsupported',
      requiresIosHomeScreen: false,
      reason:
        'This browser does not support Web Push notifications. Transactional order emails will continue to arrive normally.',
    };
  }

  let isEmbeddedIframe = false;
  try {
    isEmbeddedIframe = window.self !== window.top;
  } catch {
    isEmbeddedIframe = true;
  }

  return {
    supported: true,
    secureContext: true,
    permission: Notification.permission,
    requiresIosHomeScreen: false,
    isEmbeddedIframe,
  };
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function getPushApiBase(roleScope: PushRoleScope): string {
  return roleScope === 'admin'
    ? '/api/admin/push/subscriptions'
    : '/api/customer/push/subscriptions';
}

function getPushPreferencesApiBase(roleScope: PushRoleScope): string {
  return roleScope === 'admin'
    ? '/api/admin/push/preferences'
    : '/api/customer/push/preferences';
}

export async function fetchPublicPushConfig(): Promise<{
  enabled: boolean;
  publicKey: string | null;
}> {
  try {
    const res = await fetch('/api/push/config', { cache: 'no-store' });
    if (!res.ok) return { enabled: false, publicKey: null };
    const data = (await res.json()) as { enabled?: boolean; publicKey?: string | null };
    return {
      enabled: Boolean(data.enabled && data.publicKey),
      publicKey: typeof data.publicKey === 'string' ? data.publicKey : null,
    };
  } catch {
    return { enabled: false, publicKey: null };
  }
}

export const PUSH_OWNER_STORAGE_KEY = 'mkt_push_owner_uid';
export const PUSH_PENDING_RELINQUISH_STORAGE_KEY = 'mkt_push_pending_relinquish';

/**
 * N5: Minimal retry record for failed account-switch server relinquishment.
 * Stores strictly the prior browser push endpoint URL and retry metadata —
 * NEVER stores access tokens, refresh tokens, user credentials, or push encryption keys.
 */
export interface PendingPushRelinquishment {
  endpoint: string;
  failedAt: string;
  attempts: number;
  lastError?: string;
}

export function getStoredPushOwnerUserId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PUSH_OWNER_STORAGE_KEY);
    const trimmed = raw ? raw.trim() : '';
    return trimmed || null;
  } catch {
    return null;
  }
}

export function setStoredPushOwnerUserId(userId: string | null | undefined): void {
  if (typeof window === 'undefined') return;
  const trimmed = typeof userId === 'string' ? userId.trim() : '';
  if (!trimmed) return;
  try {
    window.localStorage.setItem(PUSH_OWNER_STORAGE_KEY, trimmed);
  } catch {
    // Storage unavailable (e.g. private browsing quota); fail gracefully
  }
}

export function clearStoredPushOwnerUserId(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PUSH_OWNER_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

export function getPendingPushRelinquishment(): PendingPushRelinquishment | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PUSH_PENDING_RELINQUISH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingPushRelinquishment> | null;
    if (
      !parsed ||
      typeof parsed.endpoint !== 'string' ||
      !parsed.endpoint.trim().startsWith('https://')
    ) {
      window.localStorage.removeItem(PUSH_PENDING_RELINQUISH_STORAGE_KEY);
      return null;
    }
    return {
      endpoint: parsed.endpoint.trim(),
      failedAt: typeof parsed.failedAt === 'string' ? parsed.failedAt : new Date().toISOString(),
      attempts: Math.max(1, Math.floor(Number(parsed.attempts) || 1)),
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError.slice(0, 240) : undefined,
    };
  } catch {
    return null;
  }
}

export function savePendingPushRelinquishment(params: {
  endpoint: string;
  lastError?: string;
}): PendingPushRelinquishment | null {
  if (typeof window === 'undefined') return null;
  const endpoint = params.endpoint.trim();
  if (!endpoint.startsWith('https://')) return null;

  const existing = getPendingPushRelinquishment();
  const attempts =
    existing && existing.endpoint === endpoint ? existing.attempts + 1 : 1;
  const record: PendingPushRelinquishment = {
    endpoint,
    failedAt: new Date().toISOString(),
    attempts,
    lastError: params.lastError ? params.lastError.slice(0, 240) : undefined,
  };
  try {
    window.localStorage.setItem(PUSH_PENDING_RELINQUISH_STORAGE_KEY, JSON.stringify(record));
    return record;
  } catch {
    return null;
  }
}

export function clearPendingPushRelinquishment(onlyIfEndpoint?: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (onlyIfEndpoint) {
      const existing = getPendingPushRelinquishment();
      if (existing && existing.endpoint !== onlyIfEndpoint.trim()) return;
    }
    window.localStorage.removeItem(PUSH_PENDING_RELINQUISH_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

export async function getCurrentBrowserPushSubscription(): Promise<PushSubscription | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return null;
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg || !reg.pushManager) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function relinquishForeignBrowserPushEndpoint(params: {
  accessToken: string;
  endpoint: string;
}): Promise<{ ok: boolean; relinquished: boolean; error?: string }> {
  try {
    const res = await fetch('/api/push/relinquish-device', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({ endpoint: params.endpoint }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = data?.error || 'Could not relinquish previous browser push endpoint.';
      console.error('[push] Failed to relinquish previous account push endpoint:', {
        status: res.status,
        error,
      });
      return { ok: false, relinquished: false, error };
    }
    return {
      ok: true,
      relinquished: Boolean(data?.relinquished),
    };
  } catch (err) {
    const error =
      err instanceof Error
        ? err.message
        : 'Network error relinquishing previous account push endpoint.';
    console.error('[push] Network error relinquishing previous account push endpoint:', error);
    return { ok: false, relinquished: false, error };
  }
}

/**
 * N5: Safely and idempotently retries server-side relinquishment for a previously failed
 * account-switch browser push endpoint. Strictly limited to that exact stored endpoint;
 * never auto-subscribes the newly signed-in account.
 */
export async function retryPendingPushRelinquishment(params: {
  accessToken: string;
}): Promise<{
  ok: boolean;
  pending: boolean;
  relinquished: boolean;
  endpoint?: string;
  error?: string;
}> {
  const pending = getPendingPushRelinquishment();
  if (!pending) {
    return { ok: true, pending: false, relinquished: false };
  }

  const relRes = await relinquishForeignBrowserPushEndpoint({
    accessToken: params.accessToken,
    endpoint: pending.endpoint,
  });

  if (!relRes.ok) {
    savePendingPushRelinquishment({
      endpoint: pending.endpoint,
      lastError: relRes.error,
    });
    return {
      ok: false,
      pending: true,
      relinquished: false,
      endpoint: pending.endpoint,
      error: relRes.error || 'Could not complete server push cleanup for the previous account.',
    };
  }

  clearPendingPushRelinquishment(pending.endpoint);

  // Defensively ensure the browser is also locally unsubscribed if it still holds the old endpoint.
  const current = await getCurrentBrowserPushSubscription();
  if (current && current.endpoint === pending.endpoint) {
    const unsubOk = await current.unsubscribe().catch(() => false);
    if (unsubOk) {
      clearStoredPushOwnerUserId();
    }
  }

  return {
    ok: true,
    pending: false,
    relinquished: relRes.relinquished,
    endpoint: pending.endpoint,
  };
}

export async function cleanupPushOnAccountSwitch(params: {
  accessToken?: string | null;
}): Promise<{
  ok: boolean;
  unsubscribed: boolean;
  relinquished: boolean;
  pendingRetry: boolean;
  error?: string;
}> {
  const current = await getCurrentBrowserPushSubscription();
  if (!current) {
    const existingPending = getPendingPushRelinquishment();
    if (existingPending && params.accessToken) {
      const retryRes = await retryPendingPushRelinquishment({ accessToken: params.accessToken });
      if (retryRes.ok) {
        clearStoredPushOwnerUserId();
      }
      return {
        ok: retryRes.ok,
        unsubscribed: false,
        relinquished: retryRes.relinquished,
        pendingRetry: retryRes.pending,
        error: retryRes.error,
      };
    }
    if (!existingPending) {
      clearStoredPushOwnerUserId();
      return { ok: true, unsubscribed: false, relinquished: false, pendingRetry: false };
    }
    return {
      ok: false,
      unsubscribed: false,
      relinquished: false,
      pendingRetry: true,
      error: existingPending.lastError || 'Server push cleanup for the previous account is still pending.',
    };
  }

  let serverOk = false;
  let relinquished = false;
  let serverError: string | undefined;
  let pendingRetry = false;

  if (params.accessToken && current.endpoint) {
    const relRes = await relinquishForeignBrowserPushEndpoint({
      accessToken: params.accessToken,
      endpoint: current.endpoint,
    });
    serverOk = relRes.ok;
    relinquished = relRes.relinquished;
    serverError = relRes.error;
    if (relRes.ok) {
      clearPendingPushRelinquishment(current.endpoint);
    } else {
      // N5: Persist the old endpoint BEFORE local unsubscribe so retries can complete server cleanup.
      savePendingPushRelinquishment({
        endpoint: current.endpoint,
        lastError: relRes.error,
      });
      pendingRetry = true;
    }
  } else if (current.endpoint) {
    serverError = 'Server push cleanup is pending an authenticated session.';
    savePendingPushRelinquishment({
      endpoint: current.endpoint,
      lastError: serverError,
    });
    pendingRetry = true;
  }

  let unsubscribed = false;
  let unsubError: string | undefined;
  try {
    unsubscribed = await current.unsubscribe();
    if (!unsubscribed) {
      unsubError = 'Browser push subscription unsubscribe returned false.';
      console.error('[push] Failed to unsubscribe local browser push subscription on account switch.');
    }
  } catch (err) {
    unsubError = err instanceof Error ? err.message : 'Browser push unsubscribe threw an error.';
    console.error('[push] Error unsubscribing local browser push subscription on account switch:', unsubError);
  }

  if (unsubscribed) {
    clearStoredPushOwnerUserId();
  }

  const ok = serverOk && unsubscribed;
  return {
    ok,
    unsubscribed,
    relinquished,
    pendingRetry,
    error: serverError || unsubError,
  };
}

export async function fetchServerPushSubscriptions(
  accessToken: string,
  roleScope: PushRoleScope,
): Promise<{
  ok: boolean;
  enabled: boolean;
  subscriptions: ServerPushSubscriptionSummary[];
  error?: string;
}> {
  try {
    const res = await fetch(getPushApiBase(roleScope), {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        enabled: false,
        subscriptions: [],
        error: data?.error || 'Could not load notification devices.',
      };
    }
    return {
      ok: true,
      enabled: Boolean(data?.enabled),
      subscriptions: Array.isArray(data?.subscriptions)
        ? (data.subscriptions as ServerPushSubscriptionSummary[])
        : [],
    };
  } catch {
    return {
      ok: false,
      enabled: false,
      subscriptions: [],
      error: 'Network error loading notification preferences.',
    };
  }
}

/**
 * Registers `/sw.js`, requests browser notification permission ONLY when called from an explicit user click,
 * subscribes with the server's public VAPID key, and saves the subscription to Supabase via the Worker API.
 */
export async function enablePushForCurrentDevice(params: {
  accessToken: string;
  roleScope: PushRoleScope;
  deviceLabel?: string;
  userId?: string | null;
}): Promise<
  | { ok: true; subscription: ServerPushSubscriptionSummary; endpoint: string }
  | { ok: false; error: string; permission?: NotificationPermission | 'unsupported' }
> {
  const support = detectWebPushSupport();
  if (!support.supported) {
    return {
      ok: false,
      permission: support.permission,
      error: support.reason || 'Push notifications are not supported on this device.',
    };
  }

  const config = await fetchPublicPushConfig();
  if (!config.enabled || !config.publicKey) {
    return {
      ok: false,
      error:
        'Browser push notifications are not yet enabled on the server (VAPID keys are not configured). Order emails remain active.',
    };
  }

  let permission: NotificationPermission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    return {
      ok: false,
      permission,
      error:
        permission === 'denied'
          ? 'Browser notifications are blocked for this site. Please allow notifications in your browser site settings and try again.'
          : 'Notification permission was dismissed before enabling alerts.',
    };
  }

  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;

    let browserSub = await registration.pushManager.getSubscription();
    if (!browserSub) {
      browserSub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(config.publicKey),
      });
    }

    const serialized = browserSub.toJSON();
    if (!serialized.endpoint || !serialized.keys?.p256dh || !serialized.keys?.auth) {
      return {
        ok: false,
        error: 'The browser did not return complete Web Push encryption keys.',
      };
    }

    const res = await fetch(getPushApiBase(params.roleScope), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({
        subscription: {
          endpoint: serialized.endpoint,
          keys: {
            p256dh: serialized.keys.p256dh,
            auth: serialized.keys.auth,
          },
        },
        deviceLabel: params.deviceLabel,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error: data?.error || 'Could not save push notification subscription on the server.',
      };
    }

    if (params.userId) {
      setStoredPushOwnerUserId(params.userId);
    }

    return {
      ok: true,
      subscription: data.subscription as ServerPushSubscriptionSummary,
      endpoint: serialized.endpoint,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Could not register this device for push notifications.',
    };
  }
}

function parseRemainingActiveScopes(data: unknown): PushRoleScope[] | null | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const raw = (data as Record<string, unknown>).remainingActiveScopes;
  if (raw === null) return null;
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((s): s is PushRoleScope => s === 'customer' || s === 'admin');
}

function shouldUnsubscribeLocally(
  remainingActiveScopes: PushRoleScope[] | null | undefined,
  skipLocalUnsubscribe?: boolean,
): boolean {
  if (skipLocalUnsubscribe) return false;
  // If server returned null (could not verify other scopes), fail safe by NOT breaking the other scope.
  if (remainingActiveScopes === null) return false;
  if (Array.isArray(remainingActiveScopes)) {
    return remainingActiveScopes.length === 0;
  }
  return true;
}

/**
 * N6: Queries the server for the authoritative remaining active push scopes for a browser endpoint
 * belonging to the authenticated caller.
 */
export async function fetchRemainingActiveScopesForEndpoint(params: {
  accessToken: string;
  endpoint: string;
}): Promise<{
  ok: boolean;
  remainingActiveScopes: PushRoleScope[] | null;
  error?: string;
}> {
  try {
    const res = await fetch(
      `/api/push/endpoint-scopes?endpoint=${encodeURIComponent(params.endpoint)}`,
      {
        headers: { Authorization: `Bearer ${params.accessToken}` },
        cache: 'no-store',
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        remainingActiveScopes: null,
        error: data?.error || 'Could not verify remaining active notification scopes.',
      };
    }
    const parsed = parseRemainingActiveScopes(data);
    return {
      ok: Array.isArray(parsed),
      remainingActiveScopes: Array.isArray(parsed) ? parsed : null,
    };
  } catch {
    return {
      ok: false,
      remainingActiveScopes: null,
      error: 'Network error verifying remaining notification scopes.',
    };
  }
}

interface EndpointDisableCoordinator {
  pendingCount: number;
  hadConcurrentOverlap: boolean;
  queue: Promise<void>;
}

const endpointDisableCoordinators = new Map<string, EndpointDisableCoordinator>();

/**
 * N6: Serializes disable operations per browser push endpoint and detects concurrent
 * customer + admin disable overlap so local unsubscribe decisions never race on stale
 * server scope snapshots.
 */
async function withEndpointDisableLock<T>(
  endpoint: string | null | undefined,
  task: (ctx: { hadConcurrentOverlap: () => boolean; isLastInBatch: () => boolean }) => Promise<T>,
): Promise<T> {
  const key = endpoint?.trim();
  if (!key) {
    return task({
      hadConcurrentOverlap: () => false,
      isLastInBatch: () => true,
    });
  }

  let coord = endpointDisableCoordinators.get(key);
  if (!coord) {
    coord = { pendingCount: 0, hadConcurrentOverlap: false, queue: Promise.resolve() };
    endpointDisableCoordinators.set(key, coord);
  }
  coord.pendingCount += 1;
  if (coord.pendingCount > 1) {
    coord.hadConcurrentOverlap = true;
  }

  const prevQueue = coord.queue;
  let releaseQueue!: () => void;
  coord.queue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });

  await prevQueue;
  try {
    return await task({
      hadConcurrentOverlap: () => Boolean(coord?.hadConcurrentOverlap),
      isLastInBatch: () => (coord?.pendingCount ?? 1) <= 1,
    });
  } finally {
    coord.pendingCount -= 1;
    if (coord.pendingCount <= 0) {
      endpointDisableCoordinators.delete(key);
    }
    releaseQueue();
  }
}

async function reconcileLocalUnsubscribeAfterDisable(params: {
  accessToken: string;
  endpoint: string | null | undefined;
  initialRemainingScopes: PushRoleScope[] | null | undefined;
  hadConcurrentOverlap: boolean;
  isLastInBatch: boolean;
  skipLocalUnsubscribe?: boolean;
  currentSub?: PushSubscription | null;
}): Promise<{
  localUnsubscribed: boolean;
  remainingActiveScopes: PushRoleScope[] | null | undefined;
}> {
  let effectiveRemaining = params.initialRemainingScopes;
  const targetEndpoint = params.endpoint?.trim() || null;

  if (params.skipLocalUnsubscribe || !targetEndpoint) {
    return { localUnsubscribed: false, remainingActiveScopes: effectiveRemaining };
  }

  // N6: If concurrent disables overlapped on this endpoint and the last operation still saw
  // non-empty remaining scopes (e.g. due to interleaved server reads/replicas), perform an
  // authoritative post-quiesce scope check before leaving a stale local subscription behind.
  if (
    params.hadConcurrentOverlap &&
    params.isLastInBatch &&
    !shouldUnsubscribeLocally(effectiveRemaining, false)
  ) {
    const recheck = await fetchRemainingActiveScopesForEndpoint({
      accessToken: params.accessToken,
      endpoint: targetEndpoint,
    });
    effectiveRemaining = recheck.ok ? recheck.remainingActiveScopes : null;
  }

  let localUnsubscribed = false;
  if (shouldUnsubscribeLocally(effectiveRemaining, false)) {
    const subToClear =
      (await getCurrentBrowserPushSubscription()) ?? params.currentSub ?? null;
    if (subToClear && subToClear.endpoint === targetEndpoint) {
      localUnsubscribed = await subToClear.unsubscribe().catch(() => false);
      if (localUnsubscribed) {
        clearStoredPushOwnerUserId();
      }
    }
  }

  return { localUnsubscribed, remainingActiveScopes: effectiveRemaining };
}

export async function removePushSubscriptionById(params: {
  accessToken: string;
  roleScope: PushRoleScope;
  subscriptionId: string;
  endpointToUnsubscribeLocally?: string | null;
}): Promise<{
  ok: boolean;
  localUnsubscribed?: boolean;
  remainingActiveScopes?: PushRoleScope[] | null;
  error?: string;
}> {
  try {
    const initialCurrent = await getCurrentBrowserPushSubscription();
    const lockEndpoint =
      params.endpointToUnsubscribeLocally?.trim() || initialCurrent?.endpoint || null;

    return await withEndpointDisableLock(lockEndpoint, async (lockCtx) => {
      // D4 + N6: Delete on server FIRST (serialized per endpoint) so server returns
      // authoritative remainingActiveScopes for this endpoint.
      const res = await fetch(
        `${getPushApiBase(params.roleScope)}/${encodeURIComponent(params.subscriptionId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${params.accessToken}` },
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          localUnsubscribed: false,
          error: data?.error || 'Could not remove this device.',
        };
      }

      const initialRemainingScopes = parseRemainingActiveScopes(data);
      const deletedEndpoint =
        typeof data?.deletedEndpoint === 'string' && data.deletedEndpoint.trim()
          ? data.deletedEndpoint.trim()
          : params.endpointToUnsubscribeLocally || null;

      const reconciled = await reconcileLocalUnsubscribeAfterDisable({
        accessToken: params.accessToken,
        endpoint: deletedEndpoint,
        initialRemainingScopes,
        hadConcurrentOverlap: lockCtx.hadConcurrentOverlap(),
        isLastInBatch: lockCtx.isLastInBatch(),
        skipLocalUnsubscribe: false,
        currentSub: initialCurrent,
      });

      return {
        ok: true,
        localUnsubscribed: reconciled.localUnsubscribed,
        remainingActiveScopes: reconciled.remainingActiveScopes,
      };
    });
  } catch {
    return { ok: false, localUnsubscribed: false, error: 'Network error while removing device.' };
  }
}

export async function disablePushOnCurrentDevice(params: {
  accessToken: string;
  roleScope: PushRoleScope;
  fallbackEndpoint?: string | null;
  skipLocalUnsubscribe?: boolean;
}): Promise<{
  ok: boolean;
  localUnsubscribed?: boolean;
  remainingActiveScopes?: PushRoleScope[] | null;
  error?: string;
}> {
  try {
    const current = await getCurrentBrowserPushSubscription();
    const endpoint = params.fallbackEndpoint || current?.endpoint || null;
    if (!endpoint) {
      return { ok: true, localUnsubscribed: false, remainingActiveScopes: [] };
    }

    const runDisable = async (lockCtx: {
      hadConcurrentOverlap: () => boolean;
      isLastInBatch: () => boolean;
    }) => {
      // D4 + N6: Remove scope on server FIRST and only unsubscribe browser locally if NO active scope remains.
      const res = await fetch(
        `${getPushApiBase(params.roleScope)}?endpoint=${encodeURIComponent(endpoint)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${params.accessToken}` },
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          localUnsubscribed: false,
          error: data?.error || 'Could not disable notifications on this device.',
        };
      }

      const initialRemainingScopes = parseRemainingActiveScopes(data);
      const reconciled = await reconcileLocalUnsubscribeAfterDisable({
        accessToken: params.accessToken,
        endpoint,
        initialRemainingScopes,
        hadConcurrentOverlap: lockCtx.hadConcurrentOverlap(),
        isLastInBatch: lockCtx.isLastInBatch(),
        skipLocalUnsubscribe: params.skipLocalUnsubscribe,
        currentSub: current,
      });

      return {
        ok: true,
        localUnsubscribed: reconciled.localUnsubscribed,
        remainingActiveScopes: reconciled.remainingActiveScopes,
      };
    };

    if (params.skipLocalUnsubscribe) {
      return await runDisable({
        hadConcurrentOverlap: () => false,
        isLastInBatch: () => true,
      });
    }

    return await withEndpointDisableLock(endpoint, runDisable);
  } catch {
    return { ok: false, localUnsubscribed: false, error: 'Network error disabling push notifications.' };
  }
}

export async function disableAllPushDevices(params: {
  accessToken: string;
  roleScope: PushRoleScope;
}): Promise<{
  ok: boolean;
  localUnsubscribed?: boolean;
  remainingActiveScopes?: PushRoleScope[] | null;
  error?: string;
}> {
  try {
    const current = await getCurrentBrowserPushSubscription();
    const endpoint = current?.endpoint || null;

    return await withEndpointDisableLock(endpoint, async (lockCtx) => {
      const checkParam = endpoint ? `?checkEndpoint=${encodeURIComponent(endpoint)}` : '';

      // D4 + N6: Delete all devices in this scope on server FIRST, passing checkEndpoint so the server
      // authoritatively confirms whether the other scope (customer/admin) still needs this browser endpoint.
      const res = await fetch(`${getPushApiBase(params.roleScope)}${checkParam}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${params.accessToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          localUnsubscribed: false,
          error: data?.error || 'Could not disable push notifications.',
        };
      }

      const initialRemainingScopes = parseRemainingActiveScopes(data);
      const reconciled = await reconcileLocalUnsubscribeAfterDisable({
        accessToken: params.accessToken,
        endpoint,
        initialRemainingScopes,
        hadConcurrentOverlap: lockCtx.hadConcurrentOverlap(),
        isLastInBatch: lockCtx.isLastInBatch(),
        skipLocalUnsubscribe: false,
        currentSub: current,
      });

      return {
        ok: true,
        localUnsubscribed: reconciled.localUnsubscribed,
        remainingActiveScopes: reconciled.remainingActiveScopes,
      };
    });
  } catch {
    return {
      ok: false,
      localUnsubscribed: false,
      error: 'Network error disabling all notification devices.',
    };
  }
}

export async function fetchPushPreferences(
  accessToken: string,
  roleScope: PushRoleScope,
): Promise<{ ok: boolean; preferences: PushPreferencesMap; error?: string }> {
  const fallback =
    roleScope === 'admin'
      ? { ...DEFAULT_ADMIN_PUSH_PREFERENCES }
      : { ...DEFAULT_CUSTOMER_PUSH_PREFERENCES };
  try {
    const res = await fetch(getPushPreferencesApiBase(roleScope), {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.preferences) {
      return {
        ok: false,
        preferences: fallback,
        error: data?.error || 'Could not load notification preferences.',
      };
    }
    return {
      ok: true,
      preferences: { ...fallback, ...(data.preferences as Record<string, boolean>) } as PushPreferencesMap,
    };
  } catch {
    return {
      ok: false,
      preferences: fallback,
      error: 'Network error loading notification preferences.',
    };
  }
}

export async function updatePushPreferences(
  accessToken: string,
  roleScope: PushRoleScope,
  preferences: PushPreferencesMap,
): Promise<{ ok: boolean; preferences?: PushPreferencesMap; error?: string }> {
  try {
    const res = await fetch(getPushPreferencesApiBase(roleScope), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ preferences }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Could not save notification preferences.' };
    }
    return { ok: true, preferences: data.preferences as PushPreferencesMap };
  } catch {
    return { ok: false, error: 'Network error saving notification preferences.' };
  }
}

export async function syncRenewedPushSubscription(params: {
  accessToken: string;
  roleScope: PushRoleScope;
  oldEndpoint?: string | null;
  subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
}): Promise<{ ok: boolean }> {
  try {
    const saveRes = await fetch(getPushApiBase(params.roleScope), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({ subscription: params.subscription }),
    });
    if (!saveRes.ok) return { ok: false };

    if (params.oldEndpoint && params.oldEndpoint !== params.subscription.endpoint) {
      await fetch(
        `${getPushApiBase(params.roleScope)}?endpoint=${encodeURIComponent(params.oldEndpoint)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${params.accessToken}` },
        },
      ).catch(() => null);
    }
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
