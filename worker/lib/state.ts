import {
  CONSENT_PURPOSES,
  LEGAL_POLICY_VERSION,
  type ConsentCategory,
  type ConsentSource,
  type ConsentStatus,
  type CustomerConsentRecord,
  type CustomerConsentSummary,
} from '../../src/config/legal';
import { sha256Hex } from './crypto';
import { isProductionEnv } from './env';
import { isSafeSupabaseTablePath, quotePostgrestLogicValue } from './postgrest';
import type {
  Env,
  FinancialReconciliationRecord,
  FinancialReconciliationRecordType,
  FinancialReconciliationStatus,
  GatewayPrefs,
  IdempotentOrderRecord,
  PaymentDisputeRecord,
  PaymentLedgerRecord,
  PaymentLedgerStatus,
  PaymentRefundStatus,
  PendingPaymentSession,
  ProviderRefundLedgerRecord,
  WebhookProcessingRecord,
} from '../types';

/**
 * Worker state, persisted security tables, payment ledger, two-phase webhook tracking,
 * audit logging & Supabase REST bridge.
 *
 * Production (`APP_ENV=production`) persists all security-critical and commerce state in
 * Supabase and fails closed when Supabase is unavailable. Isolate memory is used ONLY as
 * a local development / automated test fallback when Supabase is not configured.
 */

export const DEFAULT_GATEWAY_PREFS: GatewayPrefs = {
  preferredProvider: 'auto',
  enabledMethods: {
    cod: true,
    upi: true,
    card: true,
    netbanking: true,
    international_card: true,
    paypal: true,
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
  | 'product_review'
  | 'push'
  | 'consent';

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

export type StockMovementType =
  | 'sale'
  | 'reservation'
  | 'reservation_release'
  | 'restock'
  | 'received'
  | 'damaged'
  | 'return_pending'
  | 'return_restocked'
  | 'manual_adjustment';

export interface StockMovementEntry {
  id: string;
  productId: string;
  variantId?: string | null;
  sku?: string | null;
  delta: number;
  previousQty: number | null;
  newQty: number | null;
  movementType?: StockMovementType;
  reason: string;
  referenceId?: string | null;
  actorUserId?: string | null;
  actorRole: string;
  createdAt: string;
}

export interface StockLedgerBucket {
  available: number;
  reserved: number;
  sold: number;
  received: number;
  damaged: number;
  returned: number;
}

export interface LocalStockReservation {
  gatewayOrderId: string;
  orderNumber: string;
  items: { productId: string; variantId?: string | null; quantity: number }[];
  status: 'reserved' | 'committed' | 'released' | 'expired';
  expiresAt: number;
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
  refundCurrency?: string;
  refundAmountSubunits?: number;
  idempotencyKey?: string | null;
  reason: string;
  status: 'pending' | 'processed' | 'failed' | 'unknown' | 'merged';
  supersededByRefundId?: string | null;
  supersededAt?: string | null;
  errorMessage?: string | null;
  rawMeta?: Record<string, unknown>;
  actorUserId?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface LocalOrderReturnRestockItem {
  productId: string;
  variantId: string;
  orderedQty: number;
  restockedQty: number;
  damagedQty: number;
  lastCondition: 'restockable' | 'damaged' | null;
}

export interface LocalOrderReturnRestockRecord {
  orderNumber: string;
  items: LocalOrderReturnRestockItem[];
  updatedAt: string;
}

export interface LocalPushDeliveryRecord {
  id: string;
  outboxId: string;
  subscriptionId: string;
  endpoint: string;
  status: 'sent' | 'failed' | 'expired';
  lastError: string | null;
  sentAt: string | null;
  updatedAt: string;
}

export interface LocalEmailOutboxRecord {
  id: string;
  eventKey: string;
  eventType: string;
  orderNumber?: string | null;
  recipientEmail: string;
  subject: string;
  htmlBody: string;
  textBody: string;
  status: 'pending' | 'processing' | 'sent' | 'failed';
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string;
  lastError?: string | null;
  providerMessageId?: string | null;
  sentAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LocalPushSubscriptionRecord {
  id: string;
  userId: string;
  roleScope: 'customer' | 'admin';
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string | null;
  deviceLabel: string | null;
  isActive: boolean;
  lastSuccessAt: string | null;
  lastUsedAt?: string | null;
  lastErrorAt?: string | null;
  lastError: string | null;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LocalPushOutboxRecord {
  id: string;
  eventKey: string;
  audience: 'customer' | 'admin';
  targetUserId: string | null;
  orderNumber: string | null;
  eventType: string;
  title: string;
  body: string;
  targetUrl: string;
  tag: string | null;
  status: 'pending' | 'processing' | 'sent' | 'partial' | 'failed' | 'skipped';
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string;
  deliveredCount: number;
  lastError: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkerRuntimeState {
  revokedAdminJtis: Map<string, number>;
  gatewayPrefs: GatewayPrefs;
  businessSettings: Record<string, unknown> | null;
  categories: Record<string, unknown>[];
  orders: Record<string, unknown>[];
  orderItems: Map<string, Record<string, unknown>[]>;
  paymentLedger: PaymentLedgerRecord[];
  enquiries: Record<string, unknown>[];
  products: Record<string, unknown>[];
  productImages: Map<string, Record<string, unknown>[]>;
  inventoryOverrides: Map<string, Record<string, unknown>>;
  stockLedger: Map<string, StockLedgerBucket>;
  stockReservations: Map<string, LocalStockReservation>;
  stockMovements: StockMovementEntry[];
  orderEvents: OrderTimelineEvent[];
  orderNotes: OrderInternalNote[];
  orderRefunds: OrderRefundRecord[];
  providerRefundLedger: ProviderRefundLedgerRecord[];
  financialReconciliationRecords: FinancialReconciliationRecord[];
  returnRestocks: Map<string, LocalOrderReturnRestockRecord>;
  paymentDisputes: PaymentDisputeRecord[];
  paymentProofs: Map<string, { data: Uint8Array; contentType: string; filename: string; uploadedAt: string }>;
  emailOutbox: Map<string, LocalEmailOutboxRecord>;
  pushSubscriptions: LocalPushSubscriptionRecord[];
  pushOutbox: Map<string, LocalPushOutboxRecord>;
  pushDeliveries: Map<string, LocalPushDeliveryRecord>;
  pushPreferences: Map<string, Record<string, boolean>>;
  mediaMetadata: Record<string, unknown>[];
  roleAssignments: ManagedRoleAssignment[];
  revokedAdminUserIds: Set<string>;
  auditLogs: AuditLogEntry[];
  processedWebhookIds: Set<string>;
  webhookEvents: Map<string, WebhookProcessingRecord>;
  pendingPayments: Map<string, PendingPaymentSession>;
  paymentCreateIdempotency: Map<
    string,
    { requestHash: string; responseBody: Record<string, unknown> | null; createdAt: number }
  >;
  idempotentOrders: Map<string, IdempotentOrderRecord>;
  customerProfiles: Map<string, Record<string, unknown>>;
  customerAddresses: Map<string, Record<string, unknown>[]>;
  customerCarts: Map<string, Record<string, unknown>[]>;
  consentRecords: LocalConsentRecord[];
}

export interface LocalConsentRecord {
  id: string;
  userId: string | null;
  subjectEmailHash: string | null;
  referenceId: string | null;
  category: ConsentCategory;
  purpose: string;
  status: ConsentStatus;
  policyVersion: string;
  source: ConsentSource;
  metadata: Record<string, unknown>;
  createdAt: string;
}

function createInitialRuntimeState(): WorkerRuntimeState {
  return {
    revokedAdminJtis: new Map<string, number>(),
    gatewayPrefs: {
      preferredProvider: DEFAULT_GATEWAY_PREFS.preferredProvider,
      enabledMethods: { ...DEFAULT_GATEWAY_PREFS.enabledMethods },
    },
    businessSettings: null,
    categories: [],
    orders: [],
    orderItems: new Map<string, Record<string, unknown>[]>(),
    paymentLedger: [],
    enquiries: [],
    products: [],
    productImages: new Map<string, Record<string, unknown>[]>(),
    inventoryOverrides: new Map<string, Record<string, unknown>>(),
    stockLedger: new Map<string, StockLedgerBucket>(),
    stockReservations: new Map<string, LocalStockReservation>(),
    stockMovements: [],
    orderEvents: [],
    orderNotes: [],
    orderRefunds: [],
    providerRefundLedger: [],
    financialReconciliationRecords: [],
    returnRestocks: new Map<string, LocalOrderReturnRestockRecord>(),
    paymentDisputes: [],
    paymentProofs: new Map<string, { data: Uint8Array; contentType: string; filename: string; uploadedAt: string }>(),
    emailOutbox: new Map<string, LocalEmailOutboxRecord>(),
    pushSubscriptions: [],
    pushOutbox: new Map<string, LocalPushOutboxRecord>(),
    pushDeliveries: new Map<string, LocalPushDeliveryRecord>(),
    pushPreferences: new Map<string, Record<string, boolean>>(),
    mediaMetadata: [],
    roleAssignments: [],
    revokedAdminUserIds: new Set<string>(),
    auditLogs: [],
    processedWebhookIds: new Set<string>(),
    webhookEvents: new Map<string, WebhookProcessingRecord>(),
    pendingPayments: new Map<string, PendingPaymentSession>(),
    paymentCreateIdempotency: new Map<
      string,
      { requestHash: string; responseBody: Record<string, unknown> | null; createdAt: number }
    >(),
    idempotentOrders: new Map<string, IdempotentOrderRecord>(),
    customerProfiles: new Map<string, Record<string, unknown>>(),
    customerAddresses: new Map<string, Record<string, unknown>[]>(),
    customerCarts: new Map<string, Record<string, unknown>[]>(),
    consentRecords: [],
  };
}

export const runtimeState: WorkerRuntimeState = createInitialRuntimeState();

/**
 * Resets all in-memory dev/test state cleanly (used by automated test suites).
 */
export function resetRuntimeState(): void {
  const fresh = createInitialRuntimeState();
  Object.assign(runtimeState, fresh);
}

// Per-key async serialization mutex (guarantees atomic ordering for concurrent local/test calls)
const keyLocks = new Map<string, Promise<unknown>>();

export async function withKeyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = keyLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  keyLocks.set(key, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (keyLocks.get(key) === chained) {
      keyLocks.delete(key);
    }
  }
}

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

function sanitizeWebhookPayload(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    return value.length > 1000 ? `${value.slice(0, 1000)}…` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeWebhookPayload(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_AUDIT_KEY_PATTERN.test(key)) {
        out[key] = '[redacted]';
      } else {
        out[key] = sanitizeWebhookPayload(val, depth + 1);
      }
    }
    return out;
  }
  return String(value).slice(0, 240);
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
  if (!isSafeSupabaseTablePath(tablePath)) {
    console.error('[supabase] Rejected unsafe tablePath');
    return null;
  }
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

export type KnownDbErrorSentinel =
  | 'INSUFFICIENT_STOCK'
  | 'PRODUCT_NOT_FOUND'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_NOT_FOUND_FOR_PAYMENT'
  | 'RETURN_ALREADY_PROCESSED'
  | 'RETURN_INVALID_ORDER_STATE'
  | 'RETURN_INVALID_QTY'
  | 'RETURN_VARIANT_REQUIRED'
  | 'RETURN_QTY_EXCEEDS_REMAINING'
  | 'RETURN_ITEM_NOT_IN_ORDER'
  | 'IDEMPOTENCY_CONFLICT'
  | 'DUPLICATE_KEY'
  | 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
  | 'REFUND_CURRENCY_MISMATCH';

export interface SanitizedSupabaseError {
  safeMessage: string;
  sentinel: KnownDbErrorSentinel | null;
  status: number;
}

/**
 * Inspects a failed Supabase REST/RPC response strictly server-side:
 * - Logs a sanitized diagnostic summary without secrets or full raw payloads.
 * - Detects only allowlisted domain error sentinels for clean HTTP mapping.
 * - Never exposes raw PostgreSQL/PostgREST error text, SQLSTATE, schema, or constraint names to clients.
 */
export async function inspectSupabaseError(
  context: string,
  res: Response | null,
  safeFallback: string,
): Promise<SanitizedSupabaseError> {
  if (!res) {
    console.error(`[supabase:${context}] unreachable`);
    return { safeMessage: safeFallback, sentinel: null, status: 0 };
  }

  const rawText = await res.text().catch(() => '');
  let pgCode = '';
  let rawMessage = '';
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as { code?: string; message?: string; details?: string };
      pgCode = typeof parsed.code === 'string' ? parsed.code.slice(0, 32) : '';
      rawMessage = [parsed.message, parsed.details]
        .filter((part): part is string => typeof part === 'string' && part.length > 0)
        .join(' | ');
    } catch {
      rawMessage = rawText;
    }
  }

  const combined = `${pgCode} ${rawMessage}`.toUpperCase();
  let sentinel: KnownDbErrorSentinel | null = null;
  if (combined.includes('INSUFFICIENT_STOCK')) {
    sentinel = 'INSUFFICIENT_STOCK';
  } else if (combined.includes('PRODUCT_NOT_FOUND')) {
    sentinel = 'PRODUCT_NOT_FOUND';
  } else if (combined.includes('ORDER_NOT_FOUND_FOR_PAYMENT')) {
    sentinel = 'ORDER_NOT_FOUND_FOR_PAYMENT';
  } else if (combined.includes('RETURN_ALREADY_PROCESSED')) {
    sentinel = 'RETURN_ALREADY_PROCESSED';
  } else if (combined.includes('RETURN_INVALID_ORDER_STATE')) {
    sentinel = 'RETURN_INVALID_ORDER_STATE';
  } else if (combined.includes('RETURN_INVALID_QTY')) {
    sentinel = 'RETURN_INVALID_QTY';
  } else if (combined.includes('RETURN_VARIANT_REQUIRED')) {
    sentinel = 'RETURN_VARIANT_REQUIRED';
  } else if (combined.includes('RETURN_QTY_EXCEEDS_REMAINING')) {
    sentinel = 'RETURN_QTY_EXCEEDS_REMAINING';
  } else if (combined.includes('RETURN_ITEM_NOT_IN_ORDER')) {
    sentinel = 'RETURN_ITEM_NOT_IN_ORDER';
  } else if (combined.includes('IDEMPOTENCY_CONFLICT')) {
    sentinel = 'IDEMPOTENCY_CONFLICT';
  } else if (combined.includes('CROSS_ORDER_GATEWAY_REFUND_CONFLICT')) {
    sentinel = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT';
  } else if (combined.includes('REFUND_CURRENCY_MISMATCH')) {
    sentinel = 'REFUND_CURRENCY_MISMATCH';
  } else if (combined.includes('ORDER_NOT_FOUND')) {
    sentinel = 'ORDER_NOT_FOUND';
  } else if (pgCode === '23505' || combined.includes('DUPLICATE KEY')) {
    sentinel = 'DUPLICATE_KEY';
  }

  console.error(
    `[supabase:${context}] status=${res.status}${pgCode ? ` code=${pgCode}` : ''}${sentinel ? ` sentinel=${sentinel}` : ''}`,
  );

  return {
    safeMessage: safeFallback,
    sentinel,
    status: res.status,
  };
}

export async function readSupabaseErrorMessage(
  res: Response | null,
  fallback: string,
  context = 'query',
): Promise<string> {
  const inspected = await inspectSupabaseError(context, res, fallback);
  return inspected.safeMessage;
}

// =============================================================================
// PERSISTED SECURITY STATE HELPERS (Migrations 0006 & 0010)
// =============================================================================

export async function isAdminSessionRevoked(env: Env, jti: string): Promise<boolean> {
  return (await checkAdminSessionRevocation(env, jti)) !== 'active';
}

export async function checkAdminSessionRevocation(
  env: Env,
  jti: string,
): Promise<'active' | 'revoked' | 'unavailable'> {
  if (!jti) return 'active';
  const now = Date.now();
  const memExp = runtimeState.revokedAdminJtis.get(jti);
  if (memExp && memExp > now) return 'revoked';

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `revoked_admin_sessions?jti=eq.${encodeURIComponent(jti)}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=jti&limit=1`,
      { method: 'GET' },
    );
    if (res && res.ok) {
      const rows = (await res.json()) as { jti?: string }[];
      return rows.length > 0 ? 'revoked' : 'active';
    }
    if (isProductionEnv(env)) {
      console.error(`[auth] admin session revocation lookup failed (status ${res?.status ?? 'network'})`);
      return 'unavailable';
    }
  }

  return 'active';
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

// =============================================================================
// TWO-PHASE RETRY-SAFE WEBHOOK LIFECYCLE (Migration 0010)
// =============================================================================

export type WebhookBeginOutcome =
  | 'claimed'
  | 'duplicate'
  | 'in_progress'
  | 'quarantined'
  | 'payload_conflict'
  | 'error';

export interface WebhookCompletionOptions {
  resolvedAction?: 'auto_replayed' | 'admin_retried' | null;
  actorUserId?: string | null;
}

function canonicalizeForFingerprint(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForFingerprint);
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeForFingerprint((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

function computeLocalPayloadFingerprint(payload?: Record<string, unknown> | null): string | null {
  if (!payload) return null;
  try {
    return JSON.stringify(canonicalizeForFingerprint(payload));
  } catch {
    return null;
  }
}

/**
 * Phase 1 of two-phase webhook processing.
 * Marks the event `processing` (never `processed`!) before business logic runs.
 * If a previous attempt failed (or stalled > 5m), allows safe retry.
 * F5-B: If an event is already quarantined (`reviewRequired = true`), gateway redelivery
 * returns `quarantined` without mutating or downgrading quarantine state unless `allowQuarantinedRetry` is true.
 */
export async function beginWebhookProcessing(
  env: Env,
  provider: string,
  eventId: string,
  eventType?: string | null,
  payload?: Record<string, unknown> | null,
  options?: { allowQuarantinedRetry?: boolean },
): Promise<{ outcome: WebhookBeginOutcome; attemptCount: number }> {
  const normalizedProvider = provider.trim().toLowerCase().slice(0, 32);
  const normalizedEventId = eventId.trim().slice(0, 200);
  if (!normalizedProvider || !normalizedEventId) {
    return { outcome: 'error', attemptCount: 0 };
  }
  const memKey = `${normalizedProvider}:${normalizedEventId}`;
  const allowQuarantinedRetry = Boolean(options?.allowQuarantinedRetry);
  const sanitizedPayload = payload
    ? (sanitizeWebhookPayload(payload) as Record<string, unknown>)
    : null;
  const incomingFingerprint = computeLocalPayloadFingerprint(sanitizedPayload);

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'rpc/begin_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: normalizedProvider,
        p_event_id: normalizedEventId,
        p_event_type: eventType || null,
        p_payload: sanitizedPayload,
        p_allow_quarantined_retry: allowQuarantinedRetry,
      }),
    });

    if (res && res.ok) {
      const rows = (await res.json()) as { outcome?: string; attempt_count?: number }[];
      const row = Array.isArray(rows) ? rows[0] : (rows as { outcome?: string; attempt_count?: number });
      const outcome = (row?.outcome || 'error') as WebhookBeginOutcome;
      const attemptCount = Number(row?.attempt_count) || 0;
      if (outcome === 'duplicate') {
        runtimeState.processedWebhookIds.add(memKey);
      }
      return { outcome, attemptCount };
    }

    return { outcome: 'error', attemptCount: 0 };
  }

  if (isProductionEnv(env)) {
    return { outcome: 'error', attemptCount: 0 };
  }

  // Local dev / test atomic two-phase tracking (parity with Migration 0031)
  return withKeyLock(`webhook:${memKey}`, async () => {
    const nowIso = new Date().toISOString();
    const existing = runtimeState.webhookEvents.get(memKey);

    if (!existing) {
      runtimeState.webhookEvents.set(memKey, {
        provider: normalizedProvider,
        eventId: normalizedEventId,
        eventType: eventType || null,
        status: 'processing',
        attemptCount: 1,
        lastError: null,
        nextRetryAt: null,
        resolvedAt: null,
        orderNumber: null,
        reviewRequired: false,
        quarantineReason: null,
        resolvedBy: null,
        resolvedAction: null,
        resolutionNotes: null,
        payload: sanitizedPayload,
        payloadFingerprint: incomingFingerprint,
        startedAt: nowIso,
        processedAt: null,
        updatedAt: nowIso,
      });
      return { outcome: 'claimed' as const, attemptCount: 1 };
    }

    const existingFingerprint =
      existing.payloadFingerprint ?? computeLocalPayloadFingerprint(existing.payload);
    if (
      incomingFingerprint &&
      existingFingerprint &&
      incomingFingerprint !== existingFingerprint &&
      !allowQuarantinedRetry
    ) {
      const dedupKey = `webhook_payload_conflict:${normalizedProvider}:${normalizedEventId}:${incomingFingerprint.slice(0, 24)}`;
      const existingRec = runtimeState.financialReconciliationRecords.find(
        (r) => r.dedupKey === dedupKey,
      );
      if (existingRec) {
        existingRec.details = {
          ...existingRec.details,
          incomingEventType: eventType || null,
          detectedAt: nowIso,
        };
        existingRec.updatedAt = nowIso;
      } else {
        runtimeState.financialReconciliationRecords.unshift({
          id: `recon_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
          dedupKey,
          recordType: 'webhook_event_payload_conflict',
          status: 'open',
          orderNumber: existing.orderNumber || null,
          relatedOrderNumber: null,
          provider: normalizedProvider,
          gatewayRefundId: null,
          refundId: null,
          currency: null,
          minorUnits: null,
          expectedINR: null,
          observedINR: null,
          details: {
            eventId: normalizedEventId,
            existingEventType: existing.eventType,
            incomingEventType: eventType || null,
            existingStatus: existing.status,
            detectedAt: nowIso,
          },
          resolvedAt: null,
          resolvedBy: null,
          resolutionNotes: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }

      if (existing.status !== 'processed' && !existing.reviewRequired) {
        runtimeState.webhookEvents.set(memKey, {
          ...existing,
          status: 'unresolved',
          reviewRequired: true,
          quarantineReason: 'WEBHOOK_EVENT_PAYLOAD_CONFLICT',
          lastError: `Conflicting webhook payload fingerprint received for event ${normalizedEventId}`,
          nextRetryAt: null,
          updatedAt: nowIso,
        });
      }
      return { outcome: 'payload_conflict' as const, attemptCount: existing.attemptCount };
    }

    if (existing.status === 'processed') {
      return { outcome: 'duplicate' as const, attemptCount: existing.attemptCount };
    }

    if (existing.reviewRequired && !allowQuarantinedRetry) {
      return { outcome: 'quarantined' as const, attemptCount: existing.attemptCount };
    }

    const updatedMs = new Date(existing.updatedAt).getTime() || 0;
    if (existing.status === 'processing' && Date.now() - updatedMs < 5 * 60 * 1000) {
      return { outcome: 'in_progress' as const, attemptCount: existing.attemptCount };
    }

    const nextAttempt = existing.attemptCount + 1;
    runtimeState.webhookEvents.set(memKey, {
      ...existing,
      eventType: eventType || existing.eventType,
      status: 'processing',
      attemptCount: nextAttempt,
      lastError: existing.reviewRequired ? existing.lastError : null,
      nextRetryAt: null,
      payload: sanitizedPayload || existing.payload,
      payloadFingerprint: existingFingerprint || incomingFingerprint,
      startedAt: nowIso,
      updatedAt: nowIso,
    });
    return { outcome: 'claimed' as const, attemptCount: nextAttempt };
  });
}

/**
 * Phase 2a: Mark webhook event permanently `processed` ONLY after all DB writes succeeded.
 * F5-A: Leaves `resolvedAt`, `resolvedAction`, and `resolvedBy` NULL for normal webhook completions;
 * populates them only when explicitly replayed (`'auto_replayed'`) or retried by an admin (`'admin_retried'`).
 */
export async function completeWebhookProcessing(
  env: Env,
  provider: string,
  eventId: string,
  options?: WebhookCompletionOptions,
): Promise<boolean> {
  const normalizedProvider = provider.trim().toLowerCase().slice(0, 32);
  const normalizedEventId = eventId.trim().slice(0, 200);
  if (!normalizedProvider || !normalizedEventId) return false;
  const memKey = `${normalizedProvider}:${normalizedEventId}`;
  const nowIso = new Date().toISOString();
  const resolvedAction =
    options?.resolvedAction === 'auto_replayed' || options?.resolvedAction === 'admin_retried'
      ? options.resolvedAction
      : null;
  const actorUserId = options?.actorUserId || null;
  const isUuid =
    typeof actorUserId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actorUserId);

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'rpc/complete_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: normalizedProvider,
        p_event_id: normalizedEventId,
        p_resolved_action: resolvedAction,
        p_actor_user_id: resolvedAction === 'admin_retried' && isUuid ? actorUserId : null,
      }),
    });
    if (!res || !res.ok) return false;
    if (res.status !== 204) {
      const rpcOk = (await res.json().catch(() => true)) as unknown;
      if (rpcOk === false) return false;
    }
  } else if (isProductionEnv(env)) {
    return false;
  }

  runtimeState.processedWebhookIds.add(memKey);
  const existing = runtimeState.webhookEvents.get(memKey);
  if (existing) {
    runtimeState.webhookEvents.set(memKey, {
      ...existing,
      status: 'processed',
      reviewRequired: false,
      quarantineReason: null,
      lastError: null,
      nextRetryAt: null,
      processedAt: existing.processedAt || nowIso,
      resolvedAt: existing.resolvedAt || (resolvedAction ? nowIso : null),
      resolvedAction: existing.resolvedAction || resolvedAction,
      resolvedBy:
        existing.resolvedBy || (resolvedAction === 'admin_retried' ? actorUserId : null),
      updatedAt: nowIso,
    });
  }
  return true;
}

/**
 * Phase 2b: Mark webhook event `failed` so gateway retries will re-execute business logic.
 * Preserves quarantine flags when an admin retry of a quarantined webhook fails,
 * and NEVER reverts an already-'processed' webhook back to 'failed'.
 */
export async function failWebhookProcessing(
  env: Env,
  provider: string,
  eventId: string,
  errorMessage: string,
): Promise<boolean> {
  const normalizedProvider = provider.trim().toLowerCase().slice(0, 32);
  const normalizedEventId = eventId.trim().slice(0, 200);
  if (!normalizedProvider || !normalizedEventId) return false;
  const memKey = `${normalizedProvider}:${normalizedEventId}`;
  const nowIso = new Date().toISOString();
  const safeError = String(errorMessage || 'Webhook processing failed').slice(0, 1000);

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'rpc/fail_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: normalizedProvider,
        p_event_id: normalizedEventId,
        p_error: safeError,
      }),
    });
    if (!res || !res.ok) return false;
    if (res.status !== 204) {
      const rpcOk = (await res.json().catch(() => true)) as unknown;
      if (rpcOk === false) return false;
    }
  }

  const existing = runtimeState.webhookEvents.get(memKey);
  if (existing?.status === 'processed') {
    return false;
  }
  runtimeState.processedWebhookIds.delete(memKey);
  if (existing) {
    runtimeState.webhookEvents.set(memKey, {
      ...existing,
      status: existing.reviewRequired ? 'unresolved' : 'failed',
      nextRetryAt: existing.reviewRequired ? null : existing.nextRetryAt || null,
      lastError: safeError || existing.lastError,
      processedAt: null,
      updatedAt: nowIso,
    });
  }
  return true;
}

/**
 * Phase 2c: Defer webhook event as `unresolved` (NOT `processed`) when target order is not yet visible,
 * scheduling future automatic reconciliation or gateway retry. Preserves quarantine flags & NULL retry schedule
 * when the event is already quarantined for manual review, and NEVER downgrades `processed`.
 */
export async function deferWebhookProcessing(
  env: Env,
  provider: string,
  eventId: string,
  errorMessage: string,
  nextRetryAtIso: string = new Date(Date.now() + 5 * 60_000).toISOString(),
  orderNumber?: string | null,
): Promise<boolean> {
  const normalizedProvider = provider.trim().toLowerCase().slice(0, 32);
  const normalizedEventId = eventId.trim().slice(0, 200);
  if (!normalizedProvider || !normalizedEventId) return false;
  const memKey = `${normalizedProvider}:${normalizedEventId}`;
  const nowIso = new Date().toISOString();
  const safeError = String(errorMessage || 'Target order not yet available for webhook').slice(0, 1000);

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'rpc/defer_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: normalizedProvider,
        p_event_id: normalizedEventId,
        p_error: safeError,
        p_next_retry_at: nextRetryAtIso,
        p_order_number: orderNumber || null,
      }),
    });
    if (!res || !res.ok) return false;
    if (res.status !== 204) {
      const rpcOk = (await res.json().catch(() => true)) as unknown;
      if (rpcOk === false) return false;
    }
  }

  const existing = runtimeState.webhookEvents.get(memKey);
  if (existing?.status === 'processed') {
    return false;
  }
  runtimeState.processedWebhookIds.delete(memKey);
  if (existing) {
    runtimeState.webhookEvents.set(memKey, {
      ...existing,
      status: 'unresolved',
      lastError: existing.reviewRequired ? existing.lastError : safeError,
      nextRetryAt: existing.reviewRequired ? null : nextRetryAtIso,
      orderNumber: orderNumber || existing.orderNumber || null,
      processedAt: null,
      updatedAt: nowIso,
    });
  }
  return true;
}

/**
 * Phase 2d: Durably quarantine a malformed, mismatched, conflicting, or unrecoverable webhook
 * as `status = 'unresolved'` with `review_required = true` and `quarantine_reason`.
 * Never marks the event `processed` and never downgrades an already-'processed' event.
 */
export async function quarantineWebhookProcessing(
  env: Env,
  provider: string,
  eventId: string,
  quarantineReason: string,
  errorMessage: string,
  orderNumber?: string | null,
  reviewRequired = true,
): Promise<boolean> {
  const normalizedProvider = provider.trim().toLowerCase().slice(0, 32);
  const normalizedEventId = eventId.trim().slice(0, 200);
  if (!normalizedProvider || !normalizedEventId) return false;
  const memKey = `${normalizedProvider}:${normalizedEventId}`;
  const nowIso = new Date().toISOString();
  const safeReason = String(quarantineReason || 'MANUAL_REVIEW_REQUIRED').trim().slice(0, 120);
  const safeError = String(errorMessage || 'Webhook quarantined for manual review').slice(0, 1000);

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'rpc/quarantine_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: normalizedProvider,
        p_event_id: normalizedEventId,
        p_quarantine_reason: safeReason,
        p_error: safeError,
        p_order_number: orderNumber || null,
        p_review_required: reviewRequired,
      }),
    });
    if (!res || !res.ok) return false;
    const rpcOk = (await res.json().catch(() => false)) as boolean;
    if (!rpcOk) return false;
  } else if (isProductionEnv(env)) {
    return false;
  }

  const existing = runtimeState.webhookEvents.get(memKey);
  if (existing) {
    if (existing.status === 'processed') {
      return false;
    }
    runtimeState.processedWebhookIds.delete(memKey);
    runtimeState.webhookEvents.set(memKey, {
      ...existing,
      status: 'unresolved',
      reviewRequired,
      quarantineReason: safeReason,
      lastError: safeError,
      nextRetryAt: null,
      orderNumber: orderNumber || existing.orderNumber || null,
      processedAt: null,
      updatedAt: nowIso,
    });
  } else {
    runtimeState.processedWebhookIds.delete(memKey);
    runtimeState.webhookEvents.set(memKey, {
      provider: normalizedProvider,
      eventId: normalizedEventId,
      eventType: null,
      status: 'unresolved',
      attemptCount: 1,
      reviewRequired,
      quarantineReason: safeReason,
      lastError: safeError,
      nextRetryAt: null,
      resolvedAt: null,
      orderNumber: orderNumber || null,
      resolvedBy: null,
      resolvedAction: null,
      resolutionNotes: null,
      payload: null,
      payloadFingerprint: null,
      startedAt: nowIso,
      processedAt: null,
      updatedAt: nowIso,
    });
  }
  return true;
}

export interface UnresolvedWebhookItem {
  provider: string;
  eventId: string;
  eventType: string | null;
  status: 'processing' | 'processed' | 'failed' | 'unresolved';
  attemptCount: number;
  reviewRequired: boolean;
  quarantineReason: string | null;
  lastError: string | null;
  nextRetryAt: string | null;
  orderNumber: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolvedAction: string | null;
  resolutionNotes: string | null;
  startedAt: string;
  processedAt: string | null;
  updatedAt: string;
  hasPayload: boolean;
}

function mapSupabaseWebhookRow(r: Record<string, unknown>): UnresolvedWebhookItem {
  const lastError = r.last_error ? String(r.last_error) : null;
  const rawQuarantine = r.quarantine_reason ? String(r.quarantine_reason) : null;
  const inferredQuarantine =
    !rawQuarantine && lastError?.startsWith('POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED')
      ? 'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED'
      : rawQuarantine;
  return {
    provider: String(r.provider || ''),
    eventId: String(r.event_id || ''),
    eventType: r.event_type ? String(r.event_type) : null,
    status: (r.status as UnresolvedWebhookItem['status']) || 'unresolved',
    attemptCount: Number(r.attempt_count || 1),
    reviewRequired: Boolean(r.review_required) || Boolean(inferredQuarantine),
    quarantineReason: inferredQuarantine,
    lastError,
    nextRetryAt: r.next_retry_at ? String(r.next_retry_at) : null,
    orderNumber: r.order_number ? String(r.order_number) : null,
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    resolvedBy: r.resolved_by ? String(r.resolved_by) : null,
    resolvedAction: r.resolved_action ? String(r.resolved_action) : null,
    resolutionNotes: r.resolution_notes ? String(r.resolution_notes) : null,
    startedAt: String(r.started_at || ''),
    processedAt: r.processed_at ? String(r.processed_at) : null,
    updatedAt: String(r.updated_at || ''),
    hasPayload: Boolean(r.payload && typeof r.payload === 'object'),
  };
}

export async function listUnresolvedWebhooks(
  env: Env,
  options: {
    queue?: 'action_required' | 'resolved' | 'all';
    provider?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<{
  ok: boolean;
  items: UnresolvedWebhookItem[];
  total: number;
  source: 'supabase' | 'worker-memory';
  error?: string;
}> {
  const queue = options.queue || 'action_required';
  const provider = options.provider?.trim().toLowerCase() || '';
  const limit = Math.max(1, Math.min(100, options.limit ?? 25));
  const offset = Math.max(0, options.offset ?? 0);

  if (isSupabaseConfigured(env)) {
    const filters: string[] = [];
    if (provider) {
      filters.push(`provider=eq.${encodeURIComponent(provider)}`);
    }
    if (queue === 'action_required') {
      filters.push('or=(status.in.(unresolved,failed),review_required.is.true)');
    } else if (queue === 'resolved') {
      filters.push('status=eq.processed&resolved_action=not.is.null');
    }

    const query = [
      ...filters,
      'select=provider,event_id,event_type,status,attempt_count,review_required,quarantine_reason,last_error,next_retry_at,order_number,resolved_at,resolved_by,resolved_action,resolution_notes,started_at,processed_at,updated_at,payload',
      'order=updated_at.desc',
      `limit=${limit}`,
      `offset=${offset}`,
    ].join('&');

    const res = await supabaseAdminFetch(env, `processed_webhooks?${query}`, {
      method: 'GET',
      headers: { Prefer: 'count=exact' },
    });
    if (!res || !res.ok) {
      const inspected = await inspectSupabaseError(
        'list_unresolved_webhooks',
        res,
        'Unable to load unresolved webhook queue.',
      );
      return { ok: false, items: [], total: 0, source: 'supabase', error: inspected.safeMessage };
    }
    const rows = (await res.json().catch(() => [])) as Record<string, unknown>[];
    const rangeHeader = res.headers.get('content-range') || '';
    const slashIdx = rangeHeader.indexOf('/');
    const parsedTotal = slashIdx >= 0 ? Number(rangeHeader.slice(slashIdx + 1)) : rows.length;
    const total = Number.isFinite(parsedTotal) ? parsedTotal : rows.length;

    return {
      ok: true,
      items: rows.map(mapSupabaseWebhookRow),
      total,
      source: 'supabase',
    };
  }

  let items: UnresolvedWebhookItem[] = Array.from(runtimeState.webhookEvents.values()).map((r) => {
    const inferredQuarantine =
      !r.quarantineReason && r.lastError?.startsWith('POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED')
        ? 'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED'
        : r.quarantineReason || null;
    return {
      provider: r.provider,
      eventId: r.eventId,
      eventType: r.eventType,
      status: r.status,
      attemptCount: r.attemptCount,
      reviewRequired: Boolean(r.reviewRequired) || Boolean(inferredQuarantine),
      quarantineReason: inferredQuarantine,
      lastError: r.lastError,
      nextRetryAt: r.nextRetryAt || null,
      orderNumber: r.orderNumber || null,
      resolvedAt: r.resolvedAt || null,
      resolvedBy: r.resolvedBy || null,
      resolvedAction: r.resolvedAction || null,
      resolutionNotes: r.resolutionNotes || null,
      startedAt: r.startedAt,
      processedAt: r.processedAt,
      updatedAt: r.updatedAt,
      hasPayload: Boolean(r.payload && typeof r.payload === 'object'),
    };
  });

  if (provider) {
    items = items.filter((w) => w.provider.toLowerCase() === provider);
  }
  if (queue === 'action_required') {
    items = items.filter(
      (w) => w.status === 'unresolved' || w.status === 'failed' || w.reviewRequired,
    );
  } else if (queue === 'resolved') {
    items = items.filter((w) => w.status === 'processed' && Boolean(w.resolvedAction));
  }

  items.sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));

  return {
    ok: true,
    items: items.slice(offset, offset + limit),
    total: items.length,
    source: 'worker-memory',
  };
}

export function extractWebhookOrderIdentifiers(
  provider: string,
  payload: Record<string, unknown> | null | undefined,
): { orderNumbers: string[]; gatewayIds: string[] } {
  const normalizedProvider = String(provider || '').trim().toLowerCase();
  const orderNumsRaw: unknown[] = [];
  const gatewayIdsRaw: unknown[] = [];
  if (!payload || typeof payload !== 'object') {
    return { orderNumbers: [], gatewayIds: [] };
  }

  const obj = payload as Record<string, unknown>;
  const asObj = (v: unknown): Record<string, unknown> | undefined =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

  if (normalizedProvider === 'razorpay') {
    const p = asObj(obj.payload);
    const ordEnt = asObj(asObj(p?.order)?.entity);
    const payEnt = asObj(asObj(p?.payment)?.entity);
    const payNotes = asObj(payEnt?.notes);
    const refEnt = asObj(asObj(p?.refund)?.entity);
    const refNotes = asObj(refEnt?.notes);
    const dispEnt = asObj(asObj(p?.dispute)?.entity);
    orderNumsRaw.push(
      ordEnt?.receipt,
      payNotes?.order_number,
      payNotes?.orderNumber,
      refNotes?.order_number,
      refNotes?.orderNumber,
    );
    gatewayIdsRaw.push(
      ordEnt?.id,
      payEnt?.order_id,
      payEnt?.id,
      refEnt?.id,
      refEnt?.payment_id,
      dispEnt?.id,
      dispEnt?.payment_id,
    );
  } else if (normalizedProvider === 'stripe') {
    const dataObj = asObj(asObj(obj.data)?.object);
    const meta = asObj(dataObj?.metadata);
    orderNumsRaw.push(meta?.order_number, meta?.orderNumber);
    gatewayIdsRaw.push(dataObj?.id, dataObj?.payment_intent);
  } else if (normalizedProvider === 'cashfree') {
    const data = asObj(obj.data);
    const ord = asObj(data?.order);
    const ordTags = asObj(ord?.order_tags);
    const pay = asObj(data?.payment);
    const ref = asObj(data?.refund);
    orderNumsRaw.push(ordTags?.order_number, ordTags?.orderNumber);
    gatewayIdsRaw.push(
      ord?.order_id,
      pay?.cf_payment_id,
      ref?.order_id,
      ref?.cf_refund_id,
      ref?.refund_id,
    );
  } else if (normalizedProvider === 'paypal') {
    const res = asObj(obj.resource);
    const relIds = asObj(asObj(res?.supplementary_data)?.related_ids);
    const disputed = Array.isArray(res?.disputed_transactions)
      ? asObj(res.disputed_transactions[0])
      : undefined;
    orderNumsRaw.push(res?.custom_id, disputed?.custom);
    gatewayIdsRaw.push(
      res?.id,
      res?.order_id,
      relIds?.order_id,
      relIds?.capture_id,
      res?.dispute_id,
      disputed?.seller_transaction_id,
    );
  }

  const orderNumbers: string[] = [];
  for (const val of orderNumsRaw) {
    if (typeof val === 'string') {
      const clean = val.trim().toUpperCase();
      if (clean && !orderNumbers.includes(clean)) orderNumbers.push(clean);
    }
  }
  const gatewayIds: string[] = [];
  for (const val of gatewayIdsRaw) {
    if (typeof val === 'string') {
      const clean = val.trim();
      if (clean && !gatewayIds.includes(clean)) gatewayIds.push(clean);
    }
  }
  return { orderNumbers, gatewayIds };
}

export async function resolveUnresolvedWebhookEvent(
  env: Env,
  params: {
    provider: string;
    eventId: string;
    action: 'mark_resolved' | 'dismiss';
    actorUserId: string | null;
    resolutionNotes?: string | null;
    orderNumber?: string | null;
  },
): Promise<{
  ok: boolean;
  code: string;
  status?: string | null;
  resolvedAction?: string | null;
  resolvedAt?: string | null;
  error?: string;
}> {
  const provider = params.provider.trim().toLowerCase().slice(0, 32);
  const eventId = params.eventId.trim().slice(0, 200);
  const memKey = `${provider}:${eventId}`;

  if (isSupabaseConfigured(env)) {
    const isUuid =
      typeof params.actorUserId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.actorUserId);
    const res = await supabaseAdminFetch(env, 'rpc/resolve_unresolved_webhook_event_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: provider,
        p_event_id: eventId,
        p_action: params.action,
        p_actor_user_id: isUuid ? params.actorUserId : null,
        p_resolution_notes: params.resolutionNotes || null,
        p_order_number: params.orderNumber || null,
      }),
    });
    if (!res || !res.ok) {
      const inspected = await inspectSupabaseError(
        'resolve_unresolved_webhook',
        res,
        'Unable to update webhook resolution status.',
      );
      return { ok: false, code: 'RESOLVE_RPC_FAILED', error: inspected.safeMessage };
    }
    const rows = (await res.json().catch(() => [])) as Array<{
      ok?: boolean;
      code?: string;
      status?: string;
      resolved_action?: string;
      resolved_at?: string;
    }>;
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row || row.ok !== true) {
      return {
        ok: false,
        code: row?.code || 'RESOLVE_REJECTED',
        status: row?.status || null,
      };
    }
    runtimeState.processedWebhookIds.add(memKey);
    return {
      ok: true,
      code: row.code || 'RESOLVED',
      status: row.status || 'processed',
      resolvedAction: row.resolved_action || params.action,
      resolvedAt: row.resolved_at || new Date().toISOString(),
    };
  }

  return withKeyLock(`webhook:${memKey}`, async () => {
    const existing = runtimeState.webhookEvents.get(memKey);
    if (!existing) {
      return { ok: false, code: 'WEBHOOK_NOT_FOUND' };
    }
    if (existing.status === 'processed') {
      return { ok: false, code: 'ALREADY_RESOLVED', status: existing.status };
    }
    const orderNumHint =
      typeof params.orderNumber === 'string' && params.orderNumber.trim()
        ? params.orderNumber.trim().slice(0, 64)
        : null;
    if (orderNumHint) {
      if (
        existing.orderNumber &&
        existing.orderNumber.trim().toUpperCase() !== orderNumHint.toUpperCase()
      ) {
        return { ok: false, code: 'ORDER_ASSOCIATION_MISMATCH', status: existing.status };
      }
      const orderMatch = runtimeState.orders.find(
        (o) => String(o.orderNumber || '') === orderNumHint,
      );
      if (!orderMatch) {
        return { ok: false, code: 'ORDER_NOT_FOUND', status: existing.status };
      }
      const orderProv = String(orderMatch.paymentProvider || '').trim().toLowerCase();
      if (
        existing.quarantineReason !== 'WEBHOOK_PROVIDER_MISMATCH' &&
        orderProv &&
        orderProv !== provider
      ) {
        return { ok: false, code: 'ORDER_ASSOCIATION_MISMATCH', status: existing.status };
      }
      const { orderNumbers: extractedOrderNums, gatewayIds: extractedGatewayIds } =
        extractWebhookOrderIdentifiers(provider, existing.payload);
      if (
        extractedOrderNums.length > 0 &&
        !extractedOrderNums.includes(orderNumHint.trim().toUpperCase())
      ) {
        return { ok: false, code: 'UNVERIFIED_ORDER_ASSOCIATION', status: existing.status };
      }
      const gwOrderId = String(orderMatch.gatewayOrderId || '').trim();
      const gwPaymentId = String(orderMatch.gatewayPaymentId || '').trim();
      const verified =
        Boolean(
          existing.orderNumber &&
            existing.orderNumber.trim().toUpperCase() === orderNumHint.trim().toUpperCase(),
        ) ||
        extractedOrderNums.includes(orderNumHint.trim().toUpperCase()) ||
        (provider === 'cashfree' &&
          extractedGatewayIds.some(
            (id) => id.trim().toUpperCase() === orderNumHint.trim().toUpperCase(),
          )) ||
        Boolean(gwOrderId && extractedGatewayIds.includes(gwOrderId)) ||
        Boolean(gwPaymentId && extractedGatewayIds.includes(gwPaymentId)) ||
        runtimeState.paymentLedger.some(
          (p) =>
            p.orderNumber === orderNumHint &&
            (p.webhookEventId === eventId ||
              Boolean(p.gatewayOrderId && extractedGatewayIds.includes(p.gatewayOrderId.trim())) ||
              Boolean(p.gatewayPaymentId && extractedGatewayIds.includes(p.gatewayPaymentId.trim()))),
        ) ||
        runtimeState.orderRefunds.some(
          (r) =>
            r.orderNumber === orderNumHint &&
            r.status !== 'merged' &&
            Boolean(r.gatewayRefundId && extractedGatewayIds.includes(r.gatewayRefundId.trim())),
        ) ||
        runtimeState.providerRefundLedger.some(
          (pl) =>
            pl.orderNumber === orderNumHint &&
            Boolean(pl.gatewayRefundId && extractedGatewayIds.includes(pl.gatewayRefundId.trim())),
        ) ||
        runtimeState.paymentDisputes.some(
          (d) =>
            d.orderNumber === orderNumHint &&
            Boolean(d.providerDisputeId && extractedGatewayIds.includes(d.providerDisputeId.trim())),
        );
      if (!verified) {
        return { ok: false, code: 'UNVERIFIED_ORDER_ASSOCIATION', status: existing.status };
      }
    }
    const nowIso = new Date().toISOString();
    runtimeState.processedWebhookIds.add(memKey);
    runtimeState.webhookEvents.set(memKey, {
      ...existing,
      status: 'processed',
      reviewRequired: false,
      nextRetryAt: null,
      processedAt: existing.processedAt || nowIso,
      resolvedAt: nowIso,
      resolvedBy: params.actorUserId || existing.resolvedBy || null,
      resolvedAction: params.action,
      resolutionNotes: params.resolutionNotes || existing.resolutionNotes || null,
      orderNumber: orderNumHint || existing.orderNumber || null,
      updatedAt: nowIso,
    });
    return {
      ok: true,
      code: 'RESOLVED',
      status: 'processed',
      resolvedAction: params.action,
      resolvedAt: nowIso,
    };
  });
}

// =============================================================================
// FINANCIAL RECONCILIATION RECORDS (`public.financial_reconciliation_records`)
// =============================================================================

function mapSupabaseReconciliationRow(r: Record<string, unknown>): FinancialReconciliationRecord {
  return {
    id: String(r.id || ''),
    dedupKey: String(r.dedup_key || ''),
    recordType: String(r.record_type || 'over_refund_blocked') as FinancialReconciliationRecordType,
    status: (r.status ? String(r.status) : 'open') as FinancialReconciliationStatus,
    orderNumber: r.order_number ? String(r.order_number) : null,
    relatedOrderNumber: r.related_order_number ? String(r.related_order_number) : null,
    provider: r.provider ? String(r.provider) : null,
    gatewayRefundId: r.gateway_refund_id ? String(r.gateway_refund_id) : null,
    refundId: r.refund_id ? String(r.refund_id) : null,
    currency: r.currency ? String(r.currency) : null,
    minorUnits:
      r.minor_units !== null && r.minor_units !== undefined ? Number(r.minor_units) : null,
    expectedINR:
      r.expected_inr !== null && r.expected_inr !== undefined ? Number(r.expected_inr) : null,
    observedINR:
      r.observed_inr !== null && r.observed_inr !== undefined ? Number(r.observed_inr) : null,
    details:
      r.details && typeof r.details === 'object' ? (r.details as Record<string, unknown>) : {},
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    resolvedBy: r.resolved_by ? String(r.resolved_by) : null,
    resolutionNotes: r.resolution_notes ? String(r.resolution_notes) : null,
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

export async function upsertFinancialReconciliationRecord(
  env: Env,
  input: {
    dedupKey: string;
    recordType: FinancialReconciliationRecordType;
    status?: FinancialReconciliationStatus;
    orderNumber?: string | null;
    relatedOrderNumber?: string | null;
    provider?: string | null;
    gatewayRefundId?: string | null;
    refundId?: string | null;
    currency?: string | null;
    minorUnits?: number | null;
    expectedINR?: number | null;
    observedINR?: number | null;
    details?: Record<string, unknown>;
  },
): Promise<{ ok: boolean; record?: FinancialReconciliationRecord }> {
  const dedupKey = input.dedupKey.trim().slice(0, 300);
  const nowIso = new Date().toISOString();
  const isRefundUuid =
    typeof input.refundId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.refundId);
  const sanitizedDetails = sanitizeAuditValue(input.details || {}) as Record<string, unknown>;

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      'financial_reconciliation_records?on_conflict=dedup_key',
      {
        method: 'POST',
        headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
        body: JSON.stringify({
          dedup_key: dedupKey,
          record_type: input.recordType,
          status: input.status || 'open',
          order_number: input.orderNumber || null,
          related_order_number: input.relatedOrderNumber || null,
          provider: input.provider ? input.provider.trim().toLowerCase() : null,
          gateway_refund_id: input.gatewayRefundId || null,
          refund_id: isRefundUuid ? input.refundId : null,
          currency: input.currency ? input.currency.trim().toUpperCase() : null,
          minor_units:
            typeof input.minorUnits === 'number' && Number.isFinite(input.minorUnits)
              ? Math.round(input.minorUnits)
              : null,
          expected_inr:
            typeof input.expectedINR === 'number' && Number.isFinite(input.expectedINR)
              ? Number(input.expectedINR.toFixed(2))
              : null,
          observed_inr:
            typeof input.observedINR === 'number' && Number.isFinite(input.observedINR)
              ? Number(input.observedINR.toFixed(2))
              : null,
          details: sanitizedDetails,
        }),
      },
    );
    if (!res || !res.ok) {
      return { ok: false };
    }
    const rows = (await res.json().catch(() => [])) as Record<string, unknown>[];
    if (rows[0]) {
      return { ok: true, record: mapSupabaseReconciliationRow(rows[0]) };
    }
    return { ok: true };
  }

  if (isProductionEnv(env)) {
    return { ok: false };
  }

  const existing = runtimeState.financialReconciliationRecords.find(
    (r) => r.dedupKey === dedupKey,
  );
  if (existing) {
    return { ok: true, record: existing };
  }

  const record: FinancialReconciliationRecord = {
    id: `fin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    dedupKey,
    recordType: input.recordType,
    status: input.status || 'open',
    orderNumber: input.orderNumber || null,
    relatedOrderNumber: input.relatedOrderNumber || null,
    provider: input.provider ? input.provider.trim().toLowerCase() : null,
    gatewayRefundId: input.gatewayRefundId || null,
    refundId: input.refundId || null,
    currency: input.currency ? input.currency.trim().toUpperCase() : null,
    minorUnits:
      typeof input.minorUnits === 'number' && Number.isFinite(input.minorUnits)
        ? Math.round(input.minorUnits)
        : null,
    expectedINR:
      typeof input.expectedINR === 'number' && Number.isFinite(input.expectedINR)
        ? Number(input.expectedINR.toFixed(2))
        : null,
    observedINR:
      typeof input.observedINR === 'number' && Number.isFinite(input.observedINR)
        ? Number(input.observedINR.toFixed(2))
        : null,
    details: sanitizedDetails,
    resolvedAt: input.status === 'resolved' ? nowIso : null,
    resolvedBy: null,
    resolutionNotes: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  runtimeState.financialReconciliationRecords.unshift(record);
  return { ok: true, record };
}

export async function markFinancialReconciliationResolvedByDedupKey(
  env: Env,
  dedupKey: string,
  resolutionNotes?: string | null,
  actorUserId?: string | null,
): Promise<boolean> {
  const key = dedupKey.trim().slice(0, 300);
  if (!key) return false;
  const nowIso = new Date().toISOString();

  if (isSupabaseConfigured(env)) {
    const isUuid =
      typeof actorUserId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actorUserId);
    const res = await supabaseAdminFetch(
      env,
      `financial_reconciliation_records?dedup_key=eq.${encodeURIComponent(key)}&status=in.(open,acknowledged)`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          status: 'resolved',
          resolved_at: nowIso,
          ...(isUuid ? { resolved_by: actorUserId } : {}),
          ...(resolutionNotes ? { resolution_notes: resolutionNotes.slice(0, 1000) } : {}),
          updated_at: nowIso,
        }),
      },
    );
    return Boolean(res && res.ok);
  }

  let updated = false;
  for (const r of runtimeState.financialReconciliationRecords) {
    if (r.dedupKey === key && (r.status === 'open' || r.status === 'acknowledged')) {
      r.status = 'resolved';
      r.resolvedAt = nowIso;
      if (actorUserId) r.resolvedBy = actorUserId;
      if (resolutionNotes) r.resolutionNotes = resolutionNotes.slice(0, 1000);
      r.updatedAt = nowIso;
      updated = true;
    }
  }
  return updated;
}

export async function listFinancialReconciliationRecords(
  env: Env,
  options: {
    status?: FinancialReconciliationStatus | 'all';
    orderNumber?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<{
  ok: boolean;
  items: FinancialReconciliationRecord[];
  total: number;
  source: 'supabase' | 'worker-memory';
  error?: string;
}> {
  const statusFilter = options.status || 'open';
  const orderFilter = options.orderNumber?.trim() || '';
  const limit = Math.max(1, Math.min(100, options.limit ?? 25));
  const offset = Math.max(0, options.offset ?? 0);

  if (isSupabaseConfigured(env)) {
    const filters: string[] = [];
    if (statusFilter !== 'all') {
      filters.push(`status=eq.${encodeURIComponent(statusFilter)}`);
    }
    if (orderFilter) {
      filters.push(`order_number=eq.${encodeURIComponent(orderFilter)}`);
    }
    const query = [
      ...filters,
      'select=*',
      'order=created_at.desc',
      `limit=${limit}`,
      `offset=${offset}`,
    ].join('&');
    const res = await supabaseAdminFetch(env, `financial_reconciliation_records?${query}`, {
      method: 'GET',
      headers: { Prefer: 'count=exact' },
    });
    if (!res || !res.ok) {
      const inspected = await inspectSupabaseError(
        'list_fin_recon',
        res,
        'Unable to load financial reconciliation records.',
      );
      return { ok: false, items: [], total: 0, source: 'supabase', error: inspected.safeMessage };
    }
    const rows = (await res.json().catch(() => [])) as Record<string, unknown>[];
    const rangeHeader = res.headers.get('content-range') || '';
    const slashIdx = rangeHeader.indexOf('/');
    const parsedTotal = slashIdx >= 0 ? Number(rangeHeader.slice(slashIdx + 1)) : rows.length;
    return {
      ok: true,
      items: rows.map(mapSupabaseReconciliationRow),
      total: Number.isFinite(parsedTotal) ? parsedTotal : rows.length,
      source: 'supabase',
    };
  }

  let items = [...runtimeState.financialReconciliationRecords];
  if (statusFilter !== 'all') {
    items = items.filter((r) => r.status === statusFilter);
  }
  if (orderFilter) {
    items = items.filter(
      (r) => r.orderNumber === orderFilter || r.relatedOrderNumber === orderFilter,
    );
  }
  items.sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''));
  return {
    ok: true,
    items: items.slice(offset, offset + limit),
    total: items.length,
    source: 'worker-memory',
  };
}

export async function resolveFinancialReconciliationRecord(
  env: Env,
  params: {
    id: string;
    status: Exclude<FinancialReconciliationStatus, 'open'>;
    actorUserId: string | null;
    resolutionNotes?: string | null;
  },
): Promise<{ ok: boolean; code: string; record?: FinancialReconciliationRecord }> {
  const nowIso = new Date().toISOString();
  if (isSupabaseConfigured(env)) {
    const isUuid =
      typeof params.actorUserId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.actorUserId);
    const res = await supabaseAdminFetch(
      env,
      `financial_reconciliation_records?id=eq.${encodeURIComponent(params.id)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          status: params.status,
          resolved_at: params.status === 'acknowledged' ? null : nowIso,
          resolved_by: isUuid ? params.actorUserId : null,
          resolution_notes: params.resolutionNotes ? params.resolutionNotes.slice(0, 1000) : null,
          updated_at: nowIso,
        }),
      },
    );
    if (!res || !res.ok) {
      return { ok: false, code: 'RECON_UPDATE_FAILED' };
    }
    const rows = (await res.json().catch(() => [])) as Record<string, unknown>[];
    if (!rows[0]) return { ok: false, code: 'RECON_NOT_FOUND' };
    return { ok: true, code: 'UPDATED', record: mapSupabaseReconciliationRow(rows[0]) };
  }

  const found = runtimeState.financialReconciliationRecords.find((r) => r.id === params.id);
  if (!found) return { ok: false, code: 'RECON_NOT_FOUND' };
  found.status = params.status;
  found.resolvedAt = params.status === 'acknowledged' ? null : nowIso;
  found.resolvedBy = params.actorUserId || null;
  found.resolutionNotes = params.resolutionNotes ? params.resolutionNotes.slice(0, 1000) : null;
  found.updatedAt = nowIso;
  return { ok: true, code: 'UPDATED', record: found };
}

/**
 * @deprecated Prefer two-phase `beginWebhookProcessing` + `completeWebhookProcessing` / `failWebhookProcessing`.
 */
export async function claimProcessedWebhook(
  env: Env,
  provider: string,
  eventId: string,
): Promise<'claimed' | 'duplicate' | 'error'> {
  const result = await beginWebhookProcessing(env, provider, eventId);
  if (
    result.outcome === 'in_progress' ||
    result.outcome === 'quarantined' ||
    result.outcome === 'payload_conflict'
  ) {
    return 'duplicate';
  }
  return result.outcome;
}

// =============================================================================
// PAYMENT LEDGER PERSISTENCE (`public.payments`)
// =============================================================================

export interface UpsertPaymentLedgerInput {
  orderId?: string | null;
  orderNumber: string;
  provider: string;
  gatewayOrderId?: string | null;
  gatewayPaymentId?: string | null;
  webhookEventId?: string | null;
  amountSubunits: number;
  currency?: string;
  status: PaymentLedgerStatus;
  attemptNumber?: number | null;
  failureCode?: string | null;
  failureReason?: string | null;
  refundedAmountSubunits?: number | null;
  refundStatus?: PaymentRefundStatus | null;
  rawMeta?: Record<string, unknown>;
}

const TERMINAL_CAPTURED_STATUSES = new Set<PaymentLedgerStatus>([
  'captured',
  'partially_refunded',
  'fully_refunded',
  'refunded',
]);

export async function upsertPaymentLedger(
  env: Env,
  input: UpsertPaymentLedgerInput,
): Promise<{ ok: boolean; paymentId?: string; status?: PaymentLedgerStatus; attemptNumber?: number; error?: string }> {
  const provider = input.provider.trim().toLowerCase();
  const currency = (input.currency || 'INR').trim().toUpperCase();
  const amountSubunits = Math.max(0, Math.round(input.amountSubunits || 0));
  const sanitizedMeta = sanitizeAuditValue(input.rawMeta || {}) as Record<string, unknown>;

  if (isSupabaseConfigured(env)) {
    const isUuid =
      typeof input.orderId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.orderId);

    const res = await supabaseAdminFetch(env, 'rpc/upsert_payment_ledger', {
      method: 'POST',
      body: JSON.stringify({
        p_order_id: isUuid ? input.orderId : null,
        p_order_number: input.orderNumber,
        p_provider: provider,
        p_gateway_order_id: input.gatewayOrderId || null,
        p_gateway_payment_id: input.gatewayPaymentId || null,
        p_webhook_event_id: input.webhookEventId || null,
        p_amount_subunits: amountSubunits,
        p_currency: currency,
        p_status: input.status,
        p_attempt_number: input.attemptNumber ?? null,
        p_failure_code: input.failureCode || null,
        p_failure_reason: input.failureReason ? input.failureReason.slice(0, 500) : null,
        p_refunded_amount_subunits:
          input.refundedAmountSubunits !== undefined && input.refundedAmountSubunits !== null
            ? Math.max(0, Math.round(input.refundedAmountSubunits))
            : null,
        p_refund_status: input.refundStatus || null,
        p_raw_meta: sanitizedMeta,
      }),
    });

    if (!res || !res.ok) {
      const inspected = await inspectSupabaseError(
        'upsert_payment_ledger',
        res,
        'Unable to record payment ledger entry.',
      );
      return { ok: false, error: inspected.safeMessage };
    }

    const rows = (await res.json().catch(() => [])) as {
      payment_id?: string;
      status?: PaymentLedgerStatus;
      attempt_number?: number;
    }[];
    const row = Array.isArray(rows) ? rows[0] : rows;
    return {
      ok: true,
      paymentId: row?.payment_id,
      status: row?.status || input.status,
      attemptNumber: Number(row?.attempt_number) || 1,
    };
  }

  if (isProductionEnv(env)) {
    return { ok: false, error: 'Database persistence is required for payment ledger in production.' };
  }

  // Local dev / test ledger with identical out-of-order, cross-order & monotonic rules (0031 parity)
  const nowIso = new Date().toISOString();
  const normalizedGwPaymentId = input.gatewayPaymentId?.trim() || null;
  let existing = normalizedGwPaymentId
    ? runtimeState.paymentLedger.find(
        (p) =>
          p.provider.trim().toLowerCase() === provider &&
          (p.gatewayPaymentId?.trim() || null) === normalizedGwPaymentId,
      )
    : undefined;

  if (existing && existing.orderNumber !== input.orderNumber) {
    return {
      ok: false,
      error: `CROSS_ORDER_GATEWAY_PAYMENT_CONFLICT: (${provider}, ${normalizedGwPaymentId}) belongs to order ${existing.orderNumber}`,
    };
  }

  if (!existing && input.gatewayOrderId) {
    existing = runtimeState.paymentLedger.find(
      (p) =>
        p.orderNumber === input.orderNumber &&
        p.provider.trim().toLowerCase() === provider &&
        p.gatewayOrderId === input.gatewayOrderId &&
        (!p.gatewayPaymentId || p.gatewayPaymentId.trim() === normalizedGwPaymentId),
    );
  }

  if (existing) {
    const rankOf = (s: PaymentLedgerStatus): number => {
      if (s === 'fully_refunded' || s === 'refunded') return 4;
      if (s === 'partially_refunded') return 3;
      if (s === 'captured' || s === 'refund_initiated') return 2;
      return 1;
    };
    const oldRank = rankOf(existing.status);
    const newRank = rankOf(input.status);

    if (oldRank >= 2 && newRank === 1) {
      return {
        ok: true,
        paymentId: existing.id,
        status: existing.status,
        attemptNumber: existing.attemptNumber,
      };
    }

    const effectiveStatus: PaymentLedgerStatus = oldRank > newRank ? existing.status : input.status;
    const nextAmount = amountSubunits > 0 ? amountSubunits : existing.amountSubunits;
    const nextRefunded = Math.min(
      nextAmount,
      Math.max(
        existing.refundedAmountSubunits || 0,
        input.refundedAmountSubunits ?? existing.refundedAmountSubunits ?? 0,
      ),
    );
    const nextRefundStatus: PaymentRefundStatus =
      existing.refundStatus === 'fully_refunded' &&
      (input.refundStatus === 'partially_refunded' || input.refundStatus === 'initiated' || input.refundStatus === 'none')
        ? 'fully_refunded'
        : input.refundStatus ||
          (nextRefunded >= nextAmount && nextAmount > 0
            ? 'fully_refunded'
            : nextRefunded > 0
              ? 'partially_refunded'
              : existing.refundStatus);

    existing.gatewayOrderId = input.gatewayOrderId || existing.gatewayOrderId;
    existing.gatewayPaymentId = existing.gatewayPaymentId || normalizedGwPaymentId;
    existing.webhookEventId = input.webhookEventId || existing.webhookEventId;
    existing.amountSubunits = nextAmount;
    existing.currency = currency || existing.currency;
    existing.status = effectiveStatus;
    existing.failureCode = input.failureCode || existing.failureCode;
    existing.failureReason = input.failureReason || existing.failureReason;
    existing.refundedAmountSubunits = nextRefunded;
    existing.refundStatus = nextRefundStatus;
    if (TERMINAL_CAPTURED_STATUSES.has(effectiveStatus)) {
      existing.capturedAt = existing.capturedAt || nowIso;
      existing.verifiedAt = existing.verifiedAt || nowIso;
    }
    if (effectiveStatus === 'failed' || effectiveStatus === 'cancelled') {
      existing.failedAt = existing.failedAt || nowIso;
    }
    if (
      nextRefunded > 0 ||
      effectiveStatus === 'partially_refunded' ||
      effectiveStatus === 'fully_refunded' ||
      effectiveStatus === 'refunded'
    ) {
      existing.refundedAt = existing.refundedAt || nowIso;
    }
    existing.rawMeta = { ...existing.rawMeta, ...sanitizedMeta };
    existing.updatedAt = nowIso;

    return {
      ok: true,
      paymentId: existing.id,
      status: existing.status,
      attemptNumber: existing.attemptNumber,
    };
  }

  const priorAttempts = runtimeState.paymentLedger.filter(
    (p) => p.orderNumber === input.orderNumber,
  );
  const nextAttempt =
    input.attemptNumber ??
    (priorAttempts.reduce((max, p) => Math.max(max, p.attemptNumber), 0) + 1);
  const refunded = Math.min(amountSubunits, Math.max(0, input.refundedAmountSubunits ?? 0));
  const refundStatus: PaymentRefundStatus =
    input.refundStatus ||
    (refunded >= amountSubunits && amountSubunits > 0
      ? 'fully_refunded'
      : refunded > 0
        ? 'partially_refunded'
        : 'none');

  const record: PaymentLedgerRecord = {
    id: `pay_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    orderId: input.orderId || null,
    orderNumber: input.orderNumber,
    provider,
    gatewayOrderId: input.gatewayOrderId || null,
    gatewayPaymentId: input.gatewayPaymentId || null,
    webhookEventId: input.webhookEventId || null,
    amountSubunits,
    currency,
    status: input.status,
    attemptNumber: nextAttempt,
    failureCode: input.failureCode || null,
    failureReason: input.failureReason || null,
    refundedAmountSubunits: refunded,
    refundStatus,
    verifiedAt: TERMINAL_CAPTURED_STATUSES.has(input.status) ? nowIso : null,
    capturedAt: TERMINAL_CAPTURED_STATUSES.has(input.status) ? nowIso : null,
    failedAt: input.status === 'failed' || input.status === 'cancelled' ? nowIso : null,
    refundedAt: refunded > 0 ? nowIso : null,
    rawMeta: sanitizedMeta,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  runtimeState.paymentLedger.unshift(record);

  return {
    ok: true,
    paymentId: record.id,
    status: record.status,
    attemptNumber: record.attemptNumber,
  };
}

export async function listPaymentsForOrder(
  env: Env,
  orderNumber: string,
  orderId?: string | null,
): Promise<PaymentLedgerRecord[]> {
  if (isSupabaseConfigured(env)) {
    const isUuid =
      typeof orderId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId);
    const filter = isUuid
      ? `or=(order_id.eq.${encodeURIComponent(orderId!)},order_number.eq.${quotePostgrestLogicValue(orderNumber)})`
      : `order_number=eq.${encodeURIComponent(orderNumber)}`;

    const res = await supabaseAdminFetch(
      env,
      `payments?${filter}&select=*&order=attempt_number.desc,created_at.desc&limit=50`,
      { method: 'GET' },
    );
    if (res && res.ok) {
      const rows = (await res.json()) as Record<string, unknown>[];
      return rows.map((r) => ({
        id: String(r.id),
        orderId: r.order_id ? String(r.order_id) : null,
        orderNumber: String(r.order_number || orderNumber),
        provider: String(r.provider || ''),
        gatewayOrderId: r.gateway_order_id ? String(r.gateway_order_id) : null,
        gatewayPaymentId: r.gateway_payment_id ? String(r.gateway_payment_id) : null,
        webhookEventId: r.webhook_event_id ? String(r.webhook_event_id) : null,
        amountSubunits: Number(r.amount_subunits) || 0,
        currency: String(r.currency || 'INR'),
        status: (r.status as PaymentLedgerStatus) || 'pending',
        attemptNumber: Number(r.attempt_number) || 1,
        failureCode: r.failure_code ? String(r.failure_code) : null,
        failureReason: r.failure_reason ? String(r.failure_reason) : null,
        refundedAmountSubunits: Number(r.refunded_amount_subunits) || 0,
        refundStatus: (r.refund_status as PaymentRefundStatus) || 'none',
        verifiedAt: r.verified_at ? String(r.verified_at) : null,
        capturedAt: r.captured_at ? String(r.captured_at) : null,
        failedAt: r.failed_at ? String(r.failed_at) : null,
        refundedAt: r.refunded_at ? String(r.refunded_at) : null,
        rawMeta: (r.raw_meta || {}) as Record<string, unknown>,
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
      }));
    }
  }

  return runtimeState.paymentLedger.filter(
    (p) => p.orderNumber === orderNumber || (orderId && p.orderId === orderId),
  );
}

// =============================================================================
// PENDING PAYMENT SESSIONS & IDEMPOTENCY
// =============================================================================

export async function savePendingPaymentSession(
  env: Env,
  session: PendingPaymentSession,
): Promise<boolean> {
  if (isSupabaseConfigured(env)) {
    const expiresAt = new Date(session.createdAt + 1000 * 60 * 60 * 2).toISOString();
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
      runtimeState.pendingPayments.set(session.gatewayOrderId, session);
      return true;
    }
    return false;
  }

  if (isProductionEnv(env)) {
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
      const draft = (row.draft_order || {}) as Record<string, unknown>;
      const fallbackCurrency = String(row.currency || 'INR');
      return {
        gatewayOrderId: String(row.gateway_order_id),
        orderNumber: String(row.order_number),
        provider: String(row.provider) as PendingPaymentSession['provider'],
        amountSubunits: Number(row.amount_subunits) || 0,
        currency: fallbackCurrency,
        providerCurrency:
          typeof draft.providerCurrency === 'string'
            ? draft.providerCurrency
            : mem?.providerCurrency || fallbackCurrency,
        catalogCurrency:
          typeof draft.catalogCurrency === 'string'
            ? draft.catalogCurrency
            : mem?.catalogCurrency || 'INR',
        settlementCurrency:
          typeof draft.settlementCurrency === 'string'
            ? draft.settlementCurrency
            : mem?.settlementCurrency || 'INR',
        fxRate: typeof draft.fxRate === 'number' ? draft.fxRate : mem?.fxRate,
        fxRateSource:
          typeof draft.fxRateSource === 'string' ? draft.fxRateSource : mem?.fxRateSource,
        fxRateTimestamp:
          typeof draft.fxRateTimestamp === 'string'
            ? draft.fxRateTimestamp
            : mem?.fxRateTimestamp,
        method: String(row.method) as PendingPaymentSession['method'],
        createdAt: new Date(String(row.created_at || Date.now())).getTime(),
        guestAccessTokenHash: String(row.guest_access_token_hash || ''),
        guestAccessToken: mem?.guestAccessToken,
        draftOrder: draft,
      };
    }
    return null;
  }

  return mem;
}

export function cloneGatewayPrefs(prefs: GatewayPrefs = runtimeState.gatewayPrefs): GatewayPrefs {
  return {
    preferredProvider: prefs.preferredProvider,
    enabledMethods: { ...prefs.enabledMethods },
  };
}

export async function loadPersistedGatewayPrefsWithStatus(
  env: Env,
): Promise<{ ok: boolean; prefs: GatewayPrefs; error?: string }> {
  if (isSupabaseConfigured(env)) {
    try {
      const res = await supabaseAdminFetch(
        env,
        'business_settings?id=eq.default&select=gateway_prefs&limit=1',
        { method: 'GET' },
      );
      if (!res || !res.ok) {
        const inspected = await inspectSupabaseError(
          'load_gateway_prefs',
          res,
          'Could not read persisted payment gateway settings.',
        );
        return {
          ok: false,
          prefs: cloneGatewayPrefs(),
          error: inspected.safeMessage,
        };
      }

      const rows = (await res.json()) as Array<{ gateway_prefs?: Record<string, unknown> }>;
      const gp = rows[0]?.gateway_prefs;
      if (gp && typeof gp === 'object') {
        const loaded = cloneGatewayPrefs();
        if (
          typeof gp.preferredProvider === 'string' &&
          ['auto', 'razorpay', 'paypal', 'stripe', 'cashfree'].includes(gp.preferredProvider)
        ) {
          loaded.preferredProvider =
            gp.preferredProvider as GatewayPrefs['preferredProvider'];
        }
        if (gp.enabledMethods && typeof gp.enabledMethods === 'object') {
          const em = gp.enabledMethods as Record<string, unknown>;
          for (const key of Object.keys(loaded.enabledMethods) as Array<
            keyof GatewayPrefs['enabledMethods']
          >) {
            if (typeof em[key] === 'boolean') {
              loaded.enabledMethods[key] = em[key] as boolean;
            }
          }
        }
        runtimeState.gatewayPrefs = loaded;
        return { ok: true, prefs: cloneGatewayPrefs(loaded) };
      }
      return { ok: true, prefs: cloneGatewayPrefs() };
    } catch {
      console.error('[supabase:load_gateway_prefs] unexpected error loading gateway preferences');
      return {
        ok: false,
        prefs: cloneGatewayPrefs(),
        error: 'Could not read persisted payment gateway settings.',
      };
    }
  }
  return { ok: true, prefs: cloneGatewayPrefs() };
}

export async function loadPersistedGatewayPrefs(env: Env): Promise<GatewayPrefs> {
  const result = await loadPersistedGatewayPrefsWithStatus(env);
  return result.prefs;
}

export async function savePersistedGatewayPrefs(
  env: Env,
  prefs: GatewayPrefs,
): Promise<{ ok: boolean; error?: string }> {
  if (isSupabaseConfigured(env)) {
    const nowIso = new Date().toISOString();
    const patchRes = await supabaseAdminFetch(env, 'business_settings?id=eq.default', {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        gateway_prefs: prefs,
        updated_at: nowIso,
      }),
    });
    if (patchRes && patchRes.ok) {
      const rows = (await patchRes.json().catch(() => [])) as unknown[];
      if (rows.length > 0) {
        return { ok: true };
      }
    }

    const upsertRes = await supabaseAdminFetch(env, 'business_settings', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        id: 'default',
        gateway_prefs: prefs,
        updated_at: nowIso,
      }),
    });
    if (!upsertRes || !upsertRes.ok) {
      const inspected = await inspectSupabaseError(
        'save_gateway_prefs',
        upsertRes,
        'Failed to persist payment gateway settings to database.',
      );
      return { ok: false, error: inspected.safeMessage };
    }
  }

  return { ok: true };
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
): Promise<{ orderNumber: string; requestHash?: string | null; guestAccessToken?: string } | null> {
  if (!idempotencyKey) return null;

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `idempotent_orders?idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&select=order_number,request_hash&limit=1`,
      { method: 'GET' },
    );
    if (res && res.ok) {
      const rows = (await res.json()) as { order_number?: string; request_hash?: string | null }[];
      if (rows[0]?.order_number) {
        const mem = runtimeState.idempotentOrders.get(idempotencyKey);
        return {
          orderNumber: rows[0].order_number,
          requestHash: rows[0].request_hash ?? mem?.requestHash ?? null,
          guestAccessToken: mem?.guestAccessToken,
        };
      }
      return null;
    }
    return null;
  }

  const cached = runtimeState.idempotentOrders.get(idempotencyKey);
  if (cached) {
    return {
      orderNumber: cached.orderNumber,
      requestHash: cached.requestHash ?? null,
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
  requestHash?: string | null,
): Promise<boolean> {
  if (!idempotencyKey || !orderNumber) return true;

  runtimeState.idempotentOrders.set(idempotencyKey, {
    orderNumber,
    orderId: orderId || null,
    requestHash: requestHash || null,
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
        request_hash: requestHash || null,
        ...(isUuid ? { order_id: orderId } : {}),
        created_at: new Date().toISOString(),
      }),
    });
    return Boolean(res && res.ok);
  }

  return !isProductionEnv(env);
}

export type CheckoutIdempotencyClaimResult =
  | { outcome: 'claimed' }
  | {
      outcome: 'replay';
      orderNumber: string | null;
      gatewayOrderId: string | null;
      responsePayload: Record<string, unknown>;
    }
  | { outcome: 'conflict' }
  | { outcome: 'in_progress' }
  | { outcome: 'error'; error: string };

/**
 * Atomic cross-instance idempotency claim for online payment checkout (`/api/payments/create-order`).
 * Uses PostgreSQL `claim_checkout_idempotency_atomic` RPC (Migration 0037) in Supabase mode,
 * with local in-process lock parity for non-production development & unit tests.
 */
export async function claimCheckoutIdempotency(
  env: Env,
  idempotencyKey: string,
  requestHash: string,
  provider?: string | null,
): Promise<CheckoutIdempotencyClaimResult> {
  const key = idempotencyKey.trim();
  const hash = requestHash.trim();
  if (!key || !hash) return { outcome: 'claimed' };

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'rpc/claim_checkout_idempotency_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_idempotency_key: key,
        p_request_hash: hash,
        p_provider: provider || null,
        p_ttl_minutes: 120,
      }),
    });

    if (res && res.ok) {
      const rows = (await res.json().catch(() => [])) as Array<{
        outcome?: string;
        order_number?: string | null;
        gateway_order_id?: string | null;
        response_payload?: Record<string, unknown> | null;
      }>;
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (row?.outcome === 'claimed') return { outcome: 'claimed' };
      if (row?.outcome === 'conflict') return { outcome: 'conflict' };
      if (row?.outcome === 'in_progress') return { outcome: 'in_progress' };
      if (row?.outcome === 'replay' && row.response_payload && typeof row.response_payload === 'object') {
        return {
          outcome: 'replay',
          orderNumber: row.order_number || null,
          gatewayOrderId: row.gateway_order_id || null,
          responsePayload: row.response_payload,
        };
      }
      return { outcome: 'error', error: 'Unexpected checkout idempotency response.' };
    }

    const inspected = await inspectSupabaseError(
      'claim_checkout_idempotency_atomic',
      res,
      'Could not verify checkout idempotency state.',
    );
    // In production, NEVER silently fall back to isolate-local memory if DB idempotency fails
    if (isProductionEnv(env)) {
      return { outcome: 'error', error: inspected.safeMessage };
    }
  }

  // Local dev / unit-test parity
  const nowMs = Date.now();
  for (const [k, v] of runtimeState.paymentCreateIdempotency.entries()) {
    if (nowMs - v.createdAt > 120 * 60 * 1000) {
      runtimeState.paymentCreateIdempotency.delete(k);
    }
  }
  const existing = runtimeState.paymentCreateIdempotency.get(key);
  if (existing) {
    if (existing.requestHash !== hash) {
      return { outcome: 'conflict' };
    }
    if (existing.responseBody && typeof existing.responseBody === 'object') {
      const rb = existing.responseBody as Record<string, unknown>;
      return {
        outcome: 'replay',
        orderNumber: typeof rb.orderNumber === 'string' ? rb.orderNumber : null,
        gatewayOrderId: typeof rb.gatewayOrderId === 'string' ? rb.gatewayOrderId : null,
        responsePayload: rb,
      };
    }
    if (nowMs - existing.createdAt < 2 * 60 * 1000) {
      return { outcome: 'in_progress' };
    }
  }
  runtimeState.paymentCreateIdempotency.set(key, {
    requestHash: hash,
    responseBody: null,
    createdAt: nowMs,
  });
  return { outcome: 'claimed' };
}

export async function completeCheckoutIdempotency(
  env: Env,
  params: {
    idempotencyKey: string;
    requestHash: string;
    orderNumber: string;
    gatewayOrderId: string | null;
    provider: string;
    responsePayload: Record<string, unknown>;
  },
): Promise<boolean> {
  const key = params.idempotencyKey.trim();
  const hash = params.requestHash.trim();
  if (!key || !hash) return true;

  runtimeState.paymentCreateIdempotency.set(key, {
    requestHash: hash,
    responseBody: params.responsePayload,
    createdAt: Date.now(),
  });

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'rpc/complete_checkout_idempotency_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_idempotency_key: key,
        p_request_hash: hash,
        p_order_number: params.orderNumber,
        p_gateway_order_id: params.gatewayOrderId,
        p_provider: params.provider,
        p_response_payload: params.responsePayload,
      }),
    });
    return Boolean(res && res.ok);
  }
  return !isProductionEnv(env);
}

export async function failCheckoutIdempotency(
  env: Env,
  idempotencyKey: string,
  requestHash: string,
): Promise<void> {
  const key = idempotencyKey.trim();
  const hash = requestHash.trim();
  if (!key || !hash) return;

  const existing = runtimeState.paymentCreateIdempotency.get(key);
  if (existing && existing.requestHash === hash && !existing.responseBody) {
    runtimeState.paymentCreateIdempotency.delete(key);
  }

  if (isSupabaseConfigured(env)) {
    await supabaseAdminFetch(env, 'rpc/fail_checkout_idempotency_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_idempotency_key: key,
        p_request_hash: hash,
      }),
    }).catch(() => undefined);
  }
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
    movementType: entry.movementType || 'manual_adjustment',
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
      movement_type: full.movementType,
      reason: full.reason,
      reference_id: full.referenceId || null,
      ...(isUuid ? { actor_user_id: full.actorUserId } : {}),
      actor_role: full.actorRole,
      created_at: full.createdAt,
    }),
  });

  return full;
}

const CONSENT_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapConsentRecordToPublic(record: LocalConsentRecord): CustomerConsentRecord {
  return {
    id: record.id,
    userId: record.userId,
    referenceId: record.referenceId,
    category: record.category,
    purpose: record.purpose,
    status: record.status,
    policyVersion: record.policyVersion,
    source: record.source,
    createdAt: record.createdAt,
  };
}

export async function recordCustomerConsent(
  env: Env,
  input: {
    userId?: string | null;
    email?: string | null;
    referenceId?: string | null;
    category: ConsentCategory;
    status: ConsentStatus;
    policyVersion?: string | null;
    source: ConsentSource;
    metadata?: Record<string, unknown>;
  },
): Promise<{ ok: boolean; record: CustomerConsentRecord; persistedToDb: boolean }> {
  const normalizedEmail =
    typeof input.email === 'string' && input.email.trim()
      ? input.email.trim().toLowerCase()
      : null;
  const subjectEmailHash = normalizedEmail ? await sha256Hex(normalizedEmail) : null;
  const policyVersion =
    typeof input.policyVersion === 'string' && input.policyVersion.trim()
      ? input.policyVersion.trim().slice(0, 40)
      : LEGAL_POLICY_VERSION;
  const purpose = CONSENT_PURPOSES[input.category];
  const createdAt = new Date().toISOString();
  const safeUserId =
    typeof input.userId === 'string' && input.userId.trim() ? input.userId.trim() : null;
  const isUuidUser = Boolean(safeUserId && CONSENT_UUID_REGEX.test(safeUserId));
  const safeRefId =
    typeof input.referenceId === 'string' && input.referenceId.trim()
      ? input.referenceId.trim().slice(0, 120)
      : null;
  const sanitizedMeta = sanitizeAuditValue(input.metadata || {}) as Record<string, unknown>;

  let persistedId = `cns_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let persistedToDb = false;

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'consent_records', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        ...(isUuidUser ? { user_id: safeUserId } : {}),
        subject_email_hash: subjectEmailHash,
        reference_id: safeRefId,
        consent_category: input.category,
        consent_purpose: purpose,
        status: input.status,
        policy_version: policyVersion,
        source: input.source,
        metadata: sanitizedMeta,
        created_at: createdAt,
      }),
    });

    if (res && res.ok) {
      persistedToDb = true;
      const rows = (await res.json().catch(() => [])) as Array<{ id?: string }>;
      if (Array.isArray(rows) && rows[0]?.id) {
        persistedId = String(rows[0].id);
      }
    } else if (isProductionEnv(env)) {
      const localRecord: LocalConsentRecord = {
        id: persistedId,
        userId: safeUserId,
        subjectEmailHash,
        referenceId: safeRefId,
        category: input.category,
        purpose,
        status: input.status,
        policyVersion,
        source: input.source,
        metadata: sanitizedMeta,
        createdAt,
      };
      return {
        ok: false,
        record: mapConsentRecordToPublic(localRecord),
        persistedToDb: false,
      };
    }
  }

  const localRecord: LocalConsentRecord = {
    id: persistedId,
    userId: safeUserId,
    subjectEmailHash,
    referenceId: safeRefId,
    category: input.category,
    purpose,
    status: input.status,
    policyVersion,
    source: input.source,
    metadata: sanitizedMeta,
    createdAt,
  };

  runtimeState.consentRecords.unshift(localRecord);
  if (runtimeState.consentRecords.length > 1000) {
    runtimeState.consentRecords = runtimeState.consentRecords.slice(0, 1000);
  }

  return {
    ok: true,
    record: mapConsentRecordToPublic(localRecord),
    persistedToDb,
  };
}

export async function listCustomerConsents(
  env: Env,
  userId: string,
  limit = 50,
): Promise<{ ok: boolean; records: CustomerConsentRecord[] }> {
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 100);

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `consent_records?user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc&limit=${safeLimit}`,
      { method: 'GET' },
    );
    if (res && res.ok) {
      const rows = (await res.json().catch(() => [])) as Array<Record<string, unknown>>;
      const mapped: CustomerConsentRecord[] = (Array.isArray(rows) ? rows : []).map((row) => ({
        id: String(row.id || ''),
        userId: row.user_id ? String(row.user_id) : null,
        referenceId: row.reference_id ? String(row.reference_id) : null,
        category: String(row.consent_category || 'terms_and_privacy') as ConsentCategory,
        purpose: String(row.consent_purpose || ''),
        status: (row.status === 'withdrawn' ? 'withdrawn' : 'granted') as ConsentStatus,
        policyVersion: String(row.policy_version || LEGAL_POLICY_VERSION),
        source: String(row.source || 'account_settings') as ConsentSource,
        createdAt: String(row.created_at || new Date().toISOString()),
      }));
      return { ok: true, records: mapped };
    }
    if (isProductionEnv(env)) {
      return { ok: false, records: [] };
    }
  }

  const localMatches = runtimeState.consentRecords
    .filter((row) => row.userId === userId)
    .slice(0, safeLimit)
    .map(mapConsentRecordToPublic);
  return { ok: true, records: localMatches };
}

export function buildCustomerConsentSummary(
  records: CustomerConsentRecord[],
): CustomerConsentSummary {
  const sorted = [...records].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  const latestTerms = sorted.find(
    (r) => r.category === 'terms_and_privacy' && r.status === 'granted',
  );
  const currentVersionAccepted = sorted.find(
    (r) =>
      r.category === 'terms_and_privacy' &&
      r.status === 'granted' &&
      r.policyVersion === LEGAL_POLICY_VERSION,
  );
  const latestMarketing = sorted.find((r) => r.category === 'marketing_communications');

  return {
    currentPolicyVersion: LEGAL_POLICY_VERSION,
    hasAcceptedCurrentPolicy: Boolean(currentVersionAccepted),
    acceptedPolicyVersion: latestTerms?.policyVersion ?? null,
    acceptedAt: latestTerms?.createdAt ?? null,
    marketingOptIn: latestMarketing ? latestMarketing.status === 'granted' : false,
    marketingUpdatedAt: latestMarketing?.createdAt ?? null,
    history: sorted.slice(0, 25),
  };
}

