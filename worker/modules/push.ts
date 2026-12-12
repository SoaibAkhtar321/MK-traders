import { AsyncLocalStorage } from 'node:async_hooks';
import { randomHex } from '../lib/crypto';
import { isProductionEnv } from '../lib/env';
import { jsonError, jsonResponse, parseJsonBody, safeDecodeURIComponent } from '../lib/http';
import { buildPostgrestInFilter } from '../lib/postgrest';
import { enforceRateLimit } from '../lib/rateLimit';
import {
  inspectSupabaseError,
  isSupabaseConfigured,
  recordAuditLog,
  runtimeState,
  supabaseAdminFetch,
  withKeyLock,
  type LocalPushDeliveryRecord,
  type LocalPushOutboxRecord,
  type LocalPushSubscriptionRecord,
} from '../lib/state';
import {
  isValidPushEndpointUrl,
  isVapidConfigured,
  sendWebPushMessage,
  validatePushSubscriptionKeys,
  type WebPushPayload,
} from '../lib/webPush';
import type { Env } from '../types';
import {
  hasRolePermission,
  requireAdmin,
  requireCustomer,
  type AdminPermission,
  type CustomerRole,
} from './auth';

export type CustomerOrderPushEvent =
  | 'order_placed'
  | 'payment_confirmed'
  | 'payment_failed'
  | 'order_accepted'
  | 'order_processing'
  | 'order_shipped'
  | 'out_for_delivery'
  | 'order_delivered'
  | 'order_cancelled'
  | 'refund_initiated'
  | 'refund_completed'
  | 'refund_update';

export type AdminAlertPushEvent =
  | 'admin_new_order'
  | 'admin_bulk_enquiry'
  | 'admin_quotation_request'
  | 'admin_bank_transfer_proof'
  | 'admin_manual_verification'
  | 'admin_payment_dispute'
  | 'admin_payment_failure'
  | 'admin_refund_action'
  | 'admin_low_stock';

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

export type PushPreferencesRecord = CustomerPushPreferences | AdminPushPreferences;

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

export function sanitizePushText(raw: string, maxLength: number): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function sanitizeSafePushUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\u0000-\u001F\u007F]/.test(trimmed)
  ) {
    return '/';
  }
  return trimmed;
}

function sanitizeCustomerPreferences(raw: unknown): CustomerPushPreferences {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    orderUpdates:
      typeof src.orderUpdates === 'boolean'
        ? src.orderUpdates
        : DEFAULT_CUSTOMER_PUSH_PREFERENCES.orderUpdates,
    paymentAlerts:
      typeof src.paymentAlerts === 'boolean'
        ? src.paymentAlerts
        : DEFAULT_CUSTOMER_PUSH_PREFERENCES.paymentAlerts,
    shippingUpdates:
      typeof src.shippingUpdates === 'boolean'
        ? src.shippingUpdates
        : DEFAULT_CUSTOMER_PUSH_PREFERENCES.shippingUpdates,
  };
}

function sanitizeAdminPreferences(raw: unknown): AdminPushPreferences {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    newOrders:
      typeof src.newOrders === 'boolean'
        ? src.newOrders
        : DEFAULT_ADMIN_PUSH_PREFERENCES.newOrders,
    enquiriesAndQuotes:
      typeof src.enquiriesAndQuotes === 'boolean'
        ? src.enquiriesAndQuotes
        : DEFAULT_ADMIN_PUSH_PREFERENCES.enquiriesAndQuotes,
    paymentsAndDisputes:
      typeof src.paymentsAndDisputes === 'boolean'
        ? src.paymentsAndDisputes
        : DEFAULT_ADMIN_PUSH_PREFERENCES.paymentsAndDisputes,
    inventoryAlerts:
      typeof src.inventoryAlerts === 'boolean'
        ? src.inventoryAlerts
        : DEFAULT_ADMIN_PUSH_PREFERENCES.inventoryAlerts,
  };
}

function getCustomerPreferenceCategory(eventType: string): keyof CustomerPushPreferences {
  switch (eventType) {
    case 'payment_confirmed':
    case 'payment_failed':
    case 'refund_initiated':
    case 'refund_completed':
    case 'refund_update':
      return 'paymentAlerts';
    case 'order_shipped':
    case 'out_for_delivery':
    case 'order_delivered':
      return 'shippingUpdates';
    default:
      return 'orderUpdates';
  }
}

function getAdminPreferenceCategory(eventType: string): keyof AdminPushPreferences {
  switch (eventType) {
    case 'admin_bulk_enquiry':
    case 'admin_quotation_request':
      return 'enquiriesAndQuotes';
    case 'admin_bank_transfer_proof':
    case 'admin_manual_verification':
    case 'admin_payment_dispute':
    case 'admin_payment_failure':
    case 'admin_refund_action':
      return 'paymentsAndDisputes';
    case 'admin_low_stock':
      return 'inventoryAlerts';
    default:
      return 'newOrders';
  }
}

export function getRequiredAdminPermissionForPushEvent(eventType: string): AdminPermission {
  switch (eventType) {
    case 'admin_bulk_enquiry':
    case 'admin_quotation_request':
      return 'enquiries:manage';
    case 'admin_bank_transfer_proof':
    case 'admin_manual_verification':
    case 'admin_payment_dispute':
    case 'admin_payment_failure':
    case 'admin_refund_action':
      return 'payments:manage';
    case 'admin_low_stock':
      return 'inventory:write';
    case 'admin_new_order':
    default:
      return 'orders:manage';
  }
}

export interface PushOutboxFlushSummary {
  processed: number;
  sent: number;
  partial: number;
  retried: number;
  failed: number;
  skipped: number;
  claimFailed?: boolean;
  claimError?: string;
  claimStatus?: number;
  claimErrorCode?: string;
}

export interface PushSubscriptionPublicItem {
  id: string;
  roleScope: 'customer' | 'admin';
  endpoint: string;
  deviceLabel: string;
  userAgent: string | null;
  isActive: boolean;
  lastSuccessAt: string | null;
  createdAt: string;
}

export interface PushExecutionContext {
  waitUntil?: (promise: Promise<unknown>) => void;
}

const pushExecutionContext = new AsyncLocalStorage<PushExecutionContext>();

export function runWithPushExecutionContext<T>(
  ctx: PushExecutionContext | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  if (!ctx?.waitUntil) {
    return fn();
  }
  return pushExecutionContext.run(ctx, fn);
}

async function schedulePushWork(task: () => Promise<void>): Promise<void> {
  const ctx = pushExecutionContext.getStore();
  if (ctx?.waitUntil) {
    ctx.waitUntil(task().catch(() => {}));
    return;
  }
  await task();
}

const DEFAULT_MAX_ATTEMPTS = 5;
const RETRY_BACKOFF_MINUTES = [2, 10, 30, 120, 360];
const DELIVERY_BATCH_CONCURRENCY = 6;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getPublicPushConfig(env: Env): {
  enabled: boolean;
  publicKey: string | null;
} {
  if (!isVapidConfigured(env)) {
    return { enabled: false, publicKey: null };
  }
  return {
    enabled: true,
    publicKey: env.VAPID_PUBLIC_KEY!.trim(),
  };
}

function computeNextRetryIso(attemptCount: number, nowMs = Date.now()): string {
  const idx = Math.max(0, Math.min(attemptCount - 1, RETRY_BACKOFF_MINUTES.length - 1));
  return new Date(nowMs + RETRY_BACKOFF_MINUTES[idx] * 60_000).toISOString();
}

function inferDeviceLabel(rawLabel: unknown, userAgent: string | null): string {
  if (typeof rawLabel === 'string' && rawLabel.trim().length >= 2) {
    return rawLabel.trim().slice(0, 80);
  }
  const ua = (userAgent || '').toLowerCase();
  if (!ua) return 'Web Browser';
  const os = ua.includes('iphone') || ua.includes('ipad')
    ? 'iOS'
    : ua.includes('android')
    ? 'Android'
    : ua.includes('mac os')
    ? 'macOS'
    : ua.includes('windows')
    ? 'Windows'
    : ua.includes('linux')
    ? 'Linux'
    : 'Device';
  const browser = ua.includes('edg/')
    ? 'Edge'
    : ua.includes('firefox/')
    ? 'Firefox'
    : ua.includes('chrome/') && !ua.includes('edg/')
    ? 'Chrome'
    : ua.includes('safari/') && !ua.includes('chrome/')
    ? 'Safari'
    : 'Browser';
  return `${browser} on ${os}`;
}

function toPublicSubscription(row: LocalPushSubscriptionRecord): PushSubscriptionPublicItem {
  return {
    id: row.id,
    roleScope: row.roleScope,
    endpoint: row.endpoint,
    deviceLabel: row.deviceLabel || inferDeviceLabel(null, row.userAgent),
    userAgent: row.userAgent,
    isActive: row.isActive,
    lastSuccessAt: row.lastSuccessAt,
    createdAt: row.createdAt,
  };
}

function mapSupabaseSubscriptionRow(row: Record<string, unknown>): LocalPushSubscriptionRecord {
  return {
    id: String(row.id || ''),
    userId: String(row.user_id || ''),
    roleScope: row.role_scope === 'admin' ? 'admin' : 'customer',
    endpoint: String(row.endpoint || ''),
    p256dh: String(row.p256dh || ''),
    auth: String(row.auth || ''),
    userAgent: typeof row.user_agent === 'string' ? row.user_agent : null,
    deviceLabel: typeof row.device_label === 'string' ? row.device_label : null,
    isActive: row.is_active !== false,
    lastSuccessAt: typeof row.last_success_at === 'string' ? row.last_success_at : null,
    lastError: typeof row.last_error === 'string' ? row.last_error : null,
    failureCount: Number(row.failure_count || 0),
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || new Date().toISOString()),
  };
}

function validateSubscribeBody(
  body: Record<string, unknown>,
  userAgent: string | null,
):
  | { ok: true; endpoint: string; p256dh: string; auth: string; deviceLabel: string }
  | { ok: false; error: string; code: string } {
  const sub =
    body.subscription && typeof body.subscription === 'object'
      ? (body.subscription as Record<string, unknown>)
      : body;
  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  const keys =
    sub.keys && typeof sub.keys === 'object'
      ? (sub.keys as Record<string, unknown>)
      : {};
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';

  if (!isValidPushEndpointUrl(endpoint)) {
    return {
      ok: false,
      error: 'A valid HTTPS browser push subscription endpoint from a supported push service is required.',
      code: 'INVALID_PUSH_ENDPOINT',
    };
  }
  if (!validatePushSubscriptionKeys(p256dh, auth)) {
    return {
      ok: false,
      error: 'Invalid browser push encryption keys (p256dh / auth).',
      code: 'INVALID_PUSH_KEYS',
    };
  }

  return {
    ok: true,
    endpoint,
    p256dh,
    auth,
    deviceLabel: inferDeviceLabel(body.deviceLabel, userAgent),
  };
}

/**
 * Revokes / deactivates all `admin`-scoped push subscriptions for a user after role revocation or demotion.
 */
export async function revokeAdminPushSubscriptionsForUser(
  env: Env,
  userId: string,
  reason = 'Admin access revoked',
): Promise<void> {
  const trimmedId = userId.trim();
  if (!trimmedId) return;
  const nowIso = new Date().toISOString();

  runtimeState.revokedAdminUserIds.add(trimmedId);
  for (const sub of runtimeState.pushSubscriptions) {
    if (sub.userId === trimmedId && sub.roleScope === 'admin') {
      sub.isActive = false;
      sub.lastError = reason.slice(0, 300);
      sub.updatedAt = nowIso;
    }
  }

  if (isSupabaseConfigured(env)) {
    await supabaseAdminFetch(
      env,
      `push_subscriptions?user_id=eq.${encodeURIComponent(trimmedId)}&role_scope=eq.admin`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          is_active: false,
          last_error: reason.slice(0, 300),
          updated_at: nowIso,
        }),
      },
    ).catch(() => null);
  }
}

async function getPushPreferencesForUser(
  env: Env,
  userId: string,
  roleScope: 'customer' | 'admin',
): Promise<CustomerPushPreferences | AdminPushPreferences> {
  const prefKey = `${roleScope}:${userId}`;
  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `push_notification_preferences?user_id=eq.${encodeURIComponent(userId)}&role_scope=eq.${roleScope}&select=preferences&limit=1`,
      { method: 'GET' },
    ).catch(() => null);
    if (res && res.ok) {
      const rows = (await res.json().catch(() => [])) as Array<{ preferences?: unknown }>;
      const raw = rows[0]?.preferences;
      return roleScope === 'admin'
        ? sanitizeAdminPreferences(raw)
        : sanitizeCustomerPreferences(raw);
    }
  }
  const stored = runtimeState.pushPreferences.get(prefKey);
  return roleScope === 'admin'
    ? sanitizeAdminPreferences(stored)
    : sanitizeCustomerPreferences(stored);
}

async function savePushPreferencesForUser(
  env: Env,
  userId: string,
  roleScope: 'customer' | 'admin',
  rawPreferences: unknown,
): Promise<
  | { ok: true; preferences: CustomerPushPreferences | AdminPushPreferences }
  | { ok: false; error: string }
> {
  const sanitized =
    roleScope === 'admin'
      ? sanitizeAdminPreferences(rawPreferences)
      : sanitizeCustomerPreferences(rawPreferences);
  const nowIso = new Date().toISOString();

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      'push_notification_preferences?on_conflict=user_id,role_scope',
      {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: userId,
          role_scope: roleScope,
          preferences: sanitized,
          updated_at: nowIso,
        }),
      },
    );
    if (!res || !res.ok) {
      const errMsg = res
        ? (
            await inspectSupabaseError(
              'push_preferences_save',
              res,
              'Failed to save push notification preferences.',
            )
          ).safeMessage
        : 'Database unavailable.';
      return { ok: false, error: errMsg };
    }
    return { ok: true, preferences: sanitized };
  }

  runtimeState.pushPreferences.set(
    `${roleScope}:${userId}`,
    { ...sanitized } as Record<string, boolean>,
  );
  return { ok: true, preferences: sanitized };
}

async function filterSubscriptionsByPreferences(
  env: Env,
  subscriptions: LocalPushSubscriptionRecord[],
  roleScope: 'customer' | 'admin',
  eventType: string,
): Promise<LocalPushSubscriptionRecord[]> {
  if (subscriptions.length === 0) return [];
  const uniqueUserIds = Array.from(new Set(subscriptions.map((s) => s.userId).filter(Boolean)));
  if (uniqueUserIds.length === 0) return subscriptions;

  const prefByUser = new Map<string, Record<string, boolean>>();
  if (isSupabaseConfigured(env)) {
    const userIdFilter = buildPostgrestInFilter('user_id', uniqueUserIds);
    const res = userIdFilter
      ? await supabaseAdminFetch(
          env,
          `push_notification_preferences?${userIdFilter}&role_scope=eq.${roleScope}&select=user_id,preferences`,
          { method: 'GET' },
        ).catch(() => null)
      : null;
    if (res && res.ok) {
      const rows = (await res.json().catch(() => [])) as Array<{
        user_id?: string;
        preferences?: unknown;
      }>;
      for (const row of rows) {
        if (!row.user_id) continue;
        const normalized =
          roleScope === 'admin'
            ? sanitizeAdminPreferences(row.preferences)
            : sanitizeCustomerPreferences(row.preferences);
        prefByUser.set(row.user_id, normalized as unknown as Record<string, boolean>);
      }
    }
  } else {
    for (const uid of uniqueUserIds) {
      const stored = runtimeState.pushPreferences.get(`${roleScope}:${uid}`);
      if (stored) {
        const normalized =
          roleScope === 'admin'
            ? sanitizeAdminPreferences(stored)
            : sanitizeCustomerPreferences(stored);
        prefByUser.set(uid, normalized as unknown as Record<string, boolean>);
      }
    }
  }

  const categoryKey =
    roleScope === 'admin'
      ? getAdminPreferenceCategory(eventType)
      : getCustomerPreferenceCategory(eventType);

  return subscriptions.filter((sub) => {
    const userPrefs = prefByUser.get(sub.userId);
    if (!userPrefs) return true;
    return userPrefs[categoryKey] !== false;
  });
}

async function listSubscriptionsForScope(
  env: Env,
  params: {
    userId?: string | null;
    roleScope: 'customer' | 'admin';
    activeOnly?: boolean;
    revalidateAdminRoles?: boolean;
    requiredAdminPermission?: AdminPermission;
  },
): Promise<
  | { ok: true; subscriptions: LocalPushSubscriptionRecord[] }
  | { ok: false; error: string }
> {
  if (isSupabaseConfigured(env)) {
    const filters = [`role_scope=eq.${params.roleScope}`];
    if (params.userId) {
      filters.push(`user_id=eq.${encodeURIComponent(params.userId)}`);
    }
    if (params.activeOnly) {
      filters.push('is_active=eq.true');
    }
    const res = await supabaseAdminFetch(
      env,
      `push_subscriptions?${filters.join('&')}&select=id,user_id,role_scope,endpoint,p256dh,auth,user_agent,device_label,is_active,last_success_at,last_used_at,last_error,failure_count,created_at,updated_at&order=created_at.desc&limit=50`,
      { method: 'GET' },
    );
    if (!res || !res.ok) {
      const errMsg = res
        ? (await inspectSupabaseError('push_list_subscriptions', res, 'Failed to load push subscriptions.')).safeMessage
        : 'Database unavailable while loading push subscriptions.';
      return { ok: false, error: errMsg };
    }
    const rows = (await res.json()) as Record<string, unknown>[];
    let mapped = rows.map(mapSupabaseSubscriptionRow);

    if (params.roleScope === 'admin' && params.revalidateAdminRoles !== false && mapped.length > 0) {
      const uniqueUserIds = Array.from(new Set(mapped.map((s) => s.userId).filter(Boolean)));
      if (uniqueUserIds.length > 0) {
        const userIdFilter = buildPostgrestInFilter('user_id', uniqueUserIds);
        const rolesRes = userIdFilter
          ? await supabaseAdminFetch(
              env,
              `user_roles?${userIdFilter}&role=in.(admin,super_admin)&select=user_id,role`,
              { method: 'GET' },
            )
          : null;
        if (!rolesRes || !rolesRes.ok) {
          return { ok: false, error: 'Could not verify active admin roles for push recipients.' };
        }
        const roleRows = (await rolesRes.json()) as { user_id?: string; role?: string }[];
        const highestRoleByUser = new Map<string, CustomerRole>();
        for (const r of roleRows) {
          const uid = String(r.user_id || '');
          if (!uid) continue;
          const prev = highestRoleByUser.get(uid);
          if (r.role === 'super_admin') {
            highestRoleByUser.set(uid, 'super_admin');
          } else if (r.role === 'admin' && prev !== 'super_admin') {
            highestRoleByUser.set(uid, 'admin');
          }
        }
        const activeAdminUserIds = new Set(highestRoleByUser.keys());
        const staleAdminIds = uniqueUserIds.filter((id) => !activeAdminUserIds.has(id));
        if (staleAdminIds.length > 0) {
          const staleFilter = buildPostgrestInFilter('user_id', staleAdminIds);
          const nowIso = new Date().toISOString();
          if (staleFilter) {
            await supabaseAdminFetch(
              env,
              `push_subscriptions?${staleFilter}&role_scope=eq.admin`,
              {
                method: 'PATCH',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify({
                  is_active: false,
                  last_error: 'Admin role no longer active',
                  updated_at: nowIso,
                }),
              },
            ).catch(() => null);
          }
        }
        mapped = mapped.filter((sub) => {
          const role = highestRoleByUser.get(sub.userId);
          if (!role) return false;
          if (params.requiredAdminPermission) {
            return hasRolePermission(role, params.requiredAdminPermission);
          }
          return true;
        });
      }
    }

    return { ok: true, subscriptions: mapped };
  }

  const nowIso = new Date().toISOString();
  const filtered: LocalPushSubscriptionRecord[] = [];
  for (const sub of runtimeState.pushSubscriptions) {
    if (sub.roleScope !== params.roleScope) continue;
    if (params.userId && sub.userId !== params.userId) continue;
    if (params.activeOnly && !sub.isActive) continue;

    if (params.roleScope === 'admin' && params.revalidateAdminRoles !== false) {
      const isRevoked = runtimeState.revokedAdminUserIds.has(sub.userId);
      const userRoles = runtimeState.roleAssignments.filter((r) => r.userId === sub.userId);
      const highestRole: CustomerRole = userRoles.some((r) => r.role === 'super_admin')
        ? 'super_admin'
        : userRoles.some((r) => r.role === 'admin')
        ? 'admin'
        : userRoles.length > 0
        ? 'customer'
        : 'admin';
      const demotedToCustomerOnly = userRoles.length > 0 && highestRole === 'customer';
      if (isRevoked || demotedToCustomerOnly) {
        sub.isActive = false;
        sub.lastError = 'Admin role no longer active';
        sub.updatedAt = nowIso;
        continue;
      }
      if (
        params.requiredAdminPermission &&
        !hasRolePermission(highestRole, params.requiredAdminPermission)
      ) {
        continue;
      }
    }

    filtered.push(sub);
  }
  return { ok: true, subscriptions: filtered };
}

async function upsertSubscriptionForUser(
  env: Env,
  params: {
    userId: string;
    roleScope: 'customer' | 'admin';
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
    deviceLabel: string;
  },
): Promise<{ ok: true; subscription: PushSubscriptionPublicItem } | { ok: false; error: string }> {
  const nowIso = new Date().toISOString();
  if (params.roleScope === 'admin') {
    runtimeState.revokedAdminUserIds.delete(params.userId);
  }

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      'rpc/upsert_push_subscription_atomic',
      {
        method: 'POST',
        body: JSON.stringify({
          p_user_id: params.userId,
          p_role_scope: params.roleScope,
          p_endpoint: params.endpoint,
          p_p256dh: params.p256dh,
          p_auth: params.auth,
          p_user_agent: params.userAgent,
          p_device_label: params.deviceLabel,
        }),
      },
    );
    if (!res || !res.ok) {
      const errMsg = res
        ? (await inspectSupabaseError('push_subscribe', res, 'Failed to save push subscription.'))
            .safeMessage
        : 'Database unavailable.';
      return { ok: false, error: errMsg };
    }
    const payload = (await res.json()) as Record<string, unknown>[] | Record<string, unknown>;
    const row = Array.isArray(payload) ? payload[0] : payload;
    const saved = row ? mapSupabaseSubscriptionRow(row) : null;
    if (!saved) {
      return { ok: false, error: 'Push subscription save returned empty row.' };
    }
    return { ok: true, subscription: toPublicSubscription(saved) };
  }

  return withKeyLock(`push_endpoint:${params.endpoint}`, async () => {
    // F8: Atomically deactivate any OTHER account holding this exact browser endpoint
    // across both customer and admin scopes so Account A never receives pushes after
    // Account B subscribes from the same browser.
    for (const sub of runtimeState.pushSubscriptions) {
      if (sub.endpoint === params.endpoint && sub.userId !== params.userId && sub.isActive) {
        sub.isActive = false;
        sub.lastError = 'Endpoint transferred to another account';
        sub.updatedAt = nowIso;
      }
    }

    const existingIdx = runtimeState.pushSubscriptions.findIndex(
      (s) =>
        s.userId === params.userId &&
        s.roleScope === params.roleScope &&
        s.endpoint === params.endpoint,
    );
    if (existingIdx >= 0) {
      const updated: LocalPushSubscriptionRecord = {
        ...runtimeState.pushSubscriptions[existingIdx],
        p256dh: params.p256dh,
        auth: params.auth,
        userAgent: params.userAgent,
        deviceLabel: params.deviceLabel,
        isActive: true,
        failureCount: 0,
        lastError: null,
        updatedAt: nowIso,
      };
      runtimeState.pushSubscriptions[existingIdx] = updated;
      return { ok: true, subscription: toPublicSubscription(updated) };
    }

    const created: LocalPushSubscriptionRecord = {
      id: crypto.randomUUID ? crypto.randomUUID() : `sub_${Date.now()}_${randomHex(4)}`,
      userId: params.userId,
      roleScope: params.roleScope,
      endpoint: params.endpoint,
      p256dh: params.p256dh,
      auth: params.auth,
      userAgent: params.userAgent,
      deviceLabel: params.deviceLabel,
      isActive: true,
      lastSuccessAt: null,
      lastError: null,
      failureCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    runtimeState.pushSubscriptions.unshift(created);
    return { ok: true, subscription: toPublicSubscription(created) };
  });
}

async function listActiveScopesForUserEndpoint(
  env: Env,
  userId: string,
  endpoint: string,
): Promise<{ ok: true; scopes: Array<'customer' | 'admin'> } | { ok: false; scopes: Array<'customer' | 'admin'> }> {
  const trimmedEndpoint = endpoint.trim();
  if (!trimmedEndpoint) {
    return { ok: true, scopes: [] };
  }

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `push_subscriptions?user_id=eq.${encodeURIComponent(userId)}&endpoint=eq.${encodeURIComponent(trimmedEndpoint)}&is_active=eq.true&select=role_scope`,
      { method: 'GET' },
    );
    if (!res || !res.ok) {
      return { ok: false, scopes: [] };
    }
    const rows = (await res.json().catch(() => [])) as Array<{ role_scope?: string }>;
    const scopeSet = new Set<'customer' | 'admin'>();
    for (const row of rows) {
      if (row.role_scope === 'admin' || row.role_scope === 'customer') {
        scopeSet.add(row.role_scope);
      }
    }
    return { ok: true, scopes: Array.from(scopeSet) };
  }

  const scopeSet = new Set<'customer' | 'admin'>();
  for (const sub of runtimeState.pushSubscriptions) {
    if (sub.userId === userId && sub.endpoint === trimmedEndpoint && sub.isActive) {
      scopeSet.add(sub.roleScope);
    }
  }
  return { ok: true, scopes: Array.from(scopeSet) };
}

async function relinquishForeignPushEndpoint(
  env: Env,
  params: { callingUserId: string; endpoint: string },
): Promise<{ ok: true; deactivatedCount: number } | { ok: false; error: string }> {
  const endpoint = params.endpoint.trim();

  if (isSupabaseConfigured(env)) {
    const rpcRes = await supabaseAdminFetch(env, 'rpc/relinquish_push_endpoint_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_calling_user_id: params.callingUserId,
        p_endpoint: endpoint,
      }),
    });
    if (!rpcRes || !rpcRes.ok) {
      const errMsg = rpcRes
        ? (
            await inspectSupabaseError(
              'push_relinquish_endpoint',
              rpcRes,
              'Could not relinquish prior browser push subscription.',
            )
          ).safeMessage
        : 'Database unavailable.';
      return { ok: false, error: errMsg };
    }
    const rows = (await rpcRes.json().catch(() => [])) as Array<{
      ok?: boolean;
      deactivated_count?: number;
    }>;
    const first = Array.isArray(rows) ? rows[0] : rows;
    return {
      ok: true,
      deactivatedCount: Math.max(0, Number(first?.deactivated_count || 0)),
    };
  }

  return withKeyLock(`push_endpoint:${endpoint}`, async () => {
    const nowIso = new Date().toISOString();
    let deactivatedCount = 0;
    for (const sub of runtimeState.pushSubscriptions) {
      if (sub.endpoint === endpoint && sub.userId !== params.callingUserId && sub.isActive) {
        sub.isActive = false;
        sub.lastError = 'Endpoint relinquished after browser account switch';
        sub.updatedAt = nowIso;
        deactivatedCount += 1;
      }
    }
    return { ok: true, deactivatedCount };
  });
}

async function deleteSubscriptionForUser(
  env: Env,
  params: { userId: string; roleScope: 'customer' | 'admin'; id?: string; endpoint?: string },
): Promise<{ ok: boolean; deletedCount: number; deletedEndpoints: string[]; error?: string }> {
  if (params.id && !UUID_REGEX.test(params.id) && isSupabaseConfigured(env)) {
    return { ok: false, deletedCount: 0, deletedEndpoints: [], error: 'Invalid subscription ID format.' };
  }

  if (isSupabaseConfigured(env)) {
    const filters = [
      `user_id=eq.${encodeURIComponent(params.userId)}`,
      `role_scope=eq.${params.roleScope}`,
    ];
    if (params.id) filters.push(`id=eq.${encodeURIComponent(params.id)}`);
    if (params.endpoint) filters.push(`endpoint=eq.${encodeURIComponent(params.endpoint)}`);

    const res = await supabaseAdminFetch(env, `push_subscriptions?${filters.join('&')}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    });
    if (!res || !res.ok) {
      const errMsg = res
        ? (await inspectSupabaseError('push_unsubscribe', res, 'Failed to remove push subscription.'))
            .safeMessage
        : 'Database unavailable.';
      return { ok: false, deletedCount: 0, deletedEndpoints: [], error: errMsg };
    }
    const deleted = (await res.json()) as Array<{ endpoint?: string }>;
    const deletedEndpoints = Array.from(
      new Set(
        deleted
          .map((row) => (typeof row?.endpoint === 'string' ? row.endpoint.trim() : ''))
          .filter(Boolean),
      ),
    );
    return { ok: true, deletedCount: deleted.length, deletedEndpoints };
  }

  const removedEndpoints = new Set<string>();
  const before = runtimeState.pushSubscriptions.length;
  runtimeState.pushSubscriptions = runtimeState.pushSubscriptions.filter((s) => {
    if (s.userId !== params.userId || s.roleScope !== params.roleScope) return true;
    if (params.id && s.id !== params.id) return true;
    if (params.endpoint && s.endpoint !== params.endpoint) return true;
    removedEndpoints.add(s.endpoint);
    return false;
  });
  return {
    ok: true,
    deletedCount: before - runtimeState.pushSubscriptions.length,
    deletedEndpoints: Array.from(removedEndpoints),
  };
}

async function removeExpiredSubscriptionById(env: Env, subscriptionId: string): Promise<void> {
  if (isSupabaseConfigured(env)) {
    await supabaseAdminFetch(
      env,
      `push_subscriptions?id=eq.${encodeURIComponent(subscriptionId)}`,
      { method: 'DELETE', headers: { Prefer: 'return=minimal' } },
    ).catch(() => null);
    return;
  }
  runtimeState.pushSubscriptions = runtimeState.pushSubscriptions.filter(
    (s) => s.id !== subscriptionId,
  );
}

async function markSubscriptionSuccess(env: Env, subscriptionId: string, nowIso: string): Promise<void> {
  if (isSupabaseConfigured(env)) {
    await supabaseAdminFetch(
      env,
      `push_subscriptions?id=eq.${encodeURIComponent(subscriptionId)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          is_active: true,
          last_success_at: nowIso,
          last_error: null,
          failure_count: 0,
          updated_at: nowIso,
        }),
      },
    ).catch(() => null);
    return;
  }
  const idx = runtimeState.pushSubscriptions.findIndex((s) => s.id === subscriptionId);
  if (idx >= 0) {
    runtimeState.pushSubscriptions[idx] = {
      ...runtimeState.pushSubscriptions[idx],
      isActive: true,
      lastSuccessAt: nowIso,
      lastError: null,
      failureCount: 0,
      updatedAt: nowIso,
    };
  }
}

async function markSubscriptionFailure(
  env: Env,
  sub: LocalPushSubscriptionRecord,
  errorMsg: string,
  deactivate: boolean,
  nowIso: string,
): Promise<void> {
  const nextFailures = sub.failureCount + 1;
  const shouldDeactivate = deactivate || nextFailures >= 8;

  if (isSupabaseConfigured(env)) {
    await supabaseAdminFetch(env, `push_subscriptions?id=eq.${encodeURIComponent(sub.id)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        is_active: !shouldDeactivate,
        last_error: errorMsg.slice(0, 300),
        failure_count: nextFailures,
        updated_at: nowIso,
      }),
    }).catch(() => null);
    return;
  }

  const idx = runtimeState.pushSubscriptions.findIndex((s) => s.id === sub.id);
  if (idx >= 0) {
    runtimeState.pushSubscriptions[idx] = {
      ...runtimeState.pushSubscriptions[idx],
      isActive: !shouldDeactivate,
      lastError: errorMsg.slice(0, 300),
      failureCount: nextFailures,
      updatedAt: nowIso,
    };
  }
}

async function getDeliveredSubscriptionIdsForOutbox(
  env: Env,
  outboxId: string | null,
): Promise<{ ok: true; ids: Set<string> } | { ok: false; ids: Set<string>; error: string }> {
  const ids = new Set<string>();
  if (!outboxId) {
    return { ok: true, ids };
  }

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `push_notification_deliveries?outbox_id=eq.${encodeURIComponent(outboxId)}&status=eq.sent&select=subscription_id`,
      { method: 'GET' },
    );
    if (!res || !res.ok) {
      return {
        ok: false,
        ids,
        error: 'Could not verify previously delivered push devices.',
      };
    }
    const rows = (await res.json()) as { subscription_id?: string | null }[];
    for (const row of rows) {
      if (row.subscription_id) ids.add(row.subscription_id);
    }
    return { ok: true, ids };
  }

  for (const rec of runtimeState.pushDeliveries.values()) {
    if (rec.outboxId === outboxId && rec.status === 'sent' && rec.subscriptionId) {
      ids.add(rec.subscriptionId);
    }
  }
  return { ok: true, ids };
}

async function recordDeviceDeliveryOutcome(
  env: Env,
  params: {
    outboxId: string | null;
    subscriptionId: string;
    endpoint: string;
    status: 'sent' | 'failed' | 'expired';
    lastError: string | null;
    sentAt: string | null;
    nowIso: string;
  },
): Promise<void> {
  if (!params.outboxId) return;

  if (isSupabaseConfigured(env)) {
    await supabaseAdminFetch(
      env,
      'push_notification_deliveries?on_conflict=outbox_id,subscription_id',
      {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          outbox_id: params.outboxId,
          subscription_id: params.subscriptionId,
          endpoint: params.endpoint,
          status: params.status,
          last_error: params.lastError ? params.lastError.slice(0, 300) : null,
          sent_at: params.sentAt,
          updated_at: params.nowIso,
        }),
      },
    ).catch(() => null);
    return;
  }

  const key = `${params.outboxId}:${params.subscriptionId}`;
  const existing = runtimeState.pushDeliveries.get(key);
  const record: LocalPushDeliveryRecord = {
    id: existing?.id || `pdel_${Date.now()}_${randomHex(3)}`,
    outboxId: params.outboxId,
    subscriptionId: params.subscriptionId,
    endpoint: params.endpoint,
    status: params.status,
    lastError: params.lastError ? params.lastError.slice(0, 300) : null,
    sentAt: params.sentAt,
    updatedAt: params.nowIso,
  };
  runtimeState.pushDeliveries.set(key, record);
}

async function deliverToSubscriptions(
  env: Env,
  outboxId: string | null,
  subscriptions: LocalPushSubscriptionRecord[],
  payload: WebPushPayload,
  nowIso: string,
  previousDeliveredCount = 0,
): Promise<{
  sentThisPass: number;
  alreadySentTotal: number;
  cumulativeDelivered: number;
  retryableFailureCount: number;
  permanentFailureCount: number;
  attemptedCount: number;
  lastError: string | null;
}> {
  const deliveredLookup = await getDeliveredSubscriptionIdsForOutbox(env, outboxId);
  if (!deliveredLookup.ok) {
    return {
      sentThisPass: 0,
      alreadySentTotal: previousDeliveredCount,
      cumulativeDelivered: previousDeliveredCount,
      retryableFailureCount: subscriptions.length || 1,
      permanentFailureCount: 0,
      attemptedCount: 0,
      lastError: deliveredLookup.error,
    };
  }

  const alreadySentIds = deliveredLookup.ids;
  const alreadySentTotal = Math.max(alreadySentIds.size, previousDeliveredCount);
  const pendingSubs = subscriptions.filter((sub) => !alreadySentIds.has(sub.id));

  let sentThisPass = 0;
  let retryableFailureCount = 0;
  let permanentFailureCount = 0;
  let lastError: string | null = null;

  for (let i = 0; i < pendingSubs.length; i += DELIVERY_BATCH_CONCURRENCY) {
    const batch = pendingSubs.slice(i, i + DELIVERY_BATCH_CONCURRENCY);
    await Promise.all(
      batch.map(async (sub) => {
        const res = await sendWebPushMessage(
          env,
          { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
          payload,
        );
        if (res.ok) {
          sentThisPass += 1;
          await Promise.all([
            markSubscriptionSuccess(env, sub.id, nowIso),
            recordDeviceDeliveryOutcome(env, {
              outboxId,
              subscriptionId: sub.id,
              endpoint: sub.endpoint,
              status: 'sent',
              lastError: null,
              sentAt: nowIso,
              nowIso,
            }),
          ]);
        } else if (res.expired) {
          permanentFailureCount += 1;
          const err = res.error || 'Expired push subscription removed';
          lastError = err;
          await recordDeviceDeliveryOutcome(env, {
            outboxId,
            subscriptionId: sub.id,
            endpoint: sub.endpoint,
            status: 'expired',
            lastError: err,
            sentAt: null,
            nowIso,
          });
          await removeExpiredSubscriptionById(env, sub.id);
        } else if (res.retryable) {
          retryableFailureCount += 1;
          const err = res.error || 'Transient push delivery failure';
          lastError = err;
          await Promise.all([
            markSubscriptionFailure(env, sub, err, false, nowIso),
            recordDeviceDeliveryOutcome(env, {
              outboxId,
              subscriptionId: sub.id,
              endpoint: sub.endpoint,
              status: 'failed',
              lastError: err,
              sentAt: null,
              nowIso,
            }),
          ]);
        } else {
          permanentFailureCount += 1;
          const err = res.error || 'Push service rejected message';
          lastError = err;
          await Promise.all([
            markSubscriptionFailure(env, sub, err, true, nowIso),
            recordDeviceDeliveryOutcome(env, {
              outboxId,
              subscriptionId: sub.id,
              endpoint: sub.endpoint,
              status: 'failed',
              lastError: err,
              sentAt: null,
              nowIso,
            }),
          ]);
        }
      }),
    );
  }

  return {
    sentThisPass,
    alreadySentTotal,
    cumulativeDelivered: alreadySentTotal + sentThisPass,
    retryableFailureCount,
    permanentFailureCount,
    attemptedCount: pendingSubs.length,
    lastError,
  };
}

function resolveOutboxStatus(params: {
  totalSubscriptions: number;
  cumulativeDelivered: number;
  retryableFailureCount: number;
  permanentFailureCount: number;
  exhausted: boolean;
}): LocalPushOutboxRecord['status'] {
  if (params.totalSubscriptions === 0) {
    return params.cumulativeDelivered > 0 ? 'partial' : 'skipped';
  }
  if (params.retryableFailureCount > 0) {
    if (!params.exhausted) return 'pending';
    return params.cumulativeDelivered > 0 ? 'partial' : 'failed';
  }
  if (params.cumulativeDelivered > 0) {
    return params.permanentFailureCount > 0 ? 'partial' : 'sent';
  }
  return 'failed';
}

async function enqueuePushNotification(
  env: Env,
  params: {
    eventKey: string;
    audience: 'customer' | 'admin';
    targetUserId: string | null;
    orderNumber?: string | null;
    eventType: string;
    title: string;
    body: string;
    targetUrl: string;
    tag?: string;
  },
): Promise<{ ok: boolean; duplicate?: boolean; skipped?: boolean; queued?: boolean; sentCount: number }> {
  if (!isVapidConfigured(env)) {
    return { ok: true, skipped: true, sentCount: 0 };
  }
  if (params.audience === 'customer' && !params.targetUserId) {
    return { ok: true, skipped: true, sentCount: 0 };
  }

  const nowIso = new Date().toISOString();
  const requiredAdminPermission =
    params.audience === 'admin'
      ? getRequiredAdminPermissionForPushEvent(params.eventType)
      : undefined;
  const subLookup = await listSubscriptionsForScope(env, {
    userId: params.audience === 'customer' ? params.targetUserId : null,
    roleScope: params.audience,
    activeOnly: true,
    revalidateAdminRoles: true,
    requiredAdminPermission,
  });

  const eligibleSubs = subLookup.ok
    ? await filterSubscriptionsByPreferences(
        env,
        subLookup.subscriptions,
        params.audience,
        params.eventType,
      )
    : [];

  if (subLookup.ok && eligibleSubs.length === 0) {
    return { ok: true, skipped: true, sentCount: 0 };
  }

  const safeTitle = sanitizePushText(params.title, 140) || 'MK Traders Update';
  const safeBody = sanitizePushText(params.body, 320) || 'You have a new account notification.';
  const safeUrl = sanitizeSafePushUrl(params.targetUrl);

  const initialStatus: LocalPushOutboxRecord['status'] = subLookup.ok ? 'processing' : 'pending';
  const retryAtIso = computeNextRetryIso(1);

  let outboxId: string | null = null;
  if (isSupabaseConfigured(env)) {
    const insertRes = await supabaseAdminFetch(env, 'push_notification_outbox', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        event_key: params.eventKey,
        audience: params.audience,
        target_user_id: params.targetUserId,
        order_number: params.orderNumber || null,
        event_type: params.eventType,
        title: safeTitle,
        body: safeBody,
        target_url: safeUrl,
        tag: params.tag || params.orderNumber || params.eventType,
        status: initialStatus,
        attempt_count: 1,
        max_attempts: DEFAULT_MAX_ATTEMPTS,
        next_retry_at: retryAtIso,
        last_error: subLookup.ok ? null : subLookup.error.slice(0, 300),
      }),
    });

    if (insertRes && insertRes.status === 409) {
      return { ok: true, duplicate: true, sentCount: 0 };
    }
    if (!insertRes || !insertRes.ok) {
      if (insertRes) {
        const inspected = await inspectSupabaseError(
          'push_outbox_insert',
          insertRes,
          'Failed to enqueue push notification.',
        );
        if (inspected.sentinel === 'DUPLICATE_KEY') {
          return { ok: true, duplicate: true, sentCount: 0 };
        }
      }
      return { ok: false, sentCount: 0 };
    }
    const rows = (await insertRes.json()) as { id?: string }[];
    outboxId = rows[0]?.id || null;
  } else {
    if (runtimeState.pushOutbox.has(params.eventKey)) {
      return { ok: true, duplicate: true, sentCount: 0 };
    }
    const localRow: LocalPushOutboxRecord = {
      id: `pout_${Date.now()}_${randomHex(3)}`,
      eventKey: params.eventKey,
      audience: params.audience,
      targetUserId: params.targetUserId,
      orderNumber: params.orderNumber || null,
      eventType: params.eventType,
      title: safeTitle,
      body: safeBody,
      targetUrl: safeUrl,
      tag: params.tag || params.orderNumber || params.eventType,
      status: initialStatus,
      attemptCount: 1,
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
      nextRetryAt: retryAtIso,
      deliveredCount: 0,
      lastError: subLookup.ok ? null : subLookup.error.slice(0, 300),
      sentAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    runtimeState.pushOutbox.set(params.eventKey, localRow);
    outboxId = localRow.id;
  }

  if (!subLookup.ok) {
    return { ok: false, queued: true, sentCount: 0 };
  }

  const doneIso = new Date().toISOString();
  const delivery = await deliverToSubscriptions(
    env,
    outboxId,
    eligibleSubs,
    {
      title: safeTitle,
      body: safeBody,
      url: safeUrl,
      tag: params.tag || params.orderNumber || params.eventType,
      orderNumber: params.orderNumber || null,
      eventType: params.eventType,
    },
    doneIso,
    0,
  );

  const finalStatus = resolveOutboxStatus({
    totalSubscriptions: eligibleSubs.length,
    cumulativeDelivered: delivery.cumulativeDelivered,
    retryableFailureCount: delivery.retryableFailureCount,
    permanentFailureCount: delivery.permanentFailureCount,
    exhausted: false,
  });
  const nextRetryAt = computeNextRetryIso(1);

  if (isSupabaseConfigured(env) && outboxId) {
    await supabaseAdminFetch(
      env,
      `push_notification_outbox?id=eq.${encodeURIComponent(outboxId)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          status: finalStatus,
          delivered_count: delivery.cumulativeDelivered,
          last_error: delivery.lastError,
          next_retry_at: finalStatus === 'pending' ? nextRetryAt : doneIso,
          sent_at: finalStatus === 'sent' || finalStatus === 'partial' ? doneIso : null,
          updated_at: doneIso,
        }),
      },
    );
  } else {
    const localRow = runtimeState.pushOutbox.get(params.eventKey);
    if (localRow) {
      localRow.status = finalStatus;
      localRow.deliveredCount = delivery.cumulativeDelivered;
      localRow.lastError = delivery.lastError;
      localRow.nextRetryAt = finalStatus === 'pending' ? nextRetryAt : doneIso;
      localRow.sentAt = finalStatus === 'sent' || finalStatus === 'partial' ? doneIso : null;
      localRow.updatedAt = doneIso;
    }
  }

  return { ok: true, sentCount: delivery.sentThisPass };
}

/**
 * Scheduled Cloudflare Cron processor retrying transient Web Push failures with backoff.
 */
export async function processPushOutbox(
  env: Env,
  limit = 20,
  nowMs = Date.now(),
): Promise<PushOutboxFlushSummary> {
  const summary: PushOutboxFlushSummary = {
    processed: 0,
    sent: 0,
    partial: 0,
    retried: 0,
    failed: 0,
    skipped: 0,
  };

  if (!isVapidConfigured(env)) {
    return summary;
  }

  const nowIso = new Date(nowMs).toISOString();

  if (isSupabaseConfigured(env)) {
    let claimRes: Response | null = null;
    try {
      claimRes = await supabaseAdminFetch(env, 'rpc/claim_due_push_outbox', {
        method: 'POST',
        body: JSON.stringify({ p_limit: Math.max(1, Math.min(limit, 50)) }),
      });
    } catch {
      claimRes = null;
    }

    if (!claimRes) {
      summary.claimFailed = true;
      summary.claimStatus = 0;
      summary.claimError = 'Push outbox claim RPC unreachable (network or transport error).';
      console.error('[push] claim_due_push_outbox transport failure', {
        status: 0,
      });
      return summary;
    }

    if (!claimRes.ok) {
      let pgCode: string | undefined;
      try {
        const rawText = await claimRes.text();
        if (rawText) {
          const parsed = JSON.parse(rawText) as { code?: unknown };
          if (typeof parsed.code === 'string') {
            const trimmedCode = parsed.code.trim();
            if (/^[A-Za-z0-9_]{2,32}$/.test(trimmedCode)) {
              pgCode = trimmedCode;
            }
          }
        }
      } catch {
        // Ignore unparseable error bodies — never log raw payloads, keys, or headers.
      }

      summary.claimFailed = true;
      summary.claimStatus = claimRes.status;
      if (pgCode) {
        summary.claimErrorCode = pgCode;
      }
      summary.claimError = pgCode
        ? `Push outbox claim RPC failed (HTTP ${claimRes.status}, code ${pgCode}).`
        : `Push outbox claim RPC failed (HTTP ${claimRes.status}).`;

      console.error('[push] claim_due_push_outbox RPC failed', {
        status: claimRes.status,
        code: pgCode ?? null,
      });
      return summary;
    }

    let rows: Array<{
      id: string;
      event_key: string;
      audience: 'customer' | 'admin';
      target_user_id: string | null;
      order_number: string | null;
      event_type: string;
      title: string;
      body: string;
      target_url: string;
      tag: string | null;
      attempt_count: number;
      max_attempts: number;
    }>;
    try {
      const parsed = await claimRes.json();
      if (!Array.isArray(parsed)) {
        throw new Error('invalid_push_claim_payload');
      }
      rows = parsed;
    } catch {
      summary.claimFailed = true;
      summary.claimStatus = claimRes.status;
      summary.claimError = 'Push outbox claim RPC returned an invalid response payload.';
      console.error('[push] claim_due_push_outbox invalid response payload', {
        status: claimRes.status,
      });
      return summary;
    }

    for (const row of rows) {
      summary.processed += 1;
      const exhausted = row.attempt_count >= row.max_attempts;
      const requiredAdminPermission =
        row.audience === 'admin'
          ? getRequiredAdminPermissionForPushEvent(row.event_type)
          : undefined;
      const subLookup = await listSubscriptionsForScope(env, {
        userId: row.audience === 'customer' ? row.target_user_id : null,
        roleScope: row.audience,
        activeOnly: true,
        revalidateAdminRoles: true,
        requiredAdminPermission,
      });

      if (!subLookup.ok) {
        let finalLookupStatus: LocalPushOutboxRecord['status'] = exhausted ? 'failed' : 'pending';
        let priorDeliveredCount = 0;
        if (exhausted) {
          const sentLookup = await getDeliveredSubscriptionIdsForOutbox(env, row.id);
          priorDeliveredCount = sentLookup.ok ? sentLookup.ids.size : 0;
          if (priorDeliveredCount > 0) {
            finalLookupStatus = 'partial';
            summary.partial += 1;
          } else {
            summary.failed += 1;
          }
        } else {
          summary.retried += 1;
        }
        await supabaseAdminFetch(
          env,
          `push_notification_outbox?id=eq.${encodeURIComponent(row.id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              status: finalLookupStatus,
              ...(priorDeliveredCount > 0
                ? { delivered_count: priorDeliveredCount, sent_at: nowIso }
                : {}),
              next_retry_at:
                finalLookupStatus === 'pending'
                  ? computeNextRetryIso(row.attempt_count, nowMs)
                  : nowIso,
              last_error: subLookup.error.slice(0, 300),
              updated_at: nowIso,
            }),
          },
        );
        continue;
      }

      const eligibleSubs = await filterSubscriptionsByPreferences(
        env,
        subLookup.subscriptions,
        row.audience,
        row.event_type,
      );

      if (eligibleSubs.length === 0) {
        const sentLookup = await getDeliveredSubscriptionIdsForOutbox(env, row.id);
        const alreadySentCount = sentLookup.ok ? sentLookup.ids.size : 0;
        const noSubStatus: LocalPushOutboxRecord['status'] =
          alreadySentCount > 0 ? 'partial' : 'skipped';
        if (alreadySentCount > 0) summary.partial += 1;
        else summary.skipped += 1;
        await supabaseAdminFetch(
          env,
          `push_notification_outbox?id=eq.${encodeURIComponent(row.id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              status: noSubStatus,
              delivered_count: alreadySentCount,
              ...(noSubStatus === 'partial' ? { sent_at: nowIso } : {}),
              last_error:
                alreadySentCount > 0
                  ? 'Remaining target devices became inactive'
                  : 'No active push subscriptions remain',
              updated_at: nowIso,
            }),
          },
        );
        continue;
      }

      const delivery = await deliverToSubscriptions(
        env,
        row.id,
        eligibleSubs,
        {
          title: row.title,
          body: row.body,
          url: sanitizeSafePushUrl(row.target_url),
          tag: row.tag || row.order_number || row.event_type,
          orderNumber: row.order_number,
          eventType: row.event_type,
        },
        nowIso,
        0,
      );

      const finalStatus = resolveOutboxStatus({
        totalSubscriptions: eligibleSubs.length,
        cumulativeDelivered: delivery.cumulativeDelivered,
        retryableFailureCount: delivery.retryableFailureCount,
        permanentFailureCount: delivery.permanentFailureCount,
        exhausted,
      });

      if (finalStatus === 'pending') {
        summary.retried += 1;
      } else if (finalStatus === 'failed') {
        summary.failed += 1;
      } else if (finalStatus === 'sent') {
        summary.sent += 1;
      } else if (finalStatus === 'partial') {
        summary.partial += 1;
      } else {
        summary.skipped += 1;
      }

      await supabaseAdminFetch(
        env,
        `push_notification_outbox?id=eq.${encodeURIComponent(row.id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            status: finalStatus,
            delivered_count: delivery.cumulativeDelivered,
            next_retry_at:
              finalStatus === 'pending' ? computeNextRetryIso(row.attempt_count, nowMs) : nowIso,
            last_error: delivery.lastError,
            sent_at:
              finalStatus === 'sent' || finalStatus === 'partial' ? nowIso : null,
            updated_at: nowIso,
          }),
        },
      );
    }
    return summary;
  }

  // F15: Mirror SQL claim_due_push_outbox stale/max-attempt recovery in local runtime fallback
  const staleCutoffMs = nowMs - 10 * 60_000;
  for (const row of runtimeState.pushOutbox.values()) {
    const updatedMs = Date.parse(row.updatedAt || '');
    const isStaleProcessing =
      row.status === 'processing' && (!Number.isFinite(updatedMs) || updatedMs < staleCutoffMs);

    if ((isStaleProcessing || row.status === 'pending') && row.attemptCount >= row.maxAttempts) {
      row.status = row.deliveredCount > 0 ? 'partial' : 'failed';
      if (row.status === 'partial') {
        row.sentAt = row.sentAt || nowIso;
      }
      row.lastError =
        row.lastError || 'Exceeded maximum push delivery attempts after stale worker claim.';
      row.updatedAt = nowIso;
      if (row.status === 'partial') summary.partial += 1;
      else summary.failed += 1;
    } else if (isStaleProcessing && row.attemptCount < row.maxAttempts) {
      row.status = 'pending';
      row.nextRetryAt = nowIso;
      row.updatedAt = nowIso;
    }
  }

  for (const row of runtimeState.pushOutbox.values()) {
    if (summary.processed >= limit) break;
    if (row.status !== 'pending') continue;
    if (Date.parse(row.nextRetryAt) > nowMs) continue;
    if (row.attemptCount >= row.maxAttempts) continue;

    summary.processed += 1;
    row.status = 'processing';
    row.attemptCount += 1;
    row.updatedAt = nowIso;
    const exhausted = row.attemptCount >= row.maxAttempts;

    const requiredAdminPermission =
      row.audience === 'admin'
        ? getRequiredAdminPermissionForPushEvent(row.eventType)
        : undefined;
    const subLookup = await listSubscriptionsForScope(env, {
      userId: row.audience === 'customer' ? row.targetUserId : null,
      roleScope: row.audience,
      activeOnly: true,
      revalidateAdminRoles: true,
      requiredAdminPermission,
    });
    if (!subLookup.ok) {
      if (exhausted && row.deliveredCount > 0) {
        row.status = 'partial';
        row.sentAt = row.sentAt || nowIso;
        summary.partial += 1;
      } else if (exhausted) {
        row.status = 'failed';
        summary.failed += 1;
      } else {
        row.status = 'pending';
        row.nextRetryAt = computeNextRetryIso(row.attemptCount, nowMs);
        summary.retried += 1;
      }
      row.lastError = subLookup.error;
      row.updatedAt = nowIso;
      continue;
    }

    const eligibleSubs = await filterSubscriptionsByPreferences(
      env,
      subLookup.subscriptions,
      row.audience,
      row.eventType,
    );

    if (eligibleSubs.length === 0) {
      if (row.deliveredCount > 0) {
        row.status = 'partial';
        row.sentAt = row.sentAt || nowIso;
        row.lastError = 'Remaining target devices became inactive';
        summary.partial += 1;
      } else {
        row.status = 'skipped';
        row.lastError = 'No active push subscriptions remain';
        summary.skipped += 1;
      }
      row.updatedAt = nowIso;
      continue;
    }

    const delivery = await deliverToSubscriptions(
      env,
      row.id,
      eligibleSubs,
      {
        title: row.title,
        body: row.body,
        url: sanitizeSafePushUrl(row.targetUrl),
        tag: row.tag || row.orderNumber || row.eventType,
        orderNumber: row.orderNumber,
        eventType: row.eventType,
      },
      nowIso,
      row.deliveredCount,
    );

    const finalStatus = resolveOutboxStatus({
      totalSubscriptions: eligibleSubs.length,
      cumulativeDelivered: delivery.cumulativeDelivered,
      retryableFailureCount: delivery.retryableFailureCount,
      permanentFailureCount: delivery.permanentFailureCount,
      exhausted,
    });

    row.status = finalStatus;
    row.deliveredCount = delivery.cumulativeDelivered;
    row.lastError = delivery.lastError;
    if (finalStatus === 'pending') {
      row.nextRetryAt = computeNextRetryIso(row.attemptCount, nowMs);
      summary.retried += 1;
    } else if (finalStatus === 'failed') {
      summary.failed += 1;
    } else if (finalStatus === 'sent') {
      row.sentAt = row.sentAt || nowIso;
      summary.sent += 1;
    } else if (finalStatus === 'partial') {
      row.sentAt = row.sentAt || nowIso;
      summary.partial += 1;
    } else {
      summary.skipped += 1;
    }
    row.updatedAt = nowIso;
  }

  return summary;
}

/**
 * Safe customer push dispatcher for authoritative order lifecycle events.
 * Uses Cloudflare `waitUntil` when inside an HTTP request context; never throws or blocks responses.
 */
export async function dispatchCustomerOrderPush(
  env: Env,
  params: {
    event: CustomerOrderPushEvent;
    userId: string | null | undefined;
    orderNumber: string;
    eventKeySuffix?: string;
    courierName?: string;
  },
): Promise<void> {
  await schedulePushWork(async () => {
    try {
      const userId = typeof params.userId === 'string' ? params.userId.trim() : '';
      const orderNumber = params.orderNumber.trim();
      if (!userId || !orderNumber) return;

      const courier =
        typeof params.courierName === 'string' && params.courierName.trim()
          ? params.courierName.trim().slice(0, 60)
          : '';

      const copy: Record<CustomerOrderPushEvent, { title: string; body: string }> = {
        order_placed: {
          title: `Order ${orderNumber} Placed`,
          body: 'We have received your MK Traders order. Open your account for full details.',
        },
        payment_confirmed: {
          title: `Payment Confirmed (${orderNumber})`,
          body: 'Your payment has been verified and your order is being prepared.',
        },
        payment_failed: {
          title: `Payment Issue (${orderNumber})`,
          body: 'Your recent payment attempt could not be completed. Open your account to review options.',
        },
        order_accepted: {
          title: `Order ${orderNumber} Accepted`,
          body: 'Your MK Traders order has been accepted and scheduled for preparation.',
        },
        order_processing: {
          title: `Order ${orderNumber} Processing`,
          body: 'Your MK Traders order is being packed and prepared for dispatch.',
        },
        order_shipped: {
          title: `Order ${orderNumber} Shipped`,
          body: courier
            ? `Your order has been dispatched via ${courier}. Open your account to track delivery.`
            : 'Your order has been dispatched. Open your account to view shipping updates.',
        },
        out_for_delivery: {
          title: `Out for Delivery (${orderNumber})`,
          body: 'Your MK Traders shipment is out for delivery today. Open your account for updates.',
        },
        order_delivered: {
          title: `Order ${orderNumber} Delivered`,
          body: 'Your MK Traders order has been marked delivered. Thank you for shopping with us.',
        },
        order_cancelled: {
          title: `Order ${orderNumber} Cancelled`,
          body: 'Your order has been cancelled. Open your account for updated details.',
        },
        refund_initiated: {
          title: `Refund Initiated (${orderNumber})`,
          body: 'A refund has been initiated for your order. Open your account for status updates.',
        },
        refund_completed: {
          title: `Refund Confirmed (${orderNumber})`,
          body: 'Your refund has been processed. Open your account to view your updated order status.',
        },
        refund_update: {
          title: `Refund Update (${orderNumber})`,
          body: 'A verified refund update has been recorded for your order.',
        },
      };

      const msg = copy[params.event];
      const eventKey = params.eventKeySuffix
        ? `push:cust:${params.event}:${orderNumber}:${params.eventKeySuffix}`.slice(0, 180)
        : `push:cust:${params.event}:${orderNumber}`.slice(0, 180);

      await enqueuePushNotification(env, {
        eventKey,
        audience: 'customer',
        targetUserId: userId,
        orderNumber,
        eventType: params.event,
        title: msg.title,
        body: msg.body,
        targetUrl: `/account?tab=orders&order=${encodeURIComponent(orderNumber)}`,
        tag: `mkt-order-${orderNumber}`,
      });
    } catch {
      // Non-blocking notification failure must never break order/payment state transitions
    }
  });
}

/**
 * Safe admin alert push dispatcher for authoritative order, enquiry, quotation, bank-proof,
 * manual verification, dispute, failure, refund action, and low-stock events.
 * Uses Cloudflare `waitUntil` when inside an HTTP request context; never throws or blocks responses.
 */
export async function dispatchAdminAlertPush(
  env: Env,
  params: {
    event: AdminAlertPushEvent;
    orderNumber?: string;
    referenceId?: string;
    productName?: string;
    paymentMethod?: string;
    provider?: string;
    eventKeySuffix?: string;
  },
): Promise<void> {
  await schedulePushWork(async () => {
    try {
      const refId = sanitizePushText(
        params.orderNumber || params.referenceId || '',
        80,
      );
      if (!refId) return;
      const provider = sanitizePushText(
        (params.provider || params.paymentMethod || '').toUpperCase(),
        24,
      );
      const safeProductName = sanitizePushText(params.productName || '', 60);

      let title = `Admin Alert (${refId})`;
      let body = `Action or review requested for ${refId} in the Admin Console.`;
      let targetUrl = '/admin/orders';

      if (params.event === 'admin_new_order') {
        title = `New Order Placed (${refId})`;
        body = provider
          ? `A new ${provider} order (${refId}) is ready in the Admin Orders queue.`
          : `A new order (${refId}) has been placed.`;
        targetUrl = '/admin/orders';
      } else if (params.event === 'admin_bulk_enquiry') {
        title = `New Bulk / Export Enquiry (${refId})`;
        body = `A new bulk or export enquiry (${refId}) was submitted. Open Admin Enquiries to review.`;
        targetUrl = '/admin/enquiries';
      } else if (params.event === 'admin_quotation_request') {
        title = `New Quotation Request (${refId})`;
        body = `A new quotation request (${refId}) was submitted. Open Admin Enquiries to respond.`;
        targetUrl = '/admin/enquiries';
      } else if (params.event === 'admin_bank_transfer_proof') {
        title = `Bank Proof Uploaded (${refId})`;
        body = `Payment remittance proof was submitted for ${refId} and awaits verification.`;
        targetUrl = '/admin/orders';
      } else if (params.event === 'admin_manual_verification') {
        title = `Manual Verification Needed (${refId})`;
        body = `Order ${refId} requires manual bank transfer or SWIFT payment verification.`;
        targetUrl = '/admin/payments';
      } else if (params.event === 'admin_payment_dispute') {
        title = `Payment Dispute Alert (${refId})`;
        body = provider
          ? `A ${provider} payment dispute update was received for ${refId}.`
          : `A payment dispute update was received for ${refId}.`;
        targetUrl = '/admin/payments';
      } else if (params.event === 'admin_payment_failure') {
        title = `Payment Failure (${refId})`;
        body = provider
          ? `${provider} reported a payment failure for order ${refId}.`
          : `A payment failure was recorded for order ${refId}.`;
        targetUrl = '/admin/payments';
      } else if (params.event === 'admin_refund_action') {
        title = `Refund Action Required (${refId})`;
        body = `A refund for order ${refId} requires administrative review in the Payments panel.`;
        targetUrl = '/admin/payments';
      } else if (params.event === 'admin_low_stock') {
        title = `Low Stock Alert`;
        body = safeProductName
          ? `Inventory for ${safeProductName} reached its low-stock threshold. Review stock levels in Admin.`
          : `Inventory item ${refId} reached its low-stock threshold. Review stock levels in Admin.`;
        targetUrl = '/admin/inventory';
      }

      const eventKey = params.eventKeySuffix
        ? `push:admin:${params.event}:${refId}:${params.eventKeySuffix}`.slice(0, 180)
        : `push:admin:${params.event}:${refId}`.slice(0, 180);

      await enqueuePushNotification(env, {
        eventKey,
        audience: 'admin',
        targetUserId: null,
        orderNumber: params.orderNumber ? refId : null,
        eventType: params.event,
        title,
        body,
        targetUrl,
        tag: `mkt-admin-${params.event}-${refId}`,
      });
    } catch {
      // Non-blocking notification failure must never break payment/webhook/order transactions
    }
  });
}

export async function handlePushRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // 1. Public VAPID Public Key / Availability Check (NEVER returns VAPID_PRIVATE_KEY)
  if (pathname === '/api/push/config' && request.method === 'GET') {
    return jsonResponse(getPublicPushConfig(env));
  }

  // 1b. D3: Narrowly scoped server-validated relinquishment of a browser push endpoint
  // previously owned by a DIFFERENT account after account switch / hard-reload OAuth login.
  // Never deletes unrelated devices, never modifies caller's own subscriptions, and never auto-subscribes.
  if (pathname === '/api/push/relinquish-device' && request.method === 'POST') {
    const auth = await requireCustomer(request, env);
    if (!auth.authorized) return auth.response;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'push_relinquish_device',
      limit: 20,
      windowSeconds: 300,
      identifier: auth.user.id,
      identifierLimit: 20,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 4096);
    if (!parsed.ok) return parsed.response;

    const rawEndpoint = typeof parsed.data.endpoint === 'string' ? parsed.data.endpoint.trim() : '';
    if (!rawEndpoint || !isValidPushEndpointUrl(rawEndpoint)) {
      return jsonError(
        'A valid browser push subscription endpoint is required.',
        400,
        'INVALID_PUSH_ENDPOINT',
      );
    }

    const result = await relinquishForeignPushEndpoint(env, {
      callingUserId: auth.user.id,
      endpoint: rawEndpoint,
    });
    if (!result.ok) {
      return jsonError(result.error, 503, 'PUSH_RELINQUISH_FAILED');
    }

    return jsonResponse({
      ok: true,
      relinquished: result.deactivatedCount > 0,
    });
  }

  // 1c. N6: Authoritative post-disable scope check for a browser endpoint belonging to the
  // authenticated caller. Allows the client to safely reconcile concurrent customer + admin
  // disables without leaving a stale local PushSubscription or prematurely unsubscribing
  // while another scope remains active.
  if (pathname === '/api/push/endpoint-scopes' && request.method === 'GET') {
    const auth = await requireCustomer(request, env);
    if (!auth.authorized) return auth.response;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'push_endpoint_scopes',
      limit: 60,
      windowSeconds: 300,
      identifier: auth.user.id,
      identifierLimit: 60,
    });
    if (rateLimited) return rateLimited;

    const url = new URL(request.url);
    const rawEndpoint = url.searchParams.get('endpoint')?.trim() || '';
    if (!rawEndpoint || !isValidPushEndpointUrl(rawEndpoint)) {
      return jsonError(
        'A valid browser push subscription endpoint is required.',
        400,
        'INVALID_PUSH_ENDPOINT',
      );
    }

    const remainingLookup = await listActiveScopesForUserEndpoint(
      env,
      auth.user.id,
      rawEndpoint,
    );
    if (!remainingLookup.ok) {
      return jsonError(
        'Could not verify remaining active push scopes for this browser.',
        503,
        'PUSH_SCOPE_CHECK_FAILED',
      );
    }

    return jsonResponse({
      ok: true,
      remainingActiveScopes: remainingLookup.scopes,
    });
  }

  // 2. Customer Push Subscriptions (`requireCustomer`)
  if (pathname === '/api/customer/push/subscriptions' && request.method === 'GET') {
    const auth = await requireCustomer(request, env);
    if (!auth.authorized) return auth.response;

    const subLookup = await listSubscriptionsForScope(env, {
      userId: auth.user.id,
      roleScope: 'customer',
      activeOnly: false,
    });
    if (!subLookup.ok) {
      return jsonError(subLookup.error, 503, 'PUSH_SUBSCRIPTIONS_UNAVAILABLE');
    }
    return jsonResponse({
      ok: true,
      enabled: isVapidConfigured(env),
      subscriptions: subLookup.subscriptions.map(toPublicSubscription),
    });
  }

  if (pathname === '/api/customer/push/subscriptions' && request.method === 'POST') {
    const auth = await requireCustomer(request, env);
    if (!auth.authorized) return auth.response;

    if (isProductionEnv(env) && !isSupabaseConfigured(env)) {
      return jsonError(
        'Push subscription storage requires persistent database configuration in production.',
        503,
        'PRODUCTION_DB_UNAVAILABLE',
      );
    }

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'push_subscribe_customer',
      limit: 20,
      windowSeconds: 300,
      identifier: auth.user.id,
      identifierLimit: 20,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const userAgent = request.headers.get('user-agent')?.slice(0, 300) || null;
    const validated = validateSubscribeBody(parsed.data, userAgent);
    if (!validated.ok) {
      return jsonError(validated.error, 400, validated.code);
    }

    const saved = await upsertSubscriptionForUser(env, {
      userId: auth.user.id,
      roleScope: 'customer',
      endpoint: validated.endpoint,
      p256dh: validated.p256dh,
      auth: validated.auth,
      userAgent,
      deviceLabel: validated.deviceLabel,
    });
    if (!saved.ok) {
      return jsonError(saved.error, 503, 'PUSH_SUBSCRIPTION_SAVE_FAILED');
    }

    return jsonResponse({ ok: true, subscription: saved.subscription }, 201);
  }

  if (pathname === '/api/customer/push/subscriptions' && request.method === 'DELETE') {
    const auth = await requireCustomer(request, env);
    if (!auth.authorized) return auth.response;

    const url = new URL(request.url);
    const endpointParam = url.searchParams.get('endpoint')?.trim() || undefined;
    const checkEndpointParam = url.searchParams.get('checkEndpoint')?.trim() || undefined;
    const res = await deleteSubscriptionForUser(env, {
      userId: auth.user.id,
      roleScope: 'customer',
      endpoint: endpointParam,
    });
    if (!res.ok) {
      return jsonError(res.error || 'Could not remove push subscriptions.', 400, 'PUSH_DELETE_FAILED');
    }
    const targetEndpoint = endpointParam || checkEndpointParam;
    const remainingLookup = targetEndpoint
      ? await listActiveScopesForUserEndpoint(env, auth.user.id, targetEndpoint)
      : { ok: true as const, scopes: [] as Array<'customer' | 'admin'> };
    return jsonResponse({
      ok: true,
      deletedCount: res.deletedCount,
      deletedEndpoint: res.deletedEndpoints[0] ?? null,
      remainingActiveScopes: remainingLookup.ok ? remainingLookup.scopes : null,
    });
  }

  if (
    pathname.startsWith('/api/customer/push/subscriptions/') &&
    request.method === 'DELETE'
  ) {
    const auth = await requireCustomer(request, env);
    if (!auth.authorized) return auth.response;

    const decodedSubId = safeDecodeURIComponent(
      pathname.slice('/api/customer/push/subscriptions/'.length),
    );
    const subId = decodedSubId ? decodedSubId.trim() : '';
    if (!subId) {
      return jsonError('Subscription ID is required.', 400, 'MISSING_SUBSCRIPTION_ID');
    }

    const res = await deleteSubscriptionForUser(env, {
      userId: auth.user.id,
      roleScope: 'customer',
      id: subId,
    });
    if (!res.ok) {
      return jsonError(res.error || 'Could not remove push subscription.', 400, 'PUSH_DELETE_FAILED');
    }
    if (res.deletedCount === 0) {
      return jsonError('Push subscription not found.', 404, 'PUSH_SUBSCRIPTION_NOT_FOUND');
    }
    const deletedEndpoint = res.deletedEndpoints[0] ?? null;
    const remainingLookup = deletedEndpoint
      ? await listActiveScopesForUserEndpoint(env, auth.user.id, deletedEndpoint)
      : { ok: true as const, scopes: [] as Array<'customer' | 'admin'> };
    return jsonResponse({
      ok: true,
      deletedCount: res.deletedCount,
      deletedEndpoint,
      remainingActiveScopes: remainingLookup.ok ? remainingLookup.scopes : null,
    });
  }

  // 2b. Customer Push Notification Preferences (`requireCustomer`)
  if (pathname === '/api/customer/push/preferences' && request.method === 'GET') {
    const auth = await requireCustomer(request, env);
    if (!auth.authorized) return auth.response;
    const preferences = await getPushPreferencesForUser(env, auth.user.id, 'customer');
    return jsonResponse({ ok: true, preferences });
  }

  if (pathname === '/api/customer/push/preferences' && request.method === 'PUT') {
    const auth = await requireCustomer(request, env);
    if (!auth.authorized) return auth.response;

    if (isProductionEnv(env) && !isSupabaseConfigured(env)) {
      return jsonError(
        'Push preference storage requires persistent database configuration in production.',
        503,
        'PRODUCTION_DB_UNAVAILABLE',
      );
    }

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'push_prefs_customer',
      limit: 30,
      windowSeconds: 300,
      identifier: auth.user.id,
      identifierLimit: 30,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 4096);
    if (!parsed.ok) return parsed.response;

    const saved = await savePushPreferencesForUser(
      env,
      auth.user.id,
      'customer',
      parsed.data.preferences ?? parsed.data,
    );
    if (!saved.ok) {
      return jsonError(saved.error, 503, 'PUSH_PREFERENCES_SAVE_FAILED');
    }
    return jsonResponse({ ok: true, preferences: saved.preferences });
  }

  // 3. Admin Push Subscriptions (`requireAdmin` with `dashboard:read`)
  if (pathname === '/api/admin/push/subscriptions' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'dashboard:read');
    if (!guard.authorized) return guard.response;

    const subLookup = await listSubscriptionsForScope(env, {
      userId: guard.actor.id,
      roleScope: 'admin',
      activeOnly: false,
      revalidateAdminRoles: false,
    });
    if (!subLookup.ok) {
      return jsonError(subLookup.error, 503, 'PUSH_SUBSCRIPTIONS_UNAVAILABLE');
    }
    return jsonResponse({
      ok: true,
      enabled: isVapidConfigured(env),
      subscriptions: subLookup.subscriptions.map(toPublicSubscription),
    });
  }

  if (pathname === '/api/admin/push/subscriptions' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'dashboard:read');
    if (!guard.authorized) return guard.response;

    if (isProductionEnv(env) && !isSupabaseConfigured(env)) {
      return jsonError(
        'Push subscription storage requires persistent database configuration in production.',
        503,
        'PRODUCTION_DB_UNAVAILABLE',
      );
    }

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'push_subscribe_admin',
      limit: 20,
      windowSeconds: 300,
      identifier: guard.actor.id,
      identifierLimit: 20,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const userAgent = request.headers.get('user-agent')?.slice(0, 300) || null;
    const validated = validateSubscribeBody(parsed.data, userAgent);
    if (!validated.ok) {
      return jsonError(validated.error, 400, validated.code);
    }

    const saved = await upsertSubscriptionForUser(env, {
      userId: guard.actor.id,
      roleScope: 'admin',
      endpoint: validated.endpoint,
      p256dh: validated.p256dh,
      auth: validated.auth,
      userAgent,
      deviceLabel: validated.deviceLabel,
    });
    if (!saved.ok) {
      return jsonError(saved.error, 503, 'PUSH_SUBSCRIPTION_SAVE_FAILED');
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'admin_push_subscribed',
      entityType: 'push',
      entityId: saved.subscription.id,
      changes: { deviceLabel: saved.subscription.deviceLabel },
    });

    return jsonResponse({ ok: true, subscription: saved.subscription }, 201);
  }

  if (pathname === '/api/admin/push/subscriptions' && request.method === 'DELETE') {
    const guard = await requireAdmin(request, env, 'dashboard:read');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const endpointParam = url.searchParams.get('endpoint')?.trim() || undefined;
    const checkEndpointParam = url.searchParams.get('checkEndpoint')?.trim() || undefined;
    const res = await deleteSubscriptionForUser(env, {
      userId: guard.actor.id,
      roleScope: 'admin',
      endpoint: endpointParam,
    });
    if (!res.ok) {
      return jsonError(res.error || 'Could not remove admin push subscriptions.', 400, 'PUSH_DELETE_FAILED');
    }
    const targetEndpoint = endpointParam || checkEndpointParam;
    const remainingLookup = targetEndpoint
      ? await listActiveScopesForUserEndpoint(env, guard.actor.id, targetEndpoint)
      : { ok: true as const, scopes: [] as Array<'customer' | 'admin'> };
    return jsonResponse({
      ok: true,
      deletedCount: res.deletedCount,
      deletedEndpoint: res.deletedEndpoints[0] ?? null,
      remainingActiveScopes: remainingLookup.ok ? remainingLookup.scopes : null,
    });
  }

  if (
    pathname.startsWith('/api/admin/push/subscriptions/') &&
    request.method === 'DELETE'
  ) {
    const guard = await requireAdmin(request, env, 'dashboard:read');
    if (!guard.authorized) return guard.response;

    const decodedSubId = safeDecodeURIComponent(
      pathname.slice('/api/admin/push/subscriptions/'.length),
    );
    const subId = decodedSubId ? decodedSubId.trim() : '';
    if (!subId) {
      return jsonError('Subscription ID is required.', 400, 'MISSING_SUBSCRIPTION_ID');
    }

    const res = await deleteSubscriptionForUser(env, {
      userId: guard.actor.id,
      roleScope: 'admin',
      id: subId,
    });
    if (!res.ok) {
      return jsonError(res.error || 'Could not remove admin push subscription.', 400, 'PUSH_DELETE_FAILED');
    }
    if (res.deletedCount === 0) {
      return jsonError('Admin push subscription not found.', 404, 'PUSH_SUBSCRIPTION_NOT_FOUND');
    }
    const deletedEndpoint = res.deletedEndpoints[0] ?? null;
    const remainingLookup = deletedEndpoint
      ? await listActiveScopesForUserEndpoint(env, guard.actor.id, deletedEndpoint)
      : { ok: true as const, scopes: [] as Array<'customer' | 'admin'> };
    return jsonResponse({
      ok: true,
      deletedCount: res.deletedCount,
      deletedEndpoint,
      remainingActiveScopes: remainingLookup.ok ? remainingLookup.scopes : null,
    });
  }

  // 3b. Admin Push Notification Preferences (`requireAdmin` with `dashboard:read`)
  if (pathname === '/api/admin/push/preferences' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'dashboard:read');
    if (!guard.authorized) return guard.response;
    const preferences = await getPushPreferencesForUser(env, guard.actor.id, 'admin');
    return jsonResponse({ ok: true, preferences });
  }

  if (pathname === '/api/admin/push/preferences' && request.method === 'PUT') {
    const guard = await requireAdmin(request, env, 'dashboard:read');
    if (!guard.authorized) return guard.response;

    if (isProductionEnv(env) && !isSupabaseConfigured(env)) {
      return jsonError(
        'Push preference storage requires persistent database configuration in production.',
        503,
        'PRODUCTION_DB_UNAVAILABLE',
      );
    }

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'push_prefs_admin',
      limit: 30,
      windowSeconds: 300,
      identifier: guard.actor.id,
      identifierLimit: 30,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 4096);
    if (!parsed.ok) return parsed.response;

    const saved = await savePushPreferencesForUser(
      env,
      guard.actor.id,
      'admin',
      parsed.data.preferences ?? parsed.data,
    );
    if (!saved.ok) {
      return jsonError(saved.error, 503, 'PUSH_PREFERENCES_SAVE_FAILED');
    }
    return jsonResponse({ ok: true, preferences: saved.preferences });
  }

  return null;
}
