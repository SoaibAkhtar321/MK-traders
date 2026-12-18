import {
  BUSINESS_CONFIG,
  areBankTransferDetailsConfigured,
  isDemoPromosEnabled,
} from '../../src/config/business';
import {
  formatCurrencyMinorUnits,
  getCurrencySpec,
  isSupportedCurrency,
  majorToMinorUnits,
  type SupportedCurrencyCode,
} from '../../src/config/currency';
import { LEGAL_POLICY_VERSION } from '../../src/config/legal';
import { PRODUCTS } from '../../src/data/products';
import { isRemovedSampleProduct } from '../../src/data/removedSampleProducts';
import type { Product } from '../../src/types/store';
import {
  hmacSha256Base64,
  hmacSha256Hex,
  randomHex,
  sha256Hex,
  timingSafeEqualString,
} from '../lib/crypto';
import {
  assertProductionPersistence,
  detectCashfreeCredentials,
  detectRazorpayCredentials,
  detectStripeCredentials,
  evaluateProviderForPaymentMode,
  isProductionEnv,
  resolvePaymentModePolicy,
  validateWorkerEnv,
} from '../lib/env';
import { resolveServerFxRateTable } from '../lib/fxRates';
import { attachBaseline } from '../lib/orderConcurrency';
import {
  buildPaginationMeta,
  jsonError,
  jsonResponse,
  parseJsonBody,
  parsePaginationParams,
  safeDecodeURIComponent,
} from '../lib/http';
import {
  capturePayPalOrder,
  createPayPalOrder,
  getEnabledProviderCurrenciesSummary,
  getPayPalAccessToken,
  getPayPalApiBase,
  resolveProviderCapabilities,
  resolveServerPaymentCurrency,
  verifyPayPalWebhookSignature,
} from '../lib/paymentProviders';
import { enforceRateLimit } from '../lib/rateLimit';
import {
  beginWebhookProcessing,
  claimCheckoutIdempotency,
  cleanupExpiredPaymentSessions,
  cloneGatewayPrefs,
  completeCheckoutIdempotency,
  completeWebhookProcessing,
  deferWebhookProcessing,
  deletePendingPaymentSession,
  extractWebhookOrderIdentifiers,
  failCheckoutIdempotency,
  failWebhookProcessing,
  getPendingPaymentSession,
  inspectSupabaseError,
  isSupabaseConfigured,
  listFinancialReconciliationRecords,
  listPaymentsForOrder,
  listUnresolvedWebhooks,
  loadPersistedGatewayPrefs,
  loadPersistedGatewayPrefsWithStatus,
  markFinancialReconciliationResolvedByDedupKey,
  quarantineWebhookProcessing,
  recordAuditLog,
  recordCustomerConsent,
  recordOrderEvent,
  recordStockMovement,
  resolveFinancialReconciliationRecord,
  resolveUnresolvedWebhookEvent,
  runtimeState,
  savePendingPaymentSession,
  savePersistedGatewayPrefs,
  supabaseAdminFetch,
  upsertFinancialReconciliationRecord,
  upsertPaymentLedger,
  withKeyLock,
  type OrderRefundRecord,
  type WebhookCompletionOptions,
} from '../lib/state';
import { verifyTurnstileToken } from '../lib/turnstile';
import type {
  DisputeStatusValue,
  Env,
  FinancialReconciliationRecordType,
  PaymentMethodKey,
  PaymentStatusValue,
} from '../types';
import { requireAdmin, verifySupabaseCustomerJwt } from './auth';
import { handleAdminHeldRefundRoutes } from './heldRefunds';
import { isEmailConfigured, sendOrderNotification } from './notifications';
import { dispatchAdminAlertPush, dispatchCustomerOrderPush } from './push';
import {
  ORDER_STALE_WRITE_CODE,
  computeOrderRequestHash,
  createAuthoritativeOrder,
  findOrderByNumber,
  stripSensitiveOrderFields,
  syncOrderSnapshotAfterRefund,
  updateAuthoritativeOrder,
  validateAndPriceOrderItems,
  validateCustomerAddress,
} from './orders';

const ALLOWED_METHODS: PaymentMethodKey[] = [
  'cod',
  'upi',
  'card',
  'netbanking',
  'international_card',
  'paypal',
  'bank_transfer',
];

const PAID_OR_REFUNDED_ORDER_STATUSES = new Set<string>([
  'paid',
  'partially_refunded',
  'refunded',
]);

const WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;

/**
 * Reads a request body while enforcing a hard byte cap during streaming. Rejects early on an
 * oversized or malformed declared Content-Length and aborts the stream once the cap is exceeded.
 */
export async function readBodyWithLimit(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }> {
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    if (!/^\d+$/.test(declared.trim())) return { ok: false };
    if (Number(declared) > maxBytes) return { ok: false };
  }
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, bytes };
}

export function isCodEnabled(env: Env): boolean {
  const envFlag = (env.ENABLE_COD ?? '').trim().toLowerCase();
  if (envFlag === 'false' || envFlag === '0' || envFlag === 'no') {
    return false;
  }
  if (envFlag === 'true' || envFlag === '1' || envFlag === 'yes') {
    return runtimeState.gatewayPrefs.enabledMethods.cod !== false;
  }
  return (
    BUSINESS_CONFIG.paymentSettings.codEnabled &&
    runtimeState.gatewayPrefs.enabledMethods.cod !== false
  );
}

function generateOrderNumber(): string {
  const year = new Date().getFullYear();
  return `MKT-${year}-${randomHex(3).toUpperCase()}`;
}

function findDevLocalProductStock(productId: string): Product | null {
  const runtimeMatch = runtimeState.products.find(
    (p) => String(p.id) === productId,
  ) as unknown as Product | undefined;
  if (runtimeMatch && !isRemovedSampleProduct(runtimeMatch) && Array.isArray(runtimeMatch.variants)) {
    return runtimeMatch;
  }
  return PRODUCTS.find((p) => p.id === productId) || null;
}

function getStockKey(productId: string, variantId?: string | null): string {
  const base = variantId ? variantId.split('__')[0] : '';
  return base ? `${productId}::${base}` : productId;
}

/**
 * Builds a public order tracking page URL without embedding any guest secret token in the URL.
 */
export function buildPublicTrackingUrl(env: Env, orderNumber: string): string | undefined {
  const base = env.APP_URL?.trim().replace(/\/+$/, '');
  if (!base) return undefined;
  return `${base}/track-order?order=${encodeURIComponent(orderNumber)}`;
}

export function detectGatewayConfig(env: Env) {
  const caps = resolveProviderCapabilities(env);
  const policy = caps.policy;
  const razorpayReady = caps.razorpayAvailable;
  const paypalReady = caps.paypalAvailable;
  const stripeReady = caps.stripeActive;
  const cashfreeReady = caps.cashfreeAvailable;

  const envPreferred = (env.PAYMENT_PROVIDER || '').trim().toLowerCase();
  const preferred =
    runtimeState.gatewayPrefs.preferredProvider !== 'auto'
      ? runtimeState.gatewayPrefs.preferredProvider
      : envPreferred === 'razorpay' ||
        envPreferred === 'paypal' ||
        envPreferred === 'stripe' ||
        envPreferred === 'cashfree'
      ? envPreferred
      : 'auto';

  let activeProvider: 'razorpay' | 'paypal' | 'stripe' | 'cashfree' | 'sandbox' = 'sandbox';
  if (preferred === 'razorpay' && razorpayReady) activeProvider = 'razorpay';
  else if (preferred === 'paypal' && paypalReady) activeProvider = 'paypal';
  else if (preferred === 'stripe' && stripeReady) activeProvider = 'stripe';
  else if (preferred === 'cashfree' && cashfreeReady) activeProvider = 'cashfree';
  else if (razorpayReady) activeProvider = 'razorpay';
  else if (stripeReady) activeProvider = 'stripe';
  else if (cashfreeReady) activeProvider = 'cashfree';
  else if (paypalReady) activeProvider = 'paypal';

  const codEnabled = isCodEnabled(env);
  const onlinePaymentsConfigured = razorpayReady || stripeReady || cashfreeReady || paypalReady;
  const internationalOnlinePaymentsConfigured =
    caps.razorpayInternationalEnabled || paypalReady || stripeReady;
  const bankTransferConfigured = areBankTransferDetailsConfigured();
  const demoPromosEnabled = isDemoPromosEnabled(env.ENABLE_DEMO_PROMOS, isProductionEnv(env));
  const currencySummary = getEnabledProviderCurrenciesSummary(env);

  const livePaymentsEnabled =
    policy.valid &&
    !policy.blocksOnlinePayments &&
    policy.paymentMode === 'live' &&
    onlinePaymentsConfigured;
  const testCheckoutAllowed =
    !policy.isProduction &&
    policy.valid &&
    !policy.blocksOnlinePayments &&
    policy.paymentMode === 'test' &&
    onlinePaymentsConfigured;

  // Determine the most relevant non-secret configuration error if online payments are blocked
  const preferredProviderAccess =
    preferred === 'razorpay'
      ? caps.razorpayAccess
      : preferred === 'paypal'
      ? caps.paypalAccess
      : preferred === 'stripe'
      ? caps.stripeAccess
      : preferred === 'cashfree'
      ? caps.cashfreeAccess
      : null;

  const firstMisconfiguredAccess =
    preferredProviderAccess && !preferredProviderAccess.available && preferredProviderAccess.error
      ? preferredProviderAccess
      : [
          caps.razorpayAccess,
          caps.paypalAccess,
          caps.stripeIndiaEligible ? caps.stripeAccess : null,
          caps.cashfreeAccess,
        ].find((a) => a && !a.available && a.error) || null;

  const configError: string | null = !policy.valid
    ? policy.error
    : onlinePaymentsConfigured
    ? null
    : firstMisconfiguredAccess?.error || policy.error || null;
  const configErrorCode: string | null = !policy.valid
    ? policy.code
    : onlinePaymentsConfigured
    ? null
    : firstMisconfiguredAccess?.code || policy.code || null;

  const paymentEnvironment: 'live' | 'test' | 'disabled' | 'misconfigured' = !policy.valid
    ? 'misconfigured'
    : livePaymentsEnabled
    ? 'live'
    : testCheckoutAllowed
    ? 'test'
    : configError
    ? 'misconfigured'
    : 'disabled';

  const mode: 'live' | 'test' | 'sandbox' = livePaymentsEnabled
    ? 'live'
    : testCheckoutAllowed
    ? 'test'
    : 'sandbox';

  return {
    mode,
    paymentMode: policy.paymentMode,
    paymentEnvironment,
    livePaymentsEnabled,
    testCheckoutAllowed,
    onlinePaymentsAvailable: onlinePaymentsConfigured,
    configError,
    configErrorCode,
    activeProvider,
    preferredProvider: runtimeState.gatewayPrefs.preferredProvider,
    codEnabled,
    codMaxOrderINR: BUSINESS_CONFIG.paymentSettings.codMaxOrderINR,
    onlinePaymentsConfigured,
    internationalOnlinePaymentsConfigured,
    bankTransferConfigured,
    demoPromosEnabled,
    supportedCurrencies: currencySummary.allSupported,
    internationalCurrencies: currencySummary.internationalCurrencies,
    capabilities: {
      domesticIndia: {
        currency: 'INR' as const,
        upi: Boolean((razorpayReady || cashfreeReady) && runtimeState.gatewayPrefs.enabledMethods.upi),
        cards: Boolean((razorpayReady || cashfreeReady || stripeReady) && runtimeState.gatewayPrefs.enabledMethods.card),
        netbanking: Boolean((razorpayReady || cashfreeReady) && runtimeState.gatewayPrefs.enabledMethods.netbanking),
        cod: codEnabled,
        bankTransfer: Boolean(runtimeState.gatewayPrefs.enabledMethods.bank_transfer && bankTransferConfigured),
      },
      international: {
        cardsViaRazorpay: Boolean(
          caps.razorpayInternationalEnabled && runtimeState.gatewayPrefs.enabledMethods.international_card,
        ),
        razorpayInternationalCurrencies: caps.razorpayCurrencies.filter((c) => c !== 'INR'),
        enabledCardNetworks: caps.razorpayEnabledNetworks,
        paypal: Boolean(paypalReady && runtimeState.gatewayPrefs.enabledMethods.paypal !== false),
        paypalCurrencies: caps.paypalCurrencies,
        stripe: stripeReady,
        stripeIndiaEligible: caps.stripeIndiaEligible,
        applePay: caps.applePayEnabled,
        googlePay: caps.googlePayEnabled,
        bankTransferSwift: Boolean(runtimeState.gatewayPrefs.enabledMethods.bank_transfer && bankTransferConfigured),
        exportQuotation: true,
      },
    },
    providers: {
      razorpay: {
        configured: razorpayReady,
        available: razorpayReady,
        environment: caps.razorpayEnvironment,
        configError: caps.razorpayAccess.error,
        internationalEnabled: caps.razorpayInternationalEnabled,
        supportedCurrencies: caps.razorpayCurrencies,
        keyId: caps.razorpayKeyId,
        webhookConfigured: Boolean(env.RAZORPAY_WEBHOOK_SECRET?.trim()),
      },
      paypal: {
        configured: paypalReady,
        available: paypalReady,
        environment: caps.paypalEnvironment,
        configError: caps.paypalAccess.error,
        clientId: caps.paypalClientId,
        env: caps.paypalEnv,
        supportedCurrencies: caps.paypalCurrencies,
        webhookConfigured: Boolean(env.PAYPAL_WEBHOOK_ID?.trim()),
      },
      stripe: {
        configured: stripeReady,
        available: stripeReady,
        environment: caps.stripeEnvironment,
        configError: caps.stripeAccess.error,
        indiaEligible: caps.stripeIndiaEligible,
        publishableKey: caps.stripePublishableKey,
        webhookConfigured: Boolean(env.STRIPE_WEBHOOK_SECRET?.trim()),
      },
      cashfree: {
        configured: cashfreeReady,
        available: cashfreeReady,
        environment: caps.cashfreeEnvironment,
        configError: caps.cashfreeAccess.error,
        env: caps.cashfreeEnv,
        webhookConfigured: Boolean(env.CASHFREE_WEBHOOK_SECRET?.trim()),
      },
    },
    enabledMethods: {
      ...runtimeState.gatewayPrefs.enabledMethods,
      cod: codEnabled,
      paypal: Boolean(runtimeState.gatewayPrefs.enabledMethods.paypal !== false && paypalReady),
      international_card: Boolean(
        runtimeState.gatewayPrefs.enabledMethods.international_card &&
          (caps.razorpayInternationalEnabled || stripeReady),
      ),
      bank_transfer: Boolean(
        runtimeState.gatewayPrefs.enabledMethods.bank_transfer && bankTransferConfigured,
      ),
    },
    webhookPaths: {
      razorpay: '/api/payments/webhook/razorpay',
      paypal: '/api/payments/webhook/paypal',
      stripe: '/api/payments/webhook/stripe',
      cashfree: '/api/payments/webhook/cashfree',
    },
  };
}

// =============================================================================
// STRICT ATOMIC STOCK RESERVATION / COMMIT / RELEASE
// =============================================================================

export async function reserveStockForPendingPayment(
  env: Env,
  gatewayOrderId: string,
  orderNumber: string,
  items: Record<string, unknown>[],
): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> {
  if (isSupabaseConfigured(env)) {
    const rpcRes = await supabaseAdminFetch(env, 'rpc/reserve_stock_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_gateway_order_id: gatewayOrderId,
        p_order_number: orderNumber,
        p_items: items,
        p_ttl_minutes: 30,
      }),
    });

    if (!rpcRes || !rpcRes.ok) {
      const inspected = await inspectSupabaseError(
        'reserve_stock_atomic',
        rpcRes,
        'Could not reserve inventory at this time. Please retry shortly.',
      );
      if (inspected.sentinel === 'INSUFFICIENT_STOCK') {
        return {
          ok: false,
          status: 409,
          code: 'INSUFFICIENT_STOCK',
          message: 'One or more items do not have enough available stock to reserve.',
        };
      }
      if (inspected.sentinel === 'PRODUCT_NOT_FOUND') {
        return {
          ok: false,
          status: 400,
          code: 'PRODUCT_NOT_FOUND',
          message: 'One or more products in your cart could not be found.',
        };
      }
      return {
        ok: false,
        status: 503,
        code: 'STOCK_RESERVATION_FAILED',
        message: inspected.safeMessage,
      };
    }

    return { ok: true };
  }

  if (isProductionEnv(env)) {
    return {
      ok: false,
      status: 503,
      code: 'PERSISTENCE_UNAVAILABLE',
      message: 'Inventory reservation requires database persistence in production.',
    };
  }

  // Local dev / test atomic reservation lock
  return withKeyLock('inventory:global', async () => {
    const existing = runtimeState.stockReservations.get(gatewayOrderId);
    if (existing && existing.status === 'reserved') {
      return { ok: true as const };
    }

    // Expire ONLY safe stale reservations first.
    // CRITICAL: NEVER blindly expire a reservation whose order is already paid/refunded
    // OR is an un-reconciled pending online payment (must be reconciled with Razorpay first).
    const nowMs = Date.now();
    for (const rsv of runtimeState.stockReservations.values()) {
      if (rsv.status === 'reserved' && rsv.expiresAt < nowMs) {
        if (!isLocalReservationSafeToAutoExpire(rsv.orderNumber)) {
          continue;
        }
        rsv.status = 'expired';
        for (const it of rsv.items) {
          const k = getStockKey(it.productId, it.variantId);
          const b = runtimeState.stockLedger.get(k);
          if (b) b.reserved = Math.max(0, b.reserved - it.quantity);
        }
      }
    }

    const normalized: { productId: string; variantId?: string | null; quantity: number }[] = [];
    for (const raw of items) {
      const pid = String(raw.productId || '');
      const vid = raw.variantId ? String(raw.variantId).split('__')[0] : null;
      const qty = Math.max(1, Math.floor(Number(raw.quantity) || 1));
      if (!pid) continue;
      normalized.push({ productId: pid, variantId: vid, quantity: qty });
    }

    // Validate all items have free stock
    const targets: Array<{ key: string; qty: number; avail: number; pid: string; vid: string | null }> = [];
    for (const it of normalized) {
      const varKey = getStockKey(it.productId, it.variantId);
      const varBucket = runtimeState.stockLedger.get(varKey);
      const prodBucket = runtimeState.stockLedger.get(it.productId);
      const override = runtimeState.inventoryOverrides.get(it.productId);
      const prod = findDevLocalProductStock(it.productId);

      let avail: number | null = null;
      let reserved = 0;
      let key = it.productId;
      if (varBucket) {
        avail = varBucket.available;
        reserved = varBucket.reserved;
        key = varKey;
      } else if (prodBucket) {
        avail = prodBucket.available;
        reserved = prodBucket.reserved;
        key = it.productId;
      } else if (typeof override?.stockQuantity === 'number') {
        avail = override.stockQuantity as number;
      } else if (typeof prod?.stockQuantity === 'number') {
        avail = prod.stockQuantity;
      }

      if (avail !== null) {
        if (avail - reserved < it.quantity) {
          return {
            ok: false as const,
            status: 409,
            code: 'INSUFFICIENT_STOCK',
            message: `Insufficient available stock to reserve product "${it.productId}".`,
          };
        }
        targets.push({ key, qty: it.quantity, avail, pid: it.productId, vid: it.variantId || null });
      }
    }

    // Reserve atomically
    for (const t of targets) {
      const bucket = runtimeState.stockLedger.get(t.key) || {
        available: t.avail,
        reserved: 0,
        sold: 0,
        received: 0,
        damaged: 0,
        returned: 0,
      };
      bucket.reserved += t.qty;
      runtimeState.stockLedger.set(t.key, bucket);
      await recordStockMovement(env, {
        productId: t.pid,
        variantId: t.vid,
        delta: 0,
        previousQty: bucket.available,
        newQty: bucket.available,
        movementType: 'reservation',
        reason: `Checkout stock reserved (${t.qty} unit(s))`,
        referenceId: orderNumber,
        actorRole: 'system',
      });
    }

    runtimeState.stockReservations.set(gatewayOrderId, {
      gatewayOrderId,
      orderNumber,
      items: normalized,
      status: 'reserved',
      expiresAt: nowMs + 30 * 60 * 1000,
    });
    return { ok: true as const };
  });
}

const ONLINE_RESERVATION_PROVIDERS = new Set(['razorpay', 'paypal', 'stripe', 'cashfree']);

export function isLocalReservationSafeToAutoExpire(orderNumber: string): boolean {
  const order = runtimeState.orders.find((o) => String(o.orderNumber || '') === orderNumber);
  if (!order) return true;
  const pStatus = String(order.paymentStatus || '').toLowerCase();
  const provider = String(order.paymentProvider || '').toLowerCase();
  if (pStatus === 'paid' || pStatus === 'partially_refunded' || pStatus === 'refunded') {
    return false;
  }
  if (ONLINE_RESERVATION_PROVIDERS.has(provider) && pStatus === 'pending') {
    return false;
  }
  return true;
}

export async function bindStockReservationGatewayOrder(
  env: Env,
  orderNumber: string,
  provisionalGatewayOrderId: string,
  gatewayOrderId: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!provisionalGatewayOrderId || !gatewayOrderId || provisionalGatewayOrderId === gatewayOrderId) {
    return { ok: true };
  }

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'rpc/bind_stock_reservation_gateway_order', {
      method: 'POST',
      body: JSON.stringify({
        p_order_number: orderNumber,
        p_provisional_gateway_order_id: provisionalGatewayOrderId,
        p_gateway_order_id: gatewayOrderId,
      }),
    });
    if (!res || !res.ok) {
      const inspected = await inspectSupabaseError(
        'bind_stock_reservation_gateway_order',
        res,
        'Failed to bind stock reservation to gateway order.',
      );
      return { ok: false, error: inspected.safeMessage };
    }
    return { ok: true };
  }

  return withKeyLock('inventory:global', async () => {
    const existingBound = runtimeState.stockReservations.get(gatewayOrderId);
    if (existingBound) return { ok: true };
    const provisional = runtimeState.stockReservations.get(provisionalGatewayOrderId);
    if (!provisional) return { ok: true };
    runtimeState.stockReservations.delete(provisionalGatewayOrderId);
    runtimeState.stockReservations.set(gatewayOrderId, {
      ...provisional,
      gatewayOrderId,
    });
    return { ok: true };
  });
}

export async function commitStockReservationForPayment(
  env: Env,
  gatewayOrderId: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!gatewayOrderId) return { ok: true };

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(env, 'rpc/commit_stock_reservation', {
      method: 'POST',
      body: JSON.stringify({ p_gateway_order_id: gatewayOrderId }),
    });
    if (!res || !res.ok) {
      const inspected = await inspectSupabaseError(
        'commit_stock_reservation',
        res,
        'Failed to commit stock reservation.',
      );
      return {
        ok: false,
        error: inspected.safeMessage,
      };
    }
    return { ok: true };
  }

  return withKeyLock('inventory:global', async () => {
    const rsv = runtimeState.stockReservations.get(gatewayOrderId);
    if (!rsv || rsv.status === 'committed') return { ok: true };

    const wasLateCapture = rsv.status === 'expired' || rsv.status === 'released';
    let shortfallDetected = false;

    for (const it of rsv.items) {
      const varKey = getStockKey(it.productId, it.variantId);
      const key = runtimeState.stockLedger.has(varKey) ? varKey : it.productId;
      const bucket = runtimeState.stockLedger.get(key);
      if (bucket) {
        const prev = bucket.available;
        if (prev < it.quantity) {
          shortfallDetected = true;
        }
        bucket.available = Math.max(0, bucket.available - it.quantity);
        if (!wasLateCapture) {
          bucket.reserved = Math.max(0, bucket.reserved - it.quantity);
        }
        bucket.sold += it.quantity;
        if (key === it.productId) {
          const prevOverride = runtimeState.inventoryOverrides.get(it.productId);
          runtimeState.inventoryOverrides.set(it.productId, {
            ...(prevOverride || {}),
            productId: it.productId,
            stockQuantity: bucket.available,
            availability: bucket.available === 0 ? 'out_of_stock' : 'in_stock',
            updatedAt: new Date().toISOString(),
          });
        }
        await recordStockMovement(env, {
          productId: it.productId,
          variantId: it.variantId || null,
          delta: -it.quantity,
          previousQty: prev,
          newQty: bucket.available,
          movementType: 'sale',
          reason: wasLateCapture
            ? 'Late payment capture committed after reservation expiry'
            : 'Order payment captured — reservation committed',
          referenceId: rsv.orderNumber,
          actorRole: 'system',
        });
      }
    }
    rsv.status = 'committed';

    if (wasLateCapture && shortfallDetected) {
      await upsertFinancialReconciliationRecord(env, {
        dedupKey: `late_capture_oversell:${rsv.orderNumber}:${gatewayOrderId}`,
        recordType: 'late_capture_oversell_review',
        status: 'open',
        orderNumber: rsv.orderNumber,
        provider: 'razorpay',
        details: {
          gatewayOrderId,
          reason: 'Captured payment arrived after reservation expiry with insufficient remaining stock',
          detectedAt: new Date().toISOString(),
        },
      });
    }

    return { ok: true };
  });
}

export async function releaseStockReservationForPayment(
  env: Env,
  gatewayOrderId: string,
  reason = 'Payment failed or abandoned',
): Promise<void> {
  if (!gatewayOrderId) return;

  if (isSupabaseConfigured(env)) {
    await supabaseAdminFetch(env, 'rpc/release_stock_reservation', {
      method: 'POST',
      body: JSON.stringify({
        p_gateway_order_id: gatewayOrderId,
        p_reason: reason,
      }),
    });
    return;
  }

  await withKeyLock('inventory:global', async () => {
    const rsv = runtimeState.stockReservations.get(gatewayOrderId);
    if (!rsv || rsv.status !== 'reserved') return;
    for (const it of rsv.items) {
      const varKey = getStockKey(it.productId, it.variantId);
      const key = runtimeState.stockLedger.has(varKey) ? varKey : it.productId;
      const bucket = runtimeState.stockLedger.get(key);
      if (bucket) {
        bucket.reserved = Math.max(0, bucket.reserved - it.quantity);
      }
      await recordStockMovement(env, {
        productId: it.productId,
        variantId: it.variantId || null,
        delta: 0,
        previousQty: bucket?.available ?? null,
        newQty: bucket?.available ?? null,
        movementType: 'reservation_release',
        reason,
        referenceId: rsv.orderNumber,
        actorRole: 'system',
      });
    }
    rsv.status = 'released';
  });
}

export function buildPaymentSetupChecklist(env: Env) {
  const envReport = validateWorkerEnv(env);
  const cfg = detectGatewayConfig(env);
  const policy = resolvePaymentModePolicy(env);
  const rzpCred = detectRazorpayCredentials(env);
  const stripeCred = detectStripeCredentials(env);
  return {
    environment: envReport.environment,
    mode: cfg.mode,
    paymentMode: cfg.paymentMode,
    paymentEnvironment: cfg.paymentEnvironment,
    livePaymentsEnabled: cfg.livePaymentsEnabled,
    testCheckoutAllowed: cfg.testCheckoutAllowed,
    configError: cfg.configError,
    providerEnvironments: envReport.providerEnvironments,
    activeProvider: cfg.activeProvider,
    checks: {
      supabaseConfigured: envReport.configured.supabase,
      sessionSecretConfigured: envReport.configured.sessionSecret,
      turnstileConfigured: envReport.configured.turnstile,
      emailConfigured: isEmailConfigured(env),
      cronReconcileConfigured: true,
      paymentModeValid: policy.valid,
      r2BindingConfigured: envReport.configured.r2Binding,
      r2PublicBaseUrlConfigured: envReport.configured.r2PublicBaseUrl,
      r2Activated: envReport.configured.r2Activated,
      razorpayKeyId: Boolean(env.RAZORPAY_KEY_ID?.trim()),
      razorpayKeySecret: Boolean(env.RAZORPAY_KEY_SECRET?.trim()),
      razorpayValidKeyPrefix: rzpCred.environment === 'live' || rzpCred.environment === 'test',
      razorpayLiveCredentials: rzpCred.environment === 'live',
      razorpayWebhookSecret: Boolean(env.RAZORPAY_WEBHOOK_SECRET?.trim()),
      stripePublishableKey: Boolean(env.STRIPE_PUBLISHABLE_KEY?.trim()),
      stripeSecretKey: Boolean(env.STRIPE_SECRET_KEY?.trim()),
      stripeValidKeyPair: stripeCred.environment === 'live' || stripeCred.environment === 'test',
      stripeWebhookSecret: Boolean(env.STRIPE_WEBHOOK_SECRET?.trim()),
      cashfreeClientId: Boolean(env.CASHFREE_CLIENT_ID?.trim()),
      cashfreeClientSecret: Boolean(env.CASHFREE_CLIENT_SECRET?.trim()),
      cashfreeWebhookSecret: Boolean(env.CASHFREE_WEBHOOK_SECRET?.trim()),
      cashfreeProductionMode: env.CASHFREE_ENV === 'production',
      paypalLiveMode: (env.PAYPAL_ENV || '').trim().toLowerCase() === 'live',
    },
  };
}

/**
 * Reconciles stuck pending online payments, unknown/pending gateway refunds,
 * and due unresolved webhooks against Razorpay / PayPal / Stripe / Cashfree APIs,
 * and releases expired pending-payment stock reservations.
 */
export interface DuplicateCapturedPaymentResult {
  ok: boolean;
  duplicateDetected: true;
  primaryGatewayPaymentId: string;
  duplicateGatewayPaymentId: string;
  refundStatus: 'processed' | 'pending' | 'manual_reconciliation_required' | 'refund_outcome_unknown';
  gatewayRefundId: string | null;
  reconciliationId: string | null;
  amountSubunits: number;
  currency: string;
  detectedAt: string;
  refundedAt: string | null;
  error?: string;
}

/**
 * Handles the critical production edge case where TWO DISTINCT captured payments arrive
 * for the SAME internal order (e.g. double capture or retry capture across verify / webhook / reconcile).
 *
 * Guarantees:
 * - Never fulfills the order twice or deducts inventory twice.
 * - Never overwrites the order's primary `gatewayPaymentId`.
 * - Persists BOTH payment IDs durably in `payments` + `financial_reconciliation_records`.
 * - Automatically initiates an idempotent refund for the duplicate Razorpay payment when credentials
 *   are available, or records a tracked `manual_reconciliation_required` / `refund_outcome_unknown`
 *   state with refund ID, status, amount, and timestamps.
 */
export async function handleDuplicateCapturedPayment(
  env: Env,
  params: {
    order: Record<string, unknown>;
    provider: 'razorpay' | 'paypal' | 'stripe' | 'cashfree';
    duplicateGatewayPaymentId: string;
    gatewayOrderId: string | null;
    amountSubunits: number;
    currency: string;
    source: 'verify' | 'webhook' | 'reconcile';
    eventId?: string | null;
  },
): Promise<DuplicateCapturedPaymentResult> {
  const orderNumber = String(params.order.orderNumber || '').trim();
  const primaryGatewayPaymentId = String(params.order.gatewayPaymentId || '').trim();
  const duplicateGatewayPaymentId = params.duplicateGatewayPaymentId.trim();
  const currency = (params.currency || 'INR').trim().toUpperCase();
  const amountSubunits = Math.max(0, Math.round(params.amountSubunits || 0));
  const detectedAt = new Date().toISOString();

  return withKeyLock(`dup_capture:${orderNumber}:${duplicateGatewayPaymentId}`, async () => {
    // Check if we already recorded and refunded this exact duplicate payment
    const existingPayments = await listPaymentsForOrder(env, orderNumber);
    const alreadyRecorded = existingPayments.find(
      (p) => String(p.gatewayPaymentId || '').trim() === duplicateGatewayPaymentId,
    );
    const prevRaw =
      alreadyRecorded && alreadyRecorded.rawMeta && typeof alreadyRecorded.rawMeta === 'object'
        ? (alreadyRecorded.rawMeta as Record<string, unknown>)
        : null;
    if (
      alreadyRecorded &&
      prevRaw?.duplicateCaptured === true &&
      (prevRaw.duplicateRefundStatus === 'processed' || prevRaw.duplicateRefundStatus === 'pending')
    ) {
      return {
        ok: true,
        duplicateDetected: true as const,
        primaryGatewayPaymentId,
        duplicateGatewayPaymentId,
        refundStatus: prevRaw.duplicateRefundStatus as 'processed' | 'pending',
        gatewayRefundId: typeof prevRaw.duplicateGatewayRefundId === 'string' ? prevRaw.duplicateGatewayRefundId : null,
        reconciliationId: typeof prevRaw.reconciliationId === 'string' ? prevRaw.reconciliationId : null,
        amountSubunits,
        currency,
        detectedAt: typeof prevRaw.detectedAt === 'string' ? prevRaw.detectedAt : detectedAt,
        refundedAt: typeof prevRaw.refundedAt === 'string' ? prevRaw.refundedAt : null,
      };
    }

    let refundStatus: DuplicateCapturedPaymentResult['refundStatus'] = 'manual_reconciliation_required';
    let gatewayRefundId: string | null = null;
    let refundedAt: string | null = null;
    let refundError: string | undefined;

    if (
      params.provider === 'razorpay' &&
      duplicateGatewayPaymentId &&
      env.RAZORPAY_KEY_ID?.trim() &&
      env.RAZORPAY_KEY_SECRET?.trim()
    ) {
      try {
        const keyId = env.RAZORPAY_KEY_ID.trim();
        const keySecret = env.RAZORPAY_KEY_SECRET.trim();
        const idempHash = (await sha256Hex(`dup_refund:${orderNumber}:${duplicateGatewayPaymentId}`)).slice(0, 32);
        const rzpIdempHeader = `dup_${idempHash}`;
        const res = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(duplicateGatewayPaymentId)}/refund`,
          {
            method: 'POST',
            headers: {
              Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`,
              'Content-Type': 'application/json',
              'X-Refund-Idempotency': rzpIdempHeader,
            },
            body: JSON.stringify({
              ...(amountSubunits > 0 ? { amount: amountSubunits } : {}),
              notes: {
                order_number: orderNumber,
                duplicate_payment_refund: 'true',
                primary_payment_id: primaryGatewayPaymentId,
                duplicate_payment_id: duplicateGatewayPaymentId,
                source: params.source,
              },
              receipt: `dup_${orderNumber}`.slice(0, 40),
            }),
          },
        );
        const data = (await res.json().catch(() => null)) as {
          id?: string;
          status?: string;
          error?: { description?: string };
        } | null;
        const rfndId = typeof data?.id === 'string' && data.id.trim() ? data.id.trim() : null;
        const rfndState = typeof data?.status === 'string' ? data.status.trim().toLowerCase() : '';
        if (res.ok && rfndId) {
          gatewayRefundId = rfndId;
          if (rfndState === 'pending' || rfndState === 'created') {
            refundStatus = 'pending';
          } else if (rfndState === 'failed') {
            refundStatus = 'manual_reconciliation_required';
            refundError = data?.error?.description || 'Razorpay reported duplicate payment refund failed.';
          } else {
            refundStatus = 'processed';
            refundedAt = new Date().toISOString();
          }
        } else if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 409 && res.status !== 429) {
          refundStatus = 'manual_reconciliation_required';
          refundError = data?.error?.description || `Razorpay rejected duplicate refund (${res.status}).`;
        } else {
          refundStatus = 'refund_outcome_unknown';
          refundError = data?.error?.description || `Razorpay duplicate refund outcome unknown (${res.status}).`;
        }
      } catch (err) {
        refundStatus = 'refund_outcome_unknown';
        refundError = err instanceof Error ? err.message : 'Network error initiating duplicate payment refund.';
      }
    }

    let reconciliationId: string | null = null;
    const rawMeta = {
      duplicateCaptured: true,
      primaryGatewayPaymentId,
      duplicateGatewayPaymentId,
      duplicateRefundStatus: refundStatus,
      duplicateGatewayRefundId: gatewayRefundId,
      detectedAt,
      refundedAt,
      source: params.source,
      eventId: params.eventId || null,
      refundError: refundError || null,
    };

    if (isSupabaseConfigured(env)) {
      const rpcRes = await supabaseAdminFetch(env, 'rpc/record_duplicate_captured_payment_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_order_number: orderNumber,
          p_provider: params.provider,
          p_gateway_order_id: params.gatewayOrderId || null,
          p_duplicate_gateway_payment_id: duplicateGatewayPaymentId,
          p_amount_subunits: amountSubunits,
          p_currency: currency,
          p_refund_status: refundStatus,
          p_gateway_refund_id: gatewayRefundId,
          p_raw_meta: rawMeta,
        }),
      });
      if (rpcRes && rpcRes.ok) {
        const rows = (await rpcRes.json().catch(() => [])) as Array<{ reconciliation_id?: string | null }>;
        reconciliationId = rows?.[0]?.reconciliation_id || null;
      }
    } else {
      await upsertPaymentLedger(env, {
        orderId: typeof params.order.id === 'string' ? params.order.id : null,
        orderNumber,
        provider: params.provider,
        gatewayOrderId: params.gatewayOrderId || null,
        gatewayPaymentId: duplicateGatewayPaymentId,
        amountSubunits,
        currency,
        status: refundStatus === 'processed' ? 'refunded' : 'captured',
        rawMeta,
      });
      const rec = await upsertFinancialReconciliationRecord(env, {
        dedupKey: `duplicate_captured_payment:${params.provider}:${orderNumber}:${duplicateGatewayPaymentId}`,
        recordType: 'duplicate_captured_payment',
        status: refundStatus === 'processed' ? 'resolved' : 'open',
        orderNumber,
        provider: params.provider,
        gatewayRefundId,
        currency,
        minorUnits: amountSubunits,
        details: {
          primaryGatewayPaymentId,
          duplicateGatewayPaymentId,
          gatewayOrderId: params.gatewayOrderId || null,
          refundStatus,
          gatewayRefundId,
          amountSubunits,
          currency,
          detectedAt,
          refundedAt,
          source: params.source,
          eventId: params.eventId || null,
          refundError: refundError || null,
        },
      });
      reconciliationId = rec.record?.id || null;
    }

    await recordOrderEvent(env, {
      orderNumber,
      eventType: 'duplicate_captured_payment_detected',
      title:
        refundStatus === 'processed'
          ? `Duplicate captured payment (${duplicateGatewayPaymentId}) automatically refunded (${gatewayRefundId})`
          : `Duplicate captured payment (${duplicateGatewayPaymentId}) detected — status: ${refundStatus}`,
      details: {
        primaryGatewayPaymentId,
        duplicateGatewayPaymentId,
        gatewayOrderId: params.gatewayOrderId || null,
        refundStatus,
        gatewayRefundId,
        reconciliationId,
        amountSubunits,
        currency,
        detectedAt,
        refundedAt,
        source: params.source,
      },
      actorRole: 'system',
    });

    await recordAuditLog(env, {
      actorRole: 'system',
      action: 'duplicate_captured_payment_detected',
      entityType: 'payment',
      entityId: orderNumber,
      changes: {
        provider: params.provider,
        primaryGatewayPaymentId,
        duplicateGatewayPaymentId,
        refundStatus,
        gatewayRefundId,
        reconciliationId,
        amountSubunits,
        currency,
      },
    });

    await dispatchAdminAlertPush(env, {
      event: 'admin_refund_action',
      orderNumber,
      provider: params.provider,
      eventKeySuffix: `dup_capture:${duplicateGatewayPaymentId}`,
    });

    return {
      ok: true,
      duplicateDetected: true as const,
      primaryGatewayPaymentId,
      duplicateGatewayPaymentId,
      refundStatus,
      gatewayRefundId,
      reconciliationId,
      amountSubunits,
      currency,
      detectedAt,
      refundedAt,
      ...(refundError ? { error: refundError } : {}),
    };
  });
}

export interface SingleOrderReconcileResult {
  outcome: 'paid' | 'failed' | 'abandoned' | 'pending' | 'error';
  order: Record<string, unknown>;
  confirmedPaymentId?: string;
  duplicatePaymentsHandled?: DuplicateCapturedPaymentResult[];
  error?: string;
}

/**
 * Reconciles a single pending online-gateway order directly against the live gateway API.
 * Used by both scheduled `reconcilePendingPayments` AND on-demand customer order recovery
 * (`POST /api/payments/recover-status`, `POST /api/orders/lookup`, `GET /api/orders/:orderNumber`).
 *
 * CRITICAL SAFETY GUARANTEE:
 * - Never marks an order abandoned or releases its stock reservation unless the live gateway API
 *   call SUCCEEDED and confirmed zero captured AND zero authorized payments.
 * - If multiple distinct captured payments exist on the same gateway order, confirms with the first
 *   and immediately passes every additional captured payment through `handleDuplicateCapturedPayment`.
 */
export async function reconcileSinglePendingOrder(
  env: Env,
  order: Record<string, unknown>,
  options?: { allowAbandon?: boolean; abandonCutoffMs?: number },
): Promise<SingleOrderReconcileResult> {
  const orderNumber = String(order.orderNumber || '');
  const provider = String(order.paymentProvider || '').toLowerCase();
  const gatewayOrderId = String(order.gatewayOrderId || '').trim();
  const createdMs = Date.parse(String(order.createdAt || ''));
  const abandonCutoffMs = options?.abandonCutoffMs ?? Date.now() - 60 * 60 * 1000;
  const allowAbandon = Boolean(options?.allowAbandon);
  const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(order);

  if (String(order.paymentStatus || '').toLowerCase() !== 'pending') {
    return {
      outcome: PAID_OR_REFUNDED_ORDER_STATUSES.has(String(order.paymentStatus || ''))
        ? 'paid'
        : String(order.paymentStatus || '') === 'failed'
          ? 'failed'
          : 'pending',
      order,
    };
  }

  let gatewayOutcome: 'paid' | 'failed' | 'pending' = 'pending';
  let gatewayCheckSucceeded = false;
  let hasAuthorizedPayment = false;
  let confirmedPaymentId = '';
  const extraCapturedPayments: Array<{ id: string; amountSubunits: number; currency: string }> = [];

  try {
    if (provider === 'razorpay' && gatewayOrderId && env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET) {
      const auth = btoa(`${env.RAZORPAY_KEY_ID.trim()}:${env.RAZORPAY_KEY_SECRET.trim()}`);
      const res = await fetch(
        `https://api.razorpay.com/v1/orders/${encodeURIComponent(gatewayOrderId)}/payments`,
        { headers: { Authorization: `Basic ${auth}` } },
      );
      if (res.ok) {
        gatewayCheckSucceeded = true;
        const data = (await res.json()) as {
          items?: Array<{ id?: string; status?: string; amount?: number; currency?: string }>;
        };
        const items = Array.isArray(data.items) ? data.items : [];
        const capturedItems = items.filter((p) => p.status === 'captured' && typeof p.id === 'string' && p.id.trim());
        hasAuthorizedPayment = items.some((p) => p.status === 'authorized');

        if (capturedItems.length > 0) {
          gatewayOutcome = 'paid';
          confirmedPaymentId = capturedItems[0].id!.trim();
          const seen = new Set<string>([confirmedPaymentId]);
          for (const extra of capturedItems.slice(1)) {
            const extraId = extra.id!.trim();
            if (seen.has(extraId)) continue;
            seen.add(extraId);
            extraCapturedPayments.push({
              id: extraId,
              amountSubunits:
                typeof extra.amount === 'number' && Number.isFinite(extra.amount) && extra.amount > 0
                  ? Math.round(extra.amount)
                  : expectedSubunits,
              currency: String(extra.currency || expectedCurrency).toUpperCase(),
            });
          }
        } else if (!hasAuthorizedPayment && items.length > 0 && items.every((p) => p.status === 'failed')) {
          gatewayOutcome = 'failed';
        }
      }
    } else if (
      provider === 'paypal' &&
      gatewayOrderId &&
      env.PAYPAL_CLIENT_ID &&
      env.PAYPAL_CLIENT_SECRET
    ) {
      const ppAuth = await getPayPalAccessToken(env);
      if (ppAuth.ok) {
        const ppRes = await fetch(
          `${getPayPalApiBase(env)}/v2/checkout/orders/${encodeURIComponent(gatewayOrderId)}`,
          { headers: { Authorization: `Bearer ${ppAuth.token}` } },
        );
        if (ppRes.ok) {
          gatewayCheckSucceeded = true;
          const ppData = (await ppRes.json()) as {
            status?: string;
            purchase_units?: Array<{
              payments?: { captures?: Array<{ id?: string; status?: string }> };
            }>;
          };
          const captures = ppData.purchase_units?.[0]?.payments?.captures || [];
          const completedCap = captures.find((c) => c.status === 'COMPLETED');
          if (ppData.status === 'COMPLETED' || completedCap?.id) {
            gatewayOutcome = 'paid';
            confirmedPaymentId = completedCap?.id || gatewayOrderId;
          } else if (
            ppData.status === 'VOIDED' ||
            (captures.length > 0 && captures.every((c) => c.status === 'DECLINED' || c.status === 'FAILED'))
          ) {
            gatewayOutcome = 'failed';
          }
        }
      }
    } else if (provider === 'stripe' && gatewayOrderId && env.STRIPE_SECRET_KEY) {
      const endpoint = gatewayOrderId.startsWith('cs_')
        ? `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(gatewayOrderId)}`
        : `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(gatewayOrderId)}`;
      const res = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY.trim()}` },
      });
      if (res.ok) {
        gatewayCheckSucceeded = true;
        const data = (await res.json()) as {
          id?: string;
          status?: string;
          payment_status?: string;
          payment_intent?: string;
        };
        if (data.status === 'succeeded' || data.payment_status === 'paid') {
          gatewayOutcome = 'paid';
          confirmedPaymentId = String(data.payment_intent || data.id || gatewayOrderId);
        } else if (data.status === 'expired' || data.status === 'canceled') {
          gatewayOutcome = 'failed';
        }
      }
    } else if (
      provider === 'cashfree' &&
      gatewayOrderId &&
      env.CASHFREE_CLIENT_ID &&
      env.CASHFREE_CLIENT_SECRET
    ) {
      const baseUrl =
        env.CASHFREE_ENV === 'production'
          ? 'https://api.cashfree.com'
          : 'https://sandbox.cashfree.com';
      const res = await fetch(`${baseUrl}/pg/orders/${encodeURIComponent(gatewayOrderId)}`, {
        headers: {
          'x-client-id': env.CASHFREE_CLIENT_ID.trim(),
          'x-client-secret': env.CASHFREE_CLIENT_SECRET.trim(),
          'x-api-version': '2023-08-01',
        },
      });
      if (res.ok) {
        gatewayCheckSucceeded = true;
        const data = (await res.json()) as { order_status?: string; cf_order_id?: string };
        if (data.order_status === 'PAID') {
          gatewayOutcome = 'paid';
          confirmedPaymentId = String(data.cf_order_id || gatewayOrderId);
        } else if (data.order_status === 'EXPIRED' || data.order_status === 'TERMINATED') {
          gatewayOutcome = 'failed';
        }
      }
    }
  } catch {
    return {
      outcome: 'error',
      order,
      error: `Gateway check failed for ${orderNumber} (${provider}).`,
    };
  }

  if (gatewayOutcome === 'paid') {
    const updated: Record<string, unknown> = {
      ...order,
      status: 'confirmed_live',
      paymentStatus: 'paid',
      gatewayPaymentId: confirmedPaymentId || order.gatewayPaymentId,
      transactionRef: confirmedPaymentId || order.transactionRef,
      fulfillmentStatus:
        order.fulfillmentStatus === 'pending' ? 'confirmed' : order.fulfillmentStatus,
      updatedAt: new Date().toISOString(),
    };
    const updRes = await updateAuthoritativeOrder(env, updated);
    if (!updRes.ok) {
      return {
        outcome: 'error',
        order,
        error: `Failed to update reconciled order ${orderNumber}: ${updRes.error}`,
      };
    }
    await upsertPaymentLedger(env, {
      orderId: typeof order.id === 'string' ? order.id : null,
      orderNumber,
      provider,
      gatewayOrderId: gatewayOrderId || null,
      gatewayPaymentId: confirmedPaymentId || null,
      amountSubunits: expectedSubunits,
      currency: expectedCurrency,
      status: 'captured',
      rawMeta: { reconciled: true },
    });
    if (gatewayOrderId) {
      await commitStockReservationForPayment(env, gatewayOrderId);
      await deletePendingPaymentSession(env, gatewayOrderId);
    }
    await recordOrderEvent(env, {
      orderNumber,
      eventType: 'payment_reconciled_paid',
      title: `Payment reconciled & confirmed via ${provider}`,
      details: {
        provider,
        gatewayOrderId,
        confirmedPaymentId,
        currency: expectedCurrency,
        amountSubunits: expectedSubunits,
      },
      actorRole: 'system',
    });
    const customerObj = (order.customer || {}) as Record<string, unknown>;
    const customerEmail = String(customerObj.email || '').trim();
    const customerName = String(customerObj.fullName || 'Customer').trim();
    if (customerEmail) {
      await sendOrderNotification(env, 'payment_confirmed', customerEmail, {
        orderNumber,
        customerName,
        totalINR: Number(order.totalINR || 0),
        presentmentCurrency: expectedCurrency,
        presentmentAmountSubunits: expectedSubunits,
        trackingUrl: buildPublicTrackingUrl(env, orderNumber),
      });
    }
    await dispatchCustomerOrderPush(env, {
      event: 'payment_confirmed',
      userId: typeof order.userId === 'string' ? order.userId : null,
      orderNumber,
    });
    await dispatchAdminAlertPush(env, {
      event: 'admin_new_order',
      orderNumber,
      provider,
    });

    const duplicatePaymentsHandled: DuplicateCapturedPaymentResult[] = [];
    for (const extra of extraCapturedPayments) {
      const dupRes = await handleDuplicateCapturedPayment(env, {
        order: updated,
        provider: provider as 'razorpay' | 'paypal' | 'stripe' | 'cashfree',
        duplicateGatewayPaymentId: extra.id,
        gatewayOrderId: gatewayOrderId || null,
        amountSubunits: extra.amountSubunits,
        currency: extra.currency,
        source: 'reconcile',
      });
      duplicatePaymentsHandled.push(dupRes);
    }

    return {
      outcome: 'paid',
      order: updated,
      confirmedPaymentId,
      ...(duplicatePaymentsHandled.length > 0 ? { duplicatePaymentsHandled } : {}),
    };
  }

  // Only fail/abandon and release stock if gateway check SUCCEEDED and confirmed no captured or authorized payment!
  if (
    gatewayCheckSucceeded &&
    !hasAuthorizedPayment &&
    (gatewayOutcome === 'failed' ||
      (allowAbandon && Number.isFinite(createdMs) && createdMs < abandonCutoffMs))
  ) {
    const nextStatus: PaymentStatusValue = gatewayOutcome === 'failed' ? 'failed' : 'abandoned';
    const updated: Record<string, unknown> = {
      ...order,
      paymentStatus: nextStatus,
      fulfillmentStatus: 'cancelled',
      updatedAt: new Date().toISOString(),
    };
    const updRes = await updateAuthoritativeOrder(env, updated);
    if (!updRes.ok) {
      return {
        outcome: 'error',
        order,
        error: `Failed to mark ${orderNumber} ${nextStatus}: ${updRes.error}`,
      };
    }
    await upsertPaymentLedger(env, {
      orderId: typeof order.id === 'string' ? order.id : null,
      orderNumber,
      provider,
      gatewayOrderId: gatewayOrderId || null,
      amountSubunits: expectedSubunits,
      currency: expectedCurrency,
      status: gatewayOutcome === 'failed' ? 'failed' : 'cancelled',
      failureCode: gatewayOutcome === 'failed' ? 'GATEWAY_FAILED' : 'SESSION_ABANDONED',
      failureReason:
        gatewayOutcome === 'failed'
          ? 'Payment failed at gateway'
          : 'Checkout payment session expired without capture',
    });
    if (gatewayOrderId) {
      await releaseStockReservationForPayment(env, gatewayOrderId, `Reconciled as ${nextStatus}`);
      await deletePendingPaymentSession(env, gatewayOrderId);
    }
    await recordOrderEvent(env, {
      orderNumber,
      eventType: `payment_reconciled_${nextStatus}`,
      title: `Stale pending payment marked ${nextStatus} during reconciliation`,
      details: { provider, gatewayOrderId },
      actorRole: 'system',
    });
    return { outcome: nextStatus, order: updated };
  }

  return { outcome: 'pending', order };
}

/**
 * Payment & Refund Reconciliation Engine (invoked by Cloudflare Cron Trigger & Admin Action).
 * Reconciles stale/expired pending orders against live gateway APIs FIRST, then safely releases
 * only verified-unpaid expired stock reservations, reconciles unknown/pending refunds, and replays
 * due unresolved webhooks.
 */
export async function reconcilePendingPayments(env: Env): Promise<{
  checkedCount: number;
  confirmedPaidCount: number;
  markedAbandonedCount: number;
  releasedReservationsCount: number;
  reconciledRefundsCount: number;
  resolvedWebhooksCount: number;
  errors: string[];
  ranAt: string;
}> {
  const ranAt = new Date().toISOString();
  const errors: string[] = [];
  let checkedCount = 0;
  let confirmedPaidCount = 0;
  let markedAbandonedCount = 0;
  let releasedReservationsCount = 0;
  let reconciledRefundsCount = 0;
  let resolvedWebhooksCount = 0;

  cleanupExpiredPaymentSessions();

  // 1. Fetch stale pending online payment orders (> 15 min old OR with an already-expired stock reservation)
  // CRITICAL: Always reconcile pending orders with Razorpay/gateways BEFORE releasing expired reservations!
  const cutoffIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const abandonCutoffMs = Date.now() - 60 * 60 * 1000;
  const staleOrders: Array<Record<string, unknown>> = [];
  const seenOrderNumbers = new Set<string>();

  if (isSupabaseConfigured(env)) {
    try {
      const res = await supabaseAdminFetch(
        env,
        `orders?payment_status=eq.pending&payment_provider=in.(razorpay,paypal,stripe,cashfree)&created_at=lt.${encodeURIComponent(
          cutoffIso,
        )}&select=id,order_number,payment_provider,gateway_order_id,total_inr,currency,payment_currency,provider_currency,provider_amount_subunits,payment_status,fulfillment_status,refunded_inr,updated_at,payload,created_at&limit=50`,
        { method: 'GET' },
      );
      if (res && res.ok) {
        const rows = (await res.json()) as Array<{
          id?: string;
          order_number: string;
          payment_provider: string;
          gateway_order_id?: string | null;
          total_inr?: number;
          currency?: string | null;
          payment_currency?: string | null;
          provider_currency?: string | null;
          provider_amount_subunits?: number | null;
          payment_status?: string | null;
          fulfillment_status?: string | null;
          refunded_inr?: number | null;
          updated_at?: string | null;
          payload: Record<string, unknown>;
          created_at: string;
        }>;
        for (const r of rows) {
          if (r.payload && typeof r.payload === 'object') {
            const ordNum = String(r.payload.orderNumber || r.order_number || '');
            if (!ordNum || seenOrderNumbers.has(ordNum)) continue;
            seenOrderNumbers.add(ordNum);
            staleOrders.push(attachBaseline({
              ...r.payload,
              id: r.id,
              paymentStatus: r.payment_status ?? r.payload.paymentStatus,
              fulfillmentStatus: r.fulfillment_status ?? r.payload.fulfillmentStatus,
              refundedINR: Number(r.refunded_inr ?? r.payload.refundedINR ?? 0),
              orderNumber: ordNum,
              paymentProvider: r.payload.paymentProvider || r.payment_provider,
              gatewayOrderId: r.gateway_order_id || r.payload.gatewayOrderId,
              totalINR: Number(r.total_inr ?? r.payload.totalINR ?? 0),
              currency: r.currency || r.payload.currency || 'INR',
              paymentCurrency: r.payment_currency || r.payload.paymentCurrency || r.currency || 'INR',
              providerCurrency: r.provider_currency || r.payload.providerCurrency || r.currency || 'INR',
              providerAmountSubunits:
                typeof r.provider_amount_subunits === 'number'
                  ? r.provider_amount_subunits
                  : r.payload.providerAmountSubunits,
              createdAt: r.payload.createdAt || r.created_at,
            }, r.updated_at));
          }
        }
      }
    } catch {
      errors.push('Failed to query pending orders from Supabase.');
    }
  } else {
    const nowMs = Date.now();
    const cutoffMs = Date.parse(cutoffIso);
    const expiredReservedOrderNumbers = new Set<string>();
    for (const rsv of runtimeState.stockReservations.values()) {
      if (rsv.status === 'reserved' && rsv.expiresAt < nowMs) {
        expiredReservedOrderNumbers.add(rsv.orderNumber);
      }
    }
    for (const o of runtimeState.orders) {
      const ordNum = String(o.orderNumber || '');
      const prov = String(o.paymentProvider || '').toLowerCase();
      const createdMs = Date.parse(String(o.createdAt || ''));
      const isPendingOnline =
        String(o.paymentStatus || '') === 'pending' &&
        ONLINE_RESERVATION_PROVIDERS.has(prov);
      const isStale = Number.isFinite(createdMs) && createdMs < cutoffMs;
      const hasExpiredReservation = expiredReservedOrderNumbers.has(ordNum);
      if (isPendingOnline && (isStale || hasExpiredReservation) && !seenOrderNumbers.has(ordNum)) {
        seenOrderNumbers.add(ordNum);
        staleOrders.push(o);
      }
    }
  }

  // 2. Reconcile each pending order against its live gateway API BEFORE releasing expired stock
  for (const order of staleOrders) {
    checkedCount += 1;
    const rec = await reconcileSinglePendingOrder(env, order, {
      allowAbandon: true,
      abandonCutoffMs,
    });
    if (rec.outcome === 'paid') {
      confirmedPaidCount += 1;
    } else if (rec.outcome === 'failed' || rec.outcome === 'abandoned') {
      markedAbandonedCount += 1;
    } else if (rec.outcome === 'error' && rec.error) {
      errors.push(rec.error);
    }
  }

  // 3. Safely release ONLY verified-unpaid expired stock reservations AFTER gateway reconciliation
  if (isSupabaseConfigured(env)) {
    try {
      const releaseRes = await supabaseAdminFetch(env, 'rpc/release_expired_stock_reservations', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (releaseRes && releaseRes.ok) {
        const val = await releaseRes.json();
        if (typeof val === 'number') {
          releasedReservationsCount = val;
        }
      }
    } catch {
      errors.push('Could not run expired reservation release RPC.');
    }
  } else {
    await withKeyLock('inventory:global', async () => {
      const nowMs = Date.now();
      for (const rsv of runtimeState.stockReservations.values()) {
        if (rsv.status === 'reserved' && rsv.expiresAt < nowMs) {
          if (!isLocalReservationSafeToAutoExpire(rsv.orderNumber)) {
            continue;
          }
          rsv.status = 'expired';
          for (const it of rsv.items) {
            const varKey = getStockKey(it.productId, it.variantId);
            const key = runtimeState.stockLedger.has(varKey) ? varKey : it.productId;
            const bucket = runtimeState.stockLedger.get(key);
            if (bucket) {
              bucket.reserved = Math.max(0, bucket.reserved - it.quantity);
            }
          }
          releasedReservationsCount += 1;
        }
      }
    });
  }

  // 4. Reconcile `unknown` (immediate) and stale `pending` (> 60s) gateway refunds
  // Phase 8: Never auto-reconcile or release HELD reservations (`status = 'unknown'` with `heldForReview = true`).
  const isHeldRefundReservation = (rec: { status?: string; rawMeta?: Record<string, unknown> | null }): boolean => {
    if (rec.status !== 'unknown') return false;
    const raw = rec.rawMeta && typeof rec.rawMeta === 'object' ? rec.rawMeta : null;
    if (!raw) return false;
    return raw.heldForReview === true || String(raw.heldForReview || '').toLowerCase() === 'true';
  };

  const pendingRefundCutoffIso = new Date(Date.now() - 60 * 1000).toISOString();
  const pendingRefundCutoffMs = Date.parse(pendingRefundCutoffIso);
  const dueRefunds: OrderRefundRecord[] = [];

  if (isSupabaseConfigured(env)) {
    try {
      const refRes = await supabaseAdminFetch(
        env,
        `order_refunds?or=(status.eq.unknown,and(status.eq.pending,updated_at.lt.${encodeURIComponent(
          pendingRefundCutoffIso,
        )}))&select=id,order_number,provider,gateway_refund_id,amount_inr,refund_currency,refund_amount_subunits,idempotency_key,reason,status,error_message,actor_user_id,raw_meta,created_at,updated_at&limit=50`,
        { method: 'GET' },
      );
      if (refRes && refRes.ok) {
        const rows = (await refRes.json()) as Array<Record<string, unknown>>;
        for (const r of rows) {
          if (String(r.status || '') === 'merged') continue;
          const rawMeta =
            r.raw_meta && typeof r.raw_meta === 'object' && !Array.isArray(r.raw_meta)
              ? (r.raw_meta as Record<string, unknown>)
              : undefined;
          const mapped: OrderRefundRecord = {
            id: String(r.id),
            orderNumber: String(r.order_number || ''),
            provider: String(r.provider || 'razorpay'),
            gatewayRefundId: r.gateway_refund_id ? String(r.gateway_refund_id).trim() : null,
            amountINR: Number(r.amount_inr || 0),
            refundCurrency: String(r.refund_currency || 'INR').toUpperCase(),
            refundAmountSubunits: Number(r.refund_amount_subunits || 0),
            idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : null,
            reason: String(r.reason || ''),
            status: (r.status as OrderRefundRecord['status']) || 'unknown',
            errorMessage: r.error_message ? String(r.error_message) : null,
            actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
            rawMeta,
            createdAt: String(r.created_at || ranAt),
            updatedAt: String(r.updated_at || r.created_at || ranAt),
          };
          // Preserve held reservations strictly for admin review via resolve_held_refund_reservation
          if (isHeldRefundReservation(mapped)) continue;
          dueRefunds.push(mapped);
        }
      }
    } catch {
      errors.push('Failed to query unknown/pending refunds from Supabase.');
    }
  } else {
    for (const r of runtimeState.orderRefunds) {
      if (r.status === 'merged') continue;
      if (isHeldRefundReservation(r)) continue;
      if (r.status === 'unknown') {
        dueRefunds.push(r);
      } else if (r.status === 'pending') {
        const updatedMs = Date.parse(r.updatedAt || r.createdAt || '');
        if (!Number.isFinite(updatedMs) || updatedMs <= pendingRefundCutoffMs) {
          dueRefunds.push(r);
        }
      }
    }
  }

  // F3 + Phase 8: Track gateway_refund_id values already linked across BOTH order_refunds and
  // provider_refund_ledger (and across this reconciliation run) so one gateway refund ID can
  // never be attributed to multiple refund operations.
  const linkedGatewayIdsByOrder = new Map<string, Set<string>>();
  const claimedGatewayPairsInRun = new Set<string>();
  async function getLinkedGatewayIdsForOrder(orderNum: string, excludeRefundId: string): Promise<Set<string>> {
    let set = linkedGatewayIdsByOrder.get(orderNum);
    if (!set) {
      set = new Set<string>();
      if (isSupabaseConfigured(env)) {
        const res = await supabaseAdminFetch(
          env,
          `order_refunds?order_number=eq.${encodeURIComponent(orderNum)}&gateway_refund_id=not.is.null&select=id,gateway_refund_id,status&limit=100`,
          { method: 'GET' },
        );
        if (res && res.ok) {
          const rows = (await res.json().catch(() => [])) as Array<{
            id?: string;
            gateway_refund_id?: string | null;
            status?: string | null;
          }>;
          for (const row of rows) {
            if (row.status !== 'merged' && row.gateway_refund_id && row.id !== excludeRefundId) {
              set.add(String(row.gateway_refund_id).trim());
            }
          }
        }
        try {
          const prRes = await supabaseAdminFetch(
            env,
            `provider_refund_ledger?order_number=eq.${encodeURIComponent(orderNum)}&select=gateway_refund_id&limit=100`,
            { method: 'GET' },
          );
          if (prRes && prRes.ok) {
            const prRows = (await prRes.json().catch(() => [])) as Array<{ gateway_refund_id?: string | null }>;
            if (Array.isArray(prRows)) {
              for (const row of prRows) {
                if (row.gateway_refund_id) set.add(String(row.gateway_refund_id).trim());
              }
            }
          }
        } catch {
          // Best-effort supplementary read
        }
      } else {
        for (const r of runtimeState.orderRefunds) {
          if (r.status !== 'merged' && r.orderNumber === orderNum && r.gatewayRefundId && r.id !== excludeRefundId) {
            set.add(String(r.gatewayRefundId).trim());
          }
        }
        for (const pl of runtimeState.providerRefundLedger) {
          if (pl.orderNumber === orderNum && pl.gatewayRefundId) {
            set.add(String(pl.gatewayRefundId).trim());
          }
        }
      }
      linkedGatewayIdsByOrder.set(orderNum, set);
    }
    return set;
  }

  const GATEWAY_COLLISION_CODES = new Set([
    'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
    'DUPLICATE_GATEWAY_REFUND_ID',
    'GATEWAY_REFUND_ID_MISMATCH',
    'GATEWAY_REFUND_LEDGER_CONFLICT',
    'GATEWAY_REFUND_AMOUNT_MISMATCH',
    'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION',
  ]);

  for (const ref of dueRefunds) {
    if (!ref.orderNumber) continue;
    if (isHeldRefundReservation(ref)) continue;
    const match = await findOrderByNumber(env, ref.orderNumber);
    if (!match) continue;
    const provider = String(ref.provider || match.paymentProvider || '').trim().toLowerCase();
    const gatewayOrderId = String(match.gatewayOrderId || '').trim();
    const gatewayPaymentId = String(match.gatewayPaymentId || '').trim();
    const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
    const refCurrency = String(ref.refundCurrency || expectedCurrency).trim().toUpperCase();
    const refSubunits = Number(ref.refundAmountSubunits || 0);
    const linkedGatewayIds = await getLinkedGatewayIdsForOrder(ref.orderNumber, ref.id);

    let resolvedStatus: 'processed' | 'failed' | null = null;
    let resolvedGatewayRefundId: string | null = ref.gatewayRefundId ? String(ref.gatewayRefundId).trim() : null;
    let resolvedError: string | null = null;
    let discoveredPendingGatewayId: string | null = null;
    let referenceMismatchReason: string | null = null;
    let ambiguousListCandidateIds: string[] | null = null;

    const isGatewayIdClaimed = (gwId: string): boolean =>
      linkedGatewayIds.has(gwId) || claimedGatewayPairsInRun.has(`${provider}:${gwId}`);

    try {
      if (provider === 'razorpay' && env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET) {
        const auth = btoa(`${env.RAZORPAY_KEY_ID.trim()}:${env.RAZORPAY_KEY_SECRET.trim()}`);
        if (resolvedGatewayRefundId) {
          const rRes = await fetch(
            `https://api.razorpay.com/v1/refunds/${encodeURIComponent(resolvedGatewayRefundId)}`,
            { headers: { Authorization: `Basic ${auth}` } },
          );
          if (rRes.ok) {
            const item = (await rRes.json()) as {
              id?: string;
              status?: string;
              payment_id?: string;
              amount?: number;
              currency?: string;
              notes?: Record<string, unknown>;
            };
            const returnedId = item.id ? String(item.id).trim() : resolvedGatewayRefundId;
            if (returnedId !== resolvedGatewayRefundId) {
              referenceMismatchReason = `Razorpay refund ID mismatch (expected ${resolvedGatewayRefundId}, got ${returnedId}).`;
            } else if (item.payment_id && gatewayPaymentId && String(item.payment_id).trim() !== gatewayPaymentId) {
              referenceMismatchReason = `Razorpay refund payment_id ${item.payment_id} does not match order payment ${gatewayPaymentId}.`;
            } else if (
              item.notes?.order_number &&
              String(item.notes.order_number).trim() !== ref.orderNumber
            ) {
              referenceMismatchReason = `Razorpay refund notes.order_number ${String(item.notes.order_number)} does not match ${ref.orderNumber}.`;
            } else if (item.currency && String(item.currency).trim().toUpperCase() !== refCurrency) {
              referenceMismatchReason = `Razorpay refund currency ${item.currency} does not match ${refCurrency}.`;
            } else if (
              typeof item.amount === 'number' &&
              Number.isFinite(item.amount) &&
              refSubunits > 0 &&
              Number(item.amount) !== refSubunits
            ) {
              referenceMismatchReason = `Razorpay refund amount ${item.amount} does not match reserved ${refSubunits}.`;
            } else if (item.status === 'processed') {
              resolvedStatus = 'processed';
              resolvedGatewayRefundId = returnedId;
            } else if (item.status === 'failed') {
              resolvedStatus = 'failed';
              resolvedError = 'Razorpay reported refund failed during reconciliation.';
            }
          }
        } else if (gatewayPaymentId) {
          const listRes = await fetch(
            `https://api.razorpay.com/v1/payments/${encodeURIComponent(gatewayPaymentId)}/refunds?count=100`,
            { headers: { Authorization: `Basic ${auth}` } },
          );
          if (listRes.ok) {
            const data = (await listRes.json()) as {
              items?: Array<{
                id?: string;
                status?: string;
                payment_id?: string;
                amount?: number;
                currency?: string;
                receipt?: string;
                notes?: Record<string, unknown>;
              }>;
            };
            const items = (Array.isArray(data.items) ? data.items : []).filter((item) => {
              const id = item.id ? String(item.id).trim() : '';
              if (id && isGatewayIdClaimed(id)) return false;
              if (item.payment_id && String(item.payment_id).trim() !== gatewayPaymentId) return false;
              return true;
            });
            const receiptKey = (ref.idempotencyKey || ref.id).slice(0, 40);
            const exactById = items.find((item) => item.notes?.refund_record_id === ref.id);
            const exactByReceipt = !exactById
              ? items.find((item) => Boolean(ref.idempotencyKey) && item.receipt === receiptKey)
              : undefined;
            const fallbackMatches =
              !exactById && !exactByReceipt
                ? items.filter(
                    (item) =>
                      Number(item.amount) === refSubunits &&
                      (!item.currency || String(item.currency).trim().toUpperCase() === refCurrency) &&
                      item.notes?.order_number === ref.orderNumber,
                  )
                : [];
            if (!exactById && !exactByReceipt && fallbackMatches.length > 1) {
              ambiguousListCandidateIds = fallbackMatches
                .map((item) => (item.id ? String(item.id).trim() : ''))
                .filter(Boolean);
            }
            const matched =
              exactById ||
              exactByReceipt ||
              (fallbackMatches.length === 1 ? fallbackMatches[0] : undefined);
            if (matched) {
              const matchedId = matched.id ? String(matched.id).trim() : null;
              if (matchedId) {
                resolvedGatewayRefundId = matchedId;
                linkedGatewayIds.add(matchedId);
                claimedGatewayPairsInRun.add(`${provider}:${matchedId}`);
              }
              if (matched.status === 'processed') {
                resolvedStatus = 'processed';
              } else if (matched.status === 'failed') {
                resolvedStatus = 'failed';
                resolvedError = 'Razorpay reported refund failed during reconciliation.';
              } else if (matched.status === 'pending' && matchedId) {
                discoveredPendingGatewayId = matchedId;
              }
            }
          }
        }
      } else if (provider === 'stripe' && env.STRIPE_SECRET_KEY) {
        const stripeSecret = env.STRIPE_SECRET_KEY.trim();
        if (resolvedGatewayRefundId) {
          const sRes = await fetch(
            `https://api.stripe.com/v1/refunds/${encodeURIComponent(resolvedGatewayRefundId)}`,
            { headers: { Authorization: `Bearer ${stripeSecret}` } },
          );
          if (sRes.ok) {
            const item = (await sRes.json()) as {
              id?: string;
              status?: string;
              payment_intent?: string;
              amount?: number;
              currency?: string;
              failure_reason?: string;
              metadata?: Record<string, unknown>;
            };
            const returnedId = item.id ? String(item.id).trim() : resolvedGatewayRefundId;
            if (returnedId !== resolvedGatewayRefundId) {
              referenceMismatchReason = `Stripe refund ID mismatch (expected ${resolvedGatewayRefundId}, got ${returnedId}).`;
            } else if (
              item.payment_intent &&
              gatewayPaymentId &&
              String(item.payment_intent).trim() !== gatewayPaymentId
            ) {
              referenceMismatchReason = `Stripe refund payment_intent ${item.payment_intent} does not match order payment ${gatewayPaymentId}.`;
            } else if (
              item.metadata?.order_number &&
              String(item.metadata.order_number).trim() !== ref.orderNumber
            ) {
              referenceMismatchReason = `Stripe refund metadata.order_number ${String(item.metadata.order_number)} does not match ${ref.orderNumber}.`;
            } else if (item.currency && String(item.currency).trim().toUpperCase() !== refCurrency) {
              referenceMismatchReason = `Stripe refund currency ${item.currency} does not match ${refCurrency}.`;
            } else if (
              typeof item.amount === 'number' &&
              Number.isFinite(item.amount) &&
              refSubunits > 0 &&
              Number(item.amount) !== refSubunits
            ) {
              referenceMismatchReason = `Stripe refund amount ${item.amount} does not match reserved ${refSubunits}.`;
            } else if (item.status === 'succeeded') {
              resolvedStatus = 'processed';
            } else if (item.status === 'failed' || item.status === 'canceled') {
              resolvedStatus = 'failed';
              resolvedError = item.failure_reason || `Stripe refund ${item.status}`;
            }
          }
        } else if (gatewayPaymentId) {
          const sList = await fetch(
            `https://api.stripe.com/v1/refunds?payment_intent=${encodeURIComponent(gatewayPaymentId)}&limit=100`,
            { headers: { Authorization: `Bearer ${stripeSecret}` } },
          );
          if (sList.ok) {
            const data = (await sList.json()) as {
              data?: Array<{
                id?: string;
                status?: string;
                payment_intent?: string;
                amount?: number;
                currency?: string;
                failure_reason?: string;
                metadata?: Record<string, unknown>;
              }>;
            };
            const candidates = (data.data || []).filter((item) => {
              const id = item.id ? String(item.id).trim() : '';
              if (id && isGatewayIdClaimed(id)) return false;
              if (item.payment_intent && String(item.payment_intent).trim() !== gatewayPaymentId) return false;
              return true;
            });
            const exactById = candidates.find((item) => item.metadata?.refund_record_id === ref.id);
            const fallbackMatches = !exactById
              ? candidates.filter(
                  (item) =>
                    Number(item.amount) === refSubunits &&
                    (!item.currency || String(item.currency).trim().toUpperCase() === refCurrency) &&
                    item.metadata?.order_number === ref.orderNumber,
                )
              : [];
            if (!exactById && fallbackMatches.length > 1) {
              ambiguousListCandidateIds = fallbackMatches
                .map((item) => (item.id ? String(item.id).trim() : ''))
                .filter(Boolean);
            }
            const matched = exactById || (fallbackMatches.length === 1 ? fallbackMatches[0] : undefined);
            if (matched) {
              const matchedId = matched.id ? String(matched.id).trim() : null;
              if (matchedId) {
                resolvedGatewayRefundId = matchedId;
                linkedGatewayIds.add(matchedId);
                claimedGatewayPairsInRun.add(`${provider}:${matchedId}`);
              }
              if (matched.status === 'succeeded') {
                resolvedStatus = 'processed';
              } else if (matched.status === 'failed' || matched.status === 'canceled') {
                resolvedStatus = 'failed';
                resolvedError = matched.failure_reason || `Stripe refund ${matched.status}`;
              } else if (matched.status === 'pending' && matchedId) {
                discoveredPendingGatewayId = matchedId;
              }
            }
          }
        }
      } else if (provider === 'paypal' && env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET) {
        const ppAuth = await getPayPalAccessToken(env);
        if (ppAuth.ok) {
          if (resolvedGatewayRefundId) {
            const ppRefRes = await fetch(
              `${getPayPalApiBase(env)}/v2/payments/refunds/${encodeURIComponent(resolvedGatewayRefundId)}`,
              { headers: { Authorization: `Bearer ${ppAuth.token}` } },
            );
            if (ppRefRes.ok) {
              const item = (await ppRefRes.json()) as {
                id?: string;
                status?: string;
                amount?: { value?: string; currency_code?: string };
                links?: Array<{ rel?: string; href?: string }>;
              };
              const returnedId = item.id ? String(item.id).trim() : resolvedGatewayRefundId;
              const upLinkHref =
                Array.isArray(item.links)
                  ? item.links.find((l) => l.rel === 'up' && typeof l.href === 'string')?.href || ''
                  : '';
              const ppCur = item.amount?.currency_code
                ? String(item.amount.currency_code).trim().toUpperCase()
                : null;
              const ppSub =
                ppCur && isSupportedCurrency(ppCur) && item.amount?.value
                  ? majorToMinorUnits(Number(item.amount.value), ppCur)
                  : null;
              if (returnedId !== resolvedGatewayRefundId) {
                referenceMismatchReason = `PayPal refund ID mismatch (expected ${resolvedGatewayRefundId}, got ${returnedId}).`;
              } else if (upLinkHref && gatewayPaymentId && !upLinkHref.includes(gatewayPaymentId)) {
                referenceMismatchReason = `PayPal refund parent capture link does not match order capture ${gatewayPaymentId}.`;
              } else if (ppCur && ppCur !== refCurrency) {
                referenceMismatchReason = `PayPal refund currency ${ppCur} does not match ${refCurrency}.`;
              } else if (ppSub !== null && refSubunits > 0 && ppSub !== refSubunits) {
                referenceMismatchReason = `PayPal refund amount ${ppSub} does not match reserved ${refSubunits}.`;
              } else if (item.status === 'COMPLETED') {
                resolvedStatus = 'processed';
              } else if (item.status === 'CANCELLED' || item.status === 'FAILED') {
                resolvedStatus = 'failed';
                resolvedError = `PayPal refund ${item.status}`;
              }
            }
          } else if (gatewayOrderId) {
            const ppOrdRes = await fetch(
              `${getPayPalApiBase(env)}/v2/checkout/orders/${encodeURIComponent(gatewayOrderId)}`,
              { headers: { Authorization: `Bearer ${ppAuth.token}` } },
            );
            if (ppOrdRes.ok) {
              const ordData = (await ppOrdRes.json()) as {
                purchase_units?: Array<{
                  payments?: {
                    refunds?: Array<{
                      id?: string;
                      status?: string;
                      amount?: { value?: string; currency_code?: string };
                    }>;
                  };
                }>;
              };
              const refunds = (ordData.purchase_units?.[0]?.payments?.refunds || []).filter((rItem) => {
                const id = rItem.id ? String(rItem.id).trim() : '';
                return !id || !isGatewayIdClaimed(id);
              });
              const fallbackMatches = refunds.filter((rItem) => {
                const cur = String(rItem.amount?.currency_code || expectedCurrency).toUpperCase();
                const sub =
                  isSupportedCurrency(cur) && rItem.amount?.value
                    ? majorToMinorUnits(Number(rItem.amount.value), cur)
                    : 0;
                return cur === refCurrency && sub === refSubunits;
              });
              if (fallbackMatches.length > 1) {
                ambiguousListCandidateIds = fallbackMatches
                  .map((rItem) => (rItem.id ? String(rItem.id).trim() : ''))
                  .filter(Boolean);
              }
              const matched = fallbackMatches.length === 1 ? fallbackMatches[0] : undefined;
              if (matched) {
                const matchedId = matched.id ? String(matched.id).trim() : null;
                if (matchedId) {
                  resolvedGatewayRefundId = matchedId;
                  linkedGatewayIds.add(matchedId);
                  claimedGatewayPairsInRun.add(`${provider}:${matchedId}`);
                }
                if (matched.status === 'COMPLETED') {
                  resolvedStatus = 'processed';
                } else if (matched.status === 'CANCELLED' || matched.status === 'FAILED') {
                  resolvedStatus = 'failed';
                  resolvedError = `PayPal refund ${matched.status}`;
                } else if (matched.status === 'PENDING' && matchedId) {
                  discoveredPendingGatewayId = matchedId;
                }
              }
            }
          }
        }
      } else if (provider === 'cashfree' && gatewayOrderId && env.CASHFREE_CLIENT_ID && env.CASHFREE_CLIENT_SECRET) {
        const baseUrl =
          env.CASHFREE_ENV === 'production'
            ? 'https://api.cashfree.com'
            : 'https://sandbox.cashfree.com';
        const lookupId = (resolvedGatewayRefundId || ref.idempotencyKey || ref.id).slice(0, 40);
        const cfRes = await fetch(
          `${baseUrl}/pg/orders/${encodeURIComponent(gatewayOrderId)}/refunds/${encodeURIComponent(lookupId)}`,
          {
            headers: {
              'x-client-id': env.CASHFREE_CLIENT_ID.trim(),
              'x-client-secret': env.CASHFREE_CLIENT_SECRET.trim(),
              'x-api-version': '2023-08-01',
            },
          },
        );
        if (cfRes.ok) {
          const cfData = (await cfRes.json()) as {
            cf_refund_id?: string;
            refund_id?: string;
            order_id?: string;
            refund_currency?: string;
            refund_amount?: number;
            refund_status?: string;
          };
          const cfGwId = cfData.cf_refund_id ? String(cfData.cf_refund_id).trim() : resolvedGatewayRefundId;
          const cfCur = cfData.refund_currency ? String(cfData.refund_currency).trim().toUpperCase() : null;
          const cfSub =
            typeof cfData.refund_amount === 'number' && Number.isFinite(cfData.refund_amount)
              ? majorToMinorUnits(
                  cfData.refund_amount,
                  (cfCur && isSupportedCurrency(cfCur) ? cfCur : 'INR') as SupportedCurrencyCode,
                )
              : null;
          if (cfData.order_id && String(cfData.order_id).trim() !== gatewayOrderId) {
            referenceMismatchReason = `Cashfree refund order_id ${cfData.order_id} does not match ${gatewayOrderId}.`;
          } else if (cfCur && cfCur !== refCurrency) {
            referenceMismatchReason = `Cashfree refund currency ${cfCur} does not match ${refCurrency}.`;
          } else if (cfSub !== null && refSubunits > 0 && cfSub !== refSubunits) {
            referenceMismatchReason = `Cashfree refund amount ${cfSub} does not match reserved ${refSubunits}.`;
          } else if (
            resolvedGatewayRefundId &&
            cfGwId &&
            cfGwId !== resolvedGatewayRefundId &&
            cfData.refund_id !== resolvedGatewayRefundId
          ) {
            referenceMismatchReason = `Cashfree refund ID mismatch (expected ${resolvedGatewayRefundId}, got ${cfGwId}).`;
          } else {
            resolvedGatewayRefundId = cfGwId;
            if (cfGwId) {
              linkedGatewayIds.add(cfGwId);
              claimedGatewayPairsInRun.add(`${provider}:${cfGwId}`);
            }
            if (cfData.refund_status === 'SUCCESS') {
              resolvedStatus = 'processed';
            } else if (cfData.refund_status === 'CANCELLED') {
              resolvedStatus = 'failed';
              resolvedError = 'Cashfree refund cancelled.';
            }
          }
        }
      }
    } catch {
      errors.push(`Refund reconciliation lookup failed for ${ref.orderNumber} (${provider}).`);
      const refUpdatedMs = Date.parse(ref.updatedAt || ref.createdAt || '');
      const isStale15m = Number.isFinite(refUpdatedMs) && Date.now() - refUpdatedMs >= 15 * 60_000;
      if (ref.status === 'unknown' || isStale15m) {
        await upsertFinancialReconciliationRecord(env, {
          dedupKey: `stale_refund:${ref.id}:${ref.orderNumber}`,
          recordType: 'stale_refund_unmatched',
          status: 'open',
          orderNumber: ref.orderNumber,
          provider,
          gatewayRefundId: ref.gatewayRefundId || null,
          refundId: ref.id,
          currency: refCurrency,
          minorUnits: refSubunits || Math.round((Number(ref.amountINR) || 0) * 100),
          observedINR: Number(ref.amountINR) || 0,
          details: {
            source: 'reconcilePendingPayments',
            refundStatus: ref.status,
            reason: 'Gateway refund lookup failed during reconciliation',
          },
        });
      }
      continue;
    }

    if (referenceMismatchReason) {
      errors.push(`Skipped reconciled refund ${ref.id}: ${referenceMismatchReason}`);
      await upsertFinancialReconciliationRecord(env, {
        dedupKey: `gw_ref_mismatch:${provider}:${resolvedGatewayRefundId || ref.id}:${ref.orderNumber}:${ref.id}`,
        recordType: 'gateway_refund_reference_mismatch',
        status: 'open',
        orderNumber: ref.orderNumber,
        provider,
        gatewayRefundId: resolvedGatewayRefundId || null,
        refundId: ref.id,
        currency: refCurrency,
        minorUnits: refSubunits || Math.round((Number(ref.amountINR) || 0) * 100),
        observedINR: Number(ref.amountINR) || 0,
        details: {
          source: 'reconcilePendingPayments',
          reason: referenceMismatchReason,
          gatewayOrderId,
          gatewayPaymentId,
        },
      });
      await recordOrderEvent(env, {
        orderNumber: ref.orderNumber,
        eventType: 'gateway_refund_reference_mismatch',
        title: `Reconciliation blocked: gateway refund reference mismatch`,
        details: {
          refundId: ref.id,
          provider,
          gatewayRefundId: resolvedGatewayRefundId,
          reason: referenceMismatchReason,
        },
        actorRole: 'system',
      });
      continue;
    }

    if (ambiguousListCandidateIds && ambiguousListCandidateIds.length > 1) {
      errors.push(
        `Skipped reconciled refund ${ref.id}: ambiguous gateway refund list match (${ambiguousListCandidateIds.length} candidates).`,
      );
      await upsertFinancialReconciliationRecord(env, {
        dedupKey: `ambiguous_reconcile:${provider}:${ref.orderNumber}:${ref.id}`,
        recordType: 'ambiguous_refund_pair',
        status: 'open',
        orderNumber: ref.orderNumber,
        provider,
        refundId: ref.id,
        currency: refCurrency,
        minorUnits: refSubunits || Math.round((Number(ref.amountINR) || 0) * 100),
        observedINR: Number(ref.amountINR) || 0,
        details: {
          source: 'reconcilePendingPayments',
          candidateGatewayRefundIds: ambiguousListCandidateIds,
        },
      });
      continue;
    }

    // F3 + Phase 8: Persist discovered gateway_refund_id safely with collision protection
    if (!resolvedStatus && discoveredPendingGatewayId && !ref.gatewayRefundId) {
      if (isSupabaseConfigured(env)) {
        const patchRes = await supabaseAdminFetch(
          env,
          `order_refunds?id=eq.${encodeURIComponent(ref.id)}&gateway_refund_id=is.null`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              gateway_refund_id: discoveredPendingGatewayId,
              updated_at: new Date().toISOString(),
            }),
          },
        );
        if (patchRes && !patchRes.ok && (patchRes.status === 409 || patchRes.status === 400)) {
          // Ownership/uniqueness guard rejected attaching this gateway ID: route through
          // finalize_order_refund_atomic(..., 'unknown', ...) so the reservation is HELD with audit evidence.
          await supabaseAdminFetch(env, 'rpc/finalize_order_refund_atomic', {
            method: 'POST',
            body: JSON.stringify({
              p_refund_id: ref.id,
              p_order_number: ref.orderNumber,
              p_status: 'unknown',
              p_gateway_refund_id: discoveredPendingGatewayId,
              p_error_message: 'Gateway refund ID collision detected while attaching pending refund ID.',
              p_raw_meta: { reconciledAt: ranAt, provider, source: 'reconcile_pending_discovery' },
            }),
          });
          errors.push(
            `Held refund ${ref.id}: discovered gateway_refund_id ${discoveredPendingGatewayId} collided with another refund record.`,
          );
        }
      } else {
        await withKeyLock(`order_refund:${ref.orderNumber}`, async () => {
          await withKeyLock(`gateway_refund:${provider}:${discoveredPendingGatewayId}`, async () => {
            const localRow = runtimeState.orderRefunds.find((item) => item.id === ref.id);
            if (!localRow || localRow.gatewayRefundId || isHeldRefundReservation(localRow)) return;
            const collisionOwner =
              runtimeState.orderRefunds.find(
                (item) =>
                  item.status !== 'merged' &&
                  item.provider.toLowerCase() === provider &&
                  item.gatewayRefundId === discoveredPendingGatewayId &&
                  item.id !== ref.id,
              ) ||
              runtimeState.providerRefundLedger.find(
                (pl) =>
                  pl.provider.toLowerCase() === provider &&
                  pl.gatewayRefundId === discoveredPendingGatewayId &&
                  pl.orderNumber !== ref.orderNumber,
              );
            if (collisionOwner) {
              const isCrossOrder = collisionOwner.orderNumber !== ref.orderNumber;
              const conflictCode = isCrossOrder
                ? 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
                : 'DUPLICATE_GATEWAY_REFUND_ID';
              localRow.status = 'unknown';
              localRow.errorMessage = `${conflictCode}: gateway refund ID ${discoveredPendingGatewayId} already owned by order ${collisionOwner.orderNumber}; reservation HELD for review`.slice(
                0,
                500,
              );
              localRow.rawMeta = {
                ...(localRow.rawMeta || {}),
                conflictCode,
                owningOrderNumber: collisionOwner.orderNumber,
                owningRefundId: collisionOwner.id,
                claimedGatewayRefundId: discoveredPendingGatewayId,
                heldForReview: true,
                heldAt: ranAt,
              };
              localRow.updatedAt = ranAt;
              await upsertFinancialReconciliationRecord(env, {
                dedupKey: isCrossOrder
                  ? `cross_order:${provider}:${discoveredPendingGatewayId}:${ref.orderNumber}`
                  : `dup_gw:${provider}:${discoveredPendingGatewayId}:${ref.orderNumber}:${ref.id}`,
                recordType: isCrossOrder
                  ? 'cross_order_refund_conflict'
                  : 'duplicate_gateway_refund_review',
                status: 'open',
                orderNumber: ref.orderNumber,
                relatedOrderNumber: collisionOwner.orderNumber,
                provider,
                gatewayRefundId: discoveredPendingGatewayId,
                refundId: ref.id,
                currency: refCurrency,
                minorUnits: refSubunits || Math.round((Number(ref.amountINR) || 0) * 100),
                details: {
                  source: 'reconcile_pending_discovery_local',
                  owningOrderNumber: collisionOwner.orderNumber,
                  owningRefundId: collisionOwner.id,
                  reservationHeld: true,
                },
              });
              errors.push(
                `Held refund ${ref.id}: ${conflictCode} for discovered gateway_refund_id ${discoveredPendingGatewayId}.`,
              );
              return;
            }
            localRow.gatewayRefundId = discoveredPendingGatewayId;
            localRow.updatedAt = new Date().toISOString();
          });
        });
      }
      continue;
    }

    if (!resolvedStatus) {
      const refUpdatedMs = Date.parse(ref.updatedAt || ref.createdAt || '');
      const isStale15m = Number.isFinite(refUpdatedMs) && Date.now() - refUpdatedMs >= 15 * 60_000;
      if (ref.status === 'unknown' || isStale15m) {
        await upsertFinancialReconciliationRecord(env, {
          dedupKey: `stale_refund:${ref.id}:${ref.orderNumber}`,
          recordType: 'stale_refund_unmatched',
          status: 'open',
          orderNumber: ref.orderNumber,
          provider,
          gatewayRefundId: resolvedGatewayRefundId || null,
          refundId: ref.id,
          currency: refCurrency,
          minorUnits: refSubunits || Math.round((Number(ref.amountINR) || 0) * 100),
          observedINR: Number(ref.amountINR) || 0,
          details: {
            source: 'reconcilePendingPayments',
            refundStatus: ref.status,
            reason: 'Unresolved refund aged >= 15m or unknown without gateway settlement',
          },
        });
      }
      continue;
    }

    let cumulativeSubunits = 0;
    let cumulativeINR = Number(match.refundedINR || 0);
    let nextPaymentStatus: PaymentStatusValue = (match.paymentStatus as PaymentStatusValue) || 'paid';

    if (isSupabaseConfigured(env)) {
      const finRes = await supabaseAdminFetch(env, 'rpc/finalize_order_refund_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_refund_id: ref.id,
          p_order_number: ref.orderNumber,
          p_status: resolvedStatus,
          p_gateway_refund_id: resolvedGatewayRefundId,
          p_error_message: resolvedError,
          p_raw_meta: { reconciledAt: ranAt, provider },
        }),
      });
      if (!finRes || !finRes.ok) {
        errors.push(`Failed to finalize reconciled refund ${ref.id} in Supabase.`);
        continue;
      }
      const finRows = (await finRes.json().catch(() => [])) as Array<{
        ok?: boolean;
        status?: string;
        cumulative_refunded_subunits?: number;
        cumulative_refunded_inr?: number;
        order_payment_status?: string;
        code?: string;
      }>;
      const finRow = Array.isArray(finRows) ? finRows[0] : finRows;
      // F5 + Phase 8: Explicitly verify RPC ok === true before trusting finalization or mutating order/ledger
      if (!finRow || finRow.ok !== true) {
        const rejectCode = finRow?.code || 'REJECTED';
        errors.push(
          `Skipped reconciled refund ${ref.id}: guard (${rejectCode}) rejected transition to ${resolvedStatus} (current: ${finRow?.status || 'unknown'}).`,
        );
        if (GATEWAY_COLLISION_CODES.has(rejectCode)) {
          await recordOrderEvent(env, {
            orderNumber: ref.orderNumber,
            eventType: rejectCode.toLowerCase(),
            title: `Reconciliation held refund (${rejectCode})`,
            details: {
              refundId: ref.id,
              provider,
              gatewayRefundId: resolvedGatewayRefundId,
              attemptedStatus: resolvedStatus,
              code: rejectCode,
            },
            actorRole: 'system',
          });
          await recordAuditLog(env, {
            actorRole: 'system',
            action: `reconcile_${rejectCode.toLowerCase()}`,
            entityType: 'payment',
            entityId: ref.orderNumber,
            changes: {
              refundId: ref.id,
              provider,
              gatewayRefundId: resolvedGatewayRefundId,
              attemptedStatus: resolvedStatus,
              code: rejectCode,
            },
          });
        }
        continue;
      }
      cumulativeSubunits = Number(finRow.cumulative_refunded_subunits || 0);
      cumulativeINR = Number(finRow.cumulative_refunded_inr || 0);
      if (finRow.order_payment_status) {
        nextPaymentStatus = finRow.order_payment_status as PaymentStatusValue;
      }
    } else {
      let localRejectedReason: string | null = null;
      let localConflictCode: string | null = null;
      let localOwningOrder: string | null = null;
      let localOwningId: string | null = null;

      const runLocalReconcileFinalize = async () => {
        const localRow = runtimeState.orderRefunds.find((item) => item.id === ref.id);
        if (localRow) {
          if (isHeldRefundReservation(localRow)) {
            localConflictCode = 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION';
            localRejectedReason = 'Reservation is HELD for admin review and cannot be auto-reconciled.';
            return;
          }
          if (
            localRow.gatewayRefundId &&
            resolvedGatewayRefundId &&
            localRow.gatewayRefundId.trim() !== resolvedGatewayRefundId
          ) {
            localConflictCode = 'GATEWAY_REFUND_ID_MISMATCH';
            localOwningOrder = ref.orderNumber;
            localOwningId = localRow.id;
            localRejectedReason = `Gateway refund ID mismatch (existing ${localRow.gatewayRefundId}, attempted ${resolvedGatewayRefundId}).`;
            if (localRow.status === 'pending' || localRow.status === 'unknown') {
              localRow.status = 'unknown';
              localRow.errorMessage = `GATEWAY_REFUND_ID_MISMATCH: gateway refund ID ${resolvedGatewayRefundId} conflicts with existing ${localRow.gatewayRefundId}; reservation HELD for review`.slice(
                0,
                500,
              );
              localRow.rawMeta = {
                ...(localRow.rawMeta || {}),
                conflictCode: 'GATEWAY_REFUND_ID_MISMATCH',
                claimedGatewayRefundId: resolvedGatewayRefundId,
                existingGatewayRefundId: localRow.gatewayRefundId,
                heldForReview: true,
                heldAt: ranAt,
              };
              localRow.updatedAt = ranAt;
            }
            return;
          }
          if (resolvedGatewayRefundId) {
            const dupOrderRow = runtimeState.orderRefunds.find(
              (item) =>
                item.status !== 'merged' &&
                item.provider.toLowerCase() === provider &&
                item.gatewayRefundId?.trim() === resolvedGatewayRefundId &&
                item.id !== ref.id,
            );
            const crossLedgerRow = !dupOrderRow
              ? runtimeState.providerRefundLedger.find(
                  (pl) =>
                    pl.provider.toLowerCase() === provider &&
                    pl.gatewayRefundId.trim() === resolvedGatewayRefundId &&
                    pl.orderNumber !== ref.orderNumber,
                )
              : undefined;
            const sameLedgerRow =
              !dupOrderRow && !crossLedgerRow
                ? runtimeState.providerRefundLedger.find(
                    (pl) =>
                      pl.provider.toLowerCase() === provider &&
                      pl.gatewayRefundId.trim() === resolvedGatewayRefundId &&
                      pl.orderNumber === ref.orderNumber,
                  )
                : undefined;

            const owner = dupOrderRow || crossLedgerRow;
            if (owner) {
              const isCrossOrder = owner.orderNumber !== ref.orderNumber;
              localConflictCode = isCrossOrder
                ? 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
                : 'DUPLICATE_GATEWAY_REFUND_ID';
              localOwningOrder = owner.orderNumber;
              localOwningId = owner.id;
              localRejectedReason = `${localConflictCode} (${resolvedGatewayRefundId}) owned by ${owner.orderNumber}.`;
              if (localRow.status === 'pending' || localRow.status === 'unknown') {
                localRow.status = 'unknown';
                localRow.errorMessage = `${localConflictCode}: gateway refund ID ${resolvedGatewayRefundId} already owned by order ${owner.orderNumber}; reservation HELD for review`.slice(
                  0,
                  500,
                );
                localRow.rawMeta = {
                  ...(localRow.rawMeta || {}),
                  conflictCode: localConflictCode,
                  owningOrderNumber: owner.orderNumber,
                  owningRefundId: owner.id,
                  claimedGatewayRefundId: resolvedGatewayRefundId,
                  heldForReview: true,
                  heldAt: ranAt,
                };
                localRow.updatedAt = ranAt;
              }
              return;
            }
            if (sameLedgerRow) {
              if (
                (sameLedgerRow.status === 'failed' && resolvedStatus === 'processed') ||
                (sameLedgerRow.status === 'processed' && resolvedStatus === 'failed')
              ) {
                localConflictCode = 'GATEWAY_REFUND_LEDGER_CONFLICT';
                localOwningOrder = sameLedgerRow.orderNumber;
                localOwningId = sameLedgerRow.id;
                localRejectedReason = `provider_refund_ledger status (${sameLedgerRow.status}) contradicts ${resolvedStatus}.`;
              } else if (
                String(sameLedgerRow.currency).toUpperCase() !== refCurrency ||
                Number(sameLedgerRow.minorUnits) !== refSubunits
              ) {
                localConflictCode = 'GATEWAY_REFUND_AMOUNT_MISMATCH';
                localOwningOrder = sameLedgerRow.orderNumber;
                localOwningId = sameLedgerRow.id;
                localRejectedReason = `provider_refund_ledger amount/currency does not match reservation.`;
              }
              if (localConflictCode) {
                if (localRow.status === 'pending' || localRow.status === 'unknown') {
                  localRow.status = 'unknown';
                  localRow.errorMessage = `${localConflictCode}: ${localRejectedReason}; reservation HELD for review`.slice(
                    0,
                    500,
                  );
                  localRow.rawMeta = {
                    ...(localRow.rawMeta || {}),
                    conflictCode: localConflictCode,
                    owningOrderNumber: sameLedgerRow.orderNumber,
                    owningRefundId: sameLedgerRow.id,
                    claimedGatewayRefundId: resolvedGatewayRefundId,
                    heldForReview: true,
                    heldAt: ranAt,
                  };
                  localRow.updatedAt = ranAt;
                }
                return;
              }
            }
          }
          if (
            (localRow.status === 'processed' && resolvedStatus !== 'processed') ||
            (localRow.status === 'failed' && resolvedStatus !== 'failed')
          ) {
            localRejectedReason = 'terminal-state guard rejected transition.';
            return;
          }
          localRow.status = resolvedStatus;
          localRow.gatewayRefundId = localRow.gatewayRefundId || resolvedGatewayRefundId;
          localRow.errorMessage = resolvedStatus === 'processed' ? null : resolvedError;
          localRow.updatedAt = new Date().toISOString();
        }
        const activeRows = runtimeState.orderRefunds.filter(
          (item) =>
            item.orderNumber === ref.orderNumber &&
            (item.status === 'processed' || item.status === 'pending' || item.status === 'unknown'),
        );
        const activeGwPairs = new Set(
          activeRows
            .filter((item) => item.gatewayRefundId)
            .map((item) => `${item.provider.toLowerCase()}:${String(item.gatewayRefundId).trim()}`),
        );
        const processed = activeRows.filter((item) => item.status === 'processed');
        const prProcessedSub = runtimeState.providerRefundLedger
          .filter(
            (pl) =>
              pl.orderNumber === ref.orderNumber &&
              pl.status === 'processed' &&
              String(pl.currency || expectedCurrency).toUpperCase() === expectedCurrency &&
              !activeGwPairs.has(`${pl.provider.toLowerCase()}:${pl.gatewayRefundId.trim()}`),
          )
          .reduce((sum, pl) => sum + (Number(pl.minorUnits) || 0), 0);
        cumulativeSubunits =
          processed
            .filter(
              (item) =>
                String(item.refundCurrency || expectedCurrency).toUpperCase() === expectedCurrency,
            )
            .reduce((sum, item) => sum + (Number(item.refundAmountSubunits) || 0), 0) + prProcessedSub;
        cumulativeINR = Number(
          Math.min(
            Number(match.totalINR || 0),
            processed.reduce((sum, item) => sum + (Number(item.amountINR) || 0), 0),
          ).toFixed(2),
        );
        if (cumulativeSubunits <= 0 && cumulativeINR <= 0) {
          nextPaymentStatus = (match.paymentStatus as PaymentStatusValue) || 'paid';
        } else if (
          (expectedSubunits > 0 && cumulativeSubunits >= expectedSubunits) ||
          (Number(match.totalINR || 0) > 0 && cumulativeINR >= Number(match.totalINR || 0))
        ) {
          nextPaymentStatus = 'refunded';
        } else {
          nextPaymentStatus = 'partially_refunded';
        }
      };

      await withKeyLock(`order_refund:${ref.orderNumber}`, async () => {
        if (resolvedGatewayRefundId) {
          await withKeyLock(`gateway_refund:${provider}:${resolvedGatewayRefundId}`, runLocalReconcileFinalize);
        } else {
          await runLocalReconcileFinalize();
        }
      });

      if (localRejectedReason) {
        errors.push(`Skipped reconciled refund ${ref.id}: ${localRejectedReason}`);
        const conflictCode = localConflictCode as string | null;
        if (conflictCode) {
          const recType: FinancialReconciliationRecordType =
            conflictCode === 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
              ? 'cross_order_refund_conflict'
              : conflictCode === 'GATEWAY_REFUND_ID_MISMATCH'
                ? 'gateway_refund_id_mismatch_review'
                : conflictCode === 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION'
                  ? 'held_reservation_conflict_review'
                  : conflictCode === 'GATEWAY_REFUND_LEDGER_CONFLICT' ||
                      conflictCode === 'GATEWAY_REFUND_AMOUNT_MISMATCH'
                    ? 'gateway_refund_reference_mismatch'
                    : 'duplicate_gateway_refund_review';
          const dedupKey =
            conflictCode === 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
              ? `cross_order:${provider}:${resolvedGatewayRefundId || ref.id}:${ref.orderNumber}`
              : `${recType}:${provider}:${resolvedGatewayRefundId || ref.id}:${ref.orderNumber}:${ref.id}`;
          await upsertFinancialReconciliationRecord(env, {
            dedupKey,
            recordType: recType,
            status: 'open',
            orderNumber: ref.orderNumber,
            relatedOrderNumber: localOwningOrder,
            provider,
            gatewayRefundId: resolvedGatewayRefundId,
            refundId: ref.id,
            currency: refCurrency,
            minorUnits: refSubunits,
            details: {
              source: 'reconcilePendingPayments_local',
              conflictCode,
              owningOrderNumber: localOwningOrder,
              owningRefundId: localOwningId,
              reservationHeld: true,
            },
          });
          await recordOrderEvent(env, {
            orderNumber: ref.orderNumber,
            eventType: conflictCode.toLowerCase(),
            title: `Reconciliation held refund (${conflictCode})`,
            details: {
              refundId: ref.id,
              provider,
              gatewayRefundId: resolvedGatewayRefundId,
              owningOrderNumber: localOwningOrder,
              code: conflictCode,
            },
            actorRole: 'system',
          });
          await recordAuditLog(env, {
            actorRole: 'system',
            action: `reconcile_${conflictCode.toLowerCase()}`,
            entityType: 'payment',
            entityId: ref.orderNumber,
            changes: {
              refundId: ref.id,
              provider,
              gatewayRefundId: resolvedGatewayRefundId,
              owningOrderNumber: localOwningOrder,
              code: conflictCode,
            },
          });
        }
        continue;
      }
    }

    await markFinancialReconciliationResolvedByDedupKey(
      env,
      `stale_refund:${ref.id}:${ref.orderNumber}`,
      'Resolved after refund reconciliation',
    );

    if (resolvedStatus === 'processed') {
      const syncResult = await syncOrderSnapshotAfterRefund(env, ref.orderNumber, match, {
        paymentStatus: nextPaymentStatus,
        refundedINR: cumulativeINR,
        refundedSubunits: cumulativeSubunits,
        updatedAt: new Date().toISOString(),
      });
      const isFull =
        nextPaymentStatus === 'refunded' || syncResult.order.paymentStatus === 'refunded';
      const ledgerRefundedSubunits = Math.max(
        cumulativeSubunits,
        Number(syncResult.order.refundedSubunits || 0),
      );
      await upsertPaymentLedger(env, {
        orderId: typeof match.id === 'string' ? match.id : null,
        orderNumber: ref.orderNumber,
        provider,
        gatewayOrderId: gatewayOrderId || null,
        gatewayPaymentId: gatewayPaymentId || null,
        amountSubunits: expectedSubunits,
        currency: expectedCurrency,
        status: isFull ? 'fully_refunded' : 'partially_refunded',
        refundedAmountSubunits: ledgerRefundedSubunits,
        refundStatus: isFull ? 'fully_refunded' : 'partially_refunded',
        rawMeta: { reconciledRefundId: ref.id, gatewayRefundId: resolvedGatewayRefundId },
      });
    }

    await recordOrderEvent(env, {
      orderNumber: ref.orderNumber,
      eventType: resolvedStatus === 'processed' ? 'refund_reconciled_processed' : 'refund_reconciled_failed',
      title:
        resolvedStatus === 'processed'
          ? `Reconciled unknown/pending refund (${formatCurrencyMinorUnits(ref.refundAmountSubunits ?? Math.round(ref.amountINR * 100), isSupportedCurrency(ref.refundCurrency) ? (ref.refundCurrency as SupportedCurrencyCode) : 'INR')})`
          : `Reconciled refund confirmed failed at ${provider.toUpperCase()}`,
      details: {
        refundId: ref.id,
        gatewayRefundId: resolvedGatewayRefundId,
        status: resolvedStatus,
      },
      actorRole: 'system',
    });
    reconciledRefundsCount += 1;
  }

  // 5. Replay due `unresolved` webhooks once delayed orders become visible
  const dueWebhooks: Array<{
    provider: string;
    eventId: string;
    eventType: string | null;
    attemptCount: number;
    payload: Record<string, unknown> | null;
  }> = [];

  if (isSupabaseConfigured(env)) {
    try {
      const whRes = await supabaseAdminFetch(
        env,
        `processed_webhooks?status=eq.unresolved&review_required=is.false&or=(next_retry_at.is.null,next_retry_at.lte.${encodeURIComponent(
          ranAt,
        )})&attempt_count=lt.8&select=provider,event_id,event_type,attempt_count,payload&limit=25`,
        { method: 'GET' },
      );
      if (whRes && whRes.ok) {
        const rows = (await whRes.json()) as Array<Record<string, unknown>>;
        for (const r of rows) {
          dueWebhooks.push({
            provider: String(r.provider || ''),
            eventId: String(r.event_id || ''),
            eventType: r.event_type ? String(r.event_type) : null,
            attemptCount: Number(r.attempt_count || 1),
            payload: r.payload && typeof r.payload === 'object' ? (r.payload as Record<string, unknown>) : null,
          });
        }
      }
    } catch {
      errors.push('Failed to query unresolved webhooks from Supabase.');
    }
  } else {
    const nowMs = Date.now();
    for (const rec of runtimeState.webhookEvents.values()) {
      if (rec.status !== 'unresolved' || rec.reviewRequired || rec.attemptCount >= 8) continue;
      const dueMs = rec.nextRetryAt ? Date.parse(rec.nextRetryAt) : 0;
      if (!rec.nextRetryAt || !Number.isFinite(dueMs) || dueMs <= nowMs) {
        dueWebhooks.push({
          provider: rec.provider,
          eventId: rec.eventId,
          eventType: rec.eventType,
          attemptCount: rec.attemptCount,
          payload: rec.payload || null,
        });
      }
    }
  }

  for (const wh of dueWebhooks) {
    if (!wh.provider || !wh.eventId || !wh.payload) continue;
    const claimed = await beginWebhookProcessing(env, wh.provider, wh.eventId, wh.eventType || undefined);
    if (claimed.outcome !== 'claimed') continue;

    try {
      const outcome = await processVerifiedWebhookEvent(
        env,
        wh.provider,
        wh.eventId,
        wh.eventType || '',
        wh.payload,
        claimed.attemptCount,
        { completionOptions: { resolvedAction: 'auto_replayed' } },
      );
      if (outcome.kind === 'processed') {
        resolvedWebhooksCount += 1;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unresolved webhook replay failed';
      await failWebhookProcessing(env, wh.provider, wh.eventId, msg.slice(0, 300));
      errors.push(`Webhook replay failed for ${wh.provider}:${wh.eventId}`);
    }
  }

  return {
    checkedCount,
    confirmedPaidCount,
    markedAbandonedCount,
    releasedReservationsCount,
    reconciledRefundsCount,
    resolvedWebhooksCount,
    errors,
    ranAt,
  };
}

/**
 * DB-first lookup for webhook order resolution (checks Supabase orders, then pending_payment_sessions, then local dev state).
 */
async function findOrderForWebhook(
  env: Env,
  gatewayOrderId: string,
  orderNumberHint?: string,
  gatewayPaymentId?: string,
): Promise<{ order: Record<string, unknown>; persistedInDb: boolean } | null> {
  if (isSupabaseConfigured(env)) {
    if (orderNumberHint) {
      const byNum = await findOrderByNumber(env, orderNumberHint);
      if (byNum) return { order: byNum, persistedInDb: true };
    }

    if (gatewayOrderId) {
      const byGateway = await supabaseAdminFetch(
        env,
        `orders?gateway_order_id=eq.${encodeURIComponent(gatewayOrderId)}&select=id,order_number,user_id,payment_method,payment_provider,payment_status,fulfillment_status,refunded_inr,total_inr,currency,payment_currency,presentment_currency,presentment_amount_subunits,provider_currency,provider_amount_subunits,settlement_currency,settlement_amount_subunits,gateway_order_id,gateway_payment_id,updated_at,payload&limit=1`,
        { method: 'GET' },
      );
      if (byGateway && byGateway.ok) {
        const rows = (await byGateway.json()) as Array<Record<string, unknown>>;
        const r = rows[0];
        if (r?.payload) {
          const payloadObj = r.payload as Record<string, unknown>;
          return {
            order: attachBaseline({
              ...payloadObj,
              id: r.id,
              orderNumber: r.order_number,
              userId: r.user_id || payloadObj.userId,
              paymentMethod: r.payment_method || payloadObj.paymentMethod,
              paymentProvider: r.payment_provider || payloadObj.paymentProvider,
              paymentStatus: r.payment_status,
              fulfillmentStatus: r.fulfillment_status,
              refundedINR: Number(r.refunded_inr ?? 0),
              totalINR: Number(r.total_inr ?? 0),
              currency: r.currency || payloadObj.currency,
              paymentCurrency: r.payment_currency || payloadObj.paymentCurrency,
              presentmentCurrency: r.presentment_currency || payloadObj.presentmentCurrency,
              presentmentAmountSubunits:
                r.presentment_amount_subunits !== null && r.presentment_amount_subunits !== undefined
                  ? Number(r.presentment_amount_subunits)
                  : payloadObj.presentmentAmountSubunits,
              providerCurrency: r.provider_currency || payloadObj.providerCurrency,
              providerAmountSubunits:
                r.provider_amount_subunits !== null && r.provider_amount_subunits !== undefined
                  ? Number(r.provider_amount_subunits)
                  : payloadObj.providerAmountSubunits,
              settlementCurrency: r.settlement_currency || payloadObj.settlementCurrency,
              settlementAmountSubunits:
                r.settlement_amount_subunits !== null && r.settlement_amount_subunits !== undefined
                  ? Number(r.settlement_amount_subunits)
                  : payloadObj.settlementAmountSubunits,
              gatewayOrderId: r.gateway_order_id,
              gatewayPaymentId: r.gateway_payment_id,
            }, r.updated_at),
            persistedInDb: true,
          };
        }
      }
    }

    if (gatewayPaymentId) {
      const byPayment = await supabaseAdminFetch(
        env,
        `orders?gateway_payment_id=eq.${encodeURIComponent(gatewayPaymentId)}&select=id,order_number,user_id,payment_method,payment_provider,payment_status,fulfillment_status,refunded_inr,total_inr,currency,payment_currency,presentment_currency,presentment_amount_subunits,provider_currency,provider_amount_subunits,settlement_currency,settlement_amount_subunits,gateway_order_id,gateway_payment_id,updated_at,payload&limit=1`,
        { method: 'GET' },
      );
      if (byPayment && byPayment.ok) {
        const rows = (await byPayment.json()) as Array<Record<string, unknown>>;
        const r = rows[0];
        if (r?.payload) {
          const payloadObj = r.payload as Record<string, unknown>;
          return {
            order: attachBaseline({
              ...payloadObj,
              id: r.id,
              orderNumber: r.order_number,
              userId: r.user_id || payloadObj.userId,
              paymentMethod: r.payment_method || payloadObj.paymentMethod,
              paymentProvider: r.payment_provider || payloadObj.paymentProvider,
              paymentStatus: r.payment_status,
              fulfillmentStatus: r.fulfillment_status,
              refundedINR: Number(r.refunded_inr ?? 0),
              totalINR: Number(r.total_inr ?? 0),
              currency: r.currency || payloadObj.currency,
              paymentCurrency: r.payment_currency || payloadObj.paymentCurrency,
              presentmentCurrency: r.presentment_currency || payloadObj.presentmentCurrency,
              presentmentAmountSubunits:
                r.presentment_amount_subunits !== null && r.presentment_amount_subunits !== undefined
                  ? Number(r.presentment_amount_subunits)
                  : payloadObj.presentmentAmountSubunits,
              providerCurrency: r.provider_currency || payloadObj.providerCurrency,
              providerAmountSubunits:
                r.provider_amount_subunits !== null && r.provider_amount_subunits !== undefined
                  ? Number(r.provider_amount_subunits)
                  : payloadObj.providerAmountSubunits,
              settlementCurrency: r.settlement_currency || payloadObj.settlementCurrency,
              settlementAmountSubunits:
                r.settlement_amount_subunits !== null && r.settlement_amount_subunits !== undefined
                  ? Number(r.settlement_amount_subunits)
                  : payloadObj.settlementAmountSubunits,
              gatewayOrderId: r.gateway_order_id,
              gatewayPaymentId: r.gateway_payment_id,
            }, r.updated_at),
            persistedInDb: true,
          };
        }
      }
    }

    const pending = gatewayOrderId ? await getPendingPaymentSession(env, gatewayOrderId) : null;
    if (pending?.draftOrder) {
      return { order: pending.draftOrder, persistedInDb: false };
    }
    return null;
  }

  // Local dev / test fallback (exact same precedence as Supabase mode: orderNumber -> gatewayOrderId -> gatewayPaymentId)
  const memMatch =
    (orderNumberHint
      ? runtimeState.orders.find((o) => String(o.orderNumber || '') === orderNumberHint)
      : undefined) ||
    (gatewayOrderId
      ? runtimeState.orders.find((o) => String(o.gatewayOrderId || '') === gatewayOrderId)
      : undefined) ||
    (gatewayPaymentId
      ? runtimeState.orders.find((o) => String(o.gatewayPaymentId || '') === gatewayPaymentId)
      : undefined) ||
    null;
  if (memMatch) return { order: memMatch, persistedInDb: true };

  const pending = gatewayOrderId ? await getPendingPaymentSession(env, gatewayOrderId) : null;
  if (pending?.draftOrder) {
    return { order: pending.draftOrder, persistedInDb: false };
  }
  return null;
}

/**
 * Helper to ensure an order is persisted (either created atomically or patched) and throw on failure.
 */
async function ensureOrderPersistedForPayment(
  env: Env,
  order: Record<string, unknown>,
  alreadyPersisted: boolean,
  inventoryMode: 'deduct' | 'none' = 'none',
): Promise<{ orderId: string | null; order: Record<string, unknown> }> {
  const orderNumber = String(order.orderNumber || '');
  if (alreadyPersisted) {
    const upd = await updateAuthoritativeOrder(env, order);
    if (!upd.ok) {
      throw Object.assign(new Error(upd.error || `Failed to update order ${orderNumber}`), {
        ...(upd.stale ? { code: ORDER_STALE_WRITE_CODE, statusCode: 409 } : {}),
      });
    }
    return {
      orderId: typeof order.id === 'string' ? order.id : null,
      order,
    };
  }

  const customer = (order.customer || {}) as Record<string, unknown>;
  const items = Array.isArray(order.items) ? (order.items as Record<string, unknown>[]) : [];
  const created = await createAuthoritativeOrder(env, {
    order,
    items,
    customer: {
      fullName: String(customer.fullName || 'Customer'),
      email: typeof customer.email === 'string' ? customer.email : undefined,
      phone: typeof customer.phone === 'string' ? customer.phone : 'N/A',
      companyName: typeof customer.companyName === 'string' ? customer.companyName : undefined,
      gstOrTaxId: typeof customer.gstOrTaxId === 'string' ? customer.gstOrTaxId : undefined,
      houseBuilding: typeof customer.houseBuilding === 'string' ? customer.houseBuilding : undefined,
      streetArea: typeof customer.streetArea === 'string' ? customer.streetArea : undefined,
      landmark: typeof customer.landmark === 'string' ? customer.landmark : undefined,
      city: typeof customer.city === 'string' ? customer.city : undefined,
      state: typeof customer.state === 'string' ? customer.state : undefined,
      postalCode: typeof customer.postalCode === 'string' ? customer.postalCode : undefined,
      countryName: typeof customer.countryName === 'string' ? customer.countryName : undefined,
      deliveryInstructions:
        typeof customer.deliveryInstructions === 'string' ? customer.deliveryInstructions : undefined,
    },
    inventoryMode,
  });

  if (!created.ok) {
    throw Object.assign(
      new Error(created.error || `Failed to persist order ${orderNumber}`),
      { code: created.code, statusCode: created.statusCode },
    );
  }

  // If duplicate existed already in pending state, ensure latest paymentStatus/gatewayPaymentId is patched
  if (created.wasDuplicate) {
    const merged = { ...(created.order || {}), ...order, id: created.orderId || order.id };
    const upd = await updateAuthoritativeOrder(env, merged);
    if (!upd.ok) {
      throw Object.assign(new Error(upd.error || `Failed to update existing order ${orderNumber}`), {
        ...(upd.stale ? { code: ORDER_STALE_WRITE_CODE, statusCode: 409 } : {}),
      });
    }
    return { orderId: created.orderId || null, order: merged };
  }

  return { orderId: created.orderId || null, order: created.order || order };
}

function getExpectedOrderPaymentAmounts(match: Record<string, unknown>): {
  expectedSubunits: number;
  expectedCurrency: string;
} {
  const expectedCurrency = String(
    match.providerCurrency ||
      match.paymentCurrency ||
      match.presentmentCurrency ||
      match.currency ||
      'INR',
  )
    .trim()
    .toUpperCase();
  const explicitProviderSubunits = Number(match.providerAmountSubunits);
  if (Number.isFinite(explicitProviderSubunits) && explicitProviderSubunits > 0) {
    return { expectedSubunits: Math.round(explicitProviderSubunits), expectedCurrency };
  }
  const presentmentCurr = String(match.presentmentCurrency || '').trim().toUpperCase();
  const explicitPresentmentSubunits = Number(match.presentmentAmountSubunits);
  if (
    (!presentmentCurr || presentmentCurr === expectedCurrency) &&
    Number.isFinite(explicitPresentmentSubunits) &&
    explicitPresentmentSubunits > 0
  ) {
    return { expectedSubunits: Math.round(explicitPresentmentSubunits), expectedCurrency };
  }
  return {
    expectedSubunits: Math.round((Number(match.totalINR) || 0) * 100),
    expectedCurrency,
  };
}

export interface ParsedProviderAmountResult {
  ok: boolean;
  code?: 'MALFORMED_WEBHOOK_AMOUNT' | 'UNSUPPORTED_WEBHOOK_CURRENCY';
  error?: string;
  currency?: SupportedCurrencyCode;
  subunits?: number;
  provided: boolean;
}

export function parseProviderAmountStrict(params: {
  rawAmount: unknown;
  rawCurrency: unknown;
  fallbackCurrency?: string;
  unitMode: 'subunits' | 'major';
  required?: boolean;
}): ParsedProviderAmountResult {
  const hasRawAmount =
    params.rawAmount !== undefined &&
    params.rawAmount !== null &&
    !(typeof params.rawAmount === 'string' && params.rawAmount.trim() === '');

  let currencySource = '';
  if (params.rawCurrency !== undefined && params.rawCurrency !== null) {
    if (typeof params.rawCurrency !== 'string') {
      return {
        ok: false,
        code: 'UNSUPPORTED_WEBHOOK_CURRENCY',
        error: 'Webhook currency must be a valid ISO 4217 currency string.',
        provided: hasRawAmount,
      };
    }
    currencySource = params.rawCurrency.trim().toUpperCase();
  }
  if (!currencySource && params.fallbackCurrency) {
    currencySource = String(params.fallbackCurrency).trim().toUpperCase();
  }

  if (!currencySource || !isSupportedCurrency(currencySource)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_WEBHOOK_CURRENCY',
      error: `Unsupported or missing webhook currency "${currencySource || 'empty'}".`,
      provided: hasRawAmount,
    };
  }
  const currency = currencySource;

  if (!hasRawAmount) {
    if (params.required) {
      return {
        ok: false,
        code: 'MALFORMED_WEBHOOK_AMOUNT',
        error: 'Webhook payload is missing required payment or refund amount.',
        provided: false,
      };
    }
    return { ok: true, currency, provided: false };
  }

  const raw = params.rawAmount;
  if (params.unitMode === 'subunits') {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
      return {
        ok: false,
        code: 'MALFORMED_WEBHOOK_AMOUNT',
        error: `Webhook minor-unit amount must be a non-negative safe integer; received "${String(raw)}".`,
        provided: true,
      };
    }
    return { ok: true, currency, subunits: raw, provided: true };
  }

  const str =
    typeof raw === 'number'
      ? Number.isFinite(raw)
        ? String(raw)
        : ''
      : typeof raw === 'string'
      ? raw.trim()
      : '';
  if (!str || !/^\d+(?:\.\d+)?$/.test(str)) {
    return {
      ok: false,
      code: 'MALFORMED_WEBHOOK_AMOUNT',
      error: `Malformed major-unit webhook amount "${String(raw)}".`,
      provided: true,
    };
  }
  const spec = getCurrencySpec(currency);
  const dotIdx = str.indexOf('.');
  const fracPart = dotIdx >= 0 ? str.slice(dotIdx + 1) : '';
  if (fracPart.length > spec.exponent) {
    return {
      ok: false,
      code: 'MALFORMED_WEBHOOK_AMOUNT',
      error: `Webhook amount "${str}" exceeds ${spec.exponent} decimal places allowed for ${currency}.`,
      provided: true,
    };
  }
  const intPart = dotIdx >= 0 ? str.slice(0, dotIdx) : str;
  const paddedFrac = fracPart.padEnd(spec.exponent, '0');
  const subunits = Number(`${intPart}${paddedFrac}`);
  if (!Number.isSafeInteger(subunits) || subunits < 0) {
    return {
      ok: false,
      code: 'MALFORMED_WEBHOOK_AMOUNT',
      error: `Webhook amount "${str}" exceeds safe integer bounds for ${currency}.`,
      provided: true,
    };
  }
  return { ok: true, currency, subunits, provided: true };
}

async function getCapturedPaymentCurrencyForOrder(
  env: Env,
  match: Record<string, unknown>,
): Promise<string | null> {
  const orderNumber = String(match.orderNumber || '').trim();
  if (!orderNumber) return null;
  const entries = await listPaymentsForOrder(
    env,
    orderNumber,
    typeof match.id === 'string' ? match.id : null,
  );
  const captured = entries.find((entry) =>
    ['captured', 'partially_refunded', 'fully_refunded', 'refunded'].includes(
      String(entry.status || '').toLowerCase(),
    ),
  );
  return captured?.currency ? String(captured.currency).trim().toUpperCase() : null;
}

async function getProcessedRefundSubunitsForOrder(
  env: Env,
  match: Record<string, unknown>,
  expectedCurrency: string,
  expectedSubunits: number,
  excludePair?: { provider: string; gatewayRefundId: string } | null,
): Promise<number> {
  const orderNumber = String(match.orderNumber || '').trim();
  if (!orderNumber) return 0;
  const excludePairKey =
    excludePair?.provider && excludePair?.gatewayRefundId
      ? `${excludePair.provider.toLowerCase()}:${excludePair.gatewayRefundId}`
      : null;
  let rowsSubunits = 0;
  const seenPairs = new Set<string>();
  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `order_refunds?order_number=eq.${encodeURIComponent(
        orderNumber,
      )}&status=eq.processed&select=provider,gateway_refund_id,refund_currency,refund_amount_subunits`,
      { method: 'GET' },
    );
    if (res && res.ok) {
      const rows = (await res.json().catch(() => [])) as Array<Record<string, unknown>>;
      for (const r of rows) {
        const pairKey =
          r.provider && r.gateway_refund_id
            ? `${String(r.provider).toLowerCase()}:${String(r.gateway_refund_id)}`
            : null;
        if (pairKey) {
          seenPairs.add(pairKey);
          if (excludePairKey && pairKey === excludePairKey) continue;
        }
        if (String(r.refund_currency || expectedCurrency).toUpperCase() === expectedCurrency) {
          rowsSubunits += Number(r.refund_amount_subunits) || 0;
        }
      }
    }
    try {
      const prRes = await supabaseAdminFetch(
        env,
        `provider_refund_ledger?order_number=eq.${encodeURIComponent(orderNumber)}&status=eq.processed&select=provider,gateway_refund_id,currency,minor_units`,
        { method: 'GET' },
      );
      if (prRes && prRes.ok) {
        const prRows = (await prRes.json().catch(() => [])) as Array<Record<string, unknown>>;
        if (Array.isArray(prRows)) {
          for (const pl of prRows) {
            const pairKey = `${String(pl.provider || '').toLowerCase()}:${String(pl.gateway_refund_id || '')}`;
            if (seenPairs.has(pairKey) || (excludePairKey && pairKey === excludePairKey)) continue;
            if (String(pl.currency || expectedCurrency).toUpperCase() === expectedCurrency) {
              rowsSubunits += Number(pl.minor_units) || 0;
            }
          }
        }
      }
    } catch {
      // Optional best-effort read
    }
  } else {
    const rows = runtimeState.orderRefunds.filter(
      (r) => r.orderNumber === orderNumber && r.status === 'processed',
    );
    for (const r of rows) {
      const pairKey = r.gatewayRefundId
        ? `${r.provider.toLowerCase()}:${String(r.gatewayRefundId)}`
        : null;
      if (pairKey) {
        seenPairs.add(pairKey);
        if (excludePairKey && pairKey === excludePairKey) continue;
      }
      if (String(r.refundCurrency || expectedCurrency).toUpperCase() === expectedCurrency) {
        rowsSubunits += Number(r.refundAmountSubunits) || 0;
      }
    }
    for (const pl of runtimeState.providerRefundLedger) {
      if (pl.orderNumber !== orderNumber || pl.status !== 'processed') continue;
      const pairKey = `${pl.provider.toLowerCase()}:${pl.gatewayRefundId}`;
      if (seenPairs.has(pairKey) || (excludePairKey && pairKey === excludePairKey)) continue;
      if (String(pl.currency || expectedCurrency).toUpperCase() === expectedCurrency) {
        rowsSubunits += Number(pl.minorUnits) || 0;
      }
    }
  }
  const legacyRefundedINR = Math.max(0, Number(match.refundedINR) || 0);
  const orderTotalINR = Math.max(0, Number(match.totalINR) || 0);
  const legacySubunits =
    legacyRefundedINR > 0 && orderTotalINR > 0 && expectedSubunits > 0
      ? Math.min(expectedSubunits, Math.round((legacyRefundedINR / orderTotalINR) * expectedSubunits))
      : 0;
  return Math.max(rowsSubunits, legacySubunits);
}

async function quarantineWebhookEvent(
  env: Env,
  params: {
    provider: 'razorpay' | 'paypal' | 'stripe' | 'cashfree';
    eventId: string;
    eventType: string;
    quarantineReason: string;
    errorMessage: string;
    orderNumber?: string | null;
    httpStatus?: number;
    responseCode?: string;
    auditAction?: string;
    auditDetails?: Record<string, unknown>;
    responseExtra?: Record<string, unknown>;
  },
): Promise<{ kind: 'deferred' | 'rejected'; response: Response }> {
  const persisted = await quarantineWebhookProcessing(
    env,
    params.provider,
    params.eventId,
    params.quarantineReason,
    params.errorMessage,
    params.orderNumber || null,
    true,
  );
  if (!persisted) {
    return {
      kind: 'rejected',
      response: jsonError(
        'Unable to persist webhook quarantine state; please retry.',
        503,
        'WEBHOOK_QUARANTINE_PERSIST_FAILED',
      ),
    };
  }

  if (params.orderNumber) {
    await recordOrderEvent(env, {
      orderNumber: params.orderNumber,
      eventType: 'webhook_quarantined',
      title: `${params.provider.toUpperCase()} webhook quarantined (${params.quarantineReason})`,
      details: {
        provider: params.provider,
        eventId: params.eventId,
        eventType: params.eventType,
        quarantineReason: params.quarantineReason,
        ...(params.auditDetails || {}),
      },
      actorRole: 'system',
    });
  }

  await recordAuditLog(env, {
    actorRole: 'system',
    action: params.auditAction || 'webhook_quarantined',
    entityType: 'payment',
    entityId: params.orderNumber || `${params.provider}:${params.eventId}`,
    changes: {
      provider: params.provider,
      eventId: params.eventId,
      eventType: params.eventType,
      quarantineReason: params.quarantineReason,
      error: params.errorMessage,
      ...(params.auditDetails || {}),
    },
  });

  await dispatchAdminAlertPush(env, {
    event: 'admin_payment_failure',
    orderNumber: params.orderNumber || `${params.provider}:${params.eventId}`,
    provider: params.provider,
    eventKeySuffix: `quarantine:${params.eventId}`,
  });

  const status = params.httpStatus ?? 202;
  if (status >= 400) {
    return {
      kind: 'rejected',
      response: jsonError(
        params.errorMessage,
        status,
        params.responseCode || params.quarantineReason,
      ),
    };
  }

  return {
    kind: 'deferred',
    response: jsonResponse(
      {
        received: true,
        deferred: true,
        quarantined: true,
        manualReviewRequired: true,
        status: 'unresolved',
        eventId: params.eventId,
        eventType: params.eventType,
        reason: params.quarantineReason,
        orderNumber: params.orderNumber || null,
        ...(params.responseExtra || {}),
      },
      202,
    ),
  };
}

async function checkWebhookProviderMismatch(
  env: Env,
  match: Record<string, unknown>,
  webhookProvider: 'razorpay' | 'paypal' | 'stripe' | 'cashfree',
  eventId: string,
  eventType: string,
): Promise<Response | null> {
  const orderProvider = String(match.paymentProvider || '').trim().toLowerCase();
  if (orderProvider && orderProvider !== webhookProvider) {
    const quarantined = await quarantineWebhookEvent(env, {
      provider: webhookProvider,
      eventId,
      eventType,
      quarantineReason: 'WEBHOOK_PROVIDER_MISMATCH',
      errorMessage: `Cross-provider mismatch: order belongs to "${orderProvider}", received "${webhookProvider}" webhook.`,
      orderNumber: String(match.orderNumber || 'unknown'),
      httpStatus: 409,
      responseCode: 'WEBHOOK_PROVIDER_MISMATCH',
      auditAction: 'webhook_provider_mismatch',
      auditDetails: { webhookProvider, orderProvider },
    });
    return quarantined.response;
  }
  return null;
}

async function requireWebhookCompletion(
  env: Env,
  provider: string,
  eventId: string,
  completionOptions?: WebhookCompletionOptions,
): Promise<void> {
  const completed = await completeWebhookProcessing(env, provider, eventId, completionOptions);
  if (!completed) {
    throw new Error(`Failed to persist webhook completion state for ${provider}:${eventId}`);
  }
}

interface WebhookPaymentTransitionResult {
  ok: boolean;
  code: string;
  applied: boolean;
  orderId: string | null;
  order: Record<string, unknown>;
  conflictOrderNumber?: string | null;
  reconciliationId?: string | null;
  error?: string;
}

/**
 * Phase 9: Authoritative atomic payment webhook transition.
 * In Supabase mode, delegates state transitions and conflict detection to DB RPC
 * `apply_webhook_payment_transition_atomic` (Migration 0031).
 * In local dev/test mode, enforces exact parity under `withKeyLock`.
 */
async function applyWebhookPaymentTransition(
  env: Env,
  params: {
    match: Record<string, unknown>;
    persistedInDb: boolean;
    provider: 'razorpay' | 'stripe' | 'cashfree' | 'paypal';
    eventId: string;
    eventType: string;
    action: 'captured' | 'authorized' | 'failed';
    gatewayOrderId: string | null;
    gatewayPaymentId: string | null;
    amountSubunits: number;
    currency: string;
    failureCode?: string | null;
    failureReason?: string | null;
    rawMeta?: Record<string, unknown>;
  },
): Promise<WebhookPaymentTransitionResult> {
  const orderNumber = String(params.match.orderNumber || '').trim();
  const provider = params.provider.trim().toLowerCase();
  const gwOrderId = params.gatewayOrderId?.trim() || null;
  const gwPaymentId = params.gatewayPaymentId?.trim() || null;
  const currency = (params.currency || 'INR').trim().toUpperCase();
  const amountSubunits = Math.max(0, Math.round(params.amountSubunits || 0));

  if (isSupabaseConfigured(env)) {
    let baseOrder = params.match;
    let baseOrderId = typeof params.match.id === 'string' ? params.match.id : null;

    if (!params.persistedInDb) {
      // Persist draft order from pending payment session before executing authoritative RPC
      const persisted = await ensureOrderPersistedForPayment(
        env,
        {
          ...params.match,
          paymentProvider: provider,
          gatewayOrderId: gwOrderId || params.match.gatewayOrderId,
          updatedAt: new Date().toISOString(),
        },
        false,
      );
      baseOrder = persisted.order;
      baseOrderId = persisted.orderId;
    }

    const rpcRes = await supabaseAdminFetch(env, 'rpc/apply_webhook_payment_transition_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_order_number: orderNumber,
        p_provider: provider,
        p_event_id: params.eventId,
        p_event_type: params.eventType,
        p_action: params.action,
        p_gateway_order_id: gwOrderId,
        p_gateway_payment_id: gwPaymentId,
        p_amount_subunits: amountSubunits,
        p_currency: currency,
        p_failure_code: params.failureCode || null,
        p_failure_reason: params.failureReason ? params.failureReason.slice(0, 500) : null,
        p_raw_meta: params.rawMeta || { eventType: params.eventType, eventId: params.eventId },
      }),
    });

    if (!rpcRes || !rpcRes.ok) {
      const inspected = await inspectSupabaseError(
        'apply_webhook_payment_transition_atomic',
        rpcRes,
        'Unable to apply authoritative payment webhook transition.',
      );
      throw new Error(inspected.safeMessage);
    }

    const rows = (await rpcRes.json().catch(() => [])) as Array<{
      ok?: boolean;
      code?: string;
      applied?: boolean;
      order_id?: string | null;
      order_number?: string | null;
      payment_status?: string | null;
      order_status?: string | null;
      fulfillment_status?: string | null;
      gateway_payment_id?: string | null;
      conflict_order_number?: string | null;
      reconciliation_id?: string | null;
    }>;
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row) {
      throw new Error('Empty response from apply_webhook_payment_transition_atomic.');
    }

    const mergedOrder: Record<string, unknown> = {
      ...baseOrder,
      id: row.order_id || baseOrderId || baseOrder.id,
      paymentStatus: row.payment_status || baseOrder.paymentStatus,
      status: row.order_status || baseOrder.status,
      fulfillmentStatus: row.fulfillment_status || baseOrder.fulfillmentStatus,
      gatewayPaymentId: row.gateway_payment_id || baseOrder.gatewayPaymentId,
      transactionRef: row.gateway_payment_id || baseOrder.transactionRef,
      updatedAt: new Date().toISOString(),
    };

    return {
      ok: Boolean(row.ok),
      code: String(row.code || (row.ok ? 'APPLIED' : 'TRANSITION_REJECTED')),
      applied: Boolean(row.applied),
      orderId: row.order_id || baseOrderId,
      order: mergedOrder,
      conflictOrderNumber: row.conflict_order_number || null,
      reconciliationId: row.reconciliation_id || null,
    };
  }

  if (isProductionEnv(env)) {
    throw new Error('Database persistence is required for webhook payment transitions in production.');
  }

  // Local dev / test authoritative parity under per-order lock
  return withKeyLock(`order_payment:${orderNumber}`, async () => {
    const nowIso = new Date().toISOString();
    let current =
      runtimeState.orders.find((o) => String(o.orderNumber) === orderNumber) || params.match;
    let isPersisted =
      params.persistedInDb ||
      runtimeState.orders.some((o) => String(o.orderNumber) === orderNumber);

    // 1. Cross-order gateway_payment_id collision check across payments AND orders
    if (gwPaymentId) {
      const otherPayment = runtimeState.paymentLedger.find(
        (p) =>
          p.provider.trim().toLowerCase() === provider &&
          (p.gatewayPaymentId?.trim() || null) === gwPaymentId &&
          p.orderNumber !== orderNumber,
      );
      const otherOrder = !otherPayment
        ? runtimeState.orders.find(
            (o) =>
              String(o.orderNumber) !== orderNumber &&
              String(o.paymentProvider || '').trim().toLowerCase() === provider &&
              String(o.gatewayPaymentId || '').trim() === gwPaymentId,
          )
        : undefined;
      const owningOrderNumber =
        otherPayment?.orderNumber || (otherOrder ? String(otherOrder.orderNumber) : null);

      if (owningOrderNumber) {
        const rec = await upsertFinancialReconciliationRecord(env, {
          dedupKey: `cross_order_payment:${provider}:${gwPaymentId}:${orderNumber}`,
          recordType: 'cross_order_payment_conflict',
          orderNumber,
          relatedOrderNumber: owningOrderNumber,
          provider,
          currency,
          minorUnits: amountSubunits,
          details: {
            eventId: params.eventId,
            eventType: params.eventType,
            action: params.action,
            gatewayPaymentId: gwPaymentId,
            gatewayOrderId: gwOrderId,
            owningOrderNumber,
            targetOrderNumber: orderNumber,
          },
        });
        return {
          ok: false,
          code: 'CROSS_ORDER_GATEWAY_PAYMENT_CONFLICT',
          applied: false,
          orderId: typeof current.id === 'string' ? current.id : null,
          order: current,
          conflictOrderNumber: owningOrderNumber,
          reconciliationId: rec.record?.id || null,
        };
      }
    }

    const currentPaymentStatus = String(current.paymentStatus || 'pending');
    const existingGwPaymentId = String(current.gatewayPaymentId || '').trim() || null;

    if (params.action === 'captured') {
      if (PAID_OR_REFUNDED_ORDER_STATUSES.has(currentPaymentStatus)) {
        if (existingGwPaymentId && gwPaymentId && existingGwPaymentId !== gwPaymentId) {
          const rec = await upsertFinancialReconciliationRecord(env, {
            dedupKey: `payment_id_conflict:${provider}:${orderNumber}:${gwPaymentId}`,
            recordType: 'webhook_payment_identifier_conflict',
            orderNumber,
            provider,
            currency,
            minorUnits: amountSubunits,
            details: {
              eventId: params.eventId,
              eventType: params.eventType,
              action: params.action,
              existingGatewayPaymentId: existingGwPaymentId,
              incomingGatewayPaymentId: gwPaymentId,
              existingPaymentStatus: currentPaymentStatus,
            },
          });
          return {
            ok: false,
            code: 'CONFLICTING_GATEWAY_PAYMENT_ID',
            applied: false,
            orderId: typeof current.id === 'string' ? current.id : null,
            order: current,
            reconciliationId: rec.record?.id || null,
          };
        }

        const ledgerRes = await upsertPaymentLedger(env, {
          orderId: typeof current.id === 'string' ? current.id : null,
          orderNumber,
          provider,
          gatewayOrderId: gwOrderId || String(current.gatewayOrderId || ''),
          gatewayPaymentId: existingGwPaymentId || gwPaymentId,
          webhookEventId: params.eventId,
          amountSubunits,
          currency,
          status: 'captured',
          rawMeta: params.rawMeta || { eventType: params.eventType, eventId: params.eventId },
        });
        if (!ledgerRes.ok) {
          throw new Error(ledgerRes.error || 'Failed to update payment ledger');
        }

        if (!existingGwPaymentId && gwPaymentId) {
          const patched = {
            ...current,
            gatewayPaymentId: gwPaymentId,
            transactionRef: current.transactionRef || gwPaymentId,
            updatedAt: nowIso,
          };
          const persisted = await ensureOrderPersistedForPayment(env, patched, isPersisted);
          current = persisted.order;
        }

        return {
          ok: true,
          code:
            currentPaymentStatus === 'partially_refunded' || currentPaymentStatus === 'refunded'
              ? 'OUT_OF_ORDER_IGNORED'
              : 'ALREADY_APPLIED',
          applied: false,
          orderId: typeof current.id === 'string' ? current.id : null,
          order: current,
        };
      }

      const updated = {
        ...current,
        status: 'confirmed_live',
        paymentStatus: 'paid',
        paymentProvider: provider,
        gatewayOrderId: gwOrderId || current.gatewayOrderId,
        gatewayPaymentId: gwPaymentId || current.gatewayPaymentId,
        transactionRef: gwPaymentId || current.transactionRef,
        fulfillmentStatus: current.fulfillmentStatus === 'pending' ? 'confirmed' : current.fulfillmentStatus,
        updatedAt: nowIso,
      };
      const persisted = await ensureOrderPersistedForPayment(env, updated, isPersisted);
      const ledgerRes = await upsertPaymentLedger(env, {
        orderId: persisted.orderId,
        orderNumber,
        provider,
        gatewayOrderId: gwOrderId || String(persisted.order.gatewayOrderId || ''),
        gatewayPaymentId: gwPaymentId || (persisted.order.gatewayPaymentId ? String(persisted.order.gatewayPaymentId) : null),
        webhookEventId: params.eventId,
        amountSubunits,
        currency,
        status: 'captured',
        rawMeta: params.rawMeta || { eventType: params.eventType, eventId: params.eventId },
      });
      if (!ledgerRes.ok) {
        throw new Error(ledgerRes.error || 'Failed to update payment ledger');
      }
      return {
        ok: true,
        code: 'APPLIED',
        applied: true,
        orderId: persisted.orderId,
        order: persisted.order,
      };
    }

    if (params.action === 'authorized') {
      if (PAID_OR_REFUNDED_ORDER_STATUSES.has(currentPaymentStatus)) {
        if (existingGwPaymentId && gwPaymentId && existingGwPaymentId !== gwPaymentId) {
          const rec = await upsertFinancialReconciliationRecord(env, {
            dedupKey: `payment_id_conflict:${provider}:${orderNumber}:${gwPaymentId}`,
            recordType: 'webhook_payment_identifier_conflict',
            orderNumber,
            provider,
            currency,
            minorUnits: amountSubunits,
            details: {
              eventId: params.eventId,
              eventType: params.eventType,
              action: params.action,
              existingGatewayPaymentId: existingGwPaymentId,
              incomingGatewayPaymentId: gwPaymentId,
              existingPaymentStatus: currentPaymentStatus,
            },
          });
          return {
            ok: false,
            code: 'CONFLICTING_GATEWAY_PAYMENT_ID',
            applied: false,
            orderId: typeof current.id === 'string' ? current.id : null,
            order: current,
            reconciliationId: rec.record?.id || null,
          };
        }
        return {
          ok: true,
          code: 'OUT_OF_ORDER_IGNORED',
          applied: false,
          orderId: typeof current.id === 'string' ? current.id : null,
          order: current,
        };
      }

      const ledgerRes = await upsertPaymentLedger(env, {
        orderId: typeof current.id === 'string' ? current.id : null,
        orderNumber,
        provider,
        gatewayOrderId: gwOrderId || String(current.gatewayOrderId || ''),
        gatewayPaymentId: gwPaymentId,
        webhookEventId: params.eventId,
        amountSubunits,
        currency,
        status: 'authorized',
        rawMeta: params.rawMeta || { eventType: params.eventType, eventId: params.eventId },
      });
      if (!ledgerRes.ok) {
        throw new Error(ledgerRes.error || 'Failed to update payment ledger');
      }
      const isCaptured =
        ledgerRes.status === 'captured' ||
        ledgerRes.status === 'partially_refunded' ||
        ledgerRes.status === 'fully_refunded' ||
        ledgerRes.status === 'refunded';
      return {
        ok: true,
        code: isCaptured ? 'OUT_OF_ORDER_IGNORED' : 'APPLIED',
        applied: !isCaptured,
        orderId: typeof current.id === 'string' ? current.id : null,
        order: current,
      };
    }

    // ACTION: failed
    if (PAID_OR_REFUNDED_ORDER_STATUSES.has(currentPaymentStatus)) {
      if (existingGwPaymentId && gwPaymentId && existingGwPaymentId !== gwPaymentId) {
        const ledgerRes = await upsertPaymentLedger(env, {
          orderId: typeof current.id === 'string' ? current.id : null,
          orderNumber,
          provider,
          gatewayOrderId: gwOrderId || String(current.gatewayOrderId || ''),
          gatewayPaymentId: gwPaymentId,
          webhookEventId: params.eventId,
          amountSubunits,
          currency,
          status: 'failed',
          failureCode: params.failureCode || 'PAYMENT_FAILED',
          failureReason: params.failureReason || 'Payment failed at gateway',
          rawMeta: params.rawMeta || { eventType: params.eventType, eventId: params.eventId },
        });
        if (!ledgerRes.ok) {
          throw new Error(ledgerRes.error || 'Failed to record failed payment attempt');
        }
      }
      return {
        ok: true,
        code: 'OUT_OF_ORDER_IGNORED',
        applied: false,
        orderId: typeof current.id === 'string' ? current.id : null,
        order: current,
      };
    }

    const ledgerRes = await upsertPaymentLedger(env, {
      orderId: typeof current.id === 'string' ? current.id : null,
      orderNumber,
      provider,
      gatewayOrderId: gwOrderId,
      gatewayPaymentId: gwPaymentId,
      webhookEventId: params.eventId,
      amountSubunits,
      currency,
      status: 'failed',
      failureCode: params.failureCode || 'PAYMENT_FAILED',
      failureReason: params.failureReason || 'Payment failed at gateway',
      rawMeta: params.rawMeta || { eventType: params.eventType, eventId: params.eventId },
    });
    if (!ledgerRes.ok) {
      throw new Error(ledgerRes.error || 'Failed to record failed payment attempt');
    }

    if (currentPaymentStatus === 'failed') {
      return {
        ok: true,
        code: 'ALREADY_FAILED',
        applied: false,
        orderId: typeof current.id === 'string' ? current.id : null,
        order: current,
      };
    }

    const persisted = await ensureOrderPersistedForPayment(
      env,
      { ...current, paymentStatus: 'failed', updatedAt: nowIso },
      isPersisted,
    );
    isPersisted = true;
    return {
      ok: true,
      code: 'APPLIED',
      applied: true,
      orderId: persisted.orderId,
      order: persisted.order,
    };
  });
}

interface WebhookDisputeTransitionResult {
  ok: boolean;
  code: string;
  applied: boolean;
  disputeStatus: Exclude<DisputeStatusValue, 'none'>;
  conflictOrderNumber?: string | null;
}

/**
 * Phase 9: Authoritative atomic dispute webhook transition.
 * Prevents cross-order dispute ID collisions and out-of-order regression from terminal dispute statuses.
 */
async function applyWebhookDisputeTransition(
  env: Env,
  params: {
    match: Record<string, unknown>;
    persistedInDb: boolean;
    provider: 'razorpay' | 'stripe' | 'cashfree' | 'paypal';
    providerDisputeId: string;
    gatewayPaymentId: string | null;
    amountSubunits: number;
    currency: string;
    reasonCode: string | null;
    status: Exclude<DisputeStatusValue, 'none'>;
    evidenceDueAt?: string | null;
    rawMeta?: Record<string, unknown>;
  },
): Promise<WebhookDisputeTransitionResult> {
  const orderNumber = String(params.match.orderNumber || '').trim();
  const provider = params.provider.trim().toLowerCase();
  const providerDisputeId = params.providerDisputeId.trim();
  const amountSubunits = Math.max(0, Math.round(params.amountSubunits || 0));
  const currency = (params.currency || 'INR').trim().toUpperCase();

  if (isSupabaseConfigured(env)) {
    if (!params.persistedInDb) {
      await ensureOrderPersistedForPayment(env, params.match, false);
    }

    const rpcRes = await supabaseAdminFetch(env, 'rpc/apply_webhook_dispute_transition_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_order_number: orderNumber,
        p_provider: provider,
        p_provider_dispute_id: providerDisputeId,
        p_gateway_payment_id: params.gatewayPaymentId || null,
        p_amount_subunits: amountSubunits,
        p_currency: currency,
        p_reason_code: params.reasonCode || null,
        p_status: params.status,
        p_evidence_due_at: params.evidenceDueAt || null,
        p_raw_meta: params.rawMeta || {},
      }),
    });

    if (!rpcRes || !rpcRes.ok) {
      const inspected = await inspectSupabaseError(
        'apply_webhook_dispute_transition_atomic',
        rpcRes,
        'Unable to apply payment dispute webhook transition.',
      );
      throw new Error(inspected.safeMessage);
    }

    const rows = (await rpcRes.json().catch(() => [])) as Array<{
      ok?: boolean;
      code?: string;
      applied?: boolean;
      dispute_status?: Exclude<DisputeStatusValue, 'none'>;
      conflict_order_number?: string | null;
    }>;
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row) {
      throw new Error('Empty response from apply_webhook_dispute_transition_atomic.');
    }

    return {
      ok: Boolean(row.ok),
      code: String(row.code || (row.ok ? 'APPLIED' : 'DISPUTE_TRANSITION_REJECTED')),
      applied: Boolean(row.applied),
      disputeStatus: row.dispute_status || params.status,
      conflictOrderNumber: row.conflict_order_number || null,
    };
  }

  if (isProductionEnv(env)) {
    throw new Error('Database persistence is required for dispute webhook transitions in production.');
  }

  return withKeyLock(`dispute:${provider}:${providerDisputeId}`, async () => {
    const nowIso = new Date().toISOString();
    const rankOf = (s: Exclude<DisputeStatusValue, 'none'>): number => {
      if (s === 'won' || s === 'lost' || s === 'closed') return 3;
      if (s === 'under_review') return 2;
      return 1;
    };

    const existingIdx = runtimeState.paymentDisputes.findIndex(
      (d) => d.provider.trim().toLowerCase() === provider && d.providerDisputeId.trim() === providerDisputeId,
    );
    const existing = existingIdx >= 0 ? runtimeState.paymentDisputes[existingIdx] : undefined;

    if (existing) {
      if (existing.orderNumber && existing.orderNumber !== orderNumber) {
        await upsertFinancialReconciliationRecord(env, {
          dedupKey: `cross_order_dispute:${provider}:${providerDisputeId}:${orderNumber}`,
          recordType: 'webhook_dispute_conflict',
          orderNumber,
          relatedOrderNumber: existing.orderNumber,
          provider,
          currency,
          minorUnits: amountSubunits,
          details: {
            providerDisputeId,
            owningOrderNumber: existing.orderNumber,
            targetOrderNumber: orderNumber,
            incomingStatus: params.status,
          },
        });
        return {
          ok: false,
          code: 'CROSS_ORDER_DISPUTE_CONFLICT',
          applied: false,
          disputeStatus: existing.status,
          conflictOrderNumber: existing.orderNumber,
        };
      }

      if (rankOf(existing.status) > rankOf(params.status)) {
        return {
          ok: true,
          code: 'OUT_OF_ORDER_IGNORED',
          applied: false,
          disputeStatus: existing.status,
        };
      }

      if (existing.status === params.status) {
        return {
          ok: true,
          code: 'ALREADY_APPLIED',
          applied: false,
          disputeStatus: existing.status,
        };
      }
    }

    const record = {
      id: existing ? existing.id : `dsp_${Date.now()}_${randomHex(3)}`,
      orderNumber,
      provider,
      providerDisputeId,
      gatewayPaymentId: params.gatewayPaymentId || existing?.gatewayPaymentId || null,
      amountSubunits: amountSubunits > 0 ? amountSubunits : existing?.amountSubunits || 0,
      currency,
      reasonCode: params.reasonCode || existing?.reasonCode || null,
      status: params.status,
      evidenceDueAt: params.evidenceDueAt || existing?.evidenceDueAt || null,
      rawMeta: { ...(existing?.rawMeta || {}), ...(params.rawMeta || {}) },
      createdAt: existing ? existing.createdAt : nowIso,
      updatedAt: nowIso,
    };
    if (existingIdx >= 0) {
      runtimeState.paymentDisputes[existingIdx] = record;
    } else {
      runtimeState.paymentDisputes.unshift(record);
    }

    const currentOrder =
      runtimeState.orders.find((o) => String(o.orderNumber) === orderNumber) || params.match;
    await ensureOrderPersistedForPayment(
      env,
      { ...currentOrder, disputeStatus: params.status, updatedAt: nowIso },
      params.persistedInDb || runtimeState.orders.some((o) => String(o.orderNumber) === orderNumber),
    );

    return {
      ok: true,
      code: 'APPLIED',
      applied: true,
      disputeStatus: params.status,
    };
  });
}

/**
 * N2: Computes the exact 2-decimal INR equivalent for a gateway refund webhook without
 * fabricating INR 1 (`Math.max(1, ...)`) and without truncating sub-rupee INR refunds
 * (e.g. 40 paise -> 0.40 INR) to 0.
 *
 * Returns `0` ONLY when:
 *   1. `refundSubunits <= 0` (genuine zero/negative gateway refund), OR
 *   2. `refundSubunits > 0` in a non-INR currency whose proportional INR equivalent is
 *      strictly below 0.005 INR (rounds to 0.00 in NUMERIC(12,2)) or lacks an order baseline.
 */
export function computeWebhookRefundInrEquivalent(params: {
  refundSubunits: number;
  refundCurrency: string;
  expectedSubunits: number;
  orderTotalINR: number;
  remainingRefundableINR?: number;
  alreadyRefundedSubunits?: number;
}): number {
  const refundSubunits = Math.max(0, Math.round(Number(params.refundSubunits) || 0));
  if (refundSubunits <= 0) return 0;

  const currency = String(params.refundCurrency || 'INR').trim().toUpperCase();
  const orderTotalINR = Math.max(0, Number(params.orderTotalINR) || 0);
  const expectedSubunits = Math.max(0, Math.round(Number(params.expectedSubunits) || 0));
  const alreadySubunits = Math.max(0, Math.round(Number(params.alreadyRefundedSubunits) || 0));

  if (currency === 'INR') {
    return Number((refundSubunits / 100).toFixed(2));
  }

  if (expectedSubunits <= 0 || orderTotalINR <= 0) {
    return 0;
  }

  const remainingSubunits = Math.max(0, expectedSubunits - alreadySubunits);
  if (
    ((remainingSubunits > 0 && refundSubunits >= remainingSubunits) || refundSubunits >= expectedSubunits) &&
    typeof params.remainingRefundableINR === 'number'
  ) {
    return Number(Math.max(0, params.remainingRefundableINR).toFixed(2));
  }

  return Number(((refundSubunits / expectedSubunits) * orderTotalINR).toFixed(2));
}

async function recordProcessedWebhookRefund(
  env: Env,
  params: {
    orderNumber: string;
    provider: 'razorpay' | 'paypal' | 'stripe' | 'cashfree';
    refundId: string;
    refundCurrency: string;
    refundSubunits: number;
    refundInrEquivalent: number;
    expectedCurrency: string;
    expectedSubunits: number;
    orderTotalINR: number;
    legacyRefundedINR: number;
    persistProcessedRow: boolean;
    reason: string;
    targetStatus?: 'processed' | 'failed';
    refundRecordId?: string | null;
    errorMessage?: string | null;
  },
): Promise<{
  alreadyRecorded: boolean;
  terminalConflict: boolean;
  crossOrderConflict: boolean;
  gatewayCollisionConflict: boolean;
  overRefundBlocked: boolean;
  ignoredInvalidAmount: boolean;
  requiresManualReview: boolean;
  code?: string;
  cumulativeRefundedSubunits: number;
  cumulativeRefundedINR: number;
  isFull: boolean;
}> {
  const {
    orderNumber,
    provider: rawProvider,
    refundId: rawRefundId,
    refundCurrency,
    refundSubunits,
    refundInrEquivalent,
    expectedCurrency,
    expectedSubunits,
    orderTotalINR,
    legacyRefundedINR,
    persistProcessedRow,
    reason,
    targetStatus = 'processed',
    refundRecordId = null,
    errorMessage = null,
  } = params;

  const provider = String(rawProvider || '').trim().toLowerCase();
  const refundId = String(rawRefundId || '').trim();
  const nowIso = new Date().toISOString();
  const isUuid =
    typeof refundRecordId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(refundRecordId.trim());
  let alreadyRecorded = false;
  let terminalConflict = false;
  let crossOrderConflict = false;
  let gatewayCollisionConflict = false;
  let overRefundBlocked = false;
  let ignoredInvalidAmount = false;
  let requiresManualReview = false;
  let resultCode: string | undefined;
  let cumulativeSubunits = 0;
  let cumulativeINR = 0;
  let isAlreadyRefundedOrder = false;

  const ZERO_AMOUNT_IGNORE_CODES = new Set([
    'UNMATCHED_ZERO_AMOUNT_FAILED_IGNORED',
    'UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED',
    'INVALID_ZERO_AMOUNT_IGNORED',
  ]);
  const DETERMINISTIC_GATEWAY_COLLISION_CODES = new Set([
    'DUPLICATE_GATEWAY_REFUND_ID',
    'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION',
    'AMBIGUOUS_REFUND_RESERVATION_MATCH',
    'GATEWAY_REFUND_ID_MISMATCH',
    'GATEWAY_REFUND_AMOUNT_MISMATCH',
    'GATEWAY_REFUND_LEDGER_CONFLICT',
  ]);
  const REVIEW_REQUIRED_CODE = 'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED';

  if (isSupabaseConfigured(env)) {
    if (persistProcessedRow && refundId.length > 0) {
      const rpcRes = await supabaseAdminFetch(env, 'rpc/record_webhook_refund_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_order_number: orderNumber,
          p_provider: provider,
          p_gateway_refund_id: refundId,
          p_status: targetStatus,
          p_refund_currency: refundCurrency,
          p_refund_amount_subunits: refundSubunits,
          p_amount_inr: refundInrEquivalent,
          p_refund_record_id: isUuid ? refundRecordId!.trim() : null,
          p_reason: reason,
          p_error_message: targetStatus === 'failed' ? errorMessage || 'Gateway refund failed' : null,
          p_raw_meta: { source: 'webhook', recordedAt: nowIso },
        }),
      });
      if (!rpcRes || !rpcRes.ok) {
        throw new Error('Failed to atomically record webhook refund in Supabase');
      }
      const rpcRows = (await rpcRes.json().catch(() => [])) as Array<{
        ok?: boolean;
        code?: string;
        status?: string;
        was_existing?: boolean;
        cumulative_refunded_subunits?: number;
        cumulative_refunded_inr?: number;
        order_payment_status?: string;
      }>;
      const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
      if (!row) {
        throw new Error('record_webhook_refund_atomic returned empty result');
      }
      resultCode = typeof row.code === 'string' ? row.code : undefined;
      isAlreadyRefundedOrder = row.order_payment_status === 'refunded';
      if (row.ok !== true) {
        if (row.code === 'TERMINAL_STATE_CONFLICT') {
          terminalConflict = true;
          alreadyRecorded = true;
          cumulativeSubunits = Number(row.cumulative_refunded_subunits || 0);
          cumulativeINR = Number(row.cumulative_refunded_inr || 0);
        } else if (row.code === 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT') {
          crossOrderConflict = true;
          cumulativeSubunits = Number(row.cumulative_refunded_subunits || 0);
          cumulativeINR = Number(row.cumulative_refunded_inr || 0);
        } else if (row.code && DETERMINISTIC_GATEWAY_COLLISION_CODES.has(row.code)) {
          gatewayCollisionConflict = true;
          cumulativeSubunits = Number(row.cumulative_refunded_subunits || 0);
          cumulativeINR = Number(row.cumulative_refunded_inr || 0);
        } else if (row.code === 'ALREADY_REFUNDED' || row.code === 'EXCEEDS_REFUNDABLE_BALANCE') {
          overRefundBlocked = true;
          cumulativeSubunits = Number(row.cumulative_refunded_subunits || 0);
          cumulativeINR = Number(row.cumulative_refunded_inr || 0);
        } else {
          throw new Error(`Webhook refund persistence failed (${row.code || 'UNKNOWN'})`);
        }
      } else if (resultCode === REVIEW_REQUIRED_CODE) {
        requiresManualReview = true;
        ignoredInvalidAmount = false;
        alreadyRecorded = false;
        cumulativeSubunits = Number(row.cumulative_refunded_subunits || 0);
        cumulativeINR = Number(row.cumulative_refunded_inr || 0);
      } else if (resultCode && ZERO_AMOUNT_IGNORE_CODES.has(resultCode)) {
        ignoredInvalidAmount = true;
        alreadyRecorded = false;
        cumulativeSubunits = Number(row.cumulative_refunded_subunits || 0);
        cumulativeINR = Number(row.cumulative_refunded_inr || 0);
      } else {
        alreadyRecorded = resultCode === 'UNCHANGED';
        cumulativeSubunits = Number(row.cumulative_refunded_subunits || 0);
        cumulativeINR = Number(row.cumulative_refunded_inr || 0);
        if (resultCode === 'UPDATED' && targetStatus === 'processed') {
          await markFinancialReconciliationResolvedByDedupKey(
            env,
            `tiny_positive:${provider}:${refundId}:${orderNumber}`,
            'Resolved by finalized refund record',
          );
        }
      }
    } else {
      // Informational webhook (e.g. refund.created): read processed totals without mutating
      const existingRes = await supabaseAdminFetch(
        env,
        `order_refunds?order_number=eq.${encodeURIComponent(
          orderNumber,
        )}&status=eq.processed&select=provider,gateway_refund_id,refund_currency,refund_amount_subunits,amount_inr`,
        { method: 'GET' },
      );
      const rows =
        existingRes && existingRes.ok
          ? ((await existingRes.json().catch(() => [])) as Array<Record<string, unknown>>)
          : [];
      const seenPairs = new Set<string>();
      let rowsSubunits = 0;
      for (const r of rows) {
        if (r.provider && r.gateway_refund_id) {
          seenPairs.add(`${String(r.provider).toLowerCase()}:${String(r.gateway_refund_id).trim()}`);
        }
        if (String(r.refund_currency || expectedCurrency).toUpperCase() === expectedCurrency) {
          rowsSubunits += Number(r.refund_amount_subunits) || 0;
        }
      }
      try {
        const prRes = await supabaseAdminFetch(
          env,
          `provider_refund_ledger?order_number=eq.${encodeURIComponent(orderNumber)}&status=eq.processed&select=provider,gateway_refund_id,currency,minor_units`,
          { method: 'GET' },
        );
        if (prRes && prRes.ok) {
          const prRows = (await prRes.json().catch(() => [])) as Array<Record<string, unknown>>;
          if (Array.isArray(prRows)) {
            for (const pl of prRows) {
              const pairKey = `${String(pl.provider || '').toLowerCase()}:${String(pl.gateway_refund_id || '').trim()}`;
              if (seenPairs.has(pairKey)) continue;
              if (String(pl.currency || expectedCurrency).toUpperCase() === expectedCurrency) {
                rowsSubunits += Number(pl.minor_units) || 0;
              }
            }
          }
        }
      } catch {
        // Optional best-effort read
      }
      const legacyFloor = Number(Math.max(0, Number(legacyRefundedINR) || 0).toFixed(2));
      const legacySubunits =
        legacyFloor > 0 && orderTotalINR > 0 && expectedSubunits > 0
          ? Math.min(expectedSubunits, Math.round((legacyFloor / orderTotalINR) * expectedSubunits))
          : 0;
      cumulativeSubunits = Math.max(rowsSubunits, legacySubunits);
      const rowsInr = Number(
        rows.reduce((sum, r) => sum + (Number(r.amount_inr) || 0), 0).toFixed(2),
      );
      cumulativeINR = Number(
        Math.max(legacyFloor, Math.min(orderTotalINR, rowsInr)).toFixed(2),
      );
    }
  } else {
    const runLocalWebhookRefund = async () => {
      const isRowHeld = (r: OrderRefundRecord): boolean =>
        r.status === 'unknown' &&
        Boolean(
          r.rawMeta &&
            (r.rawMeta.heldForReview === true || String(r.rawMeta.heldForReview || '').toLowerCase() === 'true'),
        );

      const legacyFloorINR = Number(Math.max(0, Number(legacyRefundedINR) || 0).toFixed(2));
      const orderLocal = runtimeState.orders.find((o) => String(o.orderNumber || '') === orderNumber);
      isAlreadyRefundedOrder = String(orderLocal?.paymentStatus || '') === 'refunded';
      const activeRows = runtimeState.orderRefunds.filter(
        (r) => r.orderNumber === orderNumber && r.status !== 'merged',
      );
      const liveGwPairs = new Set(
        activeRows
          .filter((r) => r.gatewayRefundId && (r.status === 'processed' || r.status === 'pending' || r.status === 'unknown'))
          .map((r) => `${r.provider.toLowerCase()}:${String(r.gatewayRefundId).trim()}`),
      );
      const preRows = activeRows.filter((r) => r.status === 'processed');
      const inflightRows = activeRows.filter(
        (r) => r.status === 'pending' || r.status === 'unknown',
      );
      const prPreProcessedSub = runtimeState.providerRefundLedger
        .filter(
          (pl) =>
            pl.orderNumber === orderNumber &&
            pl.status === 'processed' &&
            String(pl.currency || expectedCurrency).toUpperCase() === expectedCurrency &&
            !liveGwPairs.has(`${pl.provider.toLowerCase()}:${pl.gatewayRefundId.trim()}`),
        )
        .reduce((sum, pl) => sum + (Number(pl.minorUnits) || 0), 0);
      const prPreInflightSub = runtimeState.providerRefundLedger
        .filter(
          (pl) =>
            pl.orderNumber === orderNumber &&
            (pl.status === 'pending' || pl.status === 'unknown') &&
            String(pl.currency || expectedCurrency).toUpperCase() === expectedCurrency &&
            !liveGwPairs.has(`${pl.provider.toLowerCase()}:${pl.gatewayRefundId.trim()}`),
        )
        .reduce((sum, pl) => sum + (Number(pl.minorUnits) || 0), 0);

      const preProcessedSub =
        preRows
          .filter((r) => String(r.refundCurrency || expectedCurrency).toUpperCase() === expectedCurrency)
          .reduce((sum, r) => sum + (Number(r.refundAmountSubunits) || 0), 0) + prPreProcessedSub;
      const preInflightSub =
        inflightRows
          .filter((r) => String(r.refundCurrency || expectedCurrency).toUpperCase() === expectedCurrency)
          .reduce((sum, r) => sum + (Number(r.refundAmountSubunits) || 0), 0) + prPreInflightSub;
      const preProcessedINR = Number(
        preRows.reduce((sum, r) => sum + (Number(r.amountINR) || 0), 0).toFixed(2),
      );
      const legacySub =
        orderTotalINR > 0 && legacyFloorINR > 0 && expectedSubunits > 0
          ? Math.min(expectedSubunits, Math.round((legacyFloorINR / orderTotalINR) * expectedSubunits))
          : 0;
      const effectivePreSub = Math.max(preProcessedSub, legacySub) + preInflightSub;

      const crossOrderOwner =
        persistProcessedRow && refundId.length > 0
          ? runtimeState.orderRefunds.find(
              (r) =>
                r.status !== 'merged' &&
                r.provider.toLowerCase() === provider &&
                r.gatewayRefundId?.trim() === refundId &&
                r.orderNumber !== orderNumber,
            ) ||
            runtimeState.providerRefundLedger.find(
              (pl) =>
                pl.provider.toLowerCase() === provider &&
                pl.gatewayRefundId.trim() === refundId &&
                pl.orderNumber !== orderNumber,
            )
          : undefined;

      if (crossOrderOwner) {
        crossOrderConflict = true;
        resultCode = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT';
        await upsertFinancialReconciliationRecord(env, {
          dedupKey: `cross_order:${provider}:${refundId}:${orderNumber}`,
          recordType: 'cross_order_refund_conflict',
          status: 'open',
          orderNumber,
          relatedOrderNumber: crossOrderOwner.orderNumber,
          provider,
          gatewayRefundId: refundId,
          refundId: crossOrderOwner.id,
          currency: refundCurrency,
          minorUnits: refundSubunits,
          details: {
            source: 'local_record_webhook_refund',
            owningOrderNumber: crossOrderOwner.orderNumber,
          },
        });
      } else {
        const rows = activeRows;
        const existingWithId = rows.find(
          (r) => r.provider.toLowerCase() === provider && r.gatewayRefundId?.trim() === refundId && refundId.length > 0,
        );

        if (persistProcessedRow && refundId.length > 0) {
          const normalizedAmountINR = Number(Math.max(0, Number(refundInrEquivalent) || 0).toFixed(2));
          const hasPositiveSubunits = refundSubunits > 0;
          const hasPositiveInr = normalizedAmountINR > 0;

          let matchedRow =
            existingWithId ||
            (refundRecordId ? rows.find((r) => r.id === refundRecordId) : undefined);

          let ambiguousCandidates: OrderRefundRecord[] = [];
          if (!matchedRow && hasPositiveSubunits) {
            ambiguousCandidates = rows
              .filter(
                (r) =>
                  r.provider.toLowerCase() === provider &&
                  (r.status === 'pending' || r.status === 'unknown') &&
                  !isRowHeld(r) &&
                  !r.gatewayRefundId &&
                  Number(r.refundAmountSubunits || 0) === refundSubunits &&
                  String(r.refundCurrency || expectedCurrency).toUpperCase() === refundCurrency,
              )
              .sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''));
            if (ambiguousCandidates.length === 1) {
              matchedRow = ambiguousCandidates[0];
            }
          }

          if (!matchedRow && ambiguousCandidates.length > 1) {
            gatewayCollisionConflict = true;
            resultCode = 'AMBIGUOUS_REFUND_RESERVATION_MATCH';
            await upsertFinancialReconciliationRecord(env, {
              dedupKey: `ambiguous_wh_refund:${provider}:${refundId}:${orderNumber}`,
              recordType: 'ambiguous_webhook_refund_match',
              status: 'open',
              orderNumber,
              provider,
              gatewayRefundId: refundId,
              currency: refundCurrency,
              minorUnits: refundSubunits,
              details: {
                source: 'local_record_webhook_refund',
                targetStatus,
                candidateCount: ambiguousCandidates.length,
                candidateRefundIds: ambiguousCandidates.map((c) => c.id),
              },
            });
          } else if (matchedRow) {
            const existingRowGw = matchedRow.gatewayRefundId ? matchedRow.gatewayRefundId.trim() : null;
            if (isRowHeld(matchedRow)) {
              gatewayCollisionConflict = true;
              resultCode = 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION';
              await upsertFinancialReconciliationRecord(env, {
                dedupKey: `held_wh:${provider}:${refundId}:${matchedRow.id}`,
                recordType: 'held_reservation_conflict_review',
                status: 'open',
                orderNumber,
                provider,
                gatewayRefundId: refundId,
                refundId: matchedRow.id,
                currency: refundCurrency,
                minorUnits: refundSubunits,
                details: {
                  source: 'local_record_webhook_refund',
                  targetStatus,
                  existingGatewayRefundId: existingRowGw,
                  reservationHeld: true,
                },
              });
            } else if (existingRowGw && existingRowGw !== refundId) {
              gatewayCollisionConflict = true;
              resultCode = 'GATEWAY_REFUND_ID_MISMATCH';
              if (matchedRow.status === 'pending' || matchedRow.status === 'unknown') {
                matchedRow.status = 'unknown';
                matchedRow.errorMessage = `GATEWAY_REFUND_ID_MISMATCH: gateway refund ID ${refundId} conflicts with existing ${existingRowGw}; reservation HELD for review`.slice(
                  0,
                  500,
                );
                matchedRow.rawMeta = {
                  ...(matchedRow.rawMeta || {}),
                  conflictCode: 'GATEWAY_REFUND_ID_MISMATCH',
                  claimedGatewayRefundId: refundId,
                  existingGatewayRefundId: existingRowGw,
                  heldForReview: true,
                  heldAt: nowIso,
                };
                matchedRow.updatedAt = nowIso;
              }
              await upsertFinancialReconciliationRecord(env, {
                dedupKey: `gw_mismatch:${provider}:${refundId}:${orderNumber}:${matchedRow.id}`,
                recordType: 'gateway_refund_id_mismatch_review',
                status: 'open',
                orderNumber,
                provider,
                gatewayRefundId: refundId,
                refundId: matchedRow.id,
                currency: refundCurrency,
                minorUnits: refundSubunits,
                details: {
                  source: 'local_record_webhook_refund',
                  existingGatewayRefundId: existingRowGw,
                  claimedGatewayRefundId: refundId,
                },
              });
            } else if (
              (matchedRow.status === 'processed' && targetStatus !== 'processed') ||
              (matchedRow.status === 'failed' && targetStatus !== 'failed')
            ) {
              terminalConflict = true;
              alreadyRecorded = true;
              resultCode = 'TERMINAL_STATE_CONFLICT';
            } else if (targetStatus === 'processed' && !hasPositiveSubunits) {
              ignoredInvalidAmount = true;
              resultCode = 'INVALID_ZERO_AMOUNT_IGNORED';
            } else {
              const sameOrderPr = runtimeState.providerRefundLedger.find(
                (pl) =>
                  pl.provider.toLowerCase() === provider &&
                  pl.gatewayRefundId.trim() === refundId &&
                  pl.orderNumber === orderNumber,
              );
              if (
                sameOrderPr &&
                ((sameOrderPr.status === 'failed' && targetStatus === 'processed') ||
                  (sameOrderPr.status === 'processed' && targetStatus === 'failed'))
              ) {
                gatewayCollisionConflict = true;
                resultCode = 'GATEWAY_REFUND_LEDGER_CONFLICT';
                if (matchedRow.status === 'pending' || matchedRow.status === 'unknown') {
                  matchedRow.status = 'unknown';
                  matchedRow.rawMeta = {
                    ...(matchedRow.rawMeta || {}),
                    conflictCode: 'GATEWAY_REFUND_LEDGER_CONFLICT',
                    claimedGatewayRefundId: refundId,
                    heldForReview: true,
                    heldAt: nowIso,
                  };
                  matchedRow.updatedAt = nowIso;
                }
                await upsertFinancialReconciliationRecord(env, {
                  dedupKey: `gw_ref_mismatch:${provider}:${refundId}:${orderNumber}:${matchedRow.id}`,
                  recordType: 'gateway_refund_reference_mismatch',
                  status: 'open',
                  orderNumber,
                  provider,
                  gatewayRefundId: refundId,
                  refundId: matchedRow.id,
                  currency: refundCurrency,
                  minorUnits: refundSubunits,
                  details: { source: 'local_record_webhook_refund', ledgerStatus: sameOrderPr.status, targetStatus },
                });
              } else if (
                sameOrderPr &&
                hasPositiveSubunits &&
                (String(sameOrderPr.currency).toUpperCase() !== refundCurrency ||
                  Number(sameOrderPr.minorUnits) !== refundSubunits)
              ) {
                gatewayCollisionConflict = true;
                resultCode = 'GATEWAY_REFUND_AMOUNT_MISMATCH';
                if (matchedRow.status === 'pending' || matchedRow.status === 'unknown') {
                  matchedRow.status = 'unknown';
                  matchedRow.rawMeta = {
                    ...(matchedRow.rawMeta || {}),
                    conflictCode: 'GATEWAY_REFUND_AMOUNT_MISMATCH',
                    claimedGatewayRefundId: refundId,
                    heldForReview: true,
                    heldAt: nowIso,
                  };
                  matchedRow.updatedAt = nowIso;
                }
                await upsertFinancialReconciliationRecord(env, {
                  dedupKey: `gw_ref_mismatch:${provider}:${refundId}:${orderNumber}:${matchedRow.id}`,
                  recordType: 'gateway_refund_reference_mismatch',
                  status: 'open',
                  orderNumber,
                  provider,
                  gatewayRefundId: refundId,
                  refundId: matchedRow.id,
                  currency: refundCurrency,
                  minorUnits: refundSubunits,
                  details: {
                    source: 'local_record_webhook_refund',
                    ledgerMinorUnits: sameOrderPr.minorUnits,
                    webhookMinorUnits: refundSubunits,
                  },
                });
              } else if (
                targetStatus === 'processed' &&
                matchedRow.status !== 'processed' &&
                matchedRow.status !== 'pending' &&
                matchedRow.status !== 'unknown' &&
                expectedSubunits > 0 &&
                effectivePreSub + refundSubunits > expectedSubunits
              ) {
                overRefundBlocked = true;
                resultCode =
                  effectivePreSub >= expectedSubunits
                    ? 'ALREADY_REFUNDED'
                    : 'EXCEEDS_REFUNDABLE_BALANCE';
                await upsertFinancialReconciliationRecord(env, {
                  dedupKey: `over_refund:${provider}:${refundId}:${orderNumber}`,
                  recordType: 'over_refund_blocked',
                  status: 'open',
                  orderNumber,
                  provider,
                  gatewayRefundId: refundId,
                  refundId: matchedRow.id,
                  currency: refundCurrency,
                  minorUnits: refundSubunits,
                  expectedINR: orderTotalINR,
                  observedINR: Number((Math.max(legacyFloorINR, preProcessedINR) + normalizedAmountINR).toFixed(2)),
                  details: {
                    source: 'local_record_webhook_refund',
                    processedSubunits: effectivePreSub,
                    incomingSubunits: refundSubunits,
                    orderTotalSubunits: expectedSubunits,
                  },
                });
              } else {
                alreadyRecorded =
                  matchedRow.status === targetStatus && existingRowGw === refundId;
                resultCode = alreadyRecorded ? 'UNCHANGED' : 'UPDATED';
                matchedRow.status = targetStatus;
                matchedRow.gatewayRefundId = matchedRow.gatewayRefundId || refundId;
                matchedRow.errorMessage =
                  targetStatus === 'processed' ? null : errorMessage || matchedRow.errorMessage || 'Gateway refund failed';
                matchedRow.updatedAt = nowIso;
                if (resultCode === 'UPDATED' && targetStatus === 'processed') {
                  await markFinancialReconciliationResolvedByDedupKey(
                    env,
                    `tiny_positive:${provider}:${refundId}:${orderNumber}`,
                    'Resolved by finalized refund record',
                  );
                }
              }
            }
          } else {
            const existingPr = runtimeState.providerRefundLedger.find(
              (pl) =>
                pl.provider.toLowerCase() === provider &&
                pl.gatewayRefundId.trim() === refundId &&
                pl.orderNumber === orderNumber,
            );
            if (existingPr) {
              if (
                (existingPr.status === 'processed' && targetStatus !== 'processed') ||
                (existingPr.status === 'failed' && targetStatus !== 'failed')
              ) {
                terminalConflict = true;
                alreadyRecorded = true;
                resultCode = 'TERMINAL_STATE_CONFLICT';
              } else if (
                hasPositiveSubunits &&
                (String(existingPr.currency).toUpperCase() !== refundCurrency ||
                  Number(existingPr.minorUnits) !== refundSubunits)
              ) {
                gatewayCollisionConflict = true;
                resultCode = 'GATEWAY_REFUND_AMOUNT_MISMATCH';
                await upsertFinancialReconciliationRecord(env, {
                  dedupKey: `gw_ref_mismatch:${provider}:${refundId}:${orderNumber}:${existingPr.id}`,
                  recordType: 'gateway_refund_reference_mismatch',
                  status: 'open',
                  orderNumber,
                  provider,
                  gatewayRefundId: refundId,
                  currency: refundCurrency,
                  minorUnits: refundSubunits,
                  details: {
                    source: 'local_record_webhook_refund_pr_replay',
                    ledgerMinorUnits: existingPr.minorUnits,
                    webhookMinorUnits: refundSubunits,
                  },
                });
              } else if ((Number(existingPr.amountINR) || 0) <= 0 || !hasPositiveInr) {
                requiresManualReview = true;
                resultCode = REVIEW_REQUIRED_CODE;
                await upsertFinancialReconciliationRecord(env, {
                  dedupKey: `tiny_positive:${provider}:${refundId}:${orderNumber}`,
                  recordType: 'tiny_positive_zero_inr_refund',
                  status: 'open',
                  orderNumber,
                  provider,
                  gatewayRefundId: refundId,
                  currency: refundCurrency,
                  minorUnits: refundSubunits,
                  expectedINR: 0,
                  observedINR: 0,
                  details: { source: 'local_record_webhook_refund_replay', targetStatus },
                });
              }
            } else if (!hasPositiveSubunits) {
              ignoredInvalidAmount = true;
              resultCode =
                targetStatus === 'failed'
                  ? 'UNMATCHED_ZERO_AMOUNT_FAILED_IGNORED'
                  : 'UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED';
            } else if (
              targetStatus === 'processed' &&
              (isAlreadyRefundedOrder ||
                (expectedSubunits > 0 && effectivePreSub + refundSubunits > expectedSubunits))
            ) {
              overRefundBlocked = true;
              resultCode =
                isAlreadyRefundedOrder || (expectedSubunits > 0 && effectivePreSub >= expectedSubunits)
                  ? 'ALREADY_REFUNDED'
                  : 'EXCEEDS_REFUNDABLE_BALANCE';
              await upsertFinancialReconciliationRecord(env, {
                dedupKey: `over_refund:${provider}:${refundId}:${orderNumber}`,
                recordType: 'over_refund_blocked',
                status: 'open',
                orderNumber,
                provider,
                gatewayRefundId: refundId,
                currency: refundCurrency,
                minorUnits: refundSubunits,
                expectedINR: orderTotalINR,
                observedINR: Number((Math.max(legacyFloorINR, preProcessedINR) + normalizedAmountINR).toFixed(2)),
                details: {
                  source: 'local_record_webhook_refund',
                  processedSubunits: effectivePreSub,
                  incomingSubunits: refundSubunits,
                  orderTotalSubunits: expectedSubunits,
                },
              });
            } else if (!hasPositiveInr) {
              runtimeState.providerRefundLedger.unshift({
                id: `prl_${Date.now()}_${randomHex(3)}`,
                orderNumber,
                provider,
                gatewayRefundId: refundId,
                currency: refundCurrency,
                minorUnits: refundSubunits,
                amountINR: 0,
                status: targetStatus,
                source: 'webhook',
                rawMeta: { reason, recordedAt: nowIso },
                createdAt: nowIso,
                updatedAt: nowIso,
              });
              requiresManualReview = true;
              resultCode = REVIEW_REQUIRED_CODE;
            } else {
              resultCode = 'CREATED';
              runtimeState.orderRefunds.unshift({
                id: `rfnd_${Date.now()}_${randomHex(3)}`,
                orderNumber,
                provider,
                gatewayRefundId: refundId,
                amountINR: normalizedAmountINR,
                refundCurrency,
                refundAmountSubunits: refundSubunits,
                idempotencyKey: `webhook:${provider}:${refundId}`,
                reason,
                status: targetStatus,
                errorMessage: targetStatus === 'failed' ? errorMessage || 'Gateway refund failed' : null,
                createdAt: nowIso,
                updatedAt: nowIso,
              });
            }
          }
        }
      }

      const postActiveRows = runtimeState.orderRefunds.filter(
        (r) => r.orderNumber === orderNumber && r.status !== 'merged',
      );
      const postLiveGwPairs = new Set(
        postActiveRows
          .filter((r) => r.gatewayRefundId && (r.status === 'processed' || r.status === 'pending' || r.status === 'unknown'))
          .map((r) => `${r.provider.toLowerCase()}:${String(r.gatewayRefundId).trim()}`),
      );
      const processedRows = postActiveRows.filter((r) => r.status === 'processed');
      const prPostProcessedSub = runtimeState.providerRefundLedger
        .filter(
          (pl) =>
            pl.orderNumber === orderNumber &&
            pl.status === 'processed' &&
            String(pl.currency || expectedCurrency).toUpperCase() === expectedCurrency &&
            !postLiveGwPairs.has(`${pl.provider.toLowerCase()}:${pl.gatewayRefundId.trim()}`),
        )
        .reduce((sum, pl) => sum + (Number(pl.minorUnits) || 0), 0);

      if (processedRows.length > 0 || prPostProcessedSub > 0) {
        cumulativeSubunits =
          processedRows
            .filter(
              (r) =>
                String(r.refundCurrency || expectedCurrency).toUpperCase() === expectedCurrency,
            )
            .reduce((sum, r) => sum + (Number(r.refundAmountSubunits) || 0), 0) + prPostProcessedSub;
        const postProcessedINR = Number(
          processedRows.reduce((sum, r) => sum + (Number(r.amountINR) || 0), 0).toFixed(2),
        );
        const deltaINR = Math.max(0, Number((postProcessedINR - preProcessedINR).toFixed(2)));
        cumulativeINR = Number(
          Math.max(
            legacyFloorINR,
            Math.min(orderTotalINR, Math.max(legacyFloorINR + deltaINR, postProcessedINR)),
          ).toFixed(2),
        );
        if (
          expectedSubunits > 0 &&
          cumulativeSubunits >= expectedSubunits &&
          orderTotalINR > cumulativeINR
        ) {
          const residualGap = Number((orderTotalINR - cumulativeINR).toFixed(2));
          if (residualGap <= 1.0) {
            cumulativeINR = orderTotalINR;
          } else {
            await upsertFinancialReconciliationRecord(env, {
              dedupKey: `fx_residual:${orderNumber}:${cumulativeSubunits}`,
              recordType: 'fx_rounding_residual',
              status: 'open',
              orderNumber,
              provider,
              currency: expectedCurrency,
              minorUnits: cumulativeSubunits,
              expectedINR: orderTotalINR,
              observedINR: cumulativeINR,
              details: { gapInr: residualGap, source: 'local_record_webhook_refund' },
            });
          }
        }
      } else if (legacyFloorINR > 0 && orderTotalINR > 0) {
        cumulativeSubunits = Math.min(
          expectedSubunits,
          Math.round((legacyFloorINR / orderTotalINR) * expectedSubunits),
        );
        cumulativeINR = legacyFloorINR;
      }
    };

    await withKeyLock(`order_refund:${orderNumber}`, async () => {
      if (refundId.length > 0) {
        await withKeyLock(`gateway_refund:${provider}:${refundId}`, runLocalWebhookRefund);
      } else {
        await runLocalWebhookRefund();
      }
    });
  }

  const cumulativeRefundedSubunits =
    expectedSubunits > 0 ? Math.min(expectedSubunits, cumulativeSubunits) : cumulativeSubunits;
  const cumulativeRefundedINR = Number(
    Math.max(Math.max(0, Number(legacyRefundedINR) || 0), Math.min(orderTotalINR, Math.max(0, cumulativeINR))).toFixed(2),
  );
  const isFull =
    isAlreadyRefundedOrder ||
    (expectedSubunits > 0
      ? cumulativeRefundedSubunits >= expectedSubunits
      : orderTotalINR > 0 && cumulativeRefundedINR >= orderTotalINR);

  return {
    alreadyRecorded,
    terminalConflict,
    crossOrderConflict,
    gatewayCollisionConflict,
    overRefundBlocked,
    ignoredInvalidAmount,
    requiresManualReview,
    code: resultCode,
    cumulativeRefundedSubunits,
    cumulativeRefundedINR,
    isFull,
  };
}

async function deferUnresolvedWebhook(
  env: Env,
  provider: string,
  eventId: string,
  eventType: string,
  reason: string,
  attemptCount = 1,
  orderNumberHint?: string,
  extraBody?: Record<string, unknown>,
): Promise<{ kind: 'deferred'; response: Response }> {
  const backoffMs = Math.min(6 * 60 * 60_000, 5 * 60_000 * Math.pow(2, Math.max(0, attemptCount - 1)));
  const nextRetryIso = new Date(Date.now() + backoffMs).toISOString();
  await deferWebhookProcessing(
    env,
    provider,
    eventId,
    reason,
    nextRetryIso,
    orderNumberHint || null,
  );
  return {
    kind: 'deferred',
    response: jsonResponse(
      {
        received: true,
        deferred: true,
        status: 'unresolved',
        eventId,
        eventType,
        nextRetryAt: nextRetryIso,
        ...(extraBody || {}),
      },
      202,
    ),
  };
}

/**
 * N2 + 0023: Durably quarantine positive-subunit refunds whose INR equivalent rounds to 0.00.
 * Never fabricates INR 1 or 0.01 INR, never loops endlessly in automatic cron retries (`reviewRequired = true`,
 * `nextRetryAt = null`), and persists a `financial_reconciliation_records` row preserving exact minor units & currency.
 */
async function deferPositiveSubunitZeroInrRefund(
  env: Env,
  params: {
    provider: 'razorpay' | 'paypal' | 'stripe' | 'cashfree';
    eventId: string;
    eventType: string;
    orderNumber: string;
    refundId: string;
    refundCurrency: string;
    refundSubunits: number;
    targetStatus: 'processed' | 'failed';
    attemptCount: number;
  },
): Promise<{ kind: 'deferred' | 'rejected'; response: Response }> {
  const {
    provider,
    eventId,
    eventType,
    orderNumber,
    refundId,
    refundCurrency,
    refundSubunits,
    targetStatus,
    attemptCount,
  } = params;

  const formattedAmount = formatCurrencyMinorUnits(
    refundSubunits,
    isSupportedCurrency(refundCurrency) ? (refundCurrency as SupportedCurrencyCode) : 'INR',
  );
  const reason = `POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED: ${provider.toUpperCase()} ${targetStatus} refund ${refundId} (${refundSubunits} ${refundCurrency} subunits / ${formattedAmount}) converts to 0.00 INR; quarantined for manual review and reconciliation.`;

  console.warn('[webhook] Quarantined positive-subunit refund with zero rounded INR for manual review', {
    provider,
    eventId,
    eventType,
    orderNumber,
    refundId,
    refundCurrency,
    refundSubunits,
    targetStatus,
    attemptCount,
  });

  await upsertFinancialReconciliationRecord(env, {
    dedupKey: `tiny_positive:${provider}:${refundId}:${orderNumber}`,
    recordType: 'tiny_positive_zero_inr_refund',
    status: 'open',
    orderNumber,
    provider,
    gatewayRefundId: refundId,
    currency: refundCurrency,
    minorUnits: refundSubunits,
    expectedINR: 0,
    observedINR: 0,
    details: { eventId, eventType, targetStatus, source: 'webhook' },
  });

  const existingReviewEvent = !isSupabaseConfigured(env)
    ? runtimeState.orderEvents.some(
        (e) =>
          e.orderNumber === orderNumber &&
          e.eventType === 'webhook_refund_review_required' &&
          e.details?.eventId === eventId,
      )
    : attemptCount > 1;

  if (!existingReviewEvent) {
    await recordOrderEvent(env, {
      orderNumber,
      eventType: 'webhook_refund_review_required',
      title: `${provider.toUpperCase()} micro-refund requires reconciliation (${formattedAmount})`,
      details: {
        provider,
        eventId,
        eventType,
        refundId,
        refundCurrency,
        refundSubunits,
        targetStatus,
        reason: 'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED',
      },
      actorRole: 'system',
    });
  }

  return quarantineWebhookEvent(env, {
    provider,
    eventId,
    eventType,
    quarantineReason: 'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED',
    errorMessage: reason,
    orderNumber,
    httpStatus: 202,
    auditAction: 'webhook_tiny_refund_quarantined',
    auditDetails: { refundId, refundCurrency, refundSubunits, targetStatus },
    responseExtra: {
      manualReviewRequired: true,
      reason: 'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED',
      orderNumber,
      refundId,
      refundCurrency,
      refundSubunits,
    },
  });
}

type VerifiedWebhookOutcome =
  | { kind: 'processed'; response: Response }
  | { kind: 'deferred'; response: Response }
  | { kind: 'rejected'; response: Response };

async function processVerifiedWebhookEvent(
  env: Env,
  provider: string,
  eventId: string,
  eventType: string,
  payload: Record<string, unknown>,
  attemptCount = 1,
  options?: { completionOptions?: WebhookCompletionOptions },
): Promise<VerifiedWebhookOutcome> {
  if (provider === 'razorpay') {
    const pObj = (payload.payload || {}) as Record<string, unknown>;
    const paymentEntity = (pObj.payment as Record<string, unknown> | undefined)?.entity as
      | Record<string, unknown>
      | undefined;
    const orderEntity = (pObj.order as Record<string, unknown> | undefined)?.entity as
      | Record<string, unknown>
      | undefined;
    const refundEntity = (pObj.refund as Record<string, unknown> | undefined)?.entity as
      | Record<string, unknown>
      | undefined;

    const gatewayOrderId = String(paymentEntity?.order_id || orderEntity?.id || '').trim();
    const gatewayPaymentId = String(paymentEntity?.id || refundEntity?.payment_id || '').trim();
    const orderNumberHint =
      String(
        orderEntity?.receipt ||
          (paymentEntity?.notes as Record<string, unknown> | undefined)?.order_number ||
          (refundEntity?.notes as Record<string, unknown> | undefined)?.order_number ||
          '',
      ).trim() || undefined;

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      if (!gatewayOrderId) {
        throw new Error('Missing Razorpay order_id on capture event');
      }
      const found = await findOrderForWebhook(env, gatewayOrderId, orderNumberHint, gatewayPaymentId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'razorpay',
          eventId,
          eventType,
          `Order not found yet for Razorpay order ${gatewayOrderId}`,
          attemptCount,
          orderNumberHint,
        );
      }

      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'razorpay', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
      const parsedAmount = parseProviderAmountStrict({
        rawAmount: paymentEntity?.amount ?? orderEntity?.amount_paid,
        rawCurrency: paymentEntity?.currency ?? orderEntity?.currency,
        unitMode: 'subunits',
        required: true,
      });
      if (!parsedAmount.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'razorpay',
          eventId,
          eventType,
          quarantineReason: parsedAmount.code || 'MALFORMED_WEBHOOK_AMOUNT',
          errorMessage: parsedAmount.error || 'Malformed Razorpay payment capture payload.',
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_malformed_amount',
        });
      }
      const reportedAmount = parsedAmount.subunits!;
      const reportedCurrency = parsedAmount.currency!;

      if (reportedCurrency !== expectedCurrency) {
        return quarantineWebhookEvent(env, {
          provider: 'razorpay',
          eventId,
          eventType,
          quarantineReason: 'WEBHOOK_CURRENCY_MISMATCH',
          errorMessage: `Currency mismatch: expected ${expectedCurrency}, got ${reportedCurrency}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 400,
          responseCode: 'WEBHOOK_CURRENCY_MISMATCH',
          auditAction: 'webhook_currency_mismatch',
          auditDetails: { expectedCurrency, reportedCurrency },
        });
      }

      if (expectedSubunits > 0 && reportedAmount !== expectedSubunits) {
        return quarantineWebhookEvent(env, {
          provider: 'razorpay',
          eventId,
          eventType,
          quarantineReason: 'WEBHOOK_AMOUNT_MISMATCH',
          errorMessage: `Amount mismatch: expected ${expectedSubunits}, got ${reportedAmount}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 400,
          responseCode: 'WEBHOOK_AMOUNT_MISMATCH',
          auditAction: 'webhook_amount_mismatch',
          auditDetails: { expectedSubunits, reportedAmount },
        });
      }

      const transition = await applyWebhookPaymentTransition(env, {
        match,
        persistedInDb,
        provider: 'razorpay',
        eventId,
        eventType,
        action: 'captured',
        gatewayOrderId: gatewayOrderId || null,
        gatewayPaymentId: gatewayPaymentId || null,
        amountSubunits: reportedAmount || expectedSubunits,
        currency: reportedCurrency || expectedCurrency,
        rawMeta: { eventType, eventId },
      });

      if (!transition.ok) {
        if (transition.code === 'CONFLICTING_GATEWAY_PAYMENT_ID' && gatewayPaymentId) {
          const dupRes = await handleDuplicateCapturedPayment(env, {
            order: match,
            provider: 'razorpay',
            duplicateGatewayPaymentId: gatewayPaymentId,
            gatewayOrderId: gatewayOrderId || null,
            amountSubunits: reportedAmount || expectedSubunits,
            currency: reportedCurrency || expectedCurrency,
            source: 'webhook',
            eventId,
          });
          if (dupRes.refundStatus === 'processed') {
            await requireWebhookCompletion(env, 'razorpay', eventId, options?.completionOptions);
            return {
              kind: 'processed',
              response: jsonResponse({
                received: true,
                duplicatePaymentDetected: true,
                duplicatePaymentRefund: dupRes,
                eventId,
                eventType,
              }),
            };
          }
          // Auto-refund could not complete synchronously (e.g. gateway error or pending manual review):
          // quarantine the webhook event so operations reviews the conflict with full audit evidence.
          return quarantineWebhookEvent(env, {
            provider: 'razorpay',
            eventId,
            eventType,
            quarantineReason: transition.code,
            errorMessage: `Razorpay duplicate capture ${gatewayPaymentId} on already-paid order ${String(match.orderNumber)} requires review (${dupRes.refundStatus}).`,
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_payment_identifier_conflict',
            auditDetails: {
              gatewayPaymentId,
              gatewayOrderId,
              code: transition.code,
              duplicatePaymentRefund: dupRes,
            },
          });
        }

        return quarantineWebhookEvent(env, {
          provider: 'razorpay',
          eventId,
          eventType,
          quarantineReason: transition.code,
          errorMessage: `Razorpay capture ${gatewayPaymentId || gatewayOrderId} triggered conflict (${transition.code}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_payment_identifier_conflict',
          auditDetails: {
            gatewayPaymentId,
            gatewayOrderId,
            code: transition.code,
            conflictOrderNumber: transition.conflictOrderNumber || null,
          },
        });
      }

      if (gatewayOrderId) {
        const commitRes = await commitStockReservationForPayment(env, gatewayOrderId);
        if (!commitRes.ok) {
          throw new Error(commitRes.error || 'Failed to commit stock reservation');
        }
        await deletePendingPaymentSession(env, gatewayOrderId);
      }

      if (transition.applied) {
        await recordOrderEvent(env, {
          orderNumber: String(match.orderNumber),
          eventType: 'webhook_payment_captured',
          title: `Razorpay webhook captured (${gatewayPaymentId || gatewayOrderId})`,
          details: { provider: 'razorpay', eventId, paymentId: gatewayPaymentId },
          actorRole: 'system',
        });
        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'webhook_payment_captured',
          entityType: 'payment',
          entityId: String(match.orderNumber),
          changes: { provider: 'razorpay', eventId, paymentId: gatewayPaymentId },
        });
        await dispatchCustomerOrderPush(env, {
          event: 'payment_confirmed',
          userId: typeof transition.order.userId === 'string' ? transition.order.userId : null,
          orderNumber: String(match.orderNumber),
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_new_order',
          orderNumber: String(match.orderNumber),
          provider: 'razorpay',
        });
      }
    } else if (eventType === 'payment.authorized' && gatewayOrderId) {
      const found = await findOrderForWebhook(env, gatewayOrderId, orderNumberHint, gatewayPaymentId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'razorpay',
          eventId,
          eventType,
          `Order not found yet for Razorpay authorization ${gatewayOrderId}`,
          attemptCount,
          orderNumberHint,
        );
      }
      const providerMismatch = await checkWebhookProviderMismatch(env, found.order, 'razorpay', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(found.order);
      const parsedAuthAmt = parseProviderAmountStrict({
        rawAmount: paymentEntity?.amount,
        rawCurrency: paymentEntity?.currency,
        unitMode: 'subunits',
        required: false,
      });
      if (!parsedAuthAmt.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'razorpay',
          eventId,
          eventType,
          quarantineReason: parsedAuthAmt.code || 'MALFORMED_WEBHOOK_AMOUNT',
          errorMessage: parsedAuthAmt.error || 'Malformed Razorpay authorization payload.',
          orderNumber: String(found.order.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_malformed_amount',
        });
      }
      const authTransition = await applyWebhookPaymentTransition(env, {
        match: found.order,
        persistedInDb: found.persistedInDb,
        provider: 'razorpay',
        eventId,
        eventType,
        action: 'authorized',
        gatewayOrderId,
        gatewayPaymentId: gatewayPaymentId || null,
        amountSubunits: parsedAuthAmt.subunits ?? expectedSubunits,
        currency: parsedAuthAmt.currency || expectedCurrency,
        rawMeta: { eventType, eventId },
      });
      if (!authTransition.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'razorpay',
          eventId,
          eventType,
          quarantineReason: authTransition.code,
          errorMessage: `Razorpay authorization ${gatewayPaymentId || gatewayOrderId} triggered conflict (${authTransition.code}) on ${String(found.order.orderNumber)}.`,
          orderNumber: String(found.order.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_payment_identifier_conflict',
          auditDetails: {
            gatewayPaymentId,
            gatewayOrderId,
            code: authTransition.code,
            conflictOrderNumber: authTransition.conflictOrderNumber || null,
          },
        });
      }
    } else if (eventType === 'payment.failed') {
      const found = await findOrderForWebhook(env, gatewayOrderId, orderNumberHint, gatewayPaymentId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'razorpay',
          eventId,
          eventType,
          `Order not found yet for Razorpay payment.failed (${gatewayOrderId || gatewayPaymentId})`,
          attemptCount,
          orderNumberHint,
        );
      }
      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'razorpay', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
      const parsedFailAmt = parseProviderAmountStrict({
        rawAmount: paymentEntity?.amount,
        rawCurrency: paymentEntity?.currency,
        unitMode: 'subunits',
        required: false,
      });
      const failureCode = String(paymentEntity?.error_code || 'PAYMENT_FAILED').slice(0, 80);
      const failureReason = String(
        paymentEntity?.error_description || paymentEntity?.error_reason || 'Payment failed at gateway',
      ).slice(0, 300);

      const failTransition = await applyWebhookPaymentTransition(env, {
        match,
        persistedInDb,
        provider: 'razorpay',
        eventId,
        eventType,
        action: 'failed',
        gatewayOrderId: gatewayOrderId || null,
        gatewayPaymentId: gatewayPaymentId || null,
        amountSubunits: parsedFailAmt.ok ? (parsedFailAmt.subunits ?? expectedSubunits) : expectedSubunits,
        currency: parsedFailAmt.ok ? (parsedFailAmt.currency || expectedCurrency) : expectedCurrency,
        failureCode,
        failureReason,
        rawMeta: { eventType, eventId },
      });

      if (!failTransition.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'razorpay',
          eventId,
          eventType,
          quarantineReason: failTransition.code,
          errorMessage: `Razorpay payment.failed ${gatewayPaymentId || gatewayOrderId} triggered conflict (${failTransition.code}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_payment_identifier_conflict',
          auditDetails: {
            gatewayPaymentId,
            gatewayOrderId,
            code: failTransition.code,
            conflictOrderNumber: failTransition.conflictOrderNumber || null,
          },
        });
      }

      if (failTransition.applied) {
        if (gatewayOrderId) {
          await releaseStockReservationForPayment(env, gatewayOrderId, `Razorpay payment failed: ${failureReason}`);
        }
        await recordOrderEvent(env, {
          orderNumber: String(match.orderNumber),
          eventType: 'webhook_payment_failed',
          title: `Razorpay payment failed (${failureCode})`,
          details: { provider: 'razorpay', eventId, failureCode, failureReason },
          actorRole: 'system',
        });
        await dispatchCustomerOrderPush(env, {
          event: 'payment_failed',
          userId: typeof match.userId === 'string' ? match.userId : null,
          orderNumber: String(match.orderNumber),
          eventKeySuffix: eventId,
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_payment_failure',
          orderNumber: String(match.orderNumber),
          provider: 'razorpay',
          eventKeySuffix: eventId,
        });
      }
    } else if (
      eventType === 'refund.created' ||
      eventType === 'refund.processed' ||
      eventType === 'refund.failed'
    ) {
      const found = await findOrderForWebhook(env, gatewayOrderId, orderNumberHint, gatewayPaymentId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'razorpay',
          eventId,
          eventType,
          `Order not found yet for Razorpay ${eventType}`,
          attemptCount,
          orderNumberHint,
        );
      }
      if (!refundEntity) {
        const { order: match } = found;
        return quarantineWebhookEvent(env, {
          provider: 'razorpay',
          eventId,
          eventType,
          quarantineReason: 'MALFORMED_WEBHOOK_AMOUNT',
          errorMessage: `Missing refund entity on Razorpay ${eventType} webhook.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_malformed_amount',
        });
      }
      {
        const { order: match, persistedInDb } = found;
        const providerMismatch = await checkWebhookProviderMismatch(env, match, 'razorpay', eventId, eventType);
        if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

        const refundId = String(refundEntity.id || eventId).trim();
        const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
        const parsedRefundAmt = parseProviderAmountStrict({
          rawAmount: refundEntity.amount,
          rawCurrency: refundEntity.currency,
          unitMode: 'subunits',
          required: true,
        });
        if (!parsedRefundAmt.ok) {
          return quarantineWebhookEvent(env, {
            provider: 'razorpay',
            eventId,
            eventType,
            quarantineReason: parsedRefundAmt.code || 'MALFORMED_WEBHOOK_AMOUNT',
            errorMessage: parsedRefundAmt.error || 'Malformed Razorpay refund amount or currency.',
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_malformed_amount',
            auditDetails: { refundId },
          });
        }
        const refundSubunits = parsedRefundAmt.subunits!;
        const refundCurrency = parsedRefundAmt.currency!;
        const capturedCurrency = await getCapturedPaymentCurrencyForOrder(env, match);
        if (refundCurrency !== expectedCurrency || (capturedCurrency && refundCurrency !== capturedCurrency)) {
          return quarantineWebhookEvent(env, {
            provider: 'razorpay',
            eventId,
            eventType,
            quarantineReason: 'WEBHOOK_REFUND_CURRENCY_MISMATCH',
            errorMessage: `Razorpay refund currency "${refundCurrency}" does not match order currency "${expectedCurrency}"${capturedCurrency ? ` / captured payment currency "${capturedCurrency}"` : ''}.`,
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_refund_currency_mismatch',
            auditDetails: { refundId, refundCurrency, expectedCurrency, capturedCurrency },
          });
        }

        const orderTotalINR = Number(match.totalINR) || 0;
        const prevRefundedINR = Math.max(0, Number(match.refundedINR) || 0);
        const remainingRefundableINR = Math.max(0, orderTotalINR - prevRefundedINR);
        const alreadyRefundedSubunits = await getProcessedRefundSubunitsForOrder(
          env,
          match,
          expectedCurrency,
          expectedSubunits,
          { provider: 'razorpay', gatewayRefundId: refundId },
        );
        const refundINR = computeWebhookRefundInrEquivalent({
          refundSubunits,
          refundCurrency,
          expectedSubunits,
          orderTotalINR,
          remainingRefundableINR,
          alreadyRefundedSubunits,
        });

        const refundNotes = (refundEntity.notes || {}) as Record<string, unknown>;
        const refundRecordIdHint =
          typeof refundNotes.refund_record_id === 'string' ? refundNotes.refund_record_id.trim() : null;

        if (eventType === 'refund.failed') {
          // F11 + D2: Transition matching pending/unknown refund to 'failed' so reserved balance is released cleanly;
          // acknowledge permanently invalid/unmatched zero-amount events without corrupting ledger state.
          const failTotals = await recordProcessedWebhookRefund(env, {
            orderNumber: String(match.orderNumber),
            provider: 'razorpay',
            refundId,
            refundCurrency,
            refundSubunits,
            refundInrEquivalent: refundINR,
            expectedCurrency,
            expectedSubunits,
            orderTotalINR,
            legacyRefundedINR: prevRefundedINR,
            persistProcessedRow: true,
            reason: 'Razorpay refund failed webhook',
            targetStatus: 'failed',
            refundRecordId: refundRecordIdHint,
            errorMessage:
              typeof refundEntity.error_description === 'string' && refundEntity.error_description.trim()
                ? refundEntity.error_description.trim()
                : 'Razorpay reported refund failure via webhook.',
          });

          if (failTotals.crossOrderConflict) {
            return quarantineWebhookEvent(env, {
              provider: 'razorpay',
              eventId,
              eventType,
              quarantineReason: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
              errorMessage: `Razorpay refund ${refundId} belongs to a different order and cannot mutate ${String(match.orderNumber)}.`,
              orderNumber: String(match.orderNumber),
              httpStatus: 202,
              auditAction: 'webhook_cross_order_refund_conflict',
              auditDetails: { refundId },
            });
          }

          if (failTotals.gatewayCollisionConflict) {
            const reasonCode = failTotals.code || 'GATEWAY_REFUND_COLLISION';
            return quarantineWebhookEvent(env, {
              provider: 'razorpay',
              eventId,
              eventType,
              quarantineReason: reasonCode,
              errorMessage: `Razorpay refund ${refundId} triggered deterministic refund conflict (${reasonCode}) on ${String(match.orderNumber)}.`,
              orderNumber: String(match.orderNumber),
              httpStatus: 202,
              auditAction: 'webhook_gateway_refund_conflict',
              auditDetails: { refundId, code: reasonCode },
            });
          }

          if (failTotals.overRefundBlocked) {
            return quarantineWebhookEvent(env, {
              provider: 'razorpay',
              eventId,
              eventType,
              quarantineReason: 'OVER_REFUND_DETECTED',
              errorMessage: `Razorpay refund ${refundId} (${refundSubunits} ${refundCurrency}) exceeds remaining refundable balance for ${String(match.orderNumber)}.`,
              orderNumber: String(match.orderNumber),
              httpStatus: 202,
              auditAction: 'webhook_over_refund_blocked',
              auditDetails: { refundId, refundSubunits, refundCurrency, code: failTotals.code },
            });
          }

          if (failTotals.requiresManualReview) {
            return deferPositiveSubunitZeroInrRefund(env, {
              provider: 'razorpay',
              eventId,
              eventType,
              orderNumber: String(match.orderNumber),
              refundId,
              refundCurrency,
              refundSubunits,
              targetStatus: 'failed',
              attemptCount,
            });
          }

          if (failTotals.ignoredInvalidAmount) {
            console.warn('[webhook] Ignored unmatched zero-amount refund event', {
              provider: 'razorpay',
              eventId,
              eventType,
              orderNumber: String(match.orderNumber),
              refundId,
              reason: failTotals.code,
            });
            await recordOrderEvent(env, {
              orderNumber: String(match.orderNumber),
              eventType: 'webhook_refund_ignored',
              title: 'Razorpay zero-amount failed refund webhook ignored',
              details: {
                provider: 'razorpay',
                eventId,
                eventType,
                refundId,
                refundCurrency,
                refundSubunits,
                reason: failTotals.code || 'UNMATCHED_ZERO_AMOUNT_FAILED_IGNORED',
              },
              actorRole: 'system',
            });
            await requireWebhookCompletion(env, 'razorpay', eventId, options?.completionOptions);
            return {
              kind: 'processed',
              response: jsonResponse({
                received: true,
                ignored: true,
                reason: failTotals.code || 'UNMATCHED_ZERO_AMOUNT_FAILED_IGNORED',
                eventId,
                eventType,
              }),
            };
          }

          const accurateLedgerStatus = failTotals.isFull
            ? 'fully_refunded'
            : failTotals.cumulativeRefundedSubunits > 0
            ? 'partially_refunded'
            : 'captured';

          const failLedger = await upsertPaymentLedger(env, {
            orderId: typeof match.id === 'string' ? match.id : null,
            orderNumber: String(match.orderNumber),
            provider: 'razorpay',
            gatewayOrderId: String(match.gatewayOrderId || gatewayOrderId || ''),
            gatewayPaymentId: gatewayPaymentId || (match.gatewayPaymentId ? String(match.gatewayPaymentId) : null),
            webhookEventId: eventId,
            amountSubunits: expectedSubunits,
            currency: expectedCurrency,
            status: accurateLedgerStatus,
            refundedAmountSubunits: failTotals.cumulativeRefundedSubunits,
            refundStatus: 'failed',
            rawMeta: { eventType, refundId, refundCurrency, refundSubunits, eventId },
          });
          if (!failLedger.ok) {
            throw new Error(failLedger.error || 'Failed to update payment ledger for failed Razorpay refund');
          }

          await recordOrderEvent(env, {
            orderNumber: String(match.orderNumber),
            eventType: 'webhook_refund_failed',
            title: `Razorpay refund failed (${formatCurrencyMinorUnits(refundSubunits, isSupportedCurrency(refundCurrency) ? (refundCurrency as SupportedCurrencyCode) : 'INR')})`,
            details: {
              provider: 'razorpay',
              eventId,
              refundId,
              refundCurrency,
              refundSubunits,
              terminalConflict: failTotals.terminalConflict,
            },
            actorRole: 'system',
          });

          await dispatchAdminAlertPush(env, {
            event: 'admin_refund_action',
            orderNumber: String(match.orderNumber),
            provider: 'razorpay',
            eventKeySuffix: `failed:${refundId}`,
          });
        } else {
          const totals = await recordProcessedWebhookRefund(env, {
            orderNumber: String(match.orderNumber),
            provider: 'razorpay',
            refundId,
            refundCurrency,
            refundSubunits,
            refundInrEquivalent: refundINR,
            expectedCurrency,
            expectedSubunits,
            orderTotalINR,
            legacyRefundedINR: prevRefundedINR,
            persistProcessedRow: eventType === 'refund.processed',
            reason: 'Razorpay refund webhook',
            targetStatus: 'processed',
            refundRecordId: refundRecordIdHint,
          });

          if (totals.crossOrderConflict) {
            return quarantineWebhookEvent(env, {
              provider: 'razorpay',
              eventId,
              eventType,
              quarantineReason: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
              errorMessage: `Razorpay refund ${refundId} belongs to a different order and cannot mutate ${String(match.orderNumber)}.`,
              orderNumber: String(match.orderNumber),
              httpStatus: 202,
              auditAction: 'webhook_cross_order_refund_conflict',
              auditDetails: { refundId },
            });
          }

          if (totals.gatewayCollisionConflict) {
            const reasonCode = totals.code || 'GATEWAY_REFUND_COLLISION';
            return quarantineWebhookEvent(env, {
              provider: 'razorpay',
              eventId,
              eventType,
              quarantineReason: reasonCode,
              errorMessage: `Razorpay refund ${refundId} triggered deterministic refund conflict (${reasonCode}) on ${String(match.orderNumber)}.`,
              orderNumber: String(match.orderNumber),
              httpStatus: 202,
              auditAction: 'webhook_gateway_refund_conflict',
              auditDetails: { refundId, code: reasonCode },
            });
          }

          if (totals.overRefundBlocked) {
            return quarantineWebhookEvent(env, {
              provider: 'razorpay',
              eventId,
              eventType,
              quarantineReason: 'OVER_REFUND_DETECTED',
              errorMessage: `Razorpay refund ${refundId} (${refundSubunits} ${refundCurrency}) exceeds remaining refundable balance for ${String(match.orderNumber)}.`,
              orderNumber: String(match.orderNumber),
              httpStatus: 202,
              auditAction: 'webhook_over_refund_blocked',
              auditDetails: { refundId, refundSubunits, refundCurrency, code: totals.code },
            });
          }

          if (totals.requiresManualReview) {
            return deferPositiveSubunitZeroInrRefund(env, {
              provider: 'razorpay',
              eventId,
              eventType,
              orderNumber: String(match.orderNumber),
              refundId,
              refundCurrency,
              refundSubunits,
              targetStatus: 'processed',
              attemptCount,
            });
          }

          if (totals.ignoredInvalidAmount) {
            console.warn('[webhook] Ignored invalid zero-amount refund event', {
              provider: 'razorpay',
              eventId,
              eventType,
              orderNumber: String(match.orderNumber),
              refundId,
              reason: totals.code,
            });
            await recordOrderEvent(env, {
              orderNumber: String(match.orderNumber),
              eventType: 'webhook_refund_ignored',
              title: 'Razorpay zero-amount refund webhook ignored',
              details: {
                provider: 'razorpay',
                eventId,
                eventType,
                refundId,
                refundCurrency,
                refundSubunits,
                reason: totals.code || 'UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED',
              },
              actorRole: 'system',
            });
            await requireWebhookCompletion(env, 'razorpay', eventId, options?.completionOptions);
            return {
              kind: 'processed',
              response: jsonResponse({
                received: true,
                ignored: true,
                reason: totals.code || 'UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED',
                eventId,
                eventType,
              }),
            };
          }

          const nextPaymentLedgerStatus =
            eventType === 'refund.created'
              ? 'refund_initiated'
              : totals.isFull
              ? 'fully_refunded'
              : 'partially_refunded';

          const rzpRefundLedger = await upsertPaymentLedger(env, {
            orderId: typeof match.id === 'string' ? match.id : null,
            orderNumber: String(match.orderNumber),
            provider: 'razorpay',
            gatewayOrderId: String(match.gatewayOrderId || gatewayOrderId || ''),
            gatewayPaymentId: gatewayPaymentId || (match.gatewayPaymentId ? String(match.gatewayPaymentId) : null),
            webhookEventId: eventId,
            amountSubunits: expectedSubunits,
            currency: expectedCurrency,
            status: nextPaymentLedgerStatus,
            refundedAmountSubunits: totals.cumulativeRefundedSubunits,
            refundStatus:
              eventType === 'refund.created'
                ? 'initiated'
                : totals.isFull
                ? 'fully_refunded'
                : 'partially_refunded',
            rawMeta: {
              eventType,
              refundId,
              refundCurrency,
              refundSubunits,
              refundINR,
              eventId,
            },
          });
          if (!rzpRefundLedger.ok) {
            throw new Error(rzpRefundLedger.error || 'Failed to update payment ledger for Razorpay refund');
          }

          if (eventType === 'refund.processed') {
            const updated = {
              ...match,
              paymentStatus: totals.isFull ? 'refunded' : 'partially_refunded',
              refundedINR: totals.cumulativeRefundedINR,
              refundedSubunits: totals.cumulativeRefundedSubunits,
              updatedAt: new Date().toISOString(),
            };
            await ensureOrderPersistedForPayment(env, updated, persistedInDb);
            await recordOrderEvent(env, {
              orderNumber: String(match.orderNumber),
              eventType: 'webhook_refund_processed',
              title: `Razorpay ${totals.isFull ? 'full' : 'partial'} refund processed (${formatCurrencyMinorUnits(refundSubunits, isSupportedCurrency(refundCurrency) ? (refundCurrency as SupportedCurrencyCode) : 'INR')})`,
              details: {
                provider: 'razorpay',
                eventId,
                refundId,
                refundCurrency,
                refundSubunits,
                refundINR,
                nextRefundedINR: totals.cumulativeRefundedINR,
              },
              actorRole: 'system',
            });
          }
          await dispatchCustomerOrderPush(env, {
            event: eventType === 'refund.processed' ? 'refund_completed' : 'refund_initiated',
            userId: typeof match.userId === 'string' ? match.userId : null,
            orderNumber: String(match.orderNumber),
            eventKeySuffix: `${refundId}:${eventType}`,
          });
        }
      }
    } else if (
      eventType === 'payment.dispute.created' ||
      eventType === 'payment.dispute.under_review' ||
      eventType === 'payment.dispute.won' ||
      eventType === 'payment.dispute.lost' ||
      eventType === 'payment.dispute.closed'
    ) {
      const disputeEntity = (pObj.dispute as Record<string, unknown> | undefined)?.entity as
        | Record<string, unknown>
        | undefined;
      const disputePaymentId = String(disputeEntity?.payment_id || gatewayPaymentId || '').trim();
      const disputeId = String(disputeEntity?.id || eventId).trim();
      const found = await findOrderForWebhook(env, gatewayOrderId, orderNumberHint, disputePaymentId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'razorpay',
          eventId,
          eventType,
          `Order not found yet for Razorpay dispute ${disputeId}`,
          attemptCount,
          orderNumberHint,
        );
      }
      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'razorpay', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const mappedDisputeStatus: Exclude<DisputeStatusValue, 'none'> =
        eventType === 'payment.dispute.won'
          ? 'won'
          : eventType === 'payment.dispute.lost'
          ? 'lost'
          : eventType === 'payment.dispute.closed'
          ? 'closed'
          : eventType === 'payment.dispute.under_review'
          ? 'under_review'
          : 'open';

      const parsedDispute = parseProviderAmountStrict({
        rawAmount: disputeEntity?.amount,
        rawCurrency: disputeEntity?.currency,
        unitMode: 'subunits',
        required: true,
      });
      if (!parsedDispute.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'razorpay',
          eventId,
          eventType,
          quarantineReason: parsedDispute.code || 'MALFORMED_WEBHOOK_AMOUNT',
          errorMessage:
            parsedDispute.error || 'Malformed or missing Razorpay dispute amount or currency.',
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_malformed_amount',
          auditDetails: { disputeId },
        });
      }
      const disputeAmount = parsedDispute.subunits!;
      const disputeCurrency = parsedDispute.currency!;

      const disputeTransition = await applyWebhookDisputeTransition(env, {
        match,
        persistedInDb,
        provider: 'razorpay',
        providerDisputeId: disputeId,
        gatewayPaymentId: disputePaymentId || null,
        amountSubunits: disputeAmount,
        currency: disputeCurrency,
        reasonCode: disputeEntity?.reason_code ? String(disputeEntity.reason_code) : null,
        status: mappedDisputeStatus,
        rawMeta: { eventType, eventId },
      });

      if (!disputeTransition.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'razorpay',
          eventId,
          eventType,
          quarantineReason: disputeTransition.code,
          errorMessage: `Razorpay dispute ${disputeId} triggered conflict (${disputeTransition.code}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_dispute_conflict',
          auditDetails: {
            disputeId,
            code: disputeTransition.code,
            conflictOrderNumber: disputeTransition.conflictOrderNumber || null,
          },
        });
      }

      if (disputeTransition.applied) {
        await recordOrderEvent(env, {
          orderNumber: String(match.orderNumber),
          eventType: `webhook_dispute_${mappedDisputeStatus}`,
          title: `Razorpay dispute ${mappedDisputeStatus} (${disputeId})`,
          details: { provider: 'razorpay', disputeId, disputeAmount, disputeCurrency, eventId },
          actorRole: 'system',
        });
        await recordAuditLog(env, {
          actorRole: 'system',
          action: `webhook_dispute_${mappedDisputeStatus}`,
          entityType: 'payment',
          entityId: String(match.orderNumber),
          changes: { provider: 'razorpay', disputeId, disputeAmount, disputeCurrency },
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_payment_dispute',
          orderNumber: String(match.orderNumber),
          provider: 'razorpay',
          eventKeySuffix: `${disputeId}:${mappedDisputeStatus}`,
        });
      }
    }

    await requireWebhookCompletion(env, 'razorpay', eventId, options?.completionOptions);
    return { kind: 'processed', response: jsonResponse({ received: true, eventId, eventType }) };
  }

  if (provider === 'stripe') {
    const piObj = (payload.data as Record<string, unknown> | undefined)?.object as
      | Record<string, unknown>
      | undefined;
    const piId = piObj?.id ? String(piObj.id) : '';
    const orderNumberHint =
      (piObj?.metadata as Record<string, unknown> | undefined)?.order_number
        ? String((piObj?.metadata as Record<string, unknown>).order_number)
        : undefined;

    if (eventType === 'payment_intent.succeeded' && piId) {
      const found = await findOrderForWebhook(env, piId, orderNumberHint, piId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'stripe',
          eventId,
          eventType,
          `Order not found yet for Stripe PaymentIntent ${piId}`,
          attemptCount,
          orderNumberHint,
        );
      }
      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'stripe', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
      const parsedStripeAmt = parseProviderAmountStrict({
        rawAmount: piObj?.amount_received ?? piObj?.amount,
        rawCurrency: piObj?.currency,
        unitMode: 'subunits',
        required: true,
      });
      if (!parsedStripeAmt.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'stripe',
          eventId,
          eventType,
          quarantineReason: parsedStripeAmt.code || 'MALFORMED_WEBHOOK_AMOUNT',
          errorMessage: parsedStripeAmt.error || 'Malformed Stripe payment amount or currency.',
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_malformed_amount',
        });
      }
      const reportedAmount = parsedStripeAmt.subunits!;
      const reportedCurrency = parsedStripeAmt.currency!;
      if (reportedCurrency !== expectedCurrency) {
        return quarantineWebhookEvent(env, {
          provider: 'stripe',
          eventId,
          eventType,
          quarantineReason: 'WEBHOOK_CURRENCY_MISMATCH',
          errorMessage: `Stripe currency mismatch: expected ${expectedCurrency}, got ${reportedCurrency}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 400,
          responseCode: 'WEBHOOK_CURRENCY_MISMATCH',
          auditAction: 'webhook_currency_mismatch',
          auditDetails: { expectedCurrency, reportedCurrency },
        });
      }
      if (expectedSubunits > 0 && reportedAmount !== expectedSubunits) {
        return quarantineWebhookEvent(env, {
          provider: 'stripe',
          eventId,
          eventType,
          quarantineReason: 'WEBHOOK_AMOUNT_MISMATCH',
          errorMessage: `Stripe amount mismatch: expected ${expectedSubunits}, got ${reportedAmount}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 400,
          responseCode: 'WEBHOOK_AMOUNT_MISMATCH',
          auditAction: 'webhook_amount_mismatch',
          auditDetails: { expectedSubunits, reportedAmount },
        });
      }

      const stripeTransition = await applyWebhookPaymentTransition(env, {
        match,
        persistedInDb,
        provider: 'stripe',
        eventId,
        eventType,
        action: 'captured',
        gatewayOrderId: piId,
        gatewayPaymentId: piId,
        amountSubunits: reportedAmount || expectedSubunits,
        currency: reportedCurrency,
        rawMeta: { eventType, eventId },
      });
      if (!stripeTransition.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'stripe',
          eventId,
          eventType,
          quarantineReason: stripeTransition.code,
          errorMessage: `Stripe capture ${piId} triggered conflict (${stripeTransition.code}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_payment_identifier_conflict',
          auditDetails: {
            gatewayPaymentId: piId,
            code: stripeTransition.code,
            conflictOrderNumber: stripeTransition.conflictOrderNumber || null,
          },
        });
      }

      const commitRes = await commitStockReservationForPayment(env, piId);
      if (!commitRes.ok) {
        throw new Error(commitRes.error || 'Failed to commit stock reservation for Stripe payment');
      }
      await deletePendingPaymentSession(env, piId);

      if (stripeTransition.applied) {
        await recordOrderEvent(env, {
          orderNumber: String(match.orderNumber),
          eventType: 'webhook_payment_captured',
          title: `Stripe webhook captured (${piId})`,
          details: { provider: 'stripe', eventId, paymentId: piId },
          actorRole: 'system',
        });
        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'webhook_payment_captured',
          entityType: 'payment',
          entityId: String(match.orderNumber),
          changes: { provider: 'stripe', eventId, paymentId: piId },
        });
        await dispatchCustomerOrderPush(env, {
          event: 'payment_confirmed',
          userId: typeof stripeTransition.order.userId === 'string' ? stripeTransition.order.userId : null,
          orderNumber: String(match.orderNumber),
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_new_order',
          orderNumber: String(match.orderNumber),
          provider: 'stripe',
        });
      }
    } else if (eventType === 'payment_intent.payment_failed' && piId) {
      const found = await findOrderForWebhook(env, piId, orderNumberHint, piId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'stripe',
          eventId,
          eventType,
          `Order not found yet for Stripe payment_failed (${piId})`,
          attemptCount,
          orderNumberHint,
        );
      }
      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'stripe', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
      const parsedFail = parseProviderAmountStrict({
        rawAmount: piObj?.amount,
        rawCurrency: piObj?.currency,
        unitMode: 'subunits',
        required: false,
      });
      const errObj = (piObj?.last_payment_error || {}) as Record<string, unknown>;
      const stripeFailTransition = await applyWebhookPaymentTransition(env, {
        match,
        persistedInDb,
        provider: 'stripe',
        eventId,
        eventType,
        action: 'failed',
        gatewayOrderId: piId,
        gatewayPaymentId: piId,
        amountSubunits: parsedFail.ok ? (parsedFail.subunits ?? expectedSubunits) : expectedSubunits,
        currency: parsedFail.ok ? (parsedFail.currency || expectedCurrency) : expectedCurrency,
        failureCode: String(errObj.code || 'PAYMENT_FAILED'),
        failureReason: String(errObj.message || 'Stripe payment failed'),
        rawMeta: { eventType, eventId },
      });
      if (!stripeFailTransition.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'stripe',
          eventId,
          eventType,
          quarantineReason: stripeFailTransition.code,
          errorMessage: `Stripe payment_failed ${piId} triggered conflict (${stripeFailTransition.code}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_payment_identifier_conflict',
          auditDetails: {
            gatewayPaymentId: piId,
            code: stripeFailTransition.code,
            conflictOrderNumber: stripeFailTransition.conflictOrderNumber || null,
          },
        });
      }
      if (stripeFailTransition.applied) {
        await releaseStockReservationForPayment(env, piId, 'Stripe payment failed');
        await dispatchCustomerOrderPush(env, {
          event: 'payment_failed',
          userId: typeof match.userId === 'string' ? match.userId : null,
          orderNumber: String(match.orderNumber),
          eventKeySuffix: eventId,
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_payment_failure',
          orderNumber: String(match.orderNumber),
          provider: 'stripe',
          eventKeySuffix: eventId,
        });
      }
    } else if (
      eventType === 'refund.failed' ||
      eventType === 'refund.updated' ||
      eventType === 'charge.refund.updated'
    ) {
      const stripeRefundId = String(piObj?.id || eventId).trim();
      const stripePiRef = String(piObj?.payment_intent || '').trim();
      const stripeStatus = String(piObj?.status || '').trim().toLowerCase();
      const refundMeta = (piObj?.metadata || {}) as Record<string, unknown>;
      const refundOrderHint =
        typeof refundMeta.order_number === 'string'
          ? refundMeta.order_number
          : typeof refundMeta.orderNumber === 'string'
          ? refundMeta.orderNumber
          : orderNumberHint;
      const refundRecordHint =
        typeof refundMeta.refund_record_id === 'string' ? refundMeta.refund_record_id.trim() : null;

      if (stripeStatus === 'succeeded' || stripeStatus === 'failed' || stripeStatus === 'canceled') {
        const found = await findOrderForWebhook(env, stripePiRef, refundOrderHint, stripePiRef);
        if (!found) {
          return deferUnresolvedWebhook(
            env,
            'stripe',
            eventId,
            eventType,
            `Order not found yet for Stripe ${eventType} (${stripeRefundId})`,
            attemptCount,
            refundOrderHint,
          );
        }
        const { order: match, persistedInDb } = found;
        const providerMismatch = await checkWebhookProviderMismatch(env, match, 'stripe', eventId, eventType);
        if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

        const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
        const parsedRefundAmt = parseProviderAmountStrict({
          rawAmount: piObj?.amount,
          rawCurrency: piObj?.currency,
          unitMode: 'subunits',
          required: true,
        });
        if (!parsedRefundAmt.ok) {
          return quarantineWebhookEvent(env, {
            provider: 'stripe',
            eventId,
            eventType,
            quarantineReason: parsedRefundAmt.code || 'MALFORMED_WEBHOOK_AMOUNT',
            errorMessage: parsedRefundAmt.error || 'Malformed Stripe refund amount or currency.',
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_malformed_amount',
            auditDetails: { refundId: stripeRefundId },
          });
        }
        const refundSubunits = parsedRefundAmt.subunits!;
        const refundCurrency = parsedRefundAmt.currency!;
        const capturedCurrency = await getCapturedPaymentCurrencyForOrder(env, match);
        if (refundCurrency !== expectedCurrency || (capturedCurrency && refundCurrency !== capturedCurrency)) {
          return quarantineWebhookEvent(env, {
            provider: 'stripe',
            eventId,
            eventType,
            quarantineReason: 'WEBHOOK_REFUND_CURRENCY_MISMATCH',
            errorMessage: `Stripe refund currency "${refundCurrency}" does not match order currency "${expectedCurrency}"${capturedCurrency ? ` / captured payment currency "${capturedCurrency}"` : ''}.`,
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_refund_currency_mismatch',
            auditDetails: { refundId: stripeRefundId, refundCurrency, expectedCurrency, capturedCurrency },
          });
        }

        const orderTotalINR = Number(match.totalINR) || 0;
        const prevRefundedINR = Math.max(0, Number(match.refundedINR) || 0);
        const remainingRefundableINR = Math.max(0, orderTotalINR - prevRefundedINR);
        const alreadyRefundedSubunits = await getProcessedRefundSubunitsForOrder(
          env,
          match,
          expectedCurrency,
          expectedSubunits,
          { provider: 'stripe', gatewayRefundId: stripeRefundId },
        );
        const refundInrEquivalent = computeWebhookRefundInrEquivalent({
          refundSubunits,
          refundCurrency,
          expectedSubunits,
          orderTotalINR,
          remainingRefundableINR,
          alreadyRefundedSubunits,
        });
        const targetStatus: 'processed' | 'failed' =
          stripeStatus === 'succeeded' ? 'processed' : 'failed';

        const totals = await recordProcessedWebhookRefund(env, {
          orderNumber: String(match.orderNumber),
          provider: 'stripe',
          refundId: stripeRefundId,
          refundCurrency,
          refundSubunits,
          refundInrEquivalent,
          expectedCurrency,
          expectedSubunits,
          orderTotalINR,
          legacyRefundedINR: prevRefundedINR,
          persistProcessedRow: true,
          reason: `Stripe ${eventType}`,
          targetStatus,
          refundRecordId: refundRecordHint,
          errorMessage:
            targetStatus === 'failed'
              ? String(piObj?.failure_reason || `Stripe refund ${stripeStatus}`)
              : null,
        });

        if (totals.crossOrderConflict) {
          return quarantineWebhookEvent(env, {
            provider: 'stripe',
            eventId,
            eventType,
            quarantineReason: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
            errorMessage: `Stripe refund ${stripeRefundId} belongs to a different order and cannot mutate ${String(match.orderNumber)}.`,
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_cross_order_refund_conflict',
            auditDetails: { refundId: stripeRefundId },
          });
        }

        if (totals.gatewayCollisionConflict) {
          const reasonCode = totals.code || 'GATEWAY_REFUND_COLLISION';
          return quarantineWebhookEvent(env, {
            provider: 'stripe',
            eventId,
            eventType,
            quarantineReason: reasonCode,
            errorMessage: `Stripe refund ${stripeRefundId} triggered deterministic refund conflict (${reasonCode}) on ${String(match.orderNumber)}.`,
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_gateway_refund_conflict',
            auditDetails: { refundId: stripeRefundId, code: reasonCode },
          });
        }

        if (totals.overRefundBlocked) {
          return quarantineWebhookEvent(env, {
            provider: 'stripe',
            eventId,
            eventType,
            quarantineReason: 'OVER_REFUND_DETECTED',
            errorMessage: `Stripe refund ${stripeRefundId} (${refundSubunits} ${refundCurrency}) exceeds remaining refundable balance for ${String(match.orderNumber)}.`,
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_over_refund_blocked',
            auditDetails: { refundId: stripeRefundId, refundSubunits, refundCurrency, code: totals.code },
          });
        }

        if (totals.requiresManualReview) {
          return deferPositiveSubunitZeroInrRefund(env, {
            provider: 'stripe',
            eventId,
            eventType,
            orderNumber: String(match.orderNumber),
            refundId: stripeRefundId,
            refundCurrency,
            refundSubunits,
            targetStatus,
            attemptCount,
          });
        }

        if (totals.ignoredInvalidAmount) {
          console.warn('[webhook] Ignored invalid/unmatched zero-amount refund event', {
            provider: 'stripe',
            eventId,
            eventType,
            orderNumber: String(match.orderNumber),
            refundId: stripeRefundId,
            reason: totals.code,
          });
          await recordOrderEvent(env, {
            orderNumber: String(match.orderNumber),
            eventType: 'webhook_refund_ignored',
            title: `Stripe zero-amount ${targetStatus} refund webhook ignored`,
            details: {
              provider: 'stripe',
              eventId,
              eventType,
              refundId: stripeRefundId,
              stripeStatus,
              refundCurrency,
              refundSubunits,
              reason: totals.code || 'INVALID_ZERO_AMOUNT_IGNORED',
            },
            actorRole: 'system',
          });
          await requireWebhookCompletion(env, 'stripe', eventId, options?.completionOptions);
          return {
            kind: 'processed',
            response: jsonResponse({
              received: true,
              ignored: true,
              reason: totals.code || 'INVALID_ZERO_AMOUNT_IGNORED',
              eventId,
              eventType,
            }),
          };
        }

        const accurateLedgerStatus = totals.isFull
          ? 'fully_refunded'
          : totals.cumulativeRefundedSubunits > 0
          ? 'partially_refunded'
          : 'captured';

        const stripeRefundLedger = await upsertPaymentLedger(env, {
          orderId: typeof match.id === 'string' ? match.id : null,
          orderNumber: String(match.orderNumber),
          provider: 'stripe',
          gatewayOrderId: stripePiRef || String(match.gatewayOrderId || ''),
          gatewayPaymentId: stripePiRef || String(match.gatewayPaymentId || ''),
          webhookEventId: eventId,
          amountSubunits: expectedSubunits,
          currency: expectedCurrency,
          status: accurateLedgerStatus,
          refundedAmountSubunits: totals.cumulativeRefundedSubunits,
          refundStatus:
            targetStatus === 'failed'
              ? 'failed'
              : totals.isFull
              ? 'fully_refunded'
              : 'partially_refunded',
          rawMeta: { eventType, eventId, stripeRefundId, stripeStatus },
        });
        if (!stripeRefundLedger.ok) {
          throw new Error(stripeRefundLedger.error || 'Failed to update payment ledger for Stripe refund');
        }

        if (targetStatus === 'processed') {
          await ensureOrderPersistedForPayment(
            env,
            {
              ...match,
              paymentStatus: totals.isFull ? 'refunded' : 'partially_refunded',
              refundedINR: totals.cumulativeRefundedINR,
              refundedSubunits: totals.cumulativeRefundedSubunits,
              updatedAt: new Date().toISOString(),
            },
            persistedInDb,
          );
          await recordOrderEvent(env, {
            orderNumber: String(match.orderNumber),
            eventType: 'webhook_refund_processed',
            title: `Stripe ${totals.isFull ? 'full' : 'partial'} refund processed (${formatCurrencyMinorUnits(refundSubunits, isSupportedCurrency(refundCurrency) ? (refundCurrency as SupportedCurrencyCode) : 'INR')})`,
            details: { provider: 'stripe', eventId, refundId: stripeRefundId, refundSubunits, refundCurrency },
            actorRole: 'system',
          });
          await dispatchCustomerOrderPush(env, {
            event: 'refund_completed',
            userId: typeof match.userId === 'string' ? match.userId : null,
            orderNumber: String(match.orderNumber),
            eventKeySuffix: stripeRefundId,
          });
        } else {
          await recordOrderEvent(env, {
            orderNumber: String(match.orderNumber),
            eventType: 'webhook_refund_failed',
            title: `Stripe refund ${stripeStatus} (${formatCurrencyMinorUnits(refundSubunits, isSupportedCurrency(refundCurrency) ? (refundCurrency as SupportedCurrencyCode) : 'INR')})`,
            details: { provider: 'stripe', eventId, refundId: stripeRefundId, stripeStatus },
            actorRole: 'system',
          });
          await dispatchAdminAlertPush(env, {
            event: 'admin_refund_action',
            orderNumber: String(match.orderNumber),
            provider: 'stripe',
            eventKeySuffix: `failed:${stripeRefundId}`,
          });
        }
      }
    }

    await requireWebhookCompletion(env, 'stripe', eventId, options?.completionOptions);
    return { kind: 'processed', response: jsonResponse({ received: true, eventId, eventType }) };
  }

  if (provider === 'cashfree') {
    const dataObj = (payload.data || {}) as Record<string, unknown>;
    const orderObj = (dataObj.order || {}) as Record<string, unknown>;
    const paymentObj = (dataObj.payment || {}) as Record<string, unknown>;
    const orderIdStr = orderObj.order_id ? String(orderObj.order_id) : '';
    const cfPaymentId = paymentObj.cf_payment_id ? String(paymentObj.cf_payment_id) : orderIdStr;

    if (eventType === 'PAYMENT_SUCCESS_WEBHOOK' && orderIdStr) {
      const found = await findOrderForWebhook(env, orderIdStr, orderIdStr, cfPaymentId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'cashfree',
          eventId,
          eventType,
          `Order not found yet for Cashfree order ${orderIdStr}`,
          attemptCount,
          orderIdStr,
        );
      }
      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'cashfree', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
      const parsedCashfreeCap = parseProviderAmountStrict({
        rawAmount: paymentObj.payment_amount ?? orderObj.order_amount,
        rawCurrency: paymentObj.payment_currency ?? orderObj.order_currency,
        unitMode: 'major',
        required: true,
      });
      if (!parsedCashfreeCap.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'cashfree',
          eventId,
          eventType,
          quarantineReason: parsedCashfreeCap.code || 'MALFORMED_WEBHOOK_AMOUNT',
          errorMessage: parsedCashfreeCap.error || 'Malformed Cashfree payment amount or currency.',
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_malformed_amount',
        });
      }
      const reportedCurrency = parsedCashfreeCap.currency!;
      const reportedSubunits = parsedCashfreeCap.subunits!;
      if (reportedCurrency !== expectedCurrency) {
        return quarantineWebhookEvent(env, {
          provider: 'cashfree',
          eventId,
          eventType,
          quarantineReason: 'WEBHOOK_CURRENCY_MISMATCH',
          errorMessage: `Cashfree currency mismatch: expected ${expectedCurrency}, got ${reportedCurrency}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 400,
          responseCode: 'WEBHOOK_CURRENCY_MISMATCH',
          auditAction: 'webhook_currency_mismatch',
          auditDetails: { expectedCurrency, reportedCurrency },
        });
      }
      if (expectedSubunits > 0 && reportedSubunits !== expectedSubunits) {
        return quarantineWebhookEvent(env, {
          provider: 'cashfree',
          eventId,
          eventType,
          quarantineReason: 'WEBHOOK_AMOUNT_MISMATCH',
          errorMessage: `Cashfree amount mismatch: expected ${expectedSubunits}, got ${reportedSubunits}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 400,
          responseCode: 'WEBHOOK_AMOUNT_MISMATCH',
          auditAction: 'webhook_amount_mismatch',
          auditDetails: { expectedSubunits, reportedSubunits },
        });
      }

      const cfTransition = await applyWebhookPaymentTransition(env, {
        match,
        persistedInDb,
        provider: 'cashfree',
        eventId,
        eventType,
        action: 'captured',
        gatewayOrderId: orderIdStr,
        gatewayPaymentId: cfPaymentId || null,
        amountSubunits: reportedSubunits || expectedSubunits,
        currency: reportedCurrency,
        rawMeta: { eventType, eventId },
      });
      if (!cfTransition.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'cashfree',
          eventId,
          eventType,
          quarantineReason: cfTransition.code,
          errorMessage: `Cashfree capture ${cfPaymentId || orderIdStr} triggered conflict (${cfTransition.code}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_payment_identifier_conflict',
          auditDetails: {
            gatewayPaymentId: cfPaymentId,
            code: cfTransition.code,
            conflictOrderNumber: cfTransition.conflictOrderNumber || null,
          },
        });
      }

      const cfCommitRes = await commitStockReservationForPayment(env, orderIdStr);
      if (!cfCommitRes.ok) {
        throw new Error(cfCommitRes.error || 'Failed to commit stock reservation for Cashfree payment');
      }
      await deletePendingPaymentSession(env, orderIdStr);

      if (cfTransition.applied) {
        await recordOrderEvent(env, {
          orderNumber: String(match.orderNumber),
          eventType: 'webhook_payment_captured',
          title: `Cashfree webhook captured (${orderIdStr})`,
          details: { provider: 'cashfree', eventId },
          actorRole: 'system',
        });
        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'webhook_payment_captured',
          entityType: 'payment',
          entityId: String(match.orderNumber),
          changes: { provider: 'cashfree', eventId },
        });
        await dispatchCustomerOrderPush(env, {
          event: 'payment_confirmed',
          userId: typeof cfTransition.order.userId === 'string' ? cfTransition.order.userId : null,
          orderNumber: String(match.orderNumber),
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_new_order',
          orderNumber: String(match.orderNumber),
          provider: 'cashfree',
        });
      }
    } else if (eventType === 'PAYMENT_FAILED_WEBHOOK' && orderIdStr) {
      const found = await findOrderForWebhook(env, orderIdStr, orderIdStr, cfPaymentId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'cashfree',
          eventId,
          eventType,
          `Order not found yet for Cashfree failed webhook ${orderIdStr}`,
          attemptCount,
          orderIdStr,
        );
      }
      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'cashfree', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
      const parsedFailCf = parseProviderAmountStrict({
        rawAmount: paymentObj.payment_amount ?? orderObj.order_amount,
        rawCurrency: paymentObj.payment_currency ?? orderObj.order_currency,
        unitMode: 'major',
        required: false,
      });

      const cfFailTransition = await applyWebhookPaymentTransition(env, {
        match,
        persistedInDb,
        provider: 'cashfree',
        eventId,
        eventType,
        action: 'failed',
        gatewayOrderId: orderIdStr,
        gatewayPaymentId: cfPaymentId || null,
        amountSubunits: parsedFailCf.ok ? (parsedFailCf.subunits ?? expectedSubunits) : expectedSubunits,
        currency: parsedFailCf.ok ? (parsedFailCf.currency || expectedCurrency) : expectedCurrency,
        failureCode: 'CASHFREE_FAILED',
        failureReason: String(paymentObj.payment_message || 'Cashfree payment failed'),
        rawMeta: { eventType, eventId },
      });
      if (!cfFailTransition.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'cashfree',
          eventId,
          eventType,
          quarantineReason: cfFailTransition.code,
          errorMessage: `Cashfree payment_failed ${cfPaymentId || orderIdStr} triggered conflict (${cfFailTransition.code}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_payment_identifier_conflict',
          auditDetails: {
            gatewayPaymentId: cfPaymentId,
            code: cfFailTransition.code,
            conflictOrderNumber: cfFailTransition.conflictOrderNumber || null,
          },
        });
      }
      if (cfFailTransition.applied) {
        await releaseStockReservationForPayment(env, orderIdStr, 'Cashfree payment failed');
        await dispatchAdminAlertPush(env, {
          event: 'admin_payment_failure',
          orderNumber: String(match.orderNumber),
          provider: 'cashfree',
          eventKeySuffix: eventId,
        });
      }
    } else if (eventType === 'REFUND_STATUS_WEBHOOK') {
      const refundObj = (dataObj.refund || {}) as Record<string, unknown>;
      const cfOrderId = String(refundObj.order_id || orderIdStr || '').trim();
      const cfRefundId = String(refundObj.cf_refund_id || refundObj.refund_id || eventId).trim();
      const cfRefundStatus = String(refundObj.refund_status || '').trim().toUpperCase();

      if (
        cfOrderId &&
        (cfRefundStatus === 'SUCCESS' || cfRefundStatus === 'CANCELLED' || cfRefundStatus === 'FAILED')
      ) {
        const found = await findOrderForWebhook(env, cfOrderId, cfOrderId, cfPaymentId);
        if (!found) {
          return deferUnresolvedWebhook(
            env,
            'cashfree',
            eventId,
            eventType,
            `Order not found yet for Cashfree refund ${cfRefundId}`,
            attemptCount,
            cfOrderId,
          );
        }
        const { order: match, persistedInDb } = found;
        const providerMismatch = await checkWebhookProviderMismatch(env, match, 'cashfree', eventId, eventType);
        if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

        const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
        const parsedRefundCf = parseProviderAmountStrict({
          rawAmount: refundObj.refund_amount,
          rawCurrency: refundObj.refund_currency,
          unitMode: 'major',
          required: true,
        });
        if (!parsedRefundCf.ok) {
          return quarantineWebhookEvent(env, {
            provider: 'cashfree',
            eventId,
            eventType,
            quarantineReason: parsedRefundCf.code || 'MALFORMED_WEBHOOK_AMOUNT',
            errorMessage: parsedRefundCf.error || 'Malformed Cashfree refund amount or currency.',
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_malformed_amount',
            auditDetails: { refundId: cfRefundId },
          });
        }
        const refundCurrency = parsedRefundCf.currency!;
        const refundSubunits = parsedRefundCf.subunits!;
        const capturedCurrency = await getCapturedPaymentCurrencyForOrder(env, match);
        if (refundCurrency !== expectedCurrency || (capturedCurrency && refundCurrency !== capturedCurrency)) {
          return quarantineWebhookEvent(env, {
            provider: 'cashfree',
            eventId,
            eventType,
            quarantineReason: 'WEBHOOK_REFUND_CURRENCY_MISMATCH',
            errorMessage: `Cashfree refund currency "${refundCurrency}" does not match order currency "${expectedCurrency}"${capturedCurrency ? ` / captured payment currency "${capturedCurrency}"` : ''}.`,
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_refund_currency_mismatch',
            auditDetails: { refundId: cfRefundId, refundCurrency, expectedCurrency, capturedCurrency },
          });
        }

        const orderTotalINR = Number(match.totalINR) || 0;
        const prevRefundedINR = Math.max(0, Number(match.refundedINR) || 0);
        const remainingRefundableINR = Math.max(0, orderTotalINR - prevRefundedINR);
        const alreadyRefundedSubunits = await getProcessedRefundSubunitsForOrder(
          env,
          match,
          expectedCurrency,
          expectedSubunits,
          { provider: 'cashfree', gatewayRefundId: cfRefundId },
        );
        const refundInrEquivalent = computeWebhookRefundInrEquivalent({
          refundSubunits,
          refundCurrency,
          expectedSubunits,
          orderTotalINR,
          remainingRefundableINR,
          alreadyRefundedSubunits,
        });
        const targetStatus: 'processed' | 'failed' =
          cfRefundStatus === 'SUCCESS' ? 'processed' : 'failed';

        const totals = await recordProcessedWebhookRefund(env, {
          orderNumber: String(match.orderNumber),
          provider: 'cashfree',
          refundId: cfRefundId,
          refundCurrency,
          refundSubunits,
          refundInrEquivalent,
          expectedCurrency,
          expectedSubunits,
          orderTotalINR,
          legacyRefundedINR: prevRefundedINR,
          persistProcessedRow: true,
          reason: 'Cashfree refund status webhook',
          targetStatus,
          errorMessage:
            targetStatus === 'failed'
              ? String(refundObj.status_description || `Cashfree refund ${cfRefundStatus}`)
              : null,
        });

        if (totals.crossOrderConflict) {
          return quarantineWebhookEvent(env, {
            provider: 'cashfree',
            eventId,
            eventType,
            quarantineReason: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
            errorMessage: `Cashfree refund ${cfRefundId} belongs to a different order and cannot mutate ${String(match.orderNumber)}.`,
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_cross_order_refund_conflict',
            auditDetails: { refundId: cfRefundId },
          });
        }

        if (totals.gatewayCollisionConflict) {
          const reasonCode = totals.code || 'GATEWAY_REFUND_COLLISION';
          return quarantineWebhookEvent(env, {
            provider: 'cashfree',
            eventId,
            eventType,
            quarantineReason: reasonCode,
            errorMessage: `Cashfree refund ${cfRefundId} triggered deterministic refund conflict (${reasonCode}) on ${String(match.orderNumber)}.`,
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_gateway_refund_conflict',
            auditDetails: { refundId: cfRefundId, code: reasonCode },
          });
        }

        if (totals.overRefundBlocked) {
          return quarantineWebhookEvent(env, {
            provider: 'cashfree',
            eventId,
            eventType,
            quarantineReason: 'OVER_REFUND_DETECTED',
            errorMessage: `Cashfree refund ${cfRefundId} (${refundSubunits} ${refundCurrency}) exceeds remaining refundable balance for ${String(match.orderNumber)}.`,
            orderNumber: String(match.orderNumber),
            httpStatus: 202,
            auditAction: 'webhook_over_refund_blocked',
            auditDetails: { refundId: cfRefundId, refundSubunits, refundCurrency, code: totals.code },
          });
        }

        if (totals.requiresManualReview) {
          return deferPositiveSubunitZeroInrRefund(env, {
            provider: 'cashfree',
            eventId,
            eventType,
            orderNumber: String(match.orderNumber),
            refundId: cfRefundId,
            refundCurrency,
            refundSubunits,
            targetStatus,
            attemptCount,
          });
        }

        if (totals.ignoredInvalidAmount) {
          console.warn('[webhook] Ignored invalid/unmatched zero-amount refund event', {
            provider: 'cashfree',
            eventId,
            eventType,
            orderNumber: String(match.orderNumber),
            refundId: cfRefundId,
            reason: totals.code,
          });
          await recordOrderEvent(env, {
            orderNumber: String(match.orderNumber),
            eventType: 'webhook_refund_ignored',
            title: `Cashfree zero-amount ${targetStatus} refund webhook ignored`,
            details: {
              provider: 'cashfree',
              eventId,
              eventType,
              refundId: cfRefundId,
              cfRefundStatus,
              refundCurrency,
              refundSubunits,
              reason: totals.code || 'INVALID_ZERO_AMOUNT_IGNORED',
            },
            actorRole: 'system',
          });
          await requireWebhookCompletion(env, 'cashfree', eventId, options?.completionOptions);
          return {
            kind: 'processed',
            response: jsonResponse({
              received: true,
              ignored: true,
              reason: totals.code || 'INVALID_ZERO_AMOUNT_IGNORED',
              eventId,
              eventType,
            }),
          };
        }

        const accurateLedgerStatus = totals.isFull
          ? 'fully_refunded'
          : totals.cumulativeRefundedSubunits > 0
          ? 'partially_refunded'
          : 'captured';

        const cfRefundLedger = await upsertPaymentLedger(env, {
          orderId: typeof match.id === 'string' ? match.id : null,
          orderNumber: String(match.orderNumber),
          provider: 'cashfree',
          gatewayOrderId: cfOrderId,
          gatewayPaymentId: cfPaymentId || String(match.gatewayPaymentId || ''),
          webhookEventId: eventId,
          amountSubunits: expectedSubunits,
          currency: expectedCurrency,
          status: accurateLedgerStatus,
          refundedAmountSubunits: totals.cumulativeRefundedSubunits,
          refundStatus:
            targetStatus === 'failed'
              ? 'failed'
              : totals.isFull
              ? 'fully_refunded'
              : 'partially_refunded',
          rawMeta: { eventType, eventId, cfRefundId, cfRefundStatus },
        });
        if (!cfRefundLedger.ok) {
          throw new Error(cfRefundLedger.error || 'Failed to update payment ledger for Cashfree refund');
        }

        if (targetStatus === 'processed') {
          await ensureOrderPersistedForPayment(
            env,
            {
              ...match,
              paymentStatus: totals.isFull ? 'refunded' : 'partially_refunded',
              refundedINR: totals.cumulativeRefundedINR,
              refundedSubunits: totals.cumulativeRefundedSubunits,
              updatedAt: new Date().toISOString(),
            },
            persistedInDb,
          );
          await recordOrderEvent(env, {
            orderNumber: String(match.orderNumber),
            eventType: 'webhook_refund_processed',
            title: `Cashfree ${totals.isFull ? 'full' : 'partial'} refund processed (${formatCurrencyMinorUnits(refundSubunits, isSupportedCurrency(refundCurrency) ? (refundCurrency as SupportedCurrencyCode) : 'INR')})`,
            details: { provider: 'cashfree', eventId, refundId: cfRefundId, refundSubunits, refundCurrency },
            actorRole: 'system',
          });
          await dispatchCustomerOrderPush(env, {
            event: 'refund_completed',
            userId: typeof match.userId === 'string' ? match.userId : null,
            orderNumber: String(match.orderNumber),
            eventKeySuffix: cfRefundId,
          });
        } else {
          await recordOrderEvent(env, {
            orderNumber: String(match.orderNumber),
            eventType: 'webhook_refund_failed',
            title: `Cashfree refund ${cfRefundStatus} (${formatCurrencyMinorUnits(refundSubunits, isSupportedCurrency(refundCurrency) ? (refundCurrency as SupportedCurrencyCode) : 'INR')})`,
            details: { provider: 'cashfree', eventId, refundId: cfRefundId, cfRefundStatus },
            actorRole: 'system',
          });
          await dispatchAdminAlertPush(env, {
            event: 'admin_refund_action',
            orderNumber: String(match.orderNumber),
            provider: 'cashfree',
            eventKeySuffix: `failed:${cfRefundId}`,
          });
        }
      }
    }

    await requireWebhookCompletion(env, 'cashfree', eventId, options?.completionOptions);
    return { kind: 'processed', response: jsonResponse({ received: true, eventId, eventType }) };
  }

  if (provider === 'paypal') {
    const resource = (payload.resource || {}) as Record<string, unknown>;
    const supplementary = (resource.supplementary_data || {}) as Record<string, unknown>;
    const relatedIds = (supplementary.related_ids || {}) as Record<string, unknown>;
    const paypalOrderId = String(relatedIds.order_id || resource.order_id || '').trim();
    const captureId = String(resource.id || '').trim();
    const orderNumberHint =
      typeof resource.custom_id === 'string' && resource.custom_id.trim()
        ? resource.custom_id.trim()
        : undefined;
    const amountObj = (resource.amount || {}) as { currency_code?: string; value?: string };

    if (eventType === 'PAYMENT.CAPTURE.COMPLETED') {
      const found = await findOrderForWebhook(env, paypalOrderId, orderNumberHint, captureId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'paypal',
          eventId,
          eventType,
          `Order not found yet for PayPal capture ${captureId || paypalOrderId}`,
          attemptCount,
          orderNumberHint,
        );
      }
      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'paypal', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
      const parsedPayPalCap = parseProviderAmountStrict({
        rawAmount: amountObj.value,
        rawCurrency: amountObj.currency_code,
        unitMode: 'major',
        required: true,
      });
      if (!parsedPayPalCap.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: parsedPayPalCap.code || 'MALFORMED_WEBHOOK_AMOUNT',
          errorMessage: parsedPayPalCap.error || 'Malformed PayPal payment amount or currency.',
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_malformed_amount',
        });
      }
      const reportedCurrency = parsedPayPalCap.currency!;
      const reportedSubunits = parsedPayPalCap.subunits!;

      if (reportedCurrency !== expectedCurrency) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: 'WEBHOOK_CURRENCY_MISMATCH',
          errorMessage: `PayPal currency mismatch: expected ${expectedCurrency}, got ${reportedCurrency}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 400,
          responseCode: 'WEBHOOK_CURRENCY_MISMATCH',
          auditAction: 'webhook_currency_mismatch',
          auditDetails: { expectedCurrency, reportedCurrency },
        });
      }

      if (expectedSubunits > 0 && reportedSubunits !== expectedSubunits) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: 'WEBHOOK_AMOUNT_MISMATCH',
          errorMessage: `PayPal amount mismatch: expected ${expectedSubunits}, got ${reportedSubunits}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 400,
          responseCode: 'WEBHOOK_AMOUNT_MISMATCH',
          auditAction: 'webhook_amount_mismatch',
          auditDetails: { expectedSubunits, reportedSubunits },
        });
      }

      const ppTransition = await applyWebhookPaymentTransition(env, {
        match,
        persistedInDb,
        provider: 'paypal',
        eventId,
        eventType,
        action: 'captured',
        gatewayOrderId: paypalOrderId || String(match.gatewayOrderId || '') || null,
        gatewayPaymentId: captureId || null,
        amountSubunits: reportedSubunits || expectedSubunits,
        currency: reportedCurrency || expectedCurrency,
        rawMeta: { eventType, eventId },
      });
      if (!ppTransition.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: ppTransition.code,
          errorMessage: `PayPal capture ${captureId || paypalOrderId} triggered conflict (${ppTransition.code}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_payment_identifier_conflict',
          auditDetails: {
            captureId,
            code: ppTransition.code,
            conflictOrderNumber: ppTransition.conflictOrderNumber || null,
          },
        });
      }

      if (paypalOrderId) {
        const ppCommitRes = await commitStockReservationForPayment(env, paypalOrderId);
        if (!ppCommitRes.ok) {
          throw new Error(ppCommitRes.error || 'Failed to commit stock reservation for PayPal payment');
        }
        await deletePendingPaymentSession(env, paypalOrderId);
      }

      if (ppTransition.applied) {
        await recordOrderEvent(env, {
          orderNumber: String(match.orderNumber),
          eventType: 'webhook_payment_captured',
          title: `PayPal webhook captured (${captureId || paypalOrderId})`,
          details: { provider: 'paypal', eventId, captureId, currency: reportedCurrency || expectedCurrency },
          actorRole: 'system',
        });
        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'webhook_payment_captured',
          entityType: 'payment',
          entityId: String(match.orderNumber),
          changes: { provider: 'paypal', eventId, captureId },
        });
        await dispatchCustomerOrderPush(env, {
          event: 'payment_confirmed',
          userId: typeof ppTransition.order.userId === 'string' ? ppTransition.order.userId : null,
          orderNumber: String(match.orderNumber),
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_new_order',
          orderNumber: String(match.orderNumber),
          provider: 'paypal',
        });
      }
    } else if (
      eventType === 'PAYMENT.CAPTURE.DENIED' ||
      eventType === 'PAYMENT.CAPTURE.DECLINED'
    ) {
      const found = await findOrderForWebhook(env, paypalOrderId, orderNumberHint, captureId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'paypal',
          eventId,
          eventType,
          `Order not found yet for PayPal denial (${captureId || paypalOrderId})`,
          attemptCount,
          orderNumberHint,
        );
      }
      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'paypal', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
      const ppFailTransition = await applyWebhookPaymentTransition(env, {
        match,
        persistedInDb,
        provider: 'paypal',
        eventId,
        eventType,
        action: 'failed',
        gatewayOrderId: paypalOrderId || null,
        gatewayPaymentId: captureId || null,
        amountSubunits: expectedSubunits,
        currency: expectedCurrency,
        failureCode: eventType,
        failureReason: 'PayPal payment capture was denied or declined',
        rawMeta: { eventType, eventId },
      });
      if (!ppFailTransition.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: ppFailTransition.code,
          errorMessage: `PayPal denial ${captureId || paypalOrderId} triggered conflict (${ppFailTransition.code}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_payment_identifier_conflict',
          auditDetails: {
            captureId,
            code: ppFailTransition.code,
            conflictOrderNumber: ppFailTransition.conflictOrderNumber || null,
          },
        });
      }
      if (ppFailTransition.applied) {
        if (paypalOrderId) {
          await releaseStockReservationForPayment(env, paypalOrderId, 'PayPal capture denied');
        }
        await dispatchCustomerOrderPush(env, {
          event: 'payment_failed',
          userId: typeof match.userId === 'string' ? match.userId : null,
          orderNumber: String(match.orderNumber),
          eventKeySuffix: eventId,
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_payment_failure',
          orderNumber: String(match.orderNumber),
          provider: 'paypal',
          eventKeySuffix: eventId,
        });
      }
    } else if (eventType === 'PAYMENT.CAPTURE.REFUNDED') {
      const found = await findOrderForWebhook(env, paypalOrderId, orderNumberHint, captureId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'paypal',
          eventId,
          eventType,
          `Order not found yet for PayPal refund (${captureId || paypalOrderId})`,
          attemptCount,
          orderNumberHint,
        );
      }
      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'paypal', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const refundId = String(resource.id || eventId).trim();
      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(match);
      const parsedPayPalRefund = parseProviderAmountStrict({
        rawAmount: amountObj.value,
        rawCurrency: amountObj.currency_code,
        unitMode: 'major',
        required: true,
      });
      if (!parsedPayPalRefund.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: parsedPayPalRefund.code || 'MALFORMED_WEBHOOK_AMOUNT',
          errorMessage: parsedPayPalRefund.error || 'Malformed or missing PayPal refund amount or currency.',
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_malformed_amount',
          auditDetails: { refundId },
        });
      }
      const refundCurrency = parsedPayPalRefund.currency!;
      const refundSubunits = parsedPayPalRefund.subunits!;
      const capturedCurrency = await getCapturedPaymentCurrencyForOrder(env, match);
      if (refundCurrency !== expectedCurrency || (capturedCurrency && refundCurrency !== capturedCurrency)) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: 'WEBHOOK_REFUND_CURRENCY_MISMATCH',
          errorMessage: `PayPal refund currency "${refundCurrency}" does not match order currency "${expectedCurrency}"${capturedCurrency ? ` / captured payment currency "${capturedCurrency}"` : ''}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_refund_currency_mismatch',
          auditDetails: { refundId, refundCurrency, expectedCurrency, capturedCurrency },
        });
      }

      const orderTotalINR = Number(match.totalINR) || 0;
      const prevRefundedINR = Math.max(0, Number(match.refundedINR) || 0);
      const remainingRefundableINR = Math.max(0, orderTotalINR - prevRefundedINR);
      const alreadyRefundedSubunits = await getProcessedRefundSubunitsForOrder(
        env,
        match,
        expectedCurrency,
        expectedSubunits,
        { provider: 'paypal', gatewayRefundId: refundId },
      );
      const refundInrEquivalent = computeWebhookRefundInrEquivalent({
        refundSubunits,
        refundCurrency,
        expectedSubunits,
        orderTotalINR,
        remainingRefundableINR,
        alreadyRefundedSubunits,
      });

      const totals = await recordProcessedWebhookRefund(env, {
        orderNumber: String(match.orderNumber),
        provider: 'paypal',
        refundId,
        refundCurrency,
        refundSubunits,
        refundInrEquivalent,
        expectedCurrency,
        expectedSubunits,
        orderTotalINR,
        legacyRefundedINR: prevRefundedINR,
        persistProcessedRow: true,
        reason: 'PayPal refund webhook',
      });

      if (totals.crossOrderConflict) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
          errorMessage: `PayPal refund ${refundId} belongs to a different order and cannot mutate ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_cross_order_refund_conflict',
          auditDetails: { refundId },
        });
      }

      if (totals.gatewayCollisionConflict) {
        const reasonCode = totals.code || 'GATEWAY_REFUND_COLLISION';
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: reasonCode,
          errorMessage: `PayPal refund ${refundId} triggered deterministic refund conflict (${reasonCode}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_gateway_refund_conflict',
          auditDetails: { refundId, code: reasonCode },
        });
      }

      if (totals.overRefundBlocked) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: 'OVER_REFUND_DETECTED',
          errorMessage: `PayPal refund ${refundId} (${refundSubunits} ${refundCurrency}) exceeds remaining refundable balance for ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_over_refund_blocked',
          auditDetails: { refundId, refundSubunits, refundCurrency, code: totals.code },
        });
      }

      if (totals.requiresManualReview) {
        return deferPositiveSubunitZeroInrRefund(env, {
          provider: 'paypal',
          eventId,
          eventType,
          orderNumber: String(match.orderNumber),
          refundId,
          refundCurrency,
          refundSubunits,
          targetStatus: 'processed',
          attemptCount,
        });
      }

      if (totals.ignoredInvalidAmount) {
        console.warn('[webhook] Ignored invalid zero-amount refund event', {
          provider: 'paypal',
          eventId,
          eventType,
          orderNumber: String(match.orderNumber),
          refundId,
          reason: totals.code,
        });
        await recordOrderEvent(env, {
          orderNumber: String(match.orderNumber),
          eventType: 'webhook_refund_ignored',
          title: 'PayPal zero-amount refund webhook ignored',
          details: {
            provider: 'paypal',
            eventId,
            eventType,
            refundId,
            refundCurrency,
            refundSubunits,
            reason: totals.code || 'UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED',
          },
          actorRole: 'system',
        });
        await requireWebhookCompletion(env, 'paypal', eventId, options?.completionOptions);
        return {
          kind: 'processed',
          response: jsonResponse({
            received: true,
            ignored: true,
            reason: totals.code || 'UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED',
            eventId,
            eventType,
          }),
        };
      }

      const ppRefundLedger = await upsertPaymentLedger(env, {
        orderId: typeof match.id === 'string' ? match.id : null,
        orderNumber: String(match.orderNumber),
        provider: 'paypal',
        gatewayOrderId: paypalOrderId || String(match.gatewayOrderId || ''),
        gatewayPaymentId: captureId || String(match.gatewayPaymentId || ''),
        webhookEventId: eventId,
        amountSubunits: expectedSubunits,
        currency: expectedCurrency,
        status: totals.isFull ? 'fully_refunded' : 'partially_refunded',
        refundedAmountSubunits: totals.cumulativeRefundedSubunits,
        refundStatus: totals.isFull ? 'fully_refunded' : 'partially_refunded',
        rawMeta: { eventType, eventId, refundId, refundSubunits, refundCurrency },
      });
      if (!ppRefundLedger.ok) {
        throw new Error(ppRefundLedger.error || 'Failed to update payment ledger for PayPal refund');
      }

      await ensureOrderPersistedForPayment(
        env,
        {
          ...match,
          paymentStatus: totals.isFull ? 'refunded' : 'partially_refunded',
          refundedINR: totals.cumulativeRefundedINR,
          refundedSubunits: totals.cumulativeRefundedSubunits,
          updatedAt: new Date().toISOString(),
        },
        persistedInDb,
      );
      await recordOrderEvent(env, {
        orderNumber: String(match.orderNumber),
        eventType: 'webhook_refund_processed',
        title: `PayPal ${totals.isFull ? 'full' : 'partial'} refund processed (${formatCurrencyMinorUnits(refundSubunits, isSupportedCurrency(refundCurrency) ? (refundCurrency as SupportedCurrencyCode) : 'INR')})`,
        details: { provider: 'paypal', eventId, refundId, refundSubunits, refundCurrency },
        actorRole: 'system',
      });
      await dispatchCustomerOrderPush(env, {
        event: 'refund_completed',
        userId: typeof match.userId === 'string' ? match.userId : null,
        orderNumber: String(match.orderNumber),
        eventKeySuffix: refundId,
      });
    } else if (
      eventType === 'CUSTOMER.DISPUTE.CREATED' ||
      eventType === 'CUSTOMER.DISPUTE.RESOLVED'
    ) {
      const disputeId = String(resource.dispute_id || eventId);
      const disputedTx = Array.isArray(resource.disputed_transactions)
        ? (resource.disputed_transactions[0] as Record<string, unknown> | undefined)
        : undefined;
      const disputedCaptureId = String(disputedTx?.seller_transaction_id || captureId || '');
      const disputeOrderHint =
        typeof disputedTx?.custom === 'string' ? disputedTx.custom : orderNumberHint;
      const found = await findOrderForWebhook(env, paypalOrderId, disputeOrderHint, disputedCaptureId);
      if (!found) {
        return deferUnresolvedWebhook(
          env,
          'paypal',
          eventId,
          eventType,
          `Order not found yet for PayPal dispute ${disputeId}`,
          attemptCount,
          disputeOrderHint,
        );
      }
      const { order: match, persistedInDb } = found;
      const providerMismatch = await checkWebhookProviderMismatch(env, match, 'paypal', eventId, eventType);
      if (providerMismatch) return { kind: 'rejected', response: providerMismatch };

      const disputeAmtObj = (resource.dispute_amount || {}) as { currency_code?: string; value?: string };
      const parsedPayPalDispute = parseProviderAmountStrict({
        rawAmount: disputeAmtObj.value,
        rawCurrency: disputeAmtObj.currency_code,
        unitMode: 'major',
        required: true,
      });
      if (!parsedPayPalDispute.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: parsedPayPalDispute.code || 'MALFORMED_WEBHOOK_AMOUNT',
          errorMessage:
            parsedPayPalDispute.error || 'Malformed or missing PayPal dispute amount or currency.',
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_malformed_amount',
          auditDetails: { disputeId },
        });
      }
      const disputeCurrency = parsedPayPalDispute.currency!;
      const disputeSubunits = parsedPayPalDispute.subunits!;
      const nextDisputeStatus: Exclude<DisputeStatusValue, 'none'> =
        eventType === 'CUSTOMER.DISPUTE.RESOLVED' ? 'closed' : 'open';

      const ppDisputeTransition = await applyWebhookDisputeTransition(env, {
        match,
        persistedInDb,
        provider: 'paypal',
        providerDisputeId: disputeId,
        gatewayPaymentId: disputedCaptureId || null,
        amountSubunits: disputeSubunits,
        currency: disputeCurrency,
        reasonCode: resource.reason ? String(resource.reason) : null,
        status: nextDisputeStatus,
        rawMeta: { eventType, eventId },
      });

      if (!ppDisputeTransition.ok) {
        return quarantineWebhookEvent(env, {
          provider: 'paypal',
          eventId,
          eventType,
          quarantineReason: ppDisputeTransition.code,
          errorMessage: `PayPal dispute ${disputeId} triggered conflict (${ppDisputeTransition.code}) on ${String(match.orderNumber)}.`,
          orderNumber: String(match.orderNumber),
          httpStatus: 202,
          auditAction: 'webhook_dispute_conflict',
          auditDetails: {
            disputeId,
            code: ppDisputeTransition.code,
            conflictOrderNumber: ppDisputeTransition.conflictOrderNumber || null,
          },
        });
      }

      if (ppDisputeTransition.applied) {
        await recordOrderEvent(env, {
          orderNumber: String(match.orderNumber),
          eventType: `webhook_dispute_${nextDisputeStatus}`,
          title: `PayPal dispute ${nextDisputeStatus} (${disputeId})`,
          details: { provider: 'paypal', disputeId, disputeSubunits, disputeCurrency, eventId },
          actorRole: 'system',
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_payment_dispute',
          orderNumber: String(match.orderNumber),
          provider: 'paypal',
          eventKeySuffix: `${disputeId}:${nextDisputeStatus}`,
        });
      }
    }

    await requireWebhookCompletion(env, 'paypal', eventId, options?.completionOptions);
    return { kind: 'processed', response: jsonResponse({ received: true, eventId, eventType }) };
  }

  return {
    kind: 'rejected',
    response: jsonError('Unknown payment webhook provider.', 404, 'UNKNOWN_WEBHOOK_PROVIDER'),
  };
}

export async function handlePaymentRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // 1. Public safe payment gateway configuration (never returns secret keys)
  if (pathname === '/api/payments/config' && request.method === 'GET') {
    await loadPersistedGatewayPrefs(env);
    const baseConfig = detectGatewayConfig(env);
    const fxTable = await resolveServerFxRateTable(env);
    return jsonResponse({
      ...baseConfig,
      fxMetadata: {
        source: fxTable.source,
        timestamp: fxTable.timestamp,
        isLiveFeed: fxTable.source === 'live-fx-feed',
        availableCurrencies: Object.keys(fxTable.rates),
      },
    });
  }

  // 2. Admin update gateway preferences (`payments:manage`)
  //    Validates & persists into Supabase BEFORE mutating in-memory `runtimeState.gatewayPrefs`.
  if (pathname === '/api/admin/gateway-settings' && request.method === 'PATCH') {
    const guard = await requireAdmin(request, env, 'payments:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{
      preferredProvider?: unknown;
      enabledMethods?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const loaded = await loadPersistedGatewayPrefsWithStatus(env);
    if (!loaded.ok && isSupabaseConfigured(env)) {
      return jsonResponse(
        { error: loaded.error || 'Could not load current payment gateway settings from database.' },
        503,
      );
    }

    const nextPrefs = cloneGatewayPrefs(loaded.prefs);

    const preferred = parsed.data.preferredProvider;
    if (
      typeof preferred === 'string' &&
      ['auto', 'razorpay', 'paypal', 'stripe', 'cashfree'].includes(preferred)
    ) {
      nextPrefs.preferredProvider = preferred as
        | 'auto'
        | 'razorpay'
        | 'paypal'
        | 'stripe'
        | 'cashfree';
    }

    if (parsed.data.enabledMethods && typeof parsed.data.enabledMethods === 'object') {
      const methodsObj = parsed.data.enabledMethods as Record<string, unknown>;
      for (const k of ALLOWED_METHODS) {
        if (typeof methodsObj[k] === 'boolean') {
          nextPrefs.enabledMethods[k] = methodsObj[k] as boolean;
        }
      }
    }

    const persistRes = await savePersistedGatewayPrefs(env, nextPrefs);
    if (!persistRes.ok) {
      return jsonResponse(
        { error: persistRes.error || 'Could not persist payment gateway preferences.' },
        502,
      );
    }

    runtimeState.gatewayPrefs = nextPrefs;

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'gateway_settings_updated',
      entityType: 'settings',
      entityId: 'payment_gateway',
      changes: {
        preferredProvider: nextPrefs.preferredProvider,
        enabledMethods: nextPrefs.enabledMethods,
      },
    });

    return jsonResponse(detectGatewayConfig(env));
  }

  // 2b. Admin Payment Setup Checklist (booleans only, zero secret values)
  if (pathname === '/api/admin/payments/checklist' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'payments:read');
    if (!guard.authorized) return guard.response;
    await loadPersistedGatewayPrefs(env);
    const baseChecklist = buildPaymentSetupChecklist(env);
    const caps = resolveProviderCapabilities(env);
    return jsonResponse({
      ...baseChecklist,
      checks: {
        ...baseChecklist.checks,
        razorpayInternationalEnabled: caps.razorpayInternationalEnabled,
        paypalClientId: Boolean(env.PAYPAL_CLIENT_ID?.trim()),
        paypalClientSecret: Boolean(env.PAYPAL_CLIENT_SECRET?.trim()),
        paypalWebhookId: Boolean(env.PAYPAL_WEBHOOK_ID?.trim()),
        stripeIndiaEligible: caps.stripeIndiaEligible,
      },
    });
  }

  // 2c. Admin On-Demand Payment Reconciliation
  if (pathname === '/api/admin/payments/reconcile' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'payments:manage');
    if (!guard.authorized) return guard.response;
    const summary = await reconcilePendingPayments(env);
    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'payments_reconciled_manual',
      entityType: 'payment',
      entityId: 'reconcile_job',
      changes: summary as unknown as Record<string, unknown>,
    });
    return jsonResponse({ ok: true, result: summary });
  }

  // 2c-ii. Admin Held Refund Reservations Lifecycle (`payments:read` / `payments:manage`)
  const heldRefundRes = await handleAdminHeldRefundRoutes(request, env, pathname);
  if (heldRefundRes) return heldRefundRes;

  // 2d. Admin List Unresolved / Quarantined Webhooks (`payments:read`)
  if (pathname === '/api/admin/payments/unresolved-webhooks' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'payments:read');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset } = parsePaginationParams(url, 25, 100);
    const rawQueue = (url.searchParams.get('queue') || 'action_required').trim().toLowerCase();
    const queue: 'action_required' | 'resolved' | 'all' =
      rawQueue === 'resolved' || rawQueue === 'all' ? rawQueue : 'action_required';
    const providerFilter = (url.searchParams.get('provider') || '').trim().toLowerCase();

    const listRes = await listUnresolvedWebhooks(env, {
      queue,
      provider: providerFilter || undefined,
      limit,
      offset,
    });
    if (!listRes.ok) {
      return jsonError(
        listRes.error || 'Unable to load unresolved webhook queue.',
        503,
        'UNRESOLVED_WEBHOOKS_UNAVAILABLE',
      );
    }

    return jsonResponse({
      items: listRes.items,
      pagination: buildPaginationMeta(page, limit, listRes.total),
      source: listRes.source,
    });
  }

  // 2e. Admin Retry / Resolve Unresolved or Quarantined Webhook (`payments:manage`)
  const webhookAdminMatch = pathname.match(
    /^\/api\/admin\/payments\/unresolved-webhooks\/([^/]+)\/([^/]+)\/(retry|resolve)$/,
  );
  if (webhookAdminMatch && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'payments:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    let whProvider = '';
    let whEventId = '';
    try {
      whProvider = decodeURIComponent(webhookAdminMatch[1]).trim().toLowerCase();
      whEventId = decodeURIComponent(webhookAdminMatch[2]).trim();
    } catch {
      return jsonError('Invalid webhook identifier encoding.', 400, 'INVALID_WEBHOOK_ID');
    }
    const op = webhookAdminMatch[3] as 'retry' | 'resolve';

    if (!['razorpay', 'paypal', 'stripe', 'cashfree'].includes(whProvider)) {
      return jsonError('Invalid webhook provider.', 400, 'INVALID_WEBHOOK_PROVIDER');
    }
    if (!whEventId || whEventId.length > 200) {
      return jsonError('Invalid webhook event ID.', 400, 'INVALID_WEBHOOK_ID');
    }

    if (op === 'retry') {
      let existingRow: {
        provider: string;
        eventId: string;
        eventType: string | null;
        status: string;
        payload: Record<string, unknown> | null;
        orderNumber: string | null;
      } | null = null;

      if (isSupabaseConfigured(env)) {
        const res = await supabaseAdminFetch(
          env,
          `processed_webhooks?provider=eq.${encodeURIComponent(
            whProvider,
          )}&event_id=eq.${encodeURIComponent(
            whEventId,
          )}&select=provider,event_id,event_type,status,payload,order_number&limit=1`,
          { method: 'GET' },
        );
        if (!res || !res.ok) {
          const inspected = await inspectSupabaseError(
            'get_unresolved_webhook',
            res,
            'Unable to load webhook event.',
          );
          return jsonError(inspected.safeMessage, 503, 'WEBHOOK_STORE_UNAVAILABLE');
        }
        const rows = (await res.json().catch(() => [])) as Array<Record<string, unknown>>;
        const r = rows[0];
        if (r) {
          existingRow = {
            provider: String(r.provider || whProvider),
            eventId: String(r.event_id || whEventId),
            eventType: r.event_type ? String(r.event_type) : null,
            status: String(r.status || 'unresolved'),
            payload: r.payload && typeof r.payload === 'object' ? (r.payload as Record<string, unknown>) : null,
            orderNumber: r.order_number ? String(r.order_number) : null,
          };
        }
      } else {
        const memRec = runtimeState.webhookEvents.get(`${whProvider}:${whEventId}`);
        if (memRec) {
          existingRow = {
            provider: memRec.provider,
            eventId: memRec.eventId,
            eventType: memRec.eventType,
            status: memRec.status,
            payload: memRec.payload || null,
            orderNumber: memRec.orderNumber || null,
          };
        }
      }

      if (!existingRow) {
        return jsonError('Webhook event record not found.', 404, 'WEBHOOK_NOT_FOUND');
      }
      if (existingRow.status === 'processed') {
        return jsonError('Webhook event is already processed.', 409, 'ALREADY_RESOLVED');
      }
      if (!existingRow.payload) {
        return jsonError(
          'Stored webhook payload is missing and cannot be automatically replayed.',
          422,
          'WEBHOOK_PAYLOAD_MISSING',
        );
      }

      const claimed = await beginWebhookProcessing(
        env,
        whProvider,
        whEventId,
        existingRow.eventType || undefined,
        undefined,
        { allowQuarantinedRetry: true },
      );
      if (claimed.outcome === 'duplicate') {
        return jsonError('Webhook event is already processed.', 409, 'ALREADY_RESOLVED');
      }
      if (claimed.outcome === 'in_progress') {
        return jsonError('Webhook event is currently being processed.', 409, 'WEBHOOK_IN_PROGRESS');
      }
      if (claimed.outcome === 'error') {
        return jsonError('Webhook persistence temporarily unavailable.', 503, 'WEBHOOK_STORE_UNAVAILABLE');
      }

      try {
        const outcome = await processVerifiedWebhookEvent(
          env,
          whProvider,
          whEventId,
          existingRow.eventType || '',
          existingRow.payload,
          claimed.attemptCount,
          {
            completionOptions: {
              resolvedAction: 'admin_retried',
              actorUserId: guard.actor.id,
            },
          },
        );
        const resultBody = await outcome.response.clone().json().catch(() => ({}));
        await recordAuditLog(env, {
          actorUserId: guard.actor.id,
          actorRole: guard.actor.role,
          action: 'admin_webhook_retried',
          entityType: 'payment',
          entityId: existingRow.orderNumber || `${whProvider}:${whEventId}`,
          changes: {
            provider: whProvider,
            eventId: whEventId,
            outcomeKind: outcome.kind,
            httpStatus: outcome.response.status,
          },
        });
        return jsonResponse({
          ok: outcome.kind === 'processed',
          kind: outcome.kind,
          provider: whProvider,
          eventId: whEventId,
          statusCode: outcome.response.status,
          result: resultBody,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Manual webhook retry failed';
        await failWebhookProcessing(env, whProvider, whEventId, msg.slice(0, 300));
        await recordAuditLog(env, {
          actorUserId: guard.actor.id,
          actorRole: guard.actor.role,
          action: 'admin_webhook_retry_failed',
          entityType: 'payment',
          entityId: existingRow.orderNumber || `${whProvider}:${whEventId}`,
          changes: { provider: whProvider, eventId: whEventId, error: msg.slice(0, 300) },
        });
        return jsonError(
          `Manual webhook retry failed: ${msg.slice(0, 200)}`,
          502,
          'WEBHOOK_RETRY_FAILED',
        );
      }
    }

    // op === 'resolve'
    const parsedResolve = await parseJsonBody<{
      action?: unknown;
      resolutionNotes?: unknown;
      orderNumber?: unknown;
    }>(request);
    if (!parsedResolve.ok) return parsedResolve.response;

    const rawAction =
      typeof parsedResolve.data.action === 'string'
        ? parsedResolve.data.action.trim().toLowerCase()
        : '';
    if (rawAction !== 'mark_resolved' && rawAction !== 'dismiss') {
      return jsonError(
        'Action must be either "mark_resolved" or "dismiss".',
        400,
        'INVALID_RESOLUTION_ACTION',
      );
    }

    const resolutionNotes =
      typeof parsedResolve.data.resolutionNotes === 'string' &&
      parsedResolve.data.resolutionNotes.trim()
        ? parsedResolve.data.resolutionNotes.trim().slice(0, 1000)
        : null;
    const orderNumberHint =
      typeof parsedResolve.data.orderNumber === 'string' &&
      parsedResolve.data.orderNumber.trim()
        ? parsedResolve.data.orderNumber.trim().slice(0, 64)
        : null;

    let existingWebhook: {
      status: string;
      orderNumber: string | null;
      quarantineReason: string | null;
      payload: Record<string, unknown> | null;
    } | null = null;

    if (isSupabaseConfigured(env)) {
      const whRes = await supabaseAdminFetch(
        env,
        `processed_webhooks?provider=eq.${encodeURIComponent(
          whProvider,
        )}&event_id=eq.${encodeURIComponent(
          whEventId,
        )}&select=status,order_number,quarantine_reason,payload&limit=1`,
        { method: 'GET' },
      );
      if (!whRes || !whRes.ok) {
        const inspected = await inspectSupabaseError(
          'get_webhook_for_resolve',
          whRes,
          'Unable to load webhook event.',
        );
        return jsonError(inspected.safeMessage, 503, 'WEBHOOK_STORE_UNAVAILABLE');
      }
      const rows = (await whRes.json().catch(() => [])) as Array<Record<string, unknown>>;
      if (rows[0]) {
        existingWebhook = {
          status: String(rows[0].status || 'unresolved'),
          orderNumber: rows[0].order_number ? String(rows[0].order_number) : null,
          quarantineReason: rows[0].quarantine_reason ? String(rows[0].quarantine_reason) : null,
          payload:
            rows[0].payload && typeof rows[0].payload === 'object'
              ? (rows[0].payload as Record<string, unknown>)
              : null,
        };
      }
    } else {
      const memRec = runtimeState.webhookEvents.get(`${whProvider}:${whEventId}`);
      if (memRec) {
        existingWebhook = {
          status: memRec.status,
          orderNumber: memRec.orderNumber || null,
          quarantineReason: memRec.quarantineReason || null,
          payload: memRec.payload || null,
        };
      }
    }

    if (!existingWebhook) {
      return jsonError('Webhook event record not found.', 404, 'WEBHOOK_NOT_FOUND');
    }
    if (existingWebhook.status === 'processed') {
      return jsonError('Webhook event is already processed.', 409, 'ALREADY_RESOLVED');
    }

    if (orderNumberHint) {
      if (
        existingWebhook.orderNumber &&
        existingWebhook.orderNumber.trim().toUpperCase() !== orderNumberHint.toUpperCase()
      ) {
        await recordAuditLog(env, {
          actorUserId: guard.actor.id,
          actorRole: guard.actor.role,
          action: 'admin_webhook_resolve_rejected',
          entityType: 'payment',
          entityId: `${whProvider}:${whEventId}`,
          changes: {
            provider: whProvider,
            eventId: whEventId,
            suppliedOrderNumber: orderNumberHint,
            existingOrderNumber: existingWebhook.orderNumber,
            reason: 'ORDER_ASSOCIATION_MISMATCH',
          },
        });
        return jsonError(
          'Supplied orderNumber conflicts with existing webhook order association.',
          422,
          'ORDER_ASSOCIATION_MISMATCH',
        );
      }

      const targetOrder = await findOrderByNumber(env, orderNumberHint);
      if (!targetOrder) {
        await recordAuditLog(env, {
          actorUserId: guard.actor.id,
          actorRole: guard.actor.role,
          action: 'admin_webhook_resolve_rejected',
          entityType: 'payment',
          entityId: `${whProvider}:${whEventId}`,
          changes: {
            provider: whProvider,
            eventId: whEventId,
            suppliedOrderNumber: orderNumberHint,
            reason: 'ORDER_NOT_FOUND',
          },
        });
        return jsonError('Supplied orderNumber does not exist.', 422, 'ORDER_NOT_FOUND');
      }

      const targetOrderProvider = String(targetOrder.paymentProvider || '').trim().toLowerCase();
      if (
        existingWebhook.quarantineReason !== 'WEBHOOK_PROVIDER_MISMATCH' &&
        targetOrderProvider &&
        targetOrderProvider !== whProvider
      ) {
        await recordAuditLog(env, {
          actorUserId: guard.actor.id,
          actorRole: guard.actor.role,
          action: 'admin_webhook_resolve_rejected',
          entityType: 'payment',
          entityId: `${whProvider}:${whEventId}`,
          changes: {
            provider: whProvider,
            eventId: whEventId,
            suppliedOrderNumber: orderNumberHint,
            orderProvider: targetOrderProvider,
            reason: 'ORDER_ASSOCIATION_MISMATCH',
          },
        });
        return jsonError(
          `Order "${orderNumberHint}" belongs to provider "${targetOrderProvider}", not "${whProvider}".`,
          422,
          'ORDER_ASSOCIATION_MISMATCH',
        );
      }

      const { orderNumbers: extractedOrderNums, gatewayIds: extractedGatewayIds } =
        extractWebhookOrderIdentifiers(whProvider, existingWebhook.payload);
      const gwOrderId = String(targetOrder.gatewayOrderId || '').trim();
      const gwPaymentId = String(targetOrder.gatewayPaymentId || '').trim();
      const normalizedTargetOrderNum = orderNumberHint.trim().toUpperCase();
      let evidenceVerified = false;

      if (
        extractedOrderNums.length === 0 ||
        extractedOrderNums.includes(normalizedTargetOrderNum)
      ) {
        evidenceVerified =
          Boolean(
            existingWebhook.orderNumber &&
              existingWebhook.orderNumber.trim().toUpperCase() === normalizedTargetOrderNum,
          ) ||
          extractedOrderNums.includes(normalizedTargetOrderNum) ||
          (whProvider === 'cashfree' &&
            extractedGatewayIds.some(
              (id) => id.trim().toUpperCase() === normalizedTargetOrderNum,
            )) ||
          Boolean(gwOrderId && extractedGatewayIds.includes(gwOrderId)) ||
          Boolean(gwPaymentId && extractedGatewayIds.includes(gwPaymentId));

        if (!evidenceVerified) {
          const ledgerEntries = await listPaymentsForOrder(
            env,
            orderNumberHint,
            typeof targetOrder.id === 'string' ? targetOrder.id : null,
          );
          evidenceVerified = ledgerEntries.some(
            (p) =>
              p.webhookEventId === whEventId ||
              Boolean(p.gatewayOrderId && extractedGatewayIds.includes(p.gatewayOrderId.trim())) ||
              Boolean(p.gatewayPaymentId && extractedGatewayIds.includes(p.gatewayPaymentId.trim())),
          );
        }

        if (!evidenceVerified && extractedGatewayIds.length > 0) {
          if (isSupabaseConfigured(env)) {
            const [refRes, prRes, dispRes] = await Promise.all([
              supabaseAdminFetch(
                env,
                `order_refunds?order_number=eq.${encodeURIComponent(orderNumberHint)}&select=gateway_refund_id,status`,
                { method: 'GET' },
              ),
              supabaseAdminFetch(
                env,
                `provider_refund_ledger?order_number=eq.${encodeURIComponent(orderNumberHint)}&select=gateway_refund_id`,
                { method: 'GET' },
              ).catch(() => null),
              supabaseAdminFetch(
                env,
                `payment_disputes?order_number=eq.${encodeURIComponent(orderNumberHint)}&select=provider_dispute_id`,
                { method: 'GET' },
              ),
            ]);
            const refRows =
              refRes && refRes.ok
                ? ((await refRes.json().catch(() => [])) as Array<{
                    gateway_refund_id?: string;
                    status?: string;
                  }>)
                : [];
            const prRows =
              prRes && prRes.ok
                ? ((await prRes.json().catch(() => [])) as Array<{ gateway_refund_id?: string }>)
                : [];
            const dispRows =
              dispRes && dispRes.ok
                ? ((await dispRes.json().catch(() => [])) as Array<{ provider_dispute_id?: string }>)
                : [];
            evidenceVerified =
              refRows.some(
                (r) =>
                  r.status !== 'merged' &&
                  r.gateway_refund_id &&
                  extractedGatewayIds.includes(String(r.gateway_refund_id).trim()),
              ) ||
              prRows.some(
                (pl) =>
                  pl.gateway_refund_id &&
                  extractedGatewayIds.includes(String(pl.gateway_refund_id).trim()),
              ) ||
              dispRows.some(
                (d) =>
                  d.provider_dispute_id &&
                  extractedGatewayIds.includes(String(d.provider_dispute_id).trim()),
              );
          } else {
            evidenceVerified =
              runtimeState.orderRefunds.some(
                (r) =>
                  r.orderNumber === orderNumberHint &&
                  r.status !== 'merged' &&
                  Boolean(r.gatewayRefundId && extractedGatewayIds.includes(r.gatewayRefundId.trim())),
              ) ||
              runtimeState.providerRefundLedger.some(
                (pl) =>
                  pl.orderNumber === orderNumberHint &&
                  Boolean(pl.gatewayRefundId && extractedGatewayIds.includes(pl.gatewayRefundId.trim())),
              ) ||
              runtimeState.paymentDisputes.some(
                (d) =>
                  d.orderNumber === orderNumberHint &&
                  Boolean(d.providerDisputeId && extractedGatewayIds.includes(d.providerDisputeId.trim())),
              );
          }
        }
      }

      if (!evidenceVerified) {
        await recordAuditLog(env, {
          actorUserId: guard.actor.id,
          actorRole: guard.actor.role,
          action: 'admin_webhook_resolve_rejected',
          entityType: 'payment',
          entityId: `${whProvider}:${whEventId}`,
          changes: {
            provider: whProvider,
            eventId: whEventId,
            suppliedOrderNumber: orderNumberHint,
            reason: 'UNVERIFIED_ORDER_ASSOCIATION',
          },
        });
        return jsonError(
          'Supplied orderNumber could not be verified against this webhook payload, payment ledger, refund, or dispute record.',
          422,
          'UNVERIFIED_ORDER_ASSOCIATION',
        );
      }
    }

    const resolveRes = await resolveUnresolvedWebhookEvent(env, {
      provider: whProvider,
      eventId: whEventId,
      action: rawAction,
      actorUserId: guard.actor.id,
      resolutionNotes,
      orderNumber: orderNumberHint,
    });

    if (!resolveRes.ok) {
      if (resolveRes.code === 'WEBHOOK_NOT_FOUND') {
        return jsonError('Webhook event record not found.', 404, 'WEBHOOK_NOT_FOUND');
      }
      if (resolveRes.code === 'ALREADY_RESOLVED') {
        return jsonError('Webhook event is already processed.', 409, 'ALREADY_RESOLVED');
      }
      if (resolveRes.code === 'WEBHOOK_IN_PROGRESS') {
        return jsonError('Webhook event is currently being processed.', 409, 'WEBHOOK_IN_PROGRESS');
      }
      if (
        resolveRes.code === 'ORDER_ASSOCIATION_MISMATCH' ||
        resolveRes.code === 'UNVERIFIED_ORDER_ASSOCIATION' ||
        resolveRes.code === 'ORDER_NOT_FOUND'
      ) {
        return jsonError(
          'Supplied orderNumber could not be verified against this webhook.',
          422,
          resolveRes.code,
        );
      }
      return jsonError(
        resolveRes.error || 'Unable to update webhook resolution status.',
        503,
        resolveRes.code || 'RESOLVE_FAILED',
      );
    }

    const verifiedOrderNumber = orderNumberHint || existingWebhook.orderNumber || null;
    if (verifiedOrderNumber) {
      await recordOrderEvent(env, {
        orderNumber: verifiedOrderNumber,
        eventType: 'webhook_manually_resolved',
        title: `${whProvider.toUpperCase()} webhook ${rawAction === 'dismiss' ? 'dismissed' : 'marked resolved'} by admin`,
        details: {
          provider: whProvider,
          eventId: whEventId,
          action: rawAction,
          resolutionNotes,
        },
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
      });
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'admin_webhook_resolved',
      entityType: 'payment',
      entityId: verifiedOrderNumber || `${whProvider}:${whEventId}`,
      changes: {
        provider: whProvider,
        eventId: whEventId,
        action: rawAction,
        resolutionNotes,
      },
    });

    return jsonResponse({
      ok: true,
      provider: whProvider,
      eventId: whEventId,
      status: resolveRes.status || 'processed',
      resolvedAction: resolveRes.resolvedAction || rawAction,
      resolvedAt: resolveRes.resolvedAt,
    });
  }

  // 2f. Admin Financial Reconciliation Records (`payments:read` / `payments:manage`)
  if (pathname === '/api/admin/payments/reconciliation-records' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'payments:read');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset } = parsePaginationParams(url, 25, 100);
    const rawStatus = (url.searchParams.get('status') || 'open').trim().toLowerCase();
    const statusFilter =
      rawStatus === 'acknowledged' ||
      rawStatus === 'resolved' ||
      rawStatus === 'dismissed' ||
      rawStatus === 'all'
        ? rawStatus
        : 'open';
    const orderNumberFilter = (url.searchParams.get('orderNumber') || '').trim() || undefined;

    const listRes = await listFinancialReconciliationRecords(env, {
      status: statusFilter,
      orderNumber: orderNumberFilter,
      limit,
      offset,
    });
    if (!listRes.ok) {
      return jsonError(
        listRes.error || 'Unable to load financial reconciliation records.',
        503,
        'RECONCILIATION_RECORDS_UNAVAILABLE',
      );
    }

    return jsonResponse({
      items: listRes.items,
      pagination: buildPaginationMeta(page, limit, listRes.total),
      source: listRes.source,
    });
  }

  const reconResolveMatch = pathname.match(
    /^\/api\/admin\/payments\/reconciliation-records\/([^/]+)\/resolve$/,
  );
  if (reconResolveMatch && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'payments:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedReconId = safeDecodeURIComponent(reconResolveMatch[1] || '');
    const reconId = decodedReconId ? decodedReconId.trim() : '';
    if (!reconId) {
      return jsonError('Invalid reconciliation record ID.', 400, 'INVALID_RECON_ID');
    }
    const parsedBody = await parseJsonBody<{ status?: unknown; resolutionNotes?: unknown }>(request);
    if (!parsedBody.ok) return parsedBody.response;

    const rawStatus =
      typeof parsedBody.data.status === 'string'
        ? parsedBody.data.status.trim().toLowerCase()
        : 'resolved';
    if (rawStatus !== 'acknowledged' && rawStatus !== 'resolved' && rawStatus !== 'dismissed') {
      return jsonError(
        'Status must be "acknowledged", "resolved", or "dismissed".',
        400,
        'INVALID_RECON_STATUS',
      );
    }
    const notes =
      typeof parsedBody.data.resolutionNotes === 'string' && parsedBody.data.resolutionNotes.trim()
        ? parsedBody.data.resolutionNotes.trim().slice(0, 1000)
        : null;

    const res = await resolveFinancialReconciliationRecord(env, {
      id: reconId,
      status: rawStatus,
      actorUserId: guard.actor.id,
      resolutionNotes: notes,
    });
    if (!res.ok) {
      return jsonError(
        'Financial reconciliation record not found.',
        res.code === 'RECON_NOT_FOUND' ? 404 : 503,
        res.code,
      );
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'admin_financial_reconciliation_updated',
      entityType: 'payment',
      entityId: res.record?.orderNumber || reconId,
      changes: { id: reconId, status: rawStatus, resolutionNotes: notes },
    });

    return jsonResponse({ ok: true, record: res.record });
  }

  // 3. Create Online Payment Order (live gateways only; persists pending order + payment ledger attempt + reserves stock)
  if (pathname === '/api/payments/create-order' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    cleanupExpiredPaymentSessions();
    await loadPersistedGatewayPrefs(env);
    const config = detectGatewayConfig(env);

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 131_072);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const rawItems = Array.isArray(body.items) ? body.items : [];
    const customer =
      body.customer && typeof body.customer === 'object'
        ? (body.customer as Record<string, unknown>)
        : null;
    const emailVal = typeof customer?.email === 'string' ? customer.email.trim() : '';
    const phoneVal = typeof customer?.phone === 'string' ? customer.phone.replace(/\D/g, '') : '';

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'payment_create',
      limit: 15,
      windowSeconds: 300,
      identifier: emailVal || phoneVal || null,
      identifierLimit: 10,
    });
    if (rateLimited) return rateLimited;

    const verifiedCustomer = await verifySupabaseCustomerJwt(request, env);
    if (!verifiedCustomer) {
      const turnstile = await verifyTurnstileToken(request, env, body.turnstileToken);
      if (!turnstile.ok) return turnstile.response;
    }

    const method = String(body.paymentMethod || 'upi') as PaymentMethodKey;

    if (method === 'cod') {
      return jsonError(
        'Cash on Delivery orders must be placed directly via POST /api/orders.',
        400,
        'USE_ORDERS_ENDPOINT',
      );
    }

    if (!ALLOWED_METHODS.includes(method)) {
      return jsonError('Unsupported payment method selected.', 400, 'UNSUPPORTED_METHOD');
    }

    if (method === 'bank_transfer' && !areBankTransferDetailsConfigured()) {
      return jsonError(
        'Direct bank transfer / SWIFT credentials are not configured on this store yet. Use an active online payment method or request a Proforma Invoice.',
        503,
        'BANK_TRANSFER_UNAVAILABLE',
      );
    }

    // Resolve target payment provider strictly server-side with PAYMENT_MODE guard
    const caps = resolveProviderCapabilities(env);
    let targetProvider: 'razorpay' | 'paypal' | 'stripe' | 'cashfree' | 'bank_transfer' | 'sandbox';
    if (method === 'bank_transfer') {
      targetProvider = 'bank_transfer';
    } else {
      // Enforce server-side PAYMENT_MODE safety guard before any online gateway routing
      if (!caps.policy.valid || caps.policy.blocksOnlinePayments) {
        const safeMessage = isProductionEnv(env)
          ? 'Online payments are currently unavailable. Please use Cash on Delivery at checkout or contact MK Traders.'
          : caps.policy.error || 'Online payments are currently disabled by PAYMENT_MODE.';
        return jsonError(safeMessage, 503, caps.policy.code || 'PAYMENT_MODE_DISABLED');
      }

      if (method === 'paypal') {
        if (!caps.paypalAvailable) {
          const ppCode = caps.paypalAccess.code || 'PAYPAL_NOT_CONFIGURED';
          const ppMessage = isProductionEnv(env)
            ? 'PayPal checkout is currently unavailable. Please select another payment method.'
            : caps.paypalAccess.error ||
              'PayPal checkout is not configured yet. Please select another payment method.';
          return jsonError(ppMessage, 503, ppCode);
        }
        targetProvider = 'paypal';
      } else if (method === 'international_card') {
        if (caps.razorpayInternationalEnabled) {
          targetProvider = 'razorpay';
        } else if (caps.stripeActive) {
          targetProvider = 'stripe';
        } else if (caps.razorpayAvailable) {
          // Let resolveServerPaymentCurrency return precise INTERNATIONAL_CURRENCY_NOT_ACTIVATED when foreign currency requested
          targetProvider = 'razorpay';
        } else {
          const intlErrCode =
            caps.razorpayAccess.code ||
            (caps.stripeIndiaEligible ? caps.stripeAccess.code : null) ||
            'INTERNATIONAL_PAYMENT_SETUP_PENDING';
          const intlErrMessage = isProductionEnv(env)
            ? 'International online card payments are currently unavailable. Please request an export quotation or use SWIFT bank transfer.'
            : caps.razorpayAccess.error ||
              (caps.stripeIndiaEligible ? caps.stripeAccess.error : null) ||
              'International card payments require Razorpay International activation or eligible international gateway credentials.';
          return jsonError(intlErrMessage, 503, intlErrCode);
        }
      } else {
        if (!config.onlinePaymentsConfigured || config.activeProvider === 'sandbox') {
          const domesticErrCode = config.configErrorCode || 'PAYMENT_SETUP_PENDING';
          const domesticErrMsg = isProductionEnv(env)
            ? 'Online payments are currently unavailable. Please use Cash on Delivery at checkout.'
            : config.configError ||
              'Online payment gateway setup is pending. Please use Cash on Delivery at checkout or configure Razorpay, PayPal, Stripe, or Cashfree keys matching PAYMENT_MODE.';
          return jsonError(domesticErrMsg, 503, domesticErrCode);
        }
        // Domestic methods (upi/card/netbanking) must never accidentally route to PayPal
        if (config.activeProvider === 'paypal') {
          if (caps.razorpayAvailable) targetProvider = 'razorpay';
          else if (caps.cashfreeAvailable) targetProvider = 'cashfree';
          else if (caps.stripeActive) targetProvider = 'stripe';
          else {
            return jsonError(
              'Domestic Indian payment gateway is not configured.',
              503,
              config.configErrorCode || 'PAYMENT_SETUP_PENDING',
            );
          }
        } else {
          targetProvider = config.activeProvider;
        }
      }
    }

    if (method !== 'international_card' && !config.enabledMethods[method]) {
      return jsonError(
        'This payment method is currently disabled by store administration.',
        400,
        'METHOD_DISABLED',
      );
    }

    const acceptedTerms = body.acceptedTerms === true;
    const marketingConsent = body.marketingConsent === true;
    const paymentPolicyVersion =
      typeof body.policyVersion === 'string' && body.policyVersion.trim()
        ? body.policyVersion.trim().slice(0, 40)
        : LEGAL_POLICY_VERSION;
    if (!acceptedTerms) {
      return jsonError(
        'Please agree to the Terms and Conditions and Privacy Policy before proceeding to payment.',
        400,
        'ORDER_TERMS_REQUIRED',
      );
    }

    const customerCheck = validateCustomerAddress(body.customer);
    if (rawItems.length === 0 || !customerCheck.ok) {
      return jsonResponse(
        {
          error: !customerCheck.ok
            ? customerCheck.message
            : 'Valid order items and customer contact details are required.',
          code: 'INVALID_ORDER_PAYLOAD',
          ...(!customerCheck.ok ? { fieldErrors: customerCheck.fieldErrors } : {}),
        },
        400,
      );
    }
    const validatedCustomer = customerCheck.customer;

    // Authoritative server-side price, MOQ, stock, promo, shipping, and tax calculation (Supabase-backed in prod)
    const countryCode = validatedCustomer.countryCode || 'IN';
    const customerCountryName =
      validatedCustomer.countryName || (countryCode === 'IN' ? 'India' : countryCode);
    const shippingMethod = String(body.shippingMethod || 'domestic_standard');
    const priced = await validateAndPriceOrderItems(env, rawItems, {
      shippingMethod,
      countryCode,
      promoCode: typeof body.promoCode === 'string' ? body.promoCode : undefined,
    });
    if (!priced.ok) {
      return jsonError(priced.message, priced.status, priced.code);
    }

    const verifiedItems: Record<string, unknown>[] = priced.items.map((it) => ({ ...it }));
    const computedSubtotalINR = priced.subtotalINR;
    const discountINR = priced.discountINR;
    const appliedPromoCode = priced.promoCode;
    const shippingINR = priced.shippingINR;
    const taxINR = priced.taxINR;
    const totalINR = Math.max(1, priced.totalINR);

    // Server-authoritative currency & minor-unit conversion (P1.1 fix: NEVER trust raw client currency blindly or mismatch gateway currency!)
    const currencyResolution = await resolveServerPaymentCurrency({
      env,
      provider: targetProvider,
      method,
      customerCountry: customerCountryName,
      requestedCurrencyRaw: body.currency,
      totalInrMajor: totalINR,
    });
    if (!currencyResolution.ok) {
      return jsonError(currencyResolution.error, currencyResolution.status, currencyResolution.code);
    }

    const paymentCurrency = currencyResolution.paymentCurrency;
    const providerCurrency = currencyResolution.providerCurrency;
    const providerAmountSubunits = currencyResolution.providerAmountSubunits;
    const settlementAmountSubunits = currencyResolution.settlementAmountSubunits;
    const fxQuote = currencyResolution.fxQuote;

    const rawIdempotencyKey =
      request.headers.get('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    const idempotencyKey = rawIdempotencyKey ? rawIdempotencyKey.slice(0, 128) : '';

    const baseRequestHash = await computeOrderRequestHash({
      items: priced.items.map((it) => ({
        productId: it.productId,
        variantId: it.variantId,
        quantity: it.quantity,
      })),
      customer: {
        fullName: validatedCustomer.fullName,
        phone: validatedCustomer.phone,
        email: validatedCustomer.email,
        postalCode: validatedCustomer.postalCode,
        countryCode: validatedCustomer.countryCode,
      },
      paymentMethod: method,
      shippingMethod,
      promoCode: appliedPromoCode,
    });
    const paymentCreateHash = await sha256Hex(
      `${baseRequestHash}|${targetProvider}|${providerCurrency}|${providerAmountSubunits}`,
    );

    const runPaymentOrderCreation = async (): Promise<Response> => {
      let idempotencyClaimed = false;
      let idempotencyCompleted = false;

      if (idempotencyKey) {
        const claim = await claimCheckoutIdempotency(
          env,
          idempotencyKey,
          paymentCreateHash,
          targetProvider,
        );
        if (claim.outcome === 'conflict') {
          return jsonError(
            'Idempotency-Key was already used with different checkout items, currency, or payment details.',
            409,
            'IDEMPOTENCY_CONFLICT',
          );
        }
        if (claim.outcome === 'replay' && claim.responsePayload) {
          return jsonResponse({ ...claim.responsePayload, idempotentReplay: true });
        }
        if (claim.outcome === 'in_progress') {
          return jsonError(
            'A checkout request with this Idempotency-Key is already being processed. Please wait a moment and retry.',
            409,
            'CHECKOUT_IN_PROGRESS',
          );
        }
        if (claim.outcome === 'error') {
          return jsonError(
            claim.error || 'Checkout idempotency protection is temporarily unavailable.',
            503,
            'IDEMPOTENCY_UNAVAILABLE',
          );
        }
        idempotencyClaimed = true;
      }

      try {
        const billingAddress =
          body.billingAddress && typeof body.billingAddress === 'object' && !Array.isArray(body.billingAddress)
            ? (body.billingAddress as Record<string, unknown>)
            : null;

        const orderNumber = generateOrderNumber();
        const guestAccessToken = randomHex(32);
        const guestAccessTokenHash = await sha256Hex(guestAccessToken);
        const verifiedUserId = verifiedCustomer ? verifiedCustomer.id : null;
        const isGuestOrder = !verifiedUserId;

        const draftOrder: Record<string, unknown> = {
          orderNumber,
          guestAccessTokenHash,
          isGuestOrder,
          userId: verifiedUserId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          status: method === 'bank_transfer' ? 'order_placed' : 'pending_payment',
          fulfillmentStatus: 'pending',
          paymentStatus: 'pending',
          paymentProvider: targetProvider,
          currency: paymentCurrency,
          catalogCurrency: 'INR',
          paymentCurrency,
          presentmentCurrency: paymentCurrency,
          presentmentAmountSubunits: providerAmountSubunits,
          providerCurrency,
          providerAmountSubunits,
          baseAmountINR: totalINR,
          baseAmountSubunits: settlementAmountSubunits,
          settlementCurrency: 'INR',
          settlementAmountSubunits,
          fxRate: fxQuote.rate,
          fxRateUsed: fxQuote.rate,
          fxRateSource: fxQuote.source,
          fxRateTimestamp: fxQuote.timestamp,
          disputeStatus: 'none',
          items: verifiedItems,
          customer: validatedCustomer,
          ...(billingAddress ? { billingAddress } : {}),
          shippingMethod,
          shippingLabel: priced.shippingLabel,
          paymentMethod: method,
          paymentLabel: String(body.paymentLabel || method),
          orderNotes: typeof body.orderNotes === 'string' ? body.orderNotes.slice(0, 600) : '',
          subtotalINR: computedSubtotalINR,
          discountINR,
          promoCode: appliedPromoCode,
          shippingINR,
          taxINR,
          totalINR,
          refundedINR: 0,
        };

        const verifiedPricingPayload = {
          catalogCurrency: 'INR' as const,
          subtotalINR: computedSubtotalINR,
          discountINR,
          shippingINR,
          taxINR,
          totalINR,
          paymentCurrency,
          providerCurrency,
          providerAmountSubunits,
          formattedPayableAmount: formatCurrencyMinorUnits(providerAmountSubunits, providerCurrency),
          settlementCurrency: 'INR' as const,
          fxRate: fxQuote.rate,
          fxRateSource: fxQuote.source,
          fxRateTimestamp: fxQuote.timestamp,
        };

        const rememberIdempotentResponse = async (payloadObj: Record<string, unknown>) => {
          await recordCustomerConsent(env, {
            userId: verifiedUserId,
            email: validatedCustomer.email || null,
            referenceId: orderNumber,
            category: 'order_terms_acknowledgement',
            status: 'granted',
            policyVersion: paymentPolicyVersion,
            source: 'payment',
            metadata: {
              paymentMethod: method,
              provider: targetProvider,
              isGuestOrder,
            },
          });
          if (marketingConsent) {
            await recordCustomerConsent(env, {
              userId: verifiedUserId,
              email: validatedCustomer.email || null,
              referenceId: orderNumber,
              category: 'marketing_communications',
              status: 'granted',
              policyVersion: paymentPolicyVersion,
              source: 'payment',
              metadata: { isGuestOrder },
            });
          }
          if (idempotencyKey && idempotencyClaimed) {
            await completeCheckoutIdempotency(env, {
              idempotencyKey,
              requestHash: paymentCreateHash,
              orderNumber,
              gatewayOrderId:
                typeof payloadObj.gatewayOrderId === 'string' ? payloadObj.gatewayOrderId : null,
              provider: targetProvider,
              responsePayload: payloadObj,
            });
            idempotencyCompleted = true;
          }
          return jsonResponse(payloadObj);
        };

        const sessionPaymentEnv: 'live' | 'test' = config.livePaymentsEnabled ? 'live' : 'test';

        // 1. Razorpay Order Creation (Domestic INR + Multi-Currency International when activated)
        // CRITICAL SAFETY ORDER:
        //   (a) Reserve stock atomically FIRST under provisional key `pending:<orderNumber>`
        //   (b) Persist pending order in DB FIRST (never orphan a paid Razorpay order)
        //   (c) Create Razorpay order
        //   (d) Atomically bind stock reservation + order row to Razorpay `order_...` ID
        if (targetProvider === 'razorpay') {
          const keyId = env.RAZORPAY_KEY_ID!.trim();
          const keySecret = env.RAZORPAY_KEY_SECRET!.trim();
          const auth = btoa(`${keyId}:${keySecret}`);

          const provisionalKey = `pending:${orderNumber}`;
          const rsv = await reserveStockForPendingPayment(env, provisionalKey, orderNumber, verifiedItems);
          if (!rsv.ok) {
            return jsonError(rsv.message, rsv.status, rsv.code);
          }

          let persisted: { orderId: string | null; order: Record<string, unknown> };
          try {
            persisted = await ensureOrderPersistedForPayment(
              env,
              { ...draftOrder, gatewayOrderId: null },
              false,
            );
          } catch (persistErr) {
            await releaseStockReservationForPayment(
              env,
              provisionalKey,
              'Pending order persistence failed before gateway creation',
            );
            throw persistErr;
          }

          let rzpRes: Response;
          let rzpData: { id?: string; error?: { description?: string } } | null = null;
          try {
            rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
              method: 'POST',
              headers: {
                Authorization: `Basic ${auth}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                amount: providerAmountSubunits,
                currency: providerCurrency,
                receipt: orderNumber,
                notes: {
                  order_number: orderNumber,
                  customer_name: validatedCustomer.fullName.slice(0, 120),
                  customer_email: validatedCustomer.email.slice(0, 120),
                  payment_method_hint: method,
                  catalog_currency: 'INR',
                  payment_currency: paymentCurrency,
                  fx_rate: String(fxQuote.rate),
                  fx_source: fxQuote.source,
                  payment_environment: sessionPaymentEnv,
                },
              }),
            });
            rzpData = (await rzpRes.json().catch(() => null)) as {
              id?: string;
              error?: { description?: string };
            } | null;
          } catch (netErr) {
            await releaseStockReservationForPayment(env, provisionalKey, 'Razorpay order creation network error');
            await updateAuthoritativeOrder(env, {
              ...persisted.order,
              paymentStatus: 'failed',
              fulfillmentStatus: 'cancelled',
              updatedAt: new Date().toISOString(),
            });
            throw netErr;
          }

          if (!rzpRes.ok || !rzpData?.id) {
            await releaseStockReservationForPayment(env, provisionalKey, 'Razorpay order creation rejected');
            await updateAuthoritativeOrder(env, {
              ...persisted.order,
              paymentStatus: 'failed',
              fulfillmentStatus: 'cancelled',
              updatedAt: new Date().toISOString(),
            });
            return jsonError(
              rzpData?.error?.description || 'Razorpay order creation failed. Check API credentials.',
              502,
              'RAZORPAY_CREATE_FAILED',
            );
          }

          const bindRes = await bindStockReservationGatewayOrder(env, orderNumber, provisionalKey, rzpData.id);
          if (!bindRes.ok) {
            await releaseStockReservationForPayment(env, provisionalKey, 'Stock reservation binding failed');
            await releaseStockReservationForPayment(env, rzpData.id, 'Stock reservation binding failed');
            return jsonError(
              bindRes.error || 'Unable to lock inventory reservation for payment order.',
              503,
              'RESERVATION_BIND_FAILED',
            );
          }

          const boundOrder = {
            ...persisted.order,
            gatewayOrderId: rzpData.id,
            updatedAt: new Date().toISOString(),
          };
          const boundOrderUpdate = await updateAuthoritativeOrder(env, boundOrder);
          if (!boundOrderUpdate.ok) {
            await releaseStockReservationForPayment(env, rzpData.id, 'Failed to bind gateway order ID');
            return jsonError(
              boundOrderUpdate.error || 'Unable to bind payment order to your checkout record.',
              503,
              'ORDER_BIND_FAILED',
            );
          }

          const ledgerRes = await upsertPaymentLedger(env, {
            orderId: persisted.orderId,
            orderNumber,
            provider: 'razorpay',
            gatewayOrderId: rzpData.id,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            status: 'initiated',
            rawMeta: {
              method,
              paymentEnvironment: sessionPaymentEnv,
              paymentCurrency,
              providerCurrency,
              settlementCurrency: 'INR',
              fxRate: fxQuote.rate,
              fxRateSource: fxQuote.source,
            },
          });
          if (!ledgerRes.ok) {
            await releaseStockReservationForPayment(env, rzpData.id, 'Payment ledger creation failed');
            return jsonError(
              ledgerRes.error || 'Unable to record payment attempt.',
              503,
              'PAYMENT_LEDGER_FAILED',
            );
          }

          const saved = await savePendingPaymentSession(env, {
            orderNumber,
            provider: 'razorpay',
            paymentEnvironment: sessionPaymentEnv,
            gatewayOrderId: rzpData.id,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            providerCurrency,
            catalogCurrency: 'INR',
            settlementCurrency: 'INR',
            fxRate: fxQuote.rate,
            fxRateSource: fxQuote.source,
            fxRateTimestamp: fxQuote.timestamp,
            method,
            createdAt: Date.now(),
            guestAccessToken,
            guestAccessTokenHash,
            draftOrder: boundOrder,
          });
          if (!saved) {
            await releaseStockReservationForPayment(env, rzpData.id, 'Payment session save failed');
            return jsonError('Unable to persist payment session. Please retry.', 503, 'SESSION_PERSIST_FAILED');
          }

          return rememberIdempotentResponse({
            mode: sessionPaymentEnv,
            paymentEnvironment: sessionPaymentEnv,
            livePaymentsEnabled: config.livePaymentsEnabled,
            testCheckoutAllowed: config.testCheckoutAllowed,
            provider: 'razorpay',
            orderNumber,
            gatewayOrderId: rzpData.id,
            razorpayKeyId: keyId,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            guestAccessToken,
            verifiedPricing: verifiedPricingPayload,
          });
        }

        // 2. Live PayPal Orders v2 Creation (Independent International Provider)
        if (targetProvider === 'paypal') {
          const appBase = env.APP_URL?.trim().replace(/\/+$/, '') || 'http://localhost:3000';
          const ppIdempotencyKey = idempotencyKey || `mkt-pp-${orderNumber}`;

          const ppOrder = await createPayPalOrder({
            env,
            orderNumber,
            currency: providerCurrency,
            amountSubunits: providerAmountSubunits,
            returnUrl: `${appBase}/payment?paypal_return=1&order=${encodeURIComponent(orderNumber)}`,
            cancelUrl: `${appBase}/payment?paypal_cancelled=1&order=${encodeURIComponent(orderNumber)}`,
            idempotencyKey: ppIdempotencyKey,
          });

          if (!ppOrder.ok) {
            return jsonError(ppOrder.error, 502, 'PAYPAL_CREATE_FAILED');
          }

          const rsv = await reserveStockForPendingPayment(env, ppOrder.gatewayOrderId, orderNumber, verifiedItems);
          if (!rsv.ok) {
            return jsonError(rsv.message, rsv.status, rsv.code);
          }

          const pendingOrder = { ...draftOrder, gatewayOrderId: ppOrder.gatewayOrderId };
          const persisted = await ensureOrderPersistedForPayment(env, pendingOrder, false);
          const ledgerRes = await upsertPaymentLedger(env, {
            orderId: persisted.orderId,
            orderNumber,
            provider: 'paypal',
            gatewayOrderId: ppOrder.gatewayOrderId,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            status: 'initiated',
            rawMeta: {
              method,
              paypalStatus: ppOrder.status,
              fxRate: fxQuote.rate,
              fxRateSource: fxQuote.source,
            },
          });
          if (!ledgerRes.ok) {
            await releaseStockReservationForPayment(env, ppOrder.gatewayOrderId, 'Payment ledger creation failed');
            return jsonError(
              ledgerRes.error || 'Unable to record payment attempt.',
              503,
              'PAYMENT_LEDGER_FAILED',
            );
          }

          const saved = await savePendingPaymentSession(env, {
            orderNumber,
            provider: 'paypal',
            paymentEnvironment: sessionPaymentEnv,
            gatewayOrderId: ppOrder.gatewayOrderId,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            providerCurrency,
            catalogCurrency: 'INR',
            settlementCurrency: 'INR',
            fxRate: fxQuote.rate,
            fxRateSource: fxQuote.source,
            fxRateTimestamp: fxQuote.timestamp,
            method: 'paypal',
            createdAt: Date.now(),
            guestAccessToken,
            guestAccessTokenHash,
            draftOrder: persisted.order,
          });
          if (!saved) {
            await releaseStockReservationForPayment(env, ppOrder.gatewayOrderId, 'Payment session save failed');
            return jsonError('Unable to persist payment session. Please retry.', 503, 'SESSION_PERSIST_FAILED');
          }

          return rememberIdempotentResponse({
            mode: sessionPaymentEnv,
            paymentEnvironment: sessionPaymentEnv,
            livePaymentsEnabled: config.livePaymentsEnabled,
            testCheckoutAllowed: config.testCheckoutAllowed,
            provider: 'paypal',
            orderNumber,
            gatewayOrderId: ppOrder.gatewayOrderId,
            paypalClientId: env.PAYPAL_CLIENT_ID?.trim() || null,
            paypalApproveUrl: ppOrder.approveUrl,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            verifiedPricing: verifiedPricingPayload,
          });
        }

        // 3. Live Stripe PaymentIntent Creation (Gated behind STRIPE_INDIA_ELIGIBLE=true)
        if (targetProvider === 'stripe') {
          const stripeSecret = env.STRIPE_SECRET_KEY!.trim();
          const params = new URLSearchParams({
            amount: String(providerAmountSubunits),
            currency: providerCurrency.toLowerCase(),
            'automatic_payment_methods[enabled]': 'true',
            'metadata[order_number]': orderNumber,
            'metadata[payment_currency]': paymentCurrency,
            ...(validatedCustomer.email ? { receipt_email: validatedCustomer.email } : {}),
          });

          const stripeRes = await fetch('https://api.stripe.com/v1/payment_intents', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${stripeSecret}`,
              'Content-Type': 'application/x-www-form-urlencoded',
              ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
            },
            body: params.toString(),
          });

          const stripeData = (await stripeRes.json()) as {
            id?: string;
            client_secret?: string;
            error?: { message?: string };
          };
          if (!stripeRes.ok || !stripeData.id || !stripeData.client_secret) {
            return jsonError(
              stripeData?.error?.message || 'Stripe PaymentIntent creation failed.',
              502,
              'STRIPE_CREATE_FAILED',
            );
          }

          const rsv = await reserveStockForPendingPayment(env, stripeData.id, orderNumber, verifiedItems);
          if (!rsv.ok) {
            return jsonError(rsv.message, rsv.status, rsv.code);
          }

          const pendingOrder = { ...draftOrder, gatewayOrderId: stripeData.id };
          const persisted = await ensureOrderPersistedForPayment(env, pendingOrder, false);
          const ledgerRes = await upsertPaymentLedger(env, {
            orderId: persisted.orderId,
            orderNumber,
            provider: 'stripe',
            gatewayOrderId: stripeData.id,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            status: 'initiated',
            rawMeta: { method, fxRate: fxQuote.rate, fxRateSource: fxQuote.source },
          });
          if (!ledgerRes.ok) {
            await releaseStockReservationForPayment(env, stripeData.id, 'Payment ledger creation failed');
            return jsonError(
              ledgerRes.error || 'Unable to record payment attempt.',
              503,
              'PAYMENT_LEDGER_FAILED',
            );
          }

          const saved = await savePendingPaymentSession(env, {
            orderNumber,
            provider: 'stripe',
            paymentEnvironment: sessionPaymentEnv,
            gatewayOrderId: stripeData.id,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            providerCurrency,
            catalogCurrency: 'INR',
            settlementCurrency: 'INR',
            fxRate: fxQuote.rate,
            fxRateSource: fxQuote.source,
            fxRateTimestamp: fxQuote.timestamp,
            method,
            createdAt: Date.now(),
            guestAccessToken,
            guestAccessTokenHash,
            draftOrder: persisted.order,
          });
          if (!saved) {
            await releaseStockReservationForPayment(env, stripeData.id, 'Payment session save failed');
            return jsonError('Unable to persist payment session. Please retry.', 503, 'SESSION_PERSIST_FAILED');
          }

          return rememberIdempotentResponse({
            mode: sessionPaymentEnv,
            paymentEnvironment: sessionPaymentEnv,
            livePaymentsEnabled: config.livePaymentsEnabled,
            testCheckoutAllowed: config.testCheckoutAllowed,
            provider: 'stripe',
            orderNumber,
            gatewayOrderId: stripeData.id,
            clientSecret: stripeData.client_secret,
            stripePublishableKey: env.STRIPE_PUBLISHABLE_KEY?.trim() || null,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            verifiedPricing: verifiedPricingPayload,
          });
        }

        // 4. Live Cashfree Order Creation (Domestic INR Only)
        if (targetProvider === 'cashfree') {
          const cfId = env.CASHFREE_CLIENT_ID!.trim();
          const cfSecret = env.CASHFREE_CLIENT_SECRET!.trim();
          const cfBase =
            env.CASHFREE_ENV === 'production'
              ? 'https://api.cashfree.com/pg/orders'
              : 'https://sandbox.cashfree.com/pg/orders';

          const cfRes = await fetch(cfBase, {
            method: 'POST',
            headers: {
              'x-client-id': cfId,
              'x-client-secret': cfSecret,
              'x-api-version': '2023-08-01',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              order_id: orderNumber,
              order_amount: totalINR,
              order_currency: 'INR',
              customer_details: {
                customer_id: `cust_${randomHex(4)}`,
                customer_name: validatedCustomer.fullName.slice(0, 100),
                customer_email: validatedCustomer.email || 'guest@mktraders.in',
                customer_phone:
                  String(validatedCustomer.phone || '9999999999')
                    .replace(/\D/g, '')
                    .slice(-10) || '9999999999',
              },
            }),
          });

          const cfData = (await cfRes.json()) as {
            payment_session_id?: string;
            message?: string;
          };
          if (!cfRes.ok || !cfData.payment_session_id) {
            return jsonError(
              cfData?.message || 'Cashfree order creation failed.',
              502,
              'CASHFREE_CREATE_FAILED',
            );
          }

          const rsv = await reserveStockForPendingPayment(env, orderNumber, orderNumber, verifiedItems);
          if (!rsv.ok) {
            return jsonError(rsv.message, rsv.status, rsv.code);
          }

          const pendingOrder = { ...draftOrder, gatewayOrderId: orderNumber };
          const persisted = await ensureOrderPersistedForPayment(env, pendingOrder, false);
          const ledgerRes = await upsertPaymentLedger(env, {
            orderId: persisted.orderId,
            orderNumber,
            provider: 'cashfree',
            gatewayOrderId: orderNumber,
            amountSubunits: providerAmountSubunits,
            currency: 'INR',
            status: 'initiated',
            rawMeta: { method },
          });
          if (!ledgerRes.ok) {
            await releaseStockReservationForPayment(env, orderNumber, 'Payment ledger creation failed');
            return jsonError(
              ledgerRes.error || 'Unable to record payment attempt.',
              503,
              'PAYMENT_LEDGER_FAILED',
            );
          }

          const saved = await savePendingPaymentSession(env, {
            orderNumber,
            provider: 'cashfree',
            paymentEnvironment: sessionPaymentEnv,
            gatewayOrderId: orderNumber,
            amountSubunits: providerAmountSubunits,
            currency: 'INR',
            providerCurrency: 'INR',
            catalogCurrency: 'INR',
            settlementCurrency: 'INR',
            fxRate: 1,
            fxRateSource: 'catalog-base',
            fxRateTimestamp: fxQuote.timestamp,
            method,
            createdAt: Date.now(),
            guestAccessToken,
            guestAccessTokenHash,
            draftOrder: persisted.order,
          });
          if (!saved) {
            await releaseStockReservationForPayment(env, orderNumber, 'Payment session save failed');
            return jsonError('Unable to persist payment session. Please retry.', 503, 'SESSION_PERSIST_FAILED');
          }

          return rememberIdempotentResponse({
            mode: sessionPaymentEnv,
            paymentEnvironment: sessionPaymentEnv,
            livePaymentsEnabled: config.livePaymentsEnabled,
            testCheckoutAllowed: config.testCheckoutAllowed,
            provider: 'cashfree',
            orderNumber,
            gatewayOrderId: orderNumber,
            paymentSessionId: cfData.payment_session_id,
            amountSubunits: providerAmountSubunits,
            currency: 'INR',
            verifiedPricing: verifiedPricingPayload,
          });
        }

        // 5. Domestic Bank Transfer / International SWIFT Wire Order (paymentStatus stays strictly 'pending')
        if (targetProvider === 'bank_transfer') {
          const refId = `bnk_ord_${randomHex(6)}`;
          const saved = await savePendingPaymentSession(env, {
            orderNumber,
            provider: 'bank_transfer',
            gatewayOrderId: refId,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            providerCurrency,
            catalogCurrency: 'INR',
            settlementCurrency: 'INR',
            fxRate: fxQuote.rate,
            fxRateSource: fxQuote.source,
            fxRateTimestamp: fxQuote.timestamp,
            method: 'bank_transfer',
            createdAt: Date.now(),
            guestAccessToken,
            guestAccessTokenHash,
            draftOrder: { ...draftOrder, gatewayOrderId: refId },
          });
          if (!saved) {
            return jsonError('Unable to persist payment session. Please retry.', 503, 'SESSION_PERSIST_FAILED');
          }

          return rememberIdempotentResponse({
            mode: 'sandbox',
            provider: 'bank_transfer',
            orderNumber,
            gatewayOrderId: refId,
            amountSubunits: providerAmountSubunits,
            currency: providerCurrency,
            verifiedPricing: verifiedPricingPayload,
            bankTransferInstructions: {
              accountHolder: BUSINESS_CONFIG.bankTransferPlaceholders.accountName,
              bankName: BUSINESS_CONFIG.bankTransferPlaceholders.bankName,
              accountNumber: BUSINESS_CONFIG.bankTransferPlaceholders.accountNumber,
              ifscCode: BUSINESS_CONFIG.bankTransferPlaceholders.ifscCode,
              swiftCode: BUSINESS_CONFIG.bankTransferPlaceholders.swiftCode,
              paymentReference: orderNumber,
              expectedCurrency: providerCurrency,
              expectedAmountFormatted: formatCurrencyMinorUnits(providerAmountSubunits, providerCurrency),
            },
          });
        }

        return jsonError(
          'Online payment gateway setup is pending.',
          503,
          'PAYMENT_SETUP_PENDING',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Payment initialization failed.';
        if (msg.includes('INSUFFICIENT_STOCK')) {
          return jsonError(msg, 409, 'INSUFFICIENT_STOCK');
        }
        return jsonError(
          'Unable to initialize payment order right now. Please try again.',
          502,
          'GATEWAY_NETWORK_ERROR',
        );
      } finally {
        if (idempotencyKey && idempotencyClaimed && !idempotencyCompleted) {
          await failCheckoutIdempotency(env, idempotencyKey, paymentCreateHash);
        }
      }
    };

    return idempotencyKey
      ? withKeyLock(`pay_create:${idempotencyKey}`, runPaymentOrderCreation)
      : runPaymentOrderCreation();
  }

  // 4. Verify Payment (Live Razorpay / Stripe / Cashfree or Pending Bank Transfer only)
  if (pathname === '/api/payments/verify' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'payment_verify',
      limit: 20,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 32_768);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const gatewayOrderId =
      typeof body.gatewayOrderId === 'string' ? body.gatewayOrderId.trim() : '';
    const session = gatewayOrderId ? await getPendingPaymentSession(env, gatewayOrderId) : null;

    // Webhook-before-verify race recovery: if the webhook confirmed the payment and deleted
    // the pending session before the browser callback arrived, verify cryptographic proof
    // (or authenticated ownership) and return the already-confirmed order cleanly without
    // mutating status or sending duplicate notifications.
    if (!session) {
      if (gatewayOrderId) {
        const existingLookup = await findOrderForWebhook(env, gatewayOrderId);
        const existingOrder = existingLookup?.persistedInDb ? existingLookup.order : null;
        if (
          existingOrder &&
          PAID_OR_REFUNDED_ORDER_STATUSES.has(String(existingOrder.paymentStatus || ''))
        ) {
          const provider = String(existingOrder.paymentProvider || '').toLowerCase();
          if (provider === 'razorpay') {
            const paymentId =
              typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
            const orderId =
              typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
            const signature =
              typeof body.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';
            const secret = env.RAZORPAY_KEY_SECRET?.trim() || '';
            const keyId = env.RAZORPAY_KEY_ID?.trim() || '';
            const existingPayId =
              typeof existingOrder.gatewayPaymentId === 'string'
                ? existingOrder.gatewayPaymentId.trim()
                : '';
            if (secret && paymentId && orderId === gatewayOrderId && signature) {
              const expectedSig = await hmacSha256Hex(secret, `${orderId}|${paymentId}`);
              if (timingSafeEqualString(expectedSig, signature)) {
                if (!existingPayId || existingPayId === paymentId) {
                  return jsonResponse({
                    verified: true,
                    alreadyVerified: true,
                    transactionRef: paymentId,
                    notificationSent: false,
                    order: stripSensitiveOrderFields(existingOrder),
                  });
                }
                // Distinct second Razorpay payment ID arrived for an already-paid order:
                // Verify with Razorpay API before recording & refunding the duplicate capture.
                if (keyId) {
                  const auth = btoa(`${keyId}:${secret}`);
                  const verifyDupRes = await fetch(
                    `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
                    { headers: { Authorization: `Basic ${auth}` } },
                  ).catch(() => null);
                  if (verifyDupRes && verifyDupRes.ok) {
                    const dupData = (await verifyDupRes.json().catch(() => null)) as {
                      id?: string;
                      order_id?: string;
                      status?: string;
                      amount?: number;
                      currency?: string;
                    } | null;
                    if (
                      dupData?.id === paymentId &&
                      dupData?.order_id === orderId &&
                      String(dupData?.status || '').toLowerCase() === 'captured'
                    ) {
                      const { expectedSubunits, expectedCurrency } = getExpectedOrderPaymentAmounts(existingOrder);
                      const dupHandled = await handleDuplicateCapturedPayment(env, {
                        order: existingOrder,
                        provider: 'razorpay',
                        duplicateGatewayPaymentId: paymentId,
                        gatewayOrderId: orderId,
                        amountSubunits:
                          typeof dupData.amount === 'number' && dupData.amount > 0
                            ? Math.round(dupData.amount)
                            : expectedSubunits,
                        currency: String(dupData.currency || expectedCurrency).toUpperCase(),
                        source: 'verify',
                      });
                      return jsonResponse({
                        verified: true,
                        alreadyVerified: true,
                        duplicatePaymentDetected: true,
                        duplicatePaymentRefund: dupHandled,
                        transactionRef: existingPayId,
                        notificationSent: false,
                        order: stripSensitiveOrderFields(existingOrder),
                      });
                    }
                  }
                }
              }
            }
          } else if (provider === 'paypal' || provider === 'stripe' || provider === 'cashfree') {
            const verifiedCustomer = await verifySupabaseCustomerJwt(request, env);
            const ownerMatches =
              Boolean(verifiedCustomer?.id) &&
              typeof existingOrder.userId === 'string' &&
              existingOrder.userId === verifiedCustomer?.id;
            if (ownerMatches) {
              return jsonResponse({
                verified: true,
                alreadyVerified: true,
                transactionRef:
                  String(existingOrder.gatewayPaymentId || existingOrder.transactionRef || gatewayOrderId),
                notificationSent: false,
                order: stripSensitiveOrderFields(existingOrder),
              });
            }
          }
        }
      }

      return jsonError(
        'Payment session not found or expired. Please retry checkout.',
        400,
        'SESSION_NOT_FOUND',
      );
    }

    const commitStockWithAudit = async (orderNumber: string, providerName: string, gwOrderId: string) => {
      const commitRes = await commitStockReservationForPayment(env, gwOrderId);
      if (!commitRes.ok) {
        console.error(
          `[payments:verify] Stock commit failed after ${providerName} capture for ${orderNumber}:`,
          commitRes.error || 'unknown error',
        );
        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'stock_commit_attention_required',
          entityType: 'inventory',
          entityId: orderNumber,
          changes: {
            provider: providerName,
            gatewayOrderId: gwOrderId,
            error: commitRes.error || 'commit_failed',
          },
        });
      }
    };

    const customerObj = (session.draftOrder.customer || {}) as Record<string, unknown>;
    const customerEmail = String(customerObj.email || '');
    const customerName = String(customerObj.fullName || 'Customer');
    const trackingUrl = buildPublicTrackingUrl(env, session.orderNumber);
    const verifiedTotalINR = Number(session.draftOrder.totalINR) || 0;

    // Razorpay HMAC-SHA256 + Strict Server API Verification (fail-closed)
    if (session.provider === 'razorpay') {
      const paymentId =
        typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
      const orderId =
        typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
      const signature =
        typeof body.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';

      const rzpPolicy = resolvePaymentModePolicy(env);
      const rzpCred = detectRazorpayCredentials(env);
      const rzpAccess = evaluateProviderForPaymentMode('Razorpay', rzpCred, rzpPolicy);
      const keyId = rzpCred.keyId || '';
      const secret = env.RAZORPAY_KEY_SECRET?.trim() || '';

      if (!rzpAccess.available || !keyId || !secret) {
        return jsonError(
          isProductionEnv(env)
            ? 'Payment verification is currently unavailable. Please contact support with your order number.'
            : rzpAccess.error || 'Razorpay verification credentials are not configured.',
          503,
          rzpAccess.code || 'RAZORPAY_VERIFY_MISCONFIGURED',
        );
      }

      if (session.paymentEnvironment && session.paymentEnvironment !== rzpCred.environment) {
        return jsonError(
          'Razorpay credential environment does not match the payment session environment.',
          503,
          'PAYMENT_ENV_MISMATCH',
        );
      }

      if (
        !paymentId ||
        !/^[a-zA-Z0-9_-]{4,100}$/.test(paymentId) ||
        !orderId ||
        !signature ||
        orderId !== session.gatewayOrderId
      ) {
        return jsonError(
          'Missing or mismatched Razorpay payment verification parameters.',
          400,
          'INVALID_RAZORPAY_PARAMS',
        );
      }

      const expectedSig = await hmacSha256Hex(secret, `${orderId}|${paymentId}`);
      if (!timingSafeEqualString(expectedSig, signature)) {
        await upsertPaymentLedger(env, {
          orderId: typeof session.draftOrder.id === 'string' ? session.draftOrder.id : null,
          orderNumber: session.orderNumber,
          provider: 'razorpay',
          gatewayOrderId: orderId,
          gatewayPaymentId: paymentId,
          amountSubunits: session.amountSubunits,
          currency: session.currency,
          status: 'failed',
          failureCode: 'INVALID_SIGNATURE',
          failureReason: 'Razorpay payment signature verification failed',
        });
        return jsonError(
          'Razorpay payment signature verification failed.',
          400,
          'INVALID_SIGNATURE',
        );
      }

      // Unconditionally verify payment ID, order_id, amount, currency, and status directly against Razorpay API
      const expectedCurrency = String(session.providerCurrency || session.currency || 'INR').toUpperCase();
      const auth = btoa(`${keyId}:${secret}`);
      let rzpPayRes: Response;
      try {
        rzpPayRes = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
          { headers: { Authorization: `Basic ${auth}` } },
        );
      } catch {
        return jsonError(
          'Unable to confirm Razorpay payment status right now. Please retry verification.',
          502,
          'RAZORPAY_VERIFY_UNAVAILABLE',
        );
      }

      if (!rzpPayRes.ok) {
        return jsonError(
          'Could not verify Razorpay payment record with gateway. Please retry verification.',
          502,
          'RAZORPAY_VERIFY_FAILED',
        );
      }

      const rzpPayRaw = await rzpPayRes.json().catch(() => null);
      if (!rzpPayRaw || typeof rzpPayRaw !== 'object' || Array.isArray(rzpPayRaw)) {
        return jsonError(
          'Razorpay returned an invalid payment verification response.',
          502,
          'INVALID_GATEWAY_RESPONSE',
        );
      }
      const rzpPay = rzpPayRaw as {
        id?: unknown;
        order_id?: unknown;
        status?: unknown;
        amount?: unknown;
        currency?: unknown;
      };

      const verifiedPayId = typeof rzpPay.id === 'string' ? rzpPay.id.trim() : '';
      const verifiedOrderId = typeof rzpPay.order_id === 'string' ? rzpPay.order_id.trim() : '';
      const verifiedAmount =
        typeof rzpPay.amount === 'number' && Number.isInteger(rzpPay.amount) && rzpPay.amount > 0
          ? rzpPay.amount
          : null;
      const verifiedCurrency =
        typeof rzpPay.currency === 'string' ? rzpPay.currency.trim().toUpperCase() : '';
      const verifiedStatus =
        typeof rzpPay.status === 'string' ? rzpPay.status.trim().toLowerCase() : '';

      if (!verifiedPayId || !verifiedOrderId || verifiedAmount === null || !verifiedCurrency || !verifiedStatus) {
        return jsonError(
          'Razorpay verification response is missing required payment fields.',
          502,
          'INVALID_GATEWAY_RESPONSE',
        );
      }

      if (verifiedPayId !== paymentId) {
        return jsonError(
          'Verified Razorpay payment ID does not match submitted payment ID.',
          400,
          'PAYMENT_ID_MISMATCH',
        );
      }
      if (verifiedOrderId !== orderId) {
        return jsonError(
          'Razorpay payment does not belong to this order.',
          400,
          'ORDER_MISMATCH',
        );
      }
      if (verifiedAmount !== session.amountSubunits) {
        return jsonError(
          'Verified Razorpay payment amount does not match order total.',
          400,
          'AMOUNT_MISMATCH',
        );
      }
      if (verifiedCurrency !== expectedCurrency) {
        return jsonError(
          'Verified Razorpay payment currency does not match order currency.',
          400,
          'CURRENCY_MISMATCH',
        );
      }

      // Idempotent short-circuit if this order was already confirmed paid/refunded in DB
      const existingInDb = await findOrderByNumber(env, session.orderNumber);
      if (
        existingInDb &&
        PAID_OR_REFUNDED_ORDER_STATUSES.has(String(existingInDb.paymentStatus || ''))
      ) {
        const existingPayId =
          typeof existingInDb.gatewayPaymentId === 'string'
            ? existingInDb.gatewayPaymentId.trim()
            : '';
        await commitStockWithAudit(session.orderNumber, 'razorpay', gatewayOrderId);
        await deletePendingPaymentSession(env, gatewayOrderId);

        if (existingPayId && existingPayId !== paymentId && verifiedStatus === 'captured') {
          const dupHandled = await handleDuplicateCapturedPayment(env, {
            order: existingInDb,
            provider: 'razorpay',
            duplicateGatewayPaymentId: paymentId,
            gatewayOrderId: orderId,
            amountSubunits: verifiedAmount,
            currency: verifiedCurrency,
            source: 'verify',
          });
          return jsonResponse({
            verified: true,
            alreadyVerified: true,
            duplicatePaymentDetected: true,
            duplicatePaymentRefund: dupHandled,
            transactionRef: existingPayId,
            guestAccessToken: session.guestAccessToken,
            notificationSent: false,
            order: {
              ...stripSensitiveOrderFields(existingInDb),
              guestAccessToken: session.guestAccessToken,
            },
          });
        }

        return jsonResponse({
          verified: true,
          alreadyVerified: true,
          transactionRef: existingPayId || paymentId,
          guestAccessToken: session.guestAccessToken,
          notificationSent: false,
          order: {
            ...stripSensitiveOrderFields(existingInDb),
            guestAccessToken: session.guestAccessToken,
          },
        });
      }

      let paymentStatusFromGateway = verifiedStatus;
      if (paymentStatusFromGateway === 'authorized') {
        try {
          const capRes = await fetch(
            `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/capture`,
            {
              method: 'POST',
              headers: {
                Authorization: `Basic ${auth}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                amount: session.amountSubunits,
                currency: expectedCurrency,
              }),
            },
          );
          if (!capRes.ok) {
            await upsertPaymentLedger(env, {
              orderId: typeof session.draftOrder.id === 'string' ? session.draftOrder.id : null,
              orderNumber: session.orderNumber,
              provider: 'razorpay',
              gatewayOrderId: orderId,
              gatewayPaymentId: paymentId,
              amountSubunits: session.amountSubunits,
              currency: expectedCurrency,
              status: 'authorized',
              failureCode: 'PAYMENT_PENDING_CAPTURE',
              failureReason: `Razorpay capture request returned HTTP ${capRes.status}`,
            });
            return jsonError(
              'Razorpay payment is authorized but capture is still pending. Please wait a moment and retry verification.',
              409,
              'PAYMENT_PENDING_CAPTURE',
            );
          }

          const capRaw = await capRes.json().catch(() => null);
          if (!capRaw || typeof capRaw !== 'object' || Array.isArray(capRaw)) {
            return jsonError(
              'Razorpay capture returned an invalid response. Please retry verification.',
              502,
              'INVALID_CAPTURE_RESPONSE',
            );
          }
          const capData = capRaw as {
            id?: unknown;
            status?: unknown;
            amount?: unknown;
            currency?: unknown;
          };
          const capStatus =
            typeof capData.status === 'string' ? capData.status.trim().toLowerCase() : '';
          if (typeof capData.id === 'string' && capData.id.trim() && capData.id.trim() !== paymentId) {
            return jsonError(
              'Razorpay capture payment ID does not match submitted payment ID.',
              400,
              'PAYMENT_ID_MISMATCH',
            );
          }
          if (typeof capData.amount === 'number' && capData.amount !== session.amountSubunits) {
            return jsonError(
              'Razorpay capture amount does not match order total.',
              400,
              'AMOUNT_MISMATCH',
            );
          }
          if (
            typeof capData.currency === 'string' &&
            capData.currency.trim() &&
            capData.currency.trim().toUpperCase() !== expectedCurrency
          ) {
            return jsonError(
              'Razorpay capture currency does not match order currency.',
              400,
              'CURRENCY_MISMATCH',
            );
          }
          if (capStatus !== 'captured') {
            await upsertPaymentLedger(env, {
              orderId: typeof session.draftOrder.id === 'string' ? session.draftOrder.id : null,
              orderNumber: session.orderNumber,
              provider: 'razorpay',
              gatewayOrderId: orderId,
              gatewayPaymentId: paymentId,
              amountSubunits: session.amountSubunits,
              currency: expectedCurrency,
              status: capStatus === 'authorized' ? 'authorized' : 'failed',
              failureCode: 'PAYMENT_PENDING_CAPTURE',
              failureReason: `Razorpay capture status is "${capStatus || 'missing'}"`,
            });
            return jsonError(
              `Razorpay payment capture did not complete (status: ${capStatus || 'unverified'}). Please retry verification.`,
              409,
              'PAYMENT_PENDING_CAPTURE',
            );
          }
          paymentStatusFromGateway = capStatus;
        } catch {
          return jsonError(
            'Razorpay payment capture confirmation failed temporarily. Please retry verification.',
            502,
            'RAZORPAY_CAPTURE_UNAVAILABLE',
          );
        }
      }

      if (paymentStatusFromGateway === 'refunded') {
        await upsertPaymentLedger(env, {
          orderId: typeof session.draftOrder.id === 'string' ? session.draftOrder.id : null,
          orderNumber: session.orderNumber,
          provider: 'razorpay',
          gatewayOrderId: orderId,
          gatewayPaymentId: paymentId,
          amountSubunits: session.amountSubunits,
          currency: expectedCurrency,
          status: 'refunded',
          failureCode: 'PAYMENT_ALREADY_REFUNDED',
          failureReason: 'Razorpay payment was already refunded before order confirmation',
        });
        return jsonError(
          'This Razorpay payment has already been refunded and cannot confirm an unpaid order.',
          400,
          'PAYMENT_ALREADY_REFUNDED',
        );
      }

      if (paymentStatusFromGateway !== 'captured') {
        await upsertPaymentLedger(env, {
          orderId: typeof session.draftOrder.id === 'string' ? session.draftOrder.id : null,
          orderNumber: session.orderNumber,
          provider: 'razorpay',
          gatewayOrderId: orderId,
          gatewayPaymentId: paymentId,
          amountSubunits: session.amountSubunits,
          currency: expectedCurrency,
          status: 'failed',
          failureCode: 'RAZORPAY_NOT_CAPTURED',
          failureReason: `Razorpay payment status is "${paymentStatusFromGateway || 'unknown'}"`,
        });
        return jsonError(
          `Razorpay payment is not captured (status: ${paymentStatusFromGateway || 'unverified'}).`,
          400,
          'RAZORPAY_NOT_CAPTURED',
        );
      }

      try {
        const finalizedOrder = {
          ...session.draftOrder,
          status: 'confirmed_live',
          paymentStatus: 'paid',
          fulfillmentStatus: 'confirmed',
          gatewayOrderId: orderId,
          gatewayPaymentId: paymentId,
          transactionRef: paymentId,
          paymentLabel: `${String(session.draftOrder.paymentLabel)} · Razorpay (${paymentId})`,
          updatedAt: new Date().toISOString(),
        };

        const persisted = await ensureOrderPersistedForPayment(
          env,
          existingInDb ? { ...existingInDb, ...finalizedOrder } : finalizedOrder,
          Boolean(existingInDb),
        );

        const ledger = await upsertPaymentLedger(env, {
          orderId: persisted.orderId,
          orderNumber: session.orderNumber,
          provider: 'razorpay',
          gatewayOrderId: orderId,
          gatewayPaymentId: paymentId,
          amountSubunits: session.amountSubunits,
          currency: expectedCurrency,
          status: 'captured',
          rawMeta: {
            verifiedVia: 'client_verify_hmac_and_api',
            paymentEnvironment: rzpCred.environment,
          },
        });
        if (!ledger.ok) {
          throw new Error(ledger.error || 'Failed to record payment ledger entry');
        }

        await commitStockWithAudit(session.orderNumber, 'razorpay', gatewayOrderId);
        await deletePendingPaymentSession(env, gatewayOrderId);

        await recordOrderEvent(env, {
          orderNumber: session.orderNumber,
          eventType: 'payment_verified',
          title: `Razorpay payment verified (${paymentId})`,
          details: { provider: 'razorpay', paymentId, totalINR: verifiedTotalINR },
          actorRole: 'system',
        });

        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'payment_verified',
          entityType: 'payment',
          entityId: session.orderNumber,
          changes: { provider: 'razorpay', paymentId, totalINR: verifiedTotalINR },
        });

        const emailResult = customerEmail
          ? await sendOrderNotification(env, 'payment_confirmed', customerEmail, {
              orderNumber: session.orderNumber,
              customerName,
              totalINR: verifiedTotalINR,
              presentmentCurrency: session.providerCurrency || session.currency,
              presentmentAmountSubunits: session.amountSubunits,
              trackingUrl,
            })
          : { sent: false };

        await dispatchCustomerOrderPush(env, {
          event: 'payment_confirmed',
          userId: typeof persisted.order.userId === 'string' ? persisted.order.userId : null,
          orderNumber: session.orderNumber,
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_new_order',
          orderNumber: session.orderNumber,
          provider: 'razorpay',
        });

        return jsonResponse({
          verified: true,
          transactionRef: paymentId,
          guestAccessToken: session.guestAccessToken,
          notificationSent: emailResult.sent,
          order: {
            ...stripSensitiveOrderFields(persisted.order),
            guestAccessToken: session.guestAccessToken,
          },
        });
      } catch (err) {
        return jsonError(
          err instanceof Error ? err.message : 'Failed to finalize verified payment.',
          503,
          'PAYMENT_FINALIZE_FAILED',
        );
      }
    }

    // PayPal Server-Side Order Capture & Verification
    if (session.provider === 'paypal') {
      const existingPreCheck = await findOrderByNumber(env, session.orderNumber);
      if (
        existingPreCheck &&
        PAID_OR_REFUNDED_ORDER_STATUSES.has(String(existingPreCheck.paymentStatus || ''))
      ) {
        await commitStockWithAudit(session.orderNumber, 'paypal', session.gatewayOrderId);
        await deletePendingPaymentSession(env, session.gatewayOrderId);
        return jsonResponse({
          verified: true,
          alreadyVerified: true,
          transactionRef: String(
            existingPreCheck.gatewayPaymentId || existingPreCheck.transactionRef || session.gatewayOrderId,
          ),
          guestAccessToken: session.guestAccessToken,
          notificationSent: false,
          order: {
            ...stripSensitiveOrderFields(existingPreCheck),
            guestAccessToken: session.guestAccessToken,
          },
        });
      }

      const idempotencyKey =
        request.headers.get('idempotency-key')?.trim() || `mkt-pp-cap-${session.gatewayOrderId}`;
      const capture = await capturePayPalOrder({
        env,
        paypalOrderId: session.gatewayOrderId,
        idempotencyKey,
      });
      if (!capture.ok) {
        return jsonError(capture.error, 502, 'PAYPAL_CAPTURE_FAILED');
      }
      if (capture.status !== 'COMPLETED') {
        await upsertPaymentLedger(env, {
          orderId: typeof session.draftOrder.id === 'string' ? session.draftOrder.id : null,
          orderNumber: session.orderNumber,
          provider: 'paypal',
          gatewayOrderId: session.gatewayOrderId,
          gatewayPaymentId: capture.captureId,
          amountSubunits: session.amountSubunits,
          currency: session.currency,
          status: capture.status === 'PENDING' ? 'pending' : 'failed',
          failureCode: capture.status === 'PENDING' ? null : 'PAYPAL_NOT_COMPLETED',
          failureReason: `PayPal capture status: ${capture.status}`,
        });
        return jsonError(
          `PayPal capture is not completed yet (status: ${capture.status}).`,
          400,
          'PAYPAL_NOT_COMPLETED',
        );
      }

      const expectedCurrency = String(session.providerCurrency || session.currency || 'USD').toUpperCase();
      if (capture.currency !== expectedCurrency) {
        return jsonError(
          'Captured PayPal currency does not match order currency.',
          400,
          'CURRENCY_MISMATCH',
        );
      }
      if (isSupportedCurrency(capture.currency)) {
        const capturedSubunits = majorToMinorUnits(Number(capture.amountValue), capture.currency);
        if (capturedSubunits !== session.amountSubunits) {
          return jsonError(
            'Captured PayPal amount does not match order total.',
            400,
            'AMOUNT_MISMATCH',
          );
        }
      }

      try {
        const existingInDb = await findOrderByNumber(env, session.orderNumber);
        if (
          existingInDb &&
          PAID_OR_REFUNDED_ORDER_STATUSES.has(String(existingInDb.paymentStatus || ''))
        ) {
          await commitStockWithAudit(session.orderNumber, 'paypal', session.gatewayOrderId);
          await deletePendingPaymentSession(env, session.gatewayOrderId);
          return jsonResponse({
            verified: true,
            alreadyVerified: true,
            transactionRef: capture.captureId,
            guestAccessToken: session.guestAccessToken,
            notificationSent: false,
            order: {
              ...stripSensitiveOrderFields(existingInDb),
              guestAccessToken: session.guestAccessToken,
            },
          });
        }

        const finalizedOrder = {
          ...session.draftOrder,
          status: 'confirmed_live',
          paymentStatus: 'paid',
          fulfillmentStatus: 'confirmed',
          paymentProvider: 'paypal',
          gatewayOrderId: session.gatewayOrderId,
          gatewayPaymentId: capture.captureId,
          transactionRef: capture.captureId,
          paymentLabel: `${String(session.draftOrder.paymentLabel)} · PayPal (${capture.captureId})`,
          updatedAt: new Date().toISOString(),
        };

        const persisted = await ensureOrderPersistedForPayment(
          env,
          existingInDb ? { ...existingInDb, ...finalizedOrder } : finalizedOrder,
          Boolean(existingInDb),
        );

        const ledger = await upsertPaymentLedger(env, {
          orderId: persisted.orderId,
          orderNumber: session.orderNumber,
          provider: 'paypal',
          gatewayOrderId: session.gatewayOrderId,
          gatewayPaymentId: capture.captureId,
          amountSubunits: session.amountSubunits,
          currency: expectedCurrency,
          status: 'captured',
          rawMeta: { verifiedVia: 'paypal_orders_v2_capture', captureStatus: capture.status },
        });
        if (!ledger.ok) {
          throw new Error(ledger.error || 'Failed to record PayPal payment ledger entry');
        }

        await commitStockWithAudit(session.orderNumber, 'paypal', session.gatewayOrderId);
        await deletePendingPaymentSession(env, session.gatewayOrderId);

        await recordOrderEvent(env, {
          orderNumber: session.orderNumber,
          eventType: 'payment_verified',
          title: `PayPal payment captured (${capture.captureId})`,
          details: {
            provider: 'paypal',
            captureId: capture.captureId,
            currency: expectedCurrency,
            amountSubunits: session.amountSubunits,
          },
          actorRole: 'system',
        });

        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'payment_verified',
          entityType: 'payment',
          entityId: session.orderNumber,
          changes: {
            provider: 'paypal',
            captureId: capture.captureId,
            currency: expectedCurrency,
            amountSubunits: session.amountSubunits,
          },
        });

        const emailResult = customerEmail
          ? await sendOrderNotification(env, 'payment_confirmed', customerEmail, {
              orderNumber: session.orderNumber,
              customerName,
              totalINR: verifiedTotalINR,
              presentmentCurrency: expectedCurrency,
              presentmentAmountSubunits: session.amountSubunits,
              trackingUrl,
            })
          : { sent: false };

        await dispatchCustomerOrderPush(env, {
          event: 'payment_confirmed',
          userId: typeof persisted.order.userId === 'string' ? persisted.order.userId : null,
          orderNumber: session.orderNumber,
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_new_order',
          orderNumber: session.orderNumber,
          provider: 'paypal',
        });

        return jsonResponse({
          verified: true,
          transactionRef: capture.captureId,
          guestAccessToken: session.guestAccessToken,
          notificationSent: emailResult.sent,
          order: {
            ...stripSensitiveOrderFields(persisted.order),
            guestAccessToken: session.guestAccessToken,
          },
        });
      } catch (err) {
        return jsonError(
          err instanceof Error ? err.message : 'Failed to finalize verified PayPal payment.',
          503,
          'PAYMENT_FINALIZE_FAILED',
        );
      }
    }

    // Stripe Server-Side PaymentIntent Verification (fail-closed)
    if (session.provider === 'stripe') {
      const stripePolicy = resolvePaymentModePolicy(env);
      const stripeCred = detectStripeCredentials(env);
      const stripeAccess = evaluateProviderForPaymentMode('Stripe', stripeCred, stripePolicy);
      const stripeSecret = env.STRIPE_SECRET_KEY?.trim() || '';
      if (!stripeAccess.available || !stripeSecret) {
        return jsonError(
          stripeAccess.error || 'Stripe verification credentials are not configured.',
          503,
          stripeAccess.code || 'STRIPE_VERIFY_MISCONFIGURED',
        );
      }
      try {
        const stripeRes = await fetch(
          `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(session.gatewayOrderId)}`,
          { headers: { Authorization: `Bearer ${stripeSecret}` } },
        );
        const intent = (await stripeRes.json()) as {
          status?: string;
          id?: string;
          amount?: number;
          currency?: string;
        };
        if (!stripeRes.ok || intent.status !== 'succeeded') {
          return jsonError(
            `Stripe payment status is "${intent.status || 'unverified'}".`,
            400,
            'STRIPE_NOT_SUCCEEDED',
          );
        }
        if (typeof intent.id !== 'string' || intent.id.trim() !== session.gatewayOrderId) {
          return jsonError('Verified Stripe PaymentIntent ID does not match order.', 400, 'ORDER_MISMATCH');
        }
        if (typeof intent.amount !== 'number' || !Number.isInteger(intent.amount) || intent.amount !== session.amountSubunits) {
          return jsonError('Verified Stripe amount does not match order total.', 400, 'AMOUNT_MISMATCH');
        }
        if (
          typeof intent.currency !== 'string' ||
          intent.currency.trim().toUpperCase() !== session.currency.toUpperCase()
        ) {
          return jsonError('Verified Stripe currency does not match order currency.', 400, 'CURRENCY_MISMATCH');
        }

        const existingInDb = await findOrderByNumber(env, session.orderNumber);
        if (
          existingInDb &&
          PAID_OR_REFUNDED_ORDER_STATUSES.has(String(existingInDb.paymentStatus || ''))
        ) {
          await commitStockWithAudit(session.orderNumber, 'stripe', gatewayOrderId);
          await deletePendingPaymentSession(env, gatewayOrderId);
          return jsonResponse({
            verified: true,
            alreadyVerified: true,
            transactionRef: intent.id || gatewayOrderId,
            guestAccessToken: session.guestAccessToken,
            notificationSent: false,
            order: {
              ...stripSensitiveOrderFields(existingInDb),
              guestAccessToken: session.guestAccessToken,
            },
          });
        }

        const finalizedOrder = {
          ...session.draftOrder,
          status: 'confirmed_live',
          paymentStatus: 'paid',
          fulfillmentStatus: 'confirmed',
          gatewayPaymentId: intent.id,
          transactionRef: intent.id,
          paymentLabel: `${String(session.draftOrder.paymentLabel)} · Stripe (${intent.id})`,
          updatedAt: new Date().toISOString(),
        };
        const persisted = await ensureOrderPersistedForPayment(
          env,
          existingInDb ? { ...existingInDb, ...finalizedOrder } : finalizedOrder,
          Boolean(existingInDb),
        );
        const ledger = await upsertPaymentLedger(env, {
          orderId: persisted.orderId,
          orderNumber: session.orderNumber,
          provider: 'stripe',
          gatewayOrderId: session.gatewayOrderId,
          gatewayPaymentId: intent.id || session.gatewayOrderId,
          amountSubunits: session.amountSubunits,
          currency: session.currency,
          status: 'captured',
          rawMeta: { verifiedVia: 'stripe_api' },
        });
        if (!ledger.ok) {
          throw new Error(ledger.error || 'Failed to record Stripe payment ledger entry');
        }
        await commitStockWithAudit(session.orderNumber, 'stripe', gatewayOrderId);
        await deletePendingPaymentSession(env, gatewayOrderId);
        await recordOrderEvent(env, {
          orderNumber: session.orderNumber,
          eventType: 'payment_verified',
          title: `Stripe payment verified (${intent.id || gatewayOrderId})`,
          details: { provider: 'stripe', paymentId: intent.id, totalINR: verifiedTotalINR },
          actorRole: 'system',
        });

        const emailResult = customerEmail
          ? await sendOrderNotification(env, 'payment_confirmed', customerEmail, {
              orderNumber: session.orderNumber,
              customerName,
              totalINR: verifiedTotalINR,
              presentmentCurrency: session.providerCurrency || session.currency,
              presentmentAmountSubunits: session.amountSubunits,
              trackingUrl,
            })
          : { sent: false };

        await dispatchCustomerOrderPush(env, {
          event: 'payment_confirmed',
          userId: typeof persisted.order.userId === 'string' ? persisted.order.userId : null,
          orderNumber: session.orderNumber,
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_new_order',
          orderNumber: session.orderNumber,
          provider: 'stripe',
        });

        return jsonResponse({
          verified: true,
          transactionRef: intent.id,
          guestAccessToken: session.guestAccessToken,
          notificationSent: emailResult.sent,
          order: {
            ...stripSensitiveOrderFields(persisted.order),
            guestAccessToken: session.guestAccessToken,
          },
        });
      } catch (err) {
        return jsonError(
          err instanceof Error ? err.message : 'Could not verify Stripe payment status.',
          502,
          'STRIPE_VERIFY_ERROR',
        );
      }
    }

    // Cashfree Server-Side Order Verification (fail-closed)
    if (session.provider === 'cashfree') {
      const cfPolicy = resolvePaymentModePolicy(env);
      const cfCred = detectCashfreeCredentials(env);
      const cfAccess = evaluateProviderForPaymentMode('Cashfree', cfCred, cfPolicy);
      const cfId = env.CASHFREE_CLIENT_ID?.trim() || '';
      const cfSecret = env.CASHFREE_CLIENT_SECRET?.trim() || '';
      if (!cfAccess.available || !cfId || !cfSecret) {
        return jsonError(
          cfAccess.error || 'Cashfree verification credentials are not configured.',
          503,
          cfAccess.code || 'CASHFREE_VERIFY_MISCONFIGURED',
        );
      }
      const cfBase =
        cfCred.cashfreeEnv === 'production'
          ? 'https://api.cashfree.com/pg/orders'
          : 'https://sandbox.cashfree.com/pg/orders';
      try {
        const cfRes = await fetch(`${cfBase}/${encodeURIComponent(session.gatewayOrderId)}`, {
          headers: {
            'x-client-id': cfId,
            'x-client-secret': cfSecret,
            'x-api-version': '2023-08-01',
          },
        });
        const cfData = (await cfRes.json()) as {
          order_status?: string;
          cf_order_id?: string;
          order_amount?: number;
          order_currency?: string;
        };
        if (!cfRes.ok || cfData.order_status !== 'PAID') {
          return jsonError(
            `Cashfree order status is "${cfData.order_status || 'PENDING'}".`,
            400,
            'CASHFREE_NOT_PAID',
          );
        }

        const expectedCurrency = String(session.providerCurrency || session.currency || 'INR').toUpperCase();
        if (
          typeof cfData.order_currency !== 'string' ||
          cfData.order_currency.trim().toUpperCase() !== expectedCurrency
        ) {
          return jsonError(
            'Verified Cashfree currency does not match order currency.',
            400,
            'CURRENCY_MISMATCH',
          );
        }
        if (typeof cfData.order_amount !== 'number' || !Number.isFinite(cfData.order_amount)) {
          return jsonError(
            'Verified Cashfree order response is missing order amount.',
            502,
            'INVALID_GATEWAY_RESPONSE',
          );
        }
        const cfSubunits = majorToMinorUnits(
          cfData.order_amount,
          isSupportedCurrency(expectedCurrency) ? expectedCurrency : 'INR',
        );
        if (cfSubunits !== session.amountSubunits) {
          return jsonError(
            'Verified Cashfree amount does not match order total.',
            400,
            'AMOUNT_MISMATCH',
          );
        }

        const txRef = cfData.cf_order_id || session.gatewayOrderId;
        const existingInDb = await findOrderByNumber(env, session.orderNumber);
        if (
          existingInDb &&
          PAID_OR_REFUNDED_ORDER_STATUSES.has(String(existingInDb.paymentStatus || ''))
        ) {
          await commitStockWithAudit(session.orderNumber, 'cashfree', gatewayOrderId);
          await deletePendingPaymentSession(env, gatewayOrderId);
          return jsonResponse({
            verified: true,
            alreadyVerified: true,
            transactionRef: txRef,
            guestAccessToken: session.guestAccessToken,
            notificationSent: false,
            order: {
              ...stripSensitiveOrderFields(existingInDb),
              guestAccessToken: session.guestAccessToken,
            },
          });
        }

        const finalizedOrder = {
          ...session.draftOrder,
          status: 'confirmed_live',
          paymentStatus: 'paid',
          fulfillmentStatus: 'confirmed',
          gatewayPaymentId: txRef,
          transactionRef: txRef,
          paymentLabel: `${String(session.draftOrder.paymentLabel)} · Cashfree (${txRef})`,
          updatedAt: new Date().toISOString(),
        };
        const persisted = await ensureOrderPersistedForPayment(
          env,
          existingInDb ? { ...existingInDb, ...finalizedOrder } : finalizedOrder,
          Boolean(existingInDb),
        );
        const ledger = await upsertPaymentLedger(env, {
          orderId: persisted.orderId,
          orderNumber: session.orderNumber,
          provider: 'cashfree',
          gatewayOrderId: session.gatewayOrderId,
          gatewayPaymentId: txRef,
          amountSubunits: session.amountSubunits,
          currency: expectedCurrency,
          status: 'captured',
          rawMeta: { verifiedVia: 'cashfree_api' },
        });
        if (!ledger.ok) {
          throw new Error(ledger.error || 'Failed to record Cashfree payment ledger entry');
        }
        await commitStockWithAudit(session.orderNumber, 'cashfree', gatewayOrderId);
        await deletePendingPaymentSession(env, gatewayOrderId);
        await recordOrderEvent(env, {
          orderNumber: session.orderNumber,
          eventType: 'payment_verified',
          title: `Cashfree payment verified (${txRef})`,
          details: { provider: 'cashfree', paymentId: txRef, totalINR: verifiedTotalINR },
          actorRole: 'system',
        });

        const emailResult = customerEmail
          ? await sendOrderNotification(env, 'payment_confirmed', customerEmail, {
              orderNumber: session.orderNumber,
              customerName,
              totalINR: verifiedTotalINR,
              presentmentCurrency: session.providerCurrency || session.currency,
              presentmentAmountSubunits: session.amountSubunits,
              trackingUrl,
            })
          : { sent: false };

        await dispatchCustomerOrderPush(env, {
          event: 'payment_confirmed',
          userId: typeof persisted.order.userId === 'string' ? persisted.order.userId : null,
          orderNumber: session.orderNumber,
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_new_order',
          orderNumber: session.orderNumber,
          provider: 'cashfree',
        });

        return jsonResponse({
          verified: true,
          transactionRef: txRef,
          guestAccessToken: session.guestAccessToken,
          notificationSent: emailResult.sent,
          order: {
            ...stripSensitiveOrderFields(persisted.order),
            guestAccessToken: session.guestAccessToken,
          },
        });
      } catch (err) {
        return jsonError(
          err instanceof Error ? err.message : 'Could not verify Cashfree order status.',
          502,
          'CASHFREE_VERIFY_ERROR',
        );
      }
    }

    // Bank transfer recording ONLY (never simulates paid online payments)
    if (session.provider === 'bank_transfer' || session.method === 'bank_transfer') {
      const wireRef =
        typeof body.wireReference === 'string' && body.wireReference.trim()
          ? body.wireReference.trim().slice(0, 64)
          : null;

      const finalizedOrder = {
        ...session.draftOrder,
        status: 'order_placed',
        paymentStatus: 'pending',
        fulfillmentStatus: 'pending',
        paymentProvider: 'bank_transfer',
        transactionRef: wireRef || undefined,
        paymentLabel: wireRef
          ? `Bank Transfer Ref: ${wireRef} (Verification Pending)`
          : 'Bank Transfer (Payment Verification Pending)',
        updatedAt: new Date().toISOString(),
      };
      try {
        const persisted = await ensureOrderPersistedForPayment(
          env,
          finalizedOrder,
          false,
          'deduct',
        );
        const ledger = await upsertPaymentLedger(env, {
          orderId: persisted.orderId,
          orderNumber: session.orderNumber,
          provider: 'bank_transfer',
          gatewayOrderId: gatewayOrderId,
          gatewayPaymentId: wireRef,
          amountSubunits: session.amountSubunits,
          currency: session.providerCurrency || session.currency,
          status: 'pending',
          rawMeta: { wireRef },
        });
        if (!ledger.ok) {
          throw new Error(ledger.error || 'Failed to record bank transfer payment ledger entry');
        }
        await deletePendingPaymentSession(env, gatewayOrderId);

        const emailResult = customerEmail
          ? await sendOrderNotification(env, 'order_received', customerEmail, {
              orderNumber: session.orderNumber,
              customerName,
              totalINR: verifiedTotalINR,
              presentmentCurrency: session.providerCurrency || session.currency,
              presentmentAmountSubunits: session.amountSubunits,
              trackingUrl,
            })
          : { sent: false };

        await dispatchCustomerOrderPush(env, {
          event: 'order_placed',
          userId: typeof persisted.order.userId === 'string' ? persisted.order.userId : null,
          orderNumber: session.orderNumber,
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_new_order',
          orderNumber: session.orderNumber,
          provider: 'bank_transfer',
        });

        return jsonResponse({
          verified: true,
          transactionRef: wireRef || undefined,
          guestAccessToken: session.guestAccessToken,
          notificationSent: emailResult.sent,
          order: {
            ...stripSensitiveOrderFields(persisted.order),
            guestAccessToken: session.guestAccessToken,
          },
        });
      } catch (err) {
        const errCode = (err as { code?: string })?.code;
        const statusCode = (err as { statusCode?: number })?.statusCode;
        return jsonError(
          err instanceof Error ? err.message : 'Failed to persist bank transfer order.',
          errCode === 'INSUFFICIENT_STOCK' ? 409 : statusCode || 503,
          errCode || 'ORDER_PERSISTENCE_FAILED',
        );
      }
    }

    return jsonError(
      'Online payment gateway setup is pending. Unpaid orders cannot be marked as paid.',
      503,
      'PAYMENT_SETUP_PENDING',
    );
  }

  // 4b. Authoritative Customer Payment Status Recovery (recovers browser drop / delayed webhook)
  if (pathname === '/api/payments/recover-status' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'payment_recover',
      limit: 25,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<{
      orderNumber?: unknown;
      gatewayOrderId?: unknown;
      accessToken?: unknown;
    }>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const orderNumber =
      typeof parsed.data.orderNumber === 'string' ? parsed.data.orderNumber.trim() : '';
    const gatewayOrderId =
      typeof parsed.data.gatewayOrderId === 'string' ? parsed.data.gatewayOrderId.trim() : '';
    const accessToken =
      typeof parsed.data.accessToken === 'string' ? parsed.data.accessToken.trim() : '';
    const hasAuthHeader = Boolean(request.headers.get('authorization')?.startsWith('Bearer '));

    if (!orderNumber && !gatewayOrderId) {
      return jsonError(
        'Either orderNumber or gatewayOrderId is required.',
        400,
        'MISSING_ORDER_IDENTIFIER',
      );
    }

    if (!accessToken && !hasAuthHeader) {
      return jsonError(
        'Order access token or customer authentication is required to check payment status.',
        401,
        'ORDER_ACCESS_REQUIRED',
      );
    }

    let order: Record<string, unknown> | null = orderNumber
      ? await findOrderByNumber(env, orderNumber)
      : null;
    if (!order && gatewayOrderId) {
      const lookup = await findOrderForWebhook(env, gatewayOrderId, orderNumber || undefined);
      order = lookup?.persistedInDb ? lookup.order : null;
    }

    if (!order) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    let authorized = false;
    if (hasAuthHeader) {
      const adminGuard = await requireAdmin(request, env);
      if (adminGuard.authorized) authorized = true;
    }
    if (!authorized && accessToken && typeof order.guestAccessTokenHash === 'string') {
      const providedHash = await sha256Hex(accessToken);
      if (timingSafeEqualString(providedHash, order.guestAccessTokenHash)) {
        authorized = true;
      }
    }
    if (!authorized && hasAuthHeader) {
      const supaUser = await verifySupabaseCustomerJwt(request, env);
      if (supaUser && order.userId && String(order.userId) === supaUser.id) {
        authorized = true;
      }
    }

    if (!authorized) {
      return jsonError(
        'Unauthorized access to this order payment status.',
        403,
        'ORDER_ACCESS_FORBIDDEN',
      );
    }

    let reconciled = false;
    let latestOrder = order;
    const prov = String(order.paymentProvider || '').toLowerCase();
    if (
      String(order.paymentStatus || '').toLowerCase() === 'pending' &&
      ONLINE_RESERVATION_PROVIDERS.has(prov) &&
      String(order.gatewayOrderId || '').trim()
    ) {
      const rec = await reconcileSinglePendingOrder(env, order, { allowAbandon: false });
      latestOrder = rec.order;
      reconciled = rec.outcome === 'paid' || rec.outcome === 'failed';
    }

    return jsonResponse({
      ok: true,
      reconciled,
      paymentStatus: String(latestOrder.paymentStatus || 'pending'),
      fulfillmentStatus: String(latestOrder.fulfillmentStatus || 'pending'),
      order: stripSensitiveOrderFields(latestOrder),
    });
  }

  // 5. Payment Webhooks (Two-phase retry-safe lifecycle, HMAC verification, amount/currency validation, out-of-order protection)
  if (pathname.startsWith('/api/payments/webhook/') && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const provider = pathname.slice('/api/payments/webhook/'.length).trim().toLowerCase();

    // Abuse control BEFORE any body buffering or parsing. Fails closed in production/staging.
    const webhookRateLimited = await enforceRateLimit(request, env, {
      scope: `webhook_${provider.replace(/[^a-z0-9_]/g, '').slice(0, 24) || 'unknown'}`,
      limit: 120,
      windowSeconds: 60,
    });
    if (webhookRateLimited) return webhookRateLimited;

    const bodyRead = await readBodyWithLimit(request, WEBHOOK_MAX_BODY_BYTES);
    if (!bodyRead.ok) {
      return jsonError('Webhook payload exceeds size limit.', 413, 'PAYLOAD_TOO_LARGE');
    }
    const rawBuffer = bodyRead.bytes;
    const rawText = new TextDecoder().decode(rawBuffer);

    // Razorpay: verify HMAC over the exact raw bytes BEFORE parsing JSON.
    if (provider === 'razorpay') {
      const secret = env.RAZORPAY_WEBHOOK_SECRET?.trim();
      const signature = request.headers.get('x-razorpay-signature') || '';
      if (!secret || !signature) {
        return jsonError('Razorpay webhook secret or signature missing.', 401, 'WEBHOOK_UNAUTHORIZED');
      }
      const expected = await hmacSha256Hex(secret, rawBuffer.buffer as ArrayBuffer);
      if (!timingSafeEqualString(expected, signature)) {
        return jsonError('Invalid Razorpay webhook signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
      }
    }

    let payload: Record<string, unknown> = {};
    try {
      payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      return jsonError('Invalid JSON webhook payload.', 400, 'INVALID_WEBHOOK_JSON');
    }

    // -------------------------------------------------------------------------
    // RAZORPAY WEBHOOK
    // -------------------------------------------------------------------------
    if (provider === 'razorpay') {
      // Signature already verified above, before JSON parsing.
      const eventType = typeof payload.event === 'string' ? payload.event.trim() : '';
      if (!eventType || typeof payload.payload !== 'object' || !payload.payload) {
        return jsonError('Malformed Razorpay webhook event payload.', 400, 'INVALID_WEBHOOK_PAYLOAD');
      }

      const eventId =
        request.headers.get('x-razorpay-event-id')?.trim() || `rzp_${await sha256Hex(rawText)}`;

      const begin = await beginWebhookProcessing(env, 'razorpay', eventId, eventType, payload);
      if (begin.outcome === 'duplicate') {
        return jsonResponse({ received: true, duplicate: true, eventId });
      }
      if (begin.outcome === 'payload_conflict') {
        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'webhook_event_payload_conflict',
          entityType: 'payment',
          entityId: eventId,
          changes: { provider: 'razorpay', eventId, eventType },
        });
        return jsonResponse(
          {
            received: true,
            conflict: true,
            quarantined: true,
            manualReviewRequired: true,
            code: 'WEBHOOK_EVENT_PAYLOAD_CONFLICT',
            eventId,
          },
          202,
        );
      }
      if (begin.outcome === 'quarantined') {
        return jsonResponse(
          {
            received: true,
            deferred: true,
            quarantined: true,
            manualReviewRequired: true,
            status: 'unresolved',
            eventId,
          },
          202,
        );
      }
      if (begin.outcome === 'in_progress') {
        return jsonError(
          'Webhook event is currently being processed by another worker.',
          409,
          'WEBHOOK_IN_PROGRESS',
        );
      }
      if (begin.outcome === 'error') {
        return jsonError('Webhook persistence temporarily unavailable.', 503, 'WEBHOOK_STORE_UNAVAILABLE');
      }

      try {
        const outcome = await processVerifiedWebhookEvent(
          env,
          'razorpay',
          eventId,
          eventType,
          payload,
          begin.attemptCount,
        );
        return outcome.response;
      } catch (err) {
        const diagMessage = err instanceof Error ? err.message : 'Razorpay webhook processing failed';
        console.error('[webhook:razorpay] processing failed:', diagMessage.slice(0, 200));
        await failWebhookProcessing(env, 'razorpay', eventId, diagMessage.slice(0, 300));
        return jsonError(
          'Webhook processing failed; event marked for safe retry.',
          500,
          'WEBHOOK_PROCESSING_FAILED',
        );
      }
    }

    // -------------------------------------------------------------------------
    // STRIPE WEBHOOK (F13: Timestamp replay tolerance <= 300s + multi-v1 rotation)
    // -------------------------------------------------------------------------
    if (provider === 'stripe') {
      const secret = env.STRIPE_WEBHOOK_SECRET?.trim();
      const sigHeader = request.headers.get('stripe-signature') || '';
      if (!secret || !sigHeader) {
        return jsonError('Stripe webhook secret or signature missing.', 401, 'WEBHOOK_UNAUTHORIZED');
      }
      let stripeTimestamp = '';
      const v1Signatures: string[] = [];
      for (const segment of sigHeader.split(',')) {
        const eqIdx = segment.indexOf('=');
        if (eqIdx <= 0) continue;
        const k = segment.slice(0, eqIdx).trim();
        const v = segment.slice(eqIdx + 1).trim();
        if (k === 't' && !stripeTimestamp) stripeTimestamp = v;
        else if (k === 'v1' && v) v1Signatures.push(v);
      }
      if (!stripeTimestamp || v1Signatures.length === 0) {
        return jsonError('Malformed Stripe signature header.', 401, 'INVALID_WEBHOOK_SIGNATURE');
      }
      if (!/^\d{10,12}$/.test(stripeTimestamp)) {
        return jsonError('Invalid Stripe webhook timestamp.', 401, 'WEBHOOK_TIMESTAMP_EXPIRED');
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const stripeTsSec = Number(stripeTimestamp);
      if (!Number.isFinite(stripeTsSec) || Math.abs(nowSec - stripeTsSec) > 300) {
        return jsonError(
          'Stripe webhook timestamp is outside the allowed 5-minute replay tolerance window.',
          401,
          'WEBHOOK_TIMESTAMP_EXPIRED',
        );
      }
      const expected = await hmacSha256Hex(secret, `${stripeTimestamp}.${rawText}`);
      if (!v1Signatures.some((candidate) => timingSafeEqualString(expected, candidate))) {
        return jsonError('Invalid Stripe webhook signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
      }

      const eventType = typeof payload.type === 'string' ? payload.type.trim() : '';
      const eventId =
        typeof payload.id === 'string' && payload.id.trim()
          ? payload.id.trim()
          : `str_${await sha256Hex(rawText)}`;

      const begin = await beginWebhookProcessing(env, 'stripe', eventId, eventType, payload);
      if (begin.outcome === 'duplicate') {
        return jsonResponse({ received: true, duplicate: true, eventId });
      }
      if (begin.outcome === 'payload_conflict') {
        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'webhook_event_payload_conflict',
          entityType: 'payment',
          entityId: eventId,
          changes: { provider: 'stripe', eventId, eventType },
        });
        return jsonResponse(
          {
            received: true,
            conflict: true,
            quarantined: true,
            manualReviewRequired: true,
            code: 'WEBHOOK_EVENT_PAYLOAD_CONFLICT',
            eventId,
          },
          202,
        );
      }
      if (begin.outcome === 'quarantined') {
        return jsonResponse(
          {
            received: true,
            deferred: true,
            quarantined: true,
            manualReviewRequired: true,
            status: 'unresolved',
            eventId,
          },
          202,
        );
      }
      if (begin.outcome === 'in_progress') {
        return jsonError('Webhook event is currently being processed.', 409, 'WEBHOOK_IN_PROGRESS');
      }
      if (begin.outcome === 'error') {
        return jsonError('Webhook persistence temporarily unavailable.', 503, 'WEBHOOK_STORE_UNAVAILABLE');
      }

      try {
        const outcome = await processVerifiedWebhookEvent(
          env,
          'stripe',
          eventId,
          eventType,
          payload,
          begin.attemptCount,
        );
        return outcome.response;
      } catch (err) {
        const diagMessage = err instanceof Error ? err.message : 'Stripe webhook processing failed';
        console.error('[webhook:stripe] processing failed:', diagMessage.slice(0, 200));
        await failWebhookProcessing(env, 'stripe', eventId, diagMessage.slice(0, 300));
        return jsonError(
          'Webhook processing failed; event marked for safe retry.',
          500,
          'WEBHOOK_PROCESSING_FAILED',
        );
      }
    }

    // -------------------------------------------------------------------------
    // CASHFREE WEBHOOK (F13: Official x-webhook-timestamp replay verification <= 300s)
    // Phase 9: Derive stable eventId from payload hash (excluding volatile retry header `ts`)
    // so gateway retries with refreshed x-webhook-timestamp deduplicate cleanly.
    // -------------------------------------------------------------------------
    if (provider === 'cashfree') {
      const secret = env.CASHFREE_WEBHOOK_SECRET?.trim();
      const sig = request.headers.get('x-webhook-signature') || '';
      const ts = (request.headers.get('x-webhook-timestamp') || '').trim();
      if (!secret || !sig || !ts) {
        return jsonError('Cashfree webhook secret or signature headers missing.', 401, 'WEBHOOK_UNAUTHORIZED');
      }
      if (!/^\d{10,13}$/.test(ts)) {
        return jsonError('Invalid Cashfree webhook timestamp.', 401, 'WEBHOOK_TIMESTAMP_EXPIRED');
      }
      const tsMs = ts.length === 10 ? Number(ts) * 1000 : Number(ts);
      if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 300_000) {
        return jsonError(
          'Cashfree webhook timestamp is outside the allowed 5-minute replay tolerance window.',
          401,
          'WEBHOOK_TIMESTAMP_EXPIRED',
        );
      }
      const expected = await hmacSha256Base64(secret, `${ts}${rawText}`);
      if (!timingSafeEqualString(expected, sig)) {
        return jsonError('Invalid Cashfree webhook signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
      }

      const eventType = typeof payload.type === 'string' ? payload.type.trim() : '';
      const explicitCfId =
        request.headers.get('x-idempotency-key')?.trim() ||
        request.headers.get('x-webhook-event-id')?.trim() ||
        '';
      const eventId = explicitCfId || `cf_${await sha256Hex(rawText)}`;

      const begin = await beginWebhookProcessing(env, 'cashfree', eventId, eventType, payload);
      if (begin.outcome === 'duplicate') {
        return jsonResponse({ received: true, duplicate: true, eventId });
      }
      if (begin.outcome === 'payload_conflict') {
        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'webhook_event_payload_conflict',
          entityType: 'payment',
          entityId: eventId,
          changes: { provider: 'cashfree', eventId, eventType },
        });
        return jsonResponse(
          {
            received: true,
            conflict: true,
            quarantined: true,
            manualReviewRequired: true,
            code: 'WEBHOOK_EVENT_PAYLOAD_CONFLICT',
            eventId,
          },
          202,
        );
      }
      if (begin.outcome === 'quarantined') {
        return jsonResponse(
          {
            received: true,
            deferred: true,
            quarantined: true,
            manualReviewRequired: true,
            status: 'unresolved',
            eventId,
          },
          202,
        );
      }
      if (begin.outcome === 'in_progress') {
        return jsonError('Webhook event is currently being processed.', 409, 'WEBHOOK_IN_PROGRESS');
      }
      if (begin.outcome === 'error') {
        return jsonError('Webhook persistence temporarily unavailable.', 503, 'WEBHOOK_STORE_UNAVAILABLE');
      }

      try {
        const outcome = await processVerifiedWebhookEvent(
          env,
          'cashfree',
          eventId,
          eventType,
          payload,
          begin.attemptCount,
        );
        return outcome.response;
      } catch (err) {
        const diagMessage = err instanceof Error ? err.message : 'Cashfree webhook processing failed';
        console.error('[webhook:cashfree] processing failed:', diagMessage.slice(0, 200));
        await failWebhookProcessing(env, 'cashfree', eventId, diagMessage.slice(0, 300));
        return jsonError(
          'Webhook processing failed; event marked for safe retry.',
          500,
          'WEBHOOK_PROCESSING_FAILED',
        );
      }
    }

    // -------------------------------------------------------------------------
    // PAYPAL WEBHOOK
    // -------------------------------------------------------------------------
    if (provider === 'paypal') {
      const sigCheck = await verifyPayPalWebhookSignature({
        env,
        request,
        rawBody: rawText,
      });
      if (!sigCheck.ok) {
        return jsonError(sigCheck.error, sigCheck.status, 'INVALID_WEBHOOK_SIGNATURE');
      }

      const eventType = typeof payload.event_type === 'string' ? payload.event_type.trim() : '';
      const eventId =
        typeof payload.id === 'string' && payload.id.trim()
          ? payload.id.trim()
          : `pp_${await sha256Hex(rawText)}`;

      const begin = await beginWebhookProcessing(env, 'paypal', eventId, eventType, payload);
      if (begin.outcome === 'duplicate') {
        return jsonResponse({ received: true, duplicate: true, eventId });
      }
      if (begin.outcome === 'payload_conflict') {
        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'webhook_event_payload_conflict',
          entityType: 'payment',
          entityId: eventId,
          changes: { provider: 'paypal', eventId, eventType },
        });
        return jsonResponse(
          {
            received: true,
            conflict: true,
            quarantined: true,
            manualReviewRequired: true,
            code: 'WEBHOOK_EVENT_PAYLOAD_CONFLICT',
            eventId,
          },
          202,
        );
      }
      if (begin.outcome === 'quarantined') {
        return jsonResponse(
          {
            received: true,
            deferred: true,
            quarantined: true,
            manualReviewRequired: true,
            status: 'unresolved',
            eventId,
          },
          202,
        );
      }
      if (begin.outcome === 'in_progress') {
        return jsonError('Webhook event is currently being processed.', 409, 'WEBHOOK_IN_PROGRESS');
      }
      if (begin.outcome === 'error') {
        return jsonError('Webhook persistence temporarily unavailable.', 503, 'WEBHOOK_STORE_UNAVAILABLE');
      }

      try {
        const outcome = await processVerifiedWebhookEvent(
          env,
          'paypal',
          eventId,
          eventType,
          payload,
          begin.attemptCount,
        );
        return outcome.response;
      } catch (err) {
        const diagMessage = err instanceof Error ? err.message : 'PayPal webhook processing failed';
        console.error('[webhook:paypal] processing failed:', diagMessage.slice(0, 200));
        await failWebhookProcessing(env, 'paypal', eventId, diagMessage.slice(0, 300));
        return jsonError(
          'Webhook processing failed; event marked for safe retry.',
          500,
          'WEBHOOK_PROCESSING_FAILED',
        );
      }
    }

    return jsonError('Unknown payment webhook provider.', 404, 'UNKNOWN_WEBHOOK_PROVIDER');
  }

  return null;
}
