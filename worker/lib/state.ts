import type {
  AdminAuthRecord,
  Env,
  GatewayPrefs,
  IdempotentOrderRecord,
  PendingPaymentSession,
} from '../types';

/**
 * Worker state, audit log tracking, webhook idempotency & Supabase REST bridge.
 *
 * When SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are configured in Cloudflare Secrets,
 * orders, enquiries, products, media metadata, and audit logs sync to Supabase PostgreSQL
 * via parameterized PostgREST requests. Until Supabase is linked, isolate memory provides
 * a clean local development fallback.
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
  | 'media';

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

export interface WorkerRuntimeState {
  adminAuth: AdminAuthRecord | null;
  revokedAdminJtis: Set<string>;
  gatewayPrefs: GatewayPrefs;
  businessSettings: Record<string, unknown> | null;
  categories: Record<string, unknown>[];
  orders: Record<string, unknown>[];
  enquiries: Record<string, unknown>[];
  products: Record<string, unknown>[];
  inventoryOverrides: Map<string, Record<string, unknown>>;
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
  adminAuth: null,
  revokedAdminJtis: new Set<string>(),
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

  // Only include actor_user_id when it is a valid UUID (Supabase foreign key to auth.users)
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
  const cutoff = Date.now() - 1000 * 60 * 60; // 1 hour
  for (const [key, sess] of runtimeState.pendingPayments.entries()) {
    if (sess.createdAt < cutoff) {
      runtimeState.pendingPayments.delete(key);
    }
  }
}
