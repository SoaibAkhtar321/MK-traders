import { isProductionEnv } from './env';
import type {
  Env,
  GatewayPrefs,
  IdempotentOrderRecord,
  PendingPaymentSession,
} from '../types';

/**
 * Worker state, persisted security tables, audit logging & Supabase REST bridge.
 *
 * Production (`APP_ENV=production`) persists all security-critical state in Supabase
 * (`revoked_admin_sessions`, `processed_webhooks`, `pending_payment_sessions`,
 * `idempotent_orders`, `customer_carts`, `rate_limits`) and fails closed when
 * Supabase is unavailable. Isolate memory is used ONLY as a local development fallback.
 */

export const DEFAULT_GATEWAY_PREFS: GatewayPrefs = {
  preferredProvider: 'auto',
  enabledMethods: {
    cod: true,
    upi: true,
    card: true,
    netbanking: true,
    international_card: true,
    bank_transfer: true,
  },
};

export type AuditEntityType =
  | 'order'
  | 'product'
  | 'category'
  | 'inventory'
  | 'customer'
  | 'enquiry'
  | 'payment'
  | 'settings'
  | 'role'
  | 'auth'
  | 'media'
  | 'product_review';

export interface AuditLogEntry {
  id: string;
  actorUserId?: string | null;
  actorRole: 'admin' | 'super_admin' | 'system';
  action: string;
  entityType: AuditEntityType;
  entityId: string;
  changes: Record<string, unknown>;
  createdAt: string;
}

export interface ManagedRoleAssignment {
  userId: string;
  email: string;
  fullName: string;
  role: 'customer' | 'admin' | 'super_admin';
  assignedBy?: string | null;
  createdAt: string;
}

export interface StockMovementEntry {
  id: string;
  productId: string;
  variantId?: string | null;
  sku?: string | null;
  delta: number;
  previousQty: number | null;
  newQty: number | null;
  reason: string;
  referenceId?: string | null;
  actorUserId?: string | null;
  actorRole: string;
  createdAt: string;
}

export interface OrderTimelineEvent {
  id: string;
  orderNumber: string;
  eventType: string;
  title: string;
  details: Record<string, unknown>;
  actorUserId?: string | null;
  actorRole: string;
  createdAt: string;
}

export interface OrderInternalNote {
  id: string;
  orderNumber: string;
  note: string;
  actorUserId?: string | null;
  actorEmail?: string | null;
  createdAt: string;
}

export interface OrderRefundRecord {
  id: string;
  orderNumber: string;
  provider: string;
  gatewayRefundId?: string | null;
  amountINR: number;
  reason: string;
  status: 'pending' | 'processed' | 'failed';
  actorUserId?: string | null;
  createdAt: string;
}

export interface WorkerRuntimeState {
  revokedAdminJtis: Map<string, number>;
  gatewayPrefs: GatewayPrefs;
  businessSettings: Record<string, unknown> | null;
  categories: Record<string, unknown>[];
  orders: Record<string, unknown>[];
  enquiries: Record<string, unknown>[];
  products: Record<string, unknown>[];
  inventoryOverrides: Map<string, Record<string, unknown>>;
  stockMovements: StockMovementEntry[];
  orderEvents: OrderTimelineEvent[];
  orderNotes: OrderInternalNote[];
  orderRefunds: OrderRefundRecord[];
  mediaMetadata: Record<string, unknown>[];
  roleAssignments: ManagedRoleAssignment[];
  auditLogs: AuditLogEntry[];
  processedWebhookIds: Set<string>;
  pendingPayments: Map<string, PendingPaymentSession>;
  idempotentOrders: Map<string, IdempotentOrderRecord>;
  customerProfiles: Map<string, Record<string, unknown>>;
  customerAddresses: Map<string, Record<string, unknown>[]>;
  customerCarts: Map<string, Record<string, unknown>[]>;
}

export const runtimeState: WorkerRuntimeState = {
  revokedAdminJtis: new Map<string, number>(),
  gatewayPrefs: {
    preferredProvider: DEFAULT_GATEWAY_PREFS.preferredProvider,
    enabledMethods: { ...DEFAULT_GATEWAY_PREFS.enabledMethods },
  },
  businessSettings: null,
  categories: [],
  orders: [],
  enquiries: [],
  products: [],
  inventoryOverrides: new Map<string, Record<string, unknown>>(),
  stockMovements: [],
  orderEvents: [],
  orderNotes: [],
  orderRefunds: [],
  mediaMetadata: [],
  roleAssignments: [],
  auditLogs: [],
  processedWebhookIds: new Set<string>(),
  pendingPayments: new Map<string, PendingPaymentSession>(),
  idempotentOrders: new Map<string, IdempotentOrderRecord>(),
  customerProfiles: new Map<string, Record<string, unknown>>(),
  customerAddresses: new Map<string, Record<string, unknown>[]>(),
  customerCarts: new Map<string, Record<string, unknown>[]>(),
};

const SENSITIVE_AUDIT_KEY_PATTERN =
  /pass(word|code)|token|secret|authorization|cookie|signature|cvv|cardnumber|otp|apikey|service_role|privatekey|hash/i;

function sanitizeAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 3) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    return value.length > 240 ? `${value.slice(0, 240)}…` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeAuditValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_AUDIT_KEY_PATTERN.test(key)) {
        out[key] = '[redacted]';
      } else {
        out[key] = sanitizeAuditValue(val, depth + 1);
      }
    }
    return out;
  }
  return String(value).slice(0, 120);
}

export function isSupabaseConfigured(env: Env): boolean {
  return Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

/**
 * Performs a server-only Supabase PostgREST call using SUPABASE_SERVICE_ROLE_KEY.
 * Only ever invoked inside the Worker — never exposed to browser bundles.
 */
export async function supabaseAdminFetch(
  env: Env,
  tablePath: string,
  init: RequestInit = {},
): Promise<Response | null> {
  if (!isSupabaseConfigured(env)) return null;
  const baseUrl = env.SUPABASE_URL!.trim().replace(/\/+$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY!.trim();

  const headers = new Headers(init.headers);
  headers.set('apikey', serviceKey);
  headers.set('Authorization', `Bearer ${serviceKey}`);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    return await fetch(`${baseUrl}/rest/v1/${tablePath}`, {
      ...init,
      headers,
    });
  } catch {
    return null;
  }
}

// =============================================================================
// PERSISTED SECURITY STATE HELPERS (Migration 0006)
// =============================================================================

export async function isAdminSessionRevoked(env: Env, jti: string): Promise<boolean> {
  if (!jti) return false;
  const now = Date.now();
  const memExp = runtimeState.revokedAdminJtis.get(jti);
  if (memExp && memExp > now) return true;

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `revoked_admin_sessions?jti=eq.${encodeURIComponent(jti)}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=jti&limit=1`,
      { method: 'GET' },
    );
    if (res && res.ok) {
      const rows = (await res.json()) as { jti?: string }[];
      return rows.length > 0;
    }
    // Fail closed in production if revocation table cannot be checked
    if (isProductionEnv(env)) return true;
  }

  return false;
}

export async function revokeAdminSession(
  env: Env,
  jti: string,
  userId: string | null,
  expiresAtIso: string,
): Promise<boolean> {
  if (!jti) return false;
  const expMs = new Date(expiresAtIso).getTime() || Date.now() + 3600_000;
  runtimeState.revokedAdminJtis.set(jti, expMs);
  if (runtimeState.revokedAdminJtis.size > 1000) {
    const now = Date.now();
    for (const [key, exp] of runtimeState.revokedAdminJtis.entries()) {
      if (exp <= now) runtimeState.revokedAdminJtis.delete(key);
    }
  }

  if (isSupabaseConfigured(env)) {
    const isUuid =
      typeof userId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId);
    const res = await supabaseAdminFetch(env, 'revoked_admin_sessions?on_conflict=jti', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        jti,
        ...(isUuid ? { user_id: userId } : {}),
        expires_at: expiresAtIso,
        revoked_at: new Date().toISOString(),
      }),
    });
    return Boolean(res && res.ok);
  }

  return !isProductionEnv(env);
}

/**
 * Atomically claims a webhook (provider, event_id) in `public.processed_webhooks`.
 * Returns:
 * - 'claimed': first time seen, proceed with processing
 * - 'duplicate': already processed by this or another isolate, skip safely
 * - 'error': persistence unavailable in production (caller returns 503 so gateway retries)
 */
export async function claimProcessedWebhook(
  env: Env,
  provider: string,
  eventId: string,
): Promise<'claimed' | 'duplicate' | 'error'> {
  const normalizedProvider = provider.trim().toLowerCase().slice(0, 32);
  const normalizedEventId = eventId.trim().slice(0, 200);
  const memKey = `${normalizedProvider}:${normalizedEventId}`;

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'processed_webhooks', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        provider: normalizedProvider,
        event_id: normalizedEventId,
        processed_at: new Date().toISOString(),
      }),
    });

    if (res && (res.status === 200 || res.status === 201 || res.status === 204)) {
      runtimeState.processedWebhookIds.add(memKey);
      return 'claimed';
    }

    if (res && res.status === 409) {
      runtimeState.processedWebhookIds.add(memKey);
      return 'duplicate';
    }

    if (res) {
      const errText = await res.text().catch(() => '');
      if (errText.includes('23505') || errText.toLowerCase().includes('duplicate')) {
        runtimeState.processedWebhookIds.add(memKey);
        return 'duplicate';
      }
    }

    if (isProductionEnv(env)) {
      return 'error';
    }
  } else if (isProductionEnv(env)) {
    return 'error';
  }

  // Development-only isolate fallback
  if (runtimeState.processedWebhookIds.has(memKey)) {
    return 'duplicate';
  }
  runtimeState.processedWebhookIds.add(memKey);
  return 'claimed';
}

export async function savePendingPaymentSession(
  env: Env,
  session: PendingPaymentSession,
): Promise<boolean> {
  if (isSupabaseConfigured(env)) {
    const expiresAt = new Date(session.createdAt + 1000 * 60 * 60 * 2).toISOString(); // 2h TTL
    const res = await supabaseAdminFetch(
      env,
      'pending_payment_sessions?on_conflict=gateway_order_id',
      {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          gateway_order_id: session.gatewayOrderId,
          order_number: session.orderNumber,
          provider: session.provider,
          amount_subunits: session.amountSubunits,
          currency: session.currency,
          method: session.method,
          guest_access_token_hash: session.guestAccessTokenHash,
          draft_order: session.draftOrder,
          created_at: new Date(session.createdAt).toISOString(),
          expires_at: expiresAt,
        }),
      },
    );
    if (res && res.ok) {
      // Keep short-lived token in isolate cache if same isolate handles verify immediately
      runtimeState.pendingPayments.set(session.gatewayOrderId, session);
      return true;
    }
    if (isProductionEnv(env)) {
      return false;
    }
  } else if (isProductionEnv(env)) {
    return false;
  }

  runtimeState.pendingPayments.set(session.gatewayOrderId, session);
  return true;
}

export async function getPendingPaymentSession(
  env: Env,
  gatewayOrderId: string,
): Promise<PendingPaymentSession | null> {
  if (!gatewayOrderId) return null;

  const mem = runtimeState.pendingPayments.get(gatewayOrderId) || null;

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `pending_payment_sessions?gateway_order_id=eq.${encodeURIComponent(gatewayOrderId)}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=*&limit=1`,
      { method: 'GET' },
    );
    if (res && res.ok) {
      const rows = (await res.json()) as Record<string, unknown>[];
      const row = rows[0];
      if (!row) return null;
      return {
        gatewayOrderId: String(row.gateway_order_id),
        orderNumber: String(row.order_number),
        provider: String(row.provider) as PendingPaymentSession['provider'],
        amountSubunits: Number(row.amount_subunits) || 0,
        currency: String(row.currency || 'INR'),
        method: String(row.method) as PendingPaymentSession['method'],
        createdAt: new Date(String(row.created_at || Date.now())).getTime(),
        guestAccessTokenHash: String(row.guest_access_token_hash || ''),
        guestAccessToken: mem?.guestAccessToken,
        draftOrder: (row.draft_order || {}) as Record<string, unknown>,
      };
    }
    if (isProductionEnv(env)) return null;
  }

  return mem;
}

export async function deletePendingPaymentSession(
  env: Env,
  gatewayOrderId: string,
): Promise<void> {
  runtimeState.pendingPayments.delete(gatewayOrderId);
  if (isSupabaseConfigured(env)) {
    await supabaseAdminFetch(
      env,
      `pending_payment_sessions?gateway_order_id=eq.${encodeURIComponent(gatewayOrderId)}`,
      { method: 'DELETE', headers: { Prefer: 'return=minimal' } },
    );
  }
}

export async function findIdempotentOrder(
  env: Env,
  idempotencyKey: string,
): Promise<{ orderNumber: string; guestAccessToken?: string } | null> {
  if (!idempotencyKey) return null;

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `idempotent_orders?idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&select=order_number&limit=1`,
      { method: 'GET' },
    );
    if (res && res.ok) {
      const rows = (await res.json()) as { order_number?: string }[];
      if (rows[0]?.order_number) {
        const mem = runtimeState.idempotentOrders.get(idempotencyKey);
        return {
          orderNumber: rows[0].order_number,
          guestAccessToken: mem?.guestAccessToken,
        };
      }
    }
  }

  const cached = runtimeState.idempotentOrders.get(idempotencyKey);
  if (cached) {
    return {
      orderNumber: cached.orderNumber,
      guestAccessToken: cached.guestAccessToken,
    };
  }
  return null;
}

export async function saveIdempotentOrder(
  env: Env,
  idempotencyKey: string,
  orderNumber: string,
  orderId?: string | null,
  guestAccessToken?: string,
): Promise<boolean> {
  if (!idempotencyKey || !orderNumber) return true;

  runtimeState.idempotentOrders.set(idempotencyKey, {
    orderNumber,
    orderId: orderId || null,
    guestAccessToken,
    createdAt: Date.now(),
  });

  if (isSupabaseConfigured(env)) {
    const isUuid =
      typeof orderId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId);
    const res = await supabaseAdminFetch(env, 'idempotent_orders?on_conflict=idempotency_key', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        idempotency_key: idempotencyKey,
        order_number: orderNumber,
        ...(isUuid ? { order_id: orderId } : {}),
        created_at: new Date().toISOString(),
      }),
    });
    if (res && res.ok) return true;
    if (isProductionEnv(env)) return false;
  }

  return !isProductionEnv(env);
}

export async function getPersistedCustomerCart(
  env: Env,
  userId: string,
): Promise<Record<string, unknown>[] | null> {
  if (!isSupabaseConfigured(env)) return null;
  const res = await supabaseAdminFetch(
    env,
    `customer_carts?user_id=eq.${encodeURIComponent(userId)}&select=items&limit=1`,
    { method: 'GET' },
  );
  if (res && res.ok) {
    const rows = (await res.json()) as { items?: unknown }[];
    if (rows[0] && Array.isArray(rows[0].items)) {
      return rows[0].items as Record<string, unknown>[];
    }
  }
  return null;
}

export async function savePersistedCustomerCart(
  env: Env,
  userId: string,
  items: Record<string, unknown>[],
): Promise<boolean> {
  if (!isSupabaseConfigured(env)) return !isProductionEnv(env);
  const res = await supabaseAdminFetch(env, 'customer_carts?on_conflict=user_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      user_id: userId,
      items,
      updated_at: new Date().toISOString(),
    }),
  });
  return Boolean(res && res.ok);
}

// =============================================================================
// AUDIT LOG & RUNTIME HELPERS
// =============================================================================

export async function recordAuditLog(
  env: Env,
  entry: Omit<AuditLogEntry, 'id' | 'createdAt'>,
): Promise<void> {
  const sanitizedChanges = sanitizeAuditValue(entry.changes || {}) as Record<string, unknown>;
  const full: AuditLogEntry = {
    ...entry,
    actorUserId: entry.actorUserId || null,
    changes: sanitizedChanges,
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
  };

  runtimeState.auditLogs.unshift(full);
  if (runtimeState.auditLogs.length > 300) {
    runtimeState.auditLogs = runtimeState.auditLogs.slice(0, 300);
  }

  const isUuid =
    typeof full.actorUserId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(full.actorUserId);

  await supabaseAdminFetch(env, 'audit_logs', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      ...(isUuid ? { actor_user_id: full.actorUserId } : {}),
      actor_role: full.actorRole,
      action: full.action,
      entity_type: full.entityType,
      entity_id: full.entityId,
      changes: full.changes,
      created_at: full.createdAt,
    }),
  });
}

export function upsertRuntimeOrder(order: Record<string, unknown>): void {
  const orderNum = String(order.orderNumber || '');
  if (!orderNum) return;
  const idx = runtimeState.orders.findIndex((o) => String(o.orderNumber) === orderNum);
  if (idx >= 0) {
    runtimeState.orders[idx] = {
      ...runtimeState.orders[idx],
      ...order,
      updatedAt: new Date().toISOString(),
    };
  } else {
    runtimeState.orders.unshift(order);
    if (runtimeState.orders.length > 250) {
      runtimeState.orders = runtimeState.orders.slice(0, 250);
    }
  }
}

export function cleanupExpiredPaymentSessions(): void {
  const cutoff = Date.now() - 1000 * 60 * 60 * 2; // 2 hours
  for (const [key, sess] of runtimeState.pendingPayments.entries()) {
    if (sess.createdAt < cutoff) {
      runtimeState.pendingPayments.delete(key);
    }
  }
}

export async function recordOrderEvent(
  env: Env,
  event: Omit<OrderTimelineEvent, 'id' | 'createdAt'>,
): Promise<OrderTimelineEvent> {
  const full: OrderTimelineEvent = {
    ...event,
    details: sanitizeAuditValue(event.details || {}) as Record<string, unknown>,
    id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
  };

  runtimeState.orderEvents.unshift(full);
  if (runtimeState.orderEvents.length > 500) {
    runtimeState.orderEvents = runtimeState.orderEvents.slice(0, 500);
  }

  const isUuid =
    typeof full.actorUserId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(full.actorUserId);

  await supabaseAdminFetch(env, 'order_events', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      order_number: full.orderNumber,
      event_type: full.eventType,
      title: full.title,
      details: full.details,
      ...(isUuid ? { actor_user_id: full.actorUserId } : {}),
      actor_role: full.actorRole,
      created_at: full.createdAt,
    }),
  });

  return full;
}

export async function recordStockMovement(
  env: Env,
  entry: Omit<StockMovementEntry, 'id' | 'createdAt'>,
): Promise<StockMovementEntry> {
  const full: StockMovementEntry = {
    ...entry,
    id: `mov_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
  };

  runtimeState.stockMovements.unshift(full);
  if (runtimeState.stockMovements.length > 500) {
    runtimeState.stockMovements = runtimeState.stockMovements.slice(0, 500);
  }

  const isUuid =
    typeof full.actorUserId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(full.actorUserId);

  await supabaseAdminFetch(env, 'stock_movements', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      product_id: full.productId,
      variant_id: full.variantId || null,
      sku: full.sku || null,
      delta: full.delta,
      previous_qty: full.previousQty,
      new_qty: full.newQty,
      reason: full.reason,
      reference_id: full.referenceId || null,
      ...(isUuid ? { actor_user_id: full.actorUserId } : {}),
      actor_role: full.actorRole,
      created_at: full.createdAt,
    }),
  });

  return full;
}

