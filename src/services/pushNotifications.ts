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

export async function removePushSubscriptionById(params: {
  accessToken: string;
  roleScope: PushRoleScope;
  subscriptionId: string;
  endpointToUnsubscribeLocally?: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    if (params.endpointToUnsubscribeLocally) {
      const current = await getCurrentBrowserPushSubscription();
      if (current && current.endpoint === params.endpointToUnsubscribeLocally) {
        await current.unsubscribe().catch(() => false);
      }
    }

    const res = await fetch(
      `${getPushApiBase(params.roleScope)}/${encodeURIComponent(params.subscriptionId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${params.accessToken}` },
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Could not remove this device.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error while removing device.' };
  }
}

export async function disablePushOnCurrentDevice(params: {
  accessToken: string;
  roleScope: PushRoleScope;
  fallbackEndpoint?: string | null;
  skipLocalUnsubscribe?: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const current = params.fallbackEndpoint
      ? null
      : await getCurrentBrowserPushSubscription();
    const endpoint = params.fallbackEndpoint || current?.endpoint || null;
    if (!params.skipLocalUnsubscribe) {
      const subToClear = current || (await getCurrentBrowserPushSubscription());
      if (subToClear) {
        await subToClear.unsubscribe().catch(() => false);
      }
    }
    if (!endpoint) {
      return { ok: true };
    }

    const res = await fetch(
      `${getPushApiBase(params.roleScope)}?endpoint=${encodeURIComponent(endpoint)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${params.accessToken}` },
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Could not disable notifications on this device.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error disabling push notifications.' };
  }
}

export async function disableAllPushDevices(params: {
  accessToken: string;
  roleScope: PushRoleScope;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const current = await getCurrentBrowserPushSubscription();
    if (current) {
      await current.unsubscribe().catch(() => false);
    }
    const res = await fetch(getPushApiBase(params.roleScope), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${params.accessToken}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Could not disable push notifications.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error disabling all notification devices.' };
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
