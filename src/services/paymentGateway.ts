import {
  AdminAnalyticsPayload,
  AuditLogRecord,
  BillingAddress,
  CartItem,
  CurrencyCode,
  CustomerAddress,
  DemoOrderRecord,
  EnquiryStatus,
  FulfillmentStatus,
  HeldRefundReservationRecord,
  HeldRefundResolutionAction,
  OrderInternalNote,
  OrderRefundRecord,
  OrderReturnRestockItem,
  OrderTimelineEvent,
  PaginationMeta,
  PaymentDisputeRecord,
  PaymentGatewayPublicConfig,
  PaymentLedgerRecord,
  PaymentMethodId,
  PaymentStatus,
  ResolveHeldRefundReservationResponse,
  ShippingMethodId,
  ShippingProviderStatus,
  StockMovementRecord,
  TradeEnquiryRecord,
  UnresolvedWebhookRecord,
} from '../types/store';

export interface CreatePaymentOrderPayload {
  items: CartItem[];
  customer: CustomerAddress;
  billingAddress?: BillingAddress | CustomerAddress | null;
  currency: CurrencyCode;
  shippingMethod: ShippingMethodId;
  shippingLabel: string;
  paymentMethod: PaymentMethodId;
  paymentLabel: string;
  orderNotes?: string;
  discountINR: number;
  promoCode: string | null;
  shippingINR: number | null;
  taxINR: number;
  isGuestOrder?: boolean;
  userId?: string | null;
  turnstileToken?: string | null;
  acceptedTerms: boolean;
  marketingConsent?: boolean;
  policyVersion?: string;
}

export interface CreatePaymentOrderResponse {
  mode: 'live' | 'test' | 'sandbox';
  paymentEnvironment?: 'live' | 'test' | 'disabled' | 'misconfigured';
  livePaymentsEnabled?: boolean;
  testCheckoutAllowed?: boolean;
  provider: 'razorpay' | 'paypal' | 'stripe' | 'cashfree' | 'bank_transfer' | 'sandbox';
  orderNumber: string;
  gatewayOrderId: string;
  razorpayKeyId?: string;
  paypalClientId?: string | null;
  paypalApproveUrl?: string | null;
  clientSecret?: string;
  stripePublishableKey?: string | null;
  paymentSessionId?: string;
  amountSubunits: number;
  currency: string;
  guestAccessToken?: string;
  idempotentReplay?: boolean;
  verifiedPricing?: {
    catalogCurrency?: 'INR';
    subtotalINR: number;
    discountINR: number;
    shippingINR: number | null;
    taxINR: number;
    totalINR: number;
    paymentCurrency?: CurrencyCode;
    providerCurrency?: CurrencyCode;
    providerAmountSubunits?: number;
    formattedPayableAmount?: string;
    settlementCurrency?: 'INR';
    fxRate?: number;
    fxRateSource?: string;
    fxRateTimestamp?: string;
  };
  bankTransferInstructions?: {
    accountHolder: string;
    bankName: string;
    accountNumber: string;
    ifscCode: string;
    swiftCode: string;
    paymentReference: string;
    expectedCurrency: string;
    expectedAmountFormatted: string;
  };
}

export interface VerifyPaymentResponse {
  verified: boolean;
  alreadyVerified?: boolean;
  duplicatePaymentDetected?: boolean;
  transactionRef?: string;
  guestAccessToken?: string;
  notificationSent?: boolean;
  order?: DemoOrderRecord;
  error?: string;
}

export interface RecoverPaymentStatusResponse {
  ok: boolean;
  reconciled?: boolean;
  paymentStatus?: PaymentStatus;
  fulfillmentStatus?: FulfillmentStatus;
  order?: DemoOrderRecord;
  error?: string;
}

export interface AuthoritativeOrderQuoteItem extends CartItem {
  lineTotalINR: number;
}

export interface AuthoritativeOrderQuoteResponse {
  ok: true;
  items: AuthoritativeOrderQuoteItem[];
  pricing: {
    catalogCurrency?: 'INR';
    subtotalINR: number;
    volumeSavingsINR: number;
    discountINR: number;
    promoCode: string | null;
    shippingMethod: ShippingMethodId;
    shippingLabel: string;
    shippingINR: number | null;
    taxRatePercent: number;
    taxINR: number;
    totalINR: number;
    presentmentCurrency?: CurrencyCode;
    presentmentTotalSubunits?: number;
    formattedPayableAmount?: string;
    fxRate?: number;
    fxRateSource?: string;
    fxRateTimestamp?: string;
    isIndicative?: boolean;
    fxUnavailableReason?: string | null;
  };
  paymentAvailability: {
    isDomesticIndia?: boolean;
    codEnabled: boolean;
    codAvailableForOrder: boolean;
    codUnavailableReason: string | null;
    codMaxOrderINR: number;
    paymentMode?: 'test' | 'live' | 'disabled';
    paymentEnvironment?: 'live' | 'test' | 'disabled' | 'misconfigured';
    livePaymentsEnabled?: boolean;
    testCheckoutAllowed?: boolean;
    onlinePaymentsConfigured: boolean;
    onlinePaymentsAvailable?: boolean;
    internationalOnlinePaymentsConfigured?: boolean;
    activeOnlineProvider: string | null;
    configError?: string | null;
    capabilities?: PaymentGatewayPublicConfig['capabilities'];
  };
}

export interface CreateGuestOrderPayload {
  items: Pick<
    CartItem,
    'productId' | 'variantId' | 'quantity' | 'selectedSize' | 'selectedColor'
  >[];
  customer: CustomerAddress;
  billingAddress?: import('../types/store').BillingAddress | null;
  currency: CurrencyCode;
  shippingMethod: ShippingMethodId;
  paymentMethod: PaymentMethodId;
  promoCode?: string | null;
  orderNotes?: string;
  isGuestOrder?: boolean;
  userId?: string | null;
  turnstileToken?: string | null;
  acceptedTerms: boolean;
  marketingConsent?: boolean;
  policyVersion?: string;
}

export interface CreateGuestOrderResponse {
  ok: true;
  idempotentReplay?: boolean;
  orderNumber: string;
  guestAccessToken?: string;
  order: DemoOrderRecord;
}

export interface TrackedOrderDetails {
  orderNumber: string;
  isGuestOrder: boolean;
  status: string;
  fulfillmentStatus: FulfillmentStatus;
  paymentStatus: PaymentStatus;
  paymentMethod?: PaymentMethodId | null;
  paymentLabel: string | null;
  shippingLabel: string | null;
  courierName: string | null;
  trackingNumber: string | null;
  items: CartItem[];
  subtotalINR: number;
  discountINR: number;
  shippingINR: number | null;
  taxINR: number;
  totalINR: number;
  currency?: CurrencyCode;
  providerCurrency?: CurrencyCode | null;
  providerAmountSubunits?: number | null;
  fxRate?: number | null;
  fxRateSource?: string | null;
  fxRateTimestamp?: string | null;
  paymentProofKey?: string | null;
  paymentProofUploadedAt?: string | null;
  paymentVerifiedAt?: string | null;
  disputeStatus?: string | null;
  customerName?: string;
  deliveryDestination: {
    houseBuilding?: string;
    streetArea?: string;
    landmark?: string;
    city: string;
    state: string;
    postalCode?: string;
    country: string;
    deliveryInstructions?: string;
  };
  createdAt: string | null;
  updatedAt: string | null;
}

export const DEFAULT_PAYMENT_CONFIG: PaymentGatewayPublicConfig = {
  mode: 'sandbox',
  paymentMode: 'disabled',
  paymentEnvironment: 'disabled',
  livePaymentsEnabled: false,
  testCheckoutAllowed: false,
  onlinePaymentsAvailable: false,
  configError: null,
  configErrorCode: null,
  activeProvider: 'sandbox',
  preferredProvider: 'auto',
  codEnabled: true,
  codMaxOrderINR: 50000,
  onlinePaymentsConfigured: false,
  internationalOnlinePaymentsConfigured: false,
  bankTransferConfigured: false,
  supportedCurrencies: ['INR'],
  internationalCurrencies: [],
  capabilities: {
    domesticIndia: {
      currency: 'INR',
      upi: false,
      cards: false,
      netbanking: false,
      cod: true,
      bankTransfer: false,
    },
    international: {
      cardsViaRazorpay: false,
      razorpayInternationalCurrencies: [],
      enabledCardNetworks: ['Visa', 'Mastercard'],
      paypal: false,
      paypalCurrencies: [],
      stripe: false,
      stripeIndiaEligible: false,
      applePay: false,
      googlePay: false,
      bankTransferSwift: false,
      exportQuotation: true,
    },
  },
  providers: {
    razorpay: {
      configured: false,
      available: false,
      environment: 'unconfigured',
      configError: null,
      internationalEnabled: false,
      supportedCurrencies: ['INR'],
      keyId: null,
      webhookConfigured: false,
    },
    paypal: {
      configured: false,
      available: false,
      environment: 'unconfigured',
      configError: null,
      clientId: null,
      env: 'sandbox',
      supportedCurrencies: [],
      webhookConfigured: false,
    },
    stripe: {
      configured: false,
      available: false,
      environment: 'unconfigured',
      configError: null,
      indiaEligible: false,
      publishableKey: null,
      webhookConfigured: false,
    },
    cashfree: {
      configured: false,
      available: false,
      environment: 'unconfigured',
      configError: null,
      env: 'sandbox',
      webhookConfigured: false,
    },
  },
  enabledMethods: {
    cod: true,
    upi: true,
    card: true,
    netbanking: true,
    international_card: false,
    paypal: false,
    bank_transfer: false,
  },
  webhookPaths: {
    razorpay: '/api/payments/webhook/razorpay',
    paypal: '/api/payments/webhook/paypal',
    stripe: '/api/payments/webhook/stripe',
    cashfree: '/api/payments/webhook/cashfree',
  },
};

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, cb: (resp: Record<string, unknown>) => void) => void;
    };
  }
}

// Client-side request deduplication, short TTL caches, and 429 cooldown guards
const PAYMENT_CONFIG_TTL_MS = 30_000;
const ORDER_QUOTE_TTL_MS = 5_000;
const PRODUCT_REVIEWS_TTL_MS = 3_000;

let paymentConfigCache: { data: PaymentGatewayPublicConfig; expiresAt: number } | null = null;
let paymentConfigInFlight: Promise<PaymentGatewayPublicConfig> | null = null;

type OrderQuoteResult =
  | { ok: true; data: AuthoritativeOrderQuoteResponse }
  | {
      ok: false;
      status?: number;
      code?: string;
      retryAfterSeconds?: number;
      aborted?: boolean;
      error: string;
    };

const orderQuoteCache = new Map<
  string,
  { data: AuthoritativeOrderQuoteResponse; expiresAt: number }
>();
const orderQuoteInFlight = new Map<string, Promise<OrderQuoteResult>>();
let orderQuoteRateLimitedUntil = 0;

interface ProductReviewsResult {
  reviews: import('../types/store').ProductReviewRecord[];
  reviewCount: number;
  averageRating: number | null;
}

const productReviewsCache = new Map<
  string,
  { data: ProductReviewsResult; expiresAt: number }
>();
const productReviewsInFlight = new Map<string, Promise<ProductReviewsResult>>();

export function clearPaymentGatewayClientCaches(): void {
  paymentConfigCache = null;
  paymentConfigInFlight = null;
  orderQuoteCache.clear();
  orderQuoteInFlight.clear();
  orderQuoteRateLimitedUntil = 0;
  productReviewsCache.clear();
  productReviewsInFlight.clear();
}

export function buildOrderQuoteCacheKey(payload: {
  items: Pick<
    CartItem,
    'productId' | 'variantId' | 'quantity' | 'selectedSize' | 'selectedColor'
  >[];
  shippingMethod: ShippingMethodId;
  countryCode: string;
  currency?: CurrencyCode;
}): string {
  const normalizedCountry = (payload.countryCode || 'IN').trim().toUpperCase();
  const normalizedShipping =
    normalizedCountry === 'IN' ? 'domestic_standard' : 'international_quote';
  const normalizedCurrency = normalizedCountry === 'IN' ? 'INR' : payload.currency || 'INR';
  return JSON.stringify({
    items: payload.items.map((i) => [
      i.productId,
      i.variantId,
      Math.max(1, Math.floor(Number(i.quantity) || 1)),
      i.selectedSize || '',
      i.selectedColor || '',
    ]),
    shippingMethod: normalizedShipping,
    countryCode: normalizedCountry,
    currency: normalizedCurrency,
  });
}

export async function fetchPaymentGatewayConfig(options?: {
  forceRefresh?: boolean;
}): Promise<PaymentGatewayPublicConfig> {
  const now = Date.now();
  if (!options?.forceRefresh && paymentConfigCache && paymentConfigCache.expiresAt > now) {
    return paymentConfigCache.data;
  }
  if (!options?.forceRefresh && paymentConfigInFlight) {
    return paymentConfigInFlight;
  }

  const requestPromise = (async () => {
    try {
      const res = await fetch('/api/payments/config');
      if (!res.ok) return DEFAULT_PAYMENT_CONFIG;
      const data = (await res.json()) as PaymentGatewayPublicConfig;
      paymentConfigCache = {
        data,
        expiresAt: Date.now() + PAYMENT_CONFIG_TTL_MS,
      };
      return data;
    } catch {
      return DEFAULT_PAYMENT_CONFIG;
    } finally {
      paymentConfigInFlight = null;
    }
  })();

  paymentConfigInFlight = requestPromise;
  return requestPromise;
}

function awaitOrderQuoteWithSignal(
  promise: Promise<OrderQuoteResult>,
  signal?: AbortSignal,
): Promise<OrderQuoteResult> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.resolve({
      ok: false,
      status: 0,
      aborted: true,
      error: 'Pricing request cancelled.',
    });
  }

  return new Promise<OrderQuoteResult>((resolve) => {
    const onAbort = () => {
      resolve({
        ok: false,
        status: 0,
        aborted: true,
        error: 'Pricing request cancelled.',
      });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then((result) => {
      signal.removeEventListener('abort', onAbort);
      if (!signal.aborted) {
        resolve(result);
      }
    });
  });
}

export async function fetchAuthoritativeOrderQuote(
  payload: {
    items: Pick<
      CartItem,
      'productId' | 'variantId' | 'quantity' | 'selectedSize' | 'selectedColor'
    >[];
    shippingMethod: ShippingMethodId;
    countryCode: string;
    currency?: CurrencyCode;
    promoCode?: string | null;
  },
  options?: { signal?: AbortSignal; forceRefresh?: boolean },
): Promise<OrderQuoteResult> {
  if (options?.signal?.aborted) {
    return {
      ok: false,
      status: 0,
      aborted: true,
      error: 'Pricing request cancelled.',
    };
  }

  const now = Date.now();
  const cacheKey = buildOrderQuoteCacheKey(payload);

  if (!options?.forceRefresh) {
    const cached = orderQuoteCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return { ok: true, data: cached.data };
    }
  }

  if (orderQuoteRateLimitedUntil > now) {
    const remainingSec = Math.max(1, Math.ceil((orderQuoteRateLimitedUntil - now) / 1000));
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      retryAfterSeconds: remainingSec,
      error: `Too many requests right now. Please wait ${remainingSec} seconds and try again.`,
    };
  }

  if (!options?.forceRefresh) {
    const inFlight = orderQuoteInFlight.get(cacheKey);
    if (inFlight) {
      return awaitOrderQuoteWithSignal(inFlight, options?.signal);
    }
  }

  const normalizedCountry = (payload.countryCode || 'IN').trim().toUpperCase();
  const requestBody = {
    items: payload.items.map((i) => ({
      productId: i.productId,
      variantId: i.variantId,
      quantity: i.quantity,
      selectedSize: i.selectedSize,
      selectedColor: i.selectedColor,
    })),
    shippingMethod: normalizedCountry === 'IN' ? 'domestic_standard' : 'international_quote',
    countryCode: normalizedCountry,
    currency: normalizedCountry === 'IN' ? 'INR' : payload.currency,
  };

  // Keep the shared in-flight HTTP request decoupled from any single caller's AbortSignal
  // so React Strict Mode double-mount cleanup cannot abort a shared request reused by mount #2.
  const requestPromise: Promise<OrderQuoteResult> = (async () => {
    try {
      const res = await fetch('/api/orders/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 429) {
          const retryHeader = Number(res.headers.get('Retry-After'));
          const retryBody = Number(data?.retryAfterSeconds);
          const rawSeconds = Number.isFinite(retryHeader) && retryHeader > 0
            ? retryHeader
            : Number.isFinite(retryBody) && retryBody > 0
              ? retryBody
              : 15;
          const retryAfterSeconds = Math.min(60, Math.max(5, Math.ceil(rawSeconds)));
          orderQuoteRateLimitedUntil = Date.now() + retryAfterSeconds * 1000;
          return {
            ok: false,
            status: 429,
            code: data?.code || 'RATE_LIMITED',
            retryAfterSeconds,
            error:
              data?.error ||
              `Too many requests right now. Please wait ${retryAfterSeconds} seconds before trying again.`,
          };
        }
        return {
          ok: false,
          status: res.status,
          code: data?.code,
          error: data?.error || 'Could not calculate your order total. Please try again.',
        };
      }
      const quoteData = data as AuthoritativeOrderQuoteResponse;
      orderQuoteCache.set(cacheKey, {
        data: quoteData,
        expiresAt: Date.now() + ORDER_QUOTE_TTL_MS,
      });
      return { ok: true, data: quoteData };
    } catch {
      return {
        ok: false,
        status: 0,
        error: 'Unable to calculate order total right now. Please check your connection and try again.',
      };
    }
  })();

  orderQuoteInFlight.set(cacheKey, requestPromise);
  void requestPromise.finally(() => {
    if (orderQuoteInFlight.get(cacheKey) === requestPromise) {
      orderQuoteInFlight.delete(cacheKey);
    }
  });
  return awaitOrderQuoteWithSignal(requestPromise, options?.signal);
}

export async function createGuestOrder(
  payload: CreateGuestOrderPayload,
  idempotencyKey: string,
  accessToken?: string | null,
): Promise<
  | { ok: true; data: CreateGuestOrderResponse }
  | {
      ok: false;
      status: number;
      code?: string;
      error: string;
      fieldErrors?: Record<string, string>;
    }
> {
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: data?.code,
        error: data?.error || 'Could not place your order. Please review your details and retry.',
        fieldErrors:
          data?.fieldErrors && typeof data.fieldErrors === 'object'
            ? (data.fieldErrors as Record<string, string>)
            : undefined,
      };
    }
    return { ok: true, data: data as CreateGuestOrderResponse };
  } catch {
    return {
      ok: false,
      status: 0,
      error: 'Network error while placing your order. Please check your connection and try again.',
    };
  }
}

export async function createPaymentOrder(
  payload: CreatePaymentOrderPayload,
  accessToken?: string | null,
  idempotencyKey?: string | null,
): Promise<{ ok: true; data: CreatePaymentOrderResponse } | { ok: false; error: string }> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
    if (idempotencyKey && idempotencyKey.trim()) {
      headers['Idempotency-Key'] = idempotencyKey.trim();
    }
    const res = await fetch('/api/payments/create-order', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Could not initiate payment order.' };
    }
    return { ok: true, data: data as CreatePaymentOrderResponse };
  } catch {
    return { ok: false, error: 'Payment server is temporarily unavailable. Please try again.' };
  }
}

export async function verifyPaymentOrder(
  payload: {
    gatewayOrderId: string;
    wireReference?: string;
    razorpay_payment_id?: string;
    razorpay_order_id?: string;
    razorpay_signature?: string;
  },
  accessToken?: string | null,
): Promise<VerifyPaymentResponse> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
    const res = await fetch('/api/payments/verify', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      return { verified: false, error: data?.error || 'Payment verification failed.' };
    }
    return data as VerifyPaymentResponse;
  } catch {
    return { verified: false, error: 'Network error while verifying payment.' };
  }
}

export async function recoverPaymentOrderStatus(
  payload: {
    orderNumber?: string;
    gatewayOrderId?: string;
    accessToken?: string;
  },
  bearerToken?: string | null,
): Promise<RecoverPaymentStatusResponse> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`;
    }
    const res = await fetch('/api/payments/recover-status', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error: data?.error || 'Could not check payment status right now.',
      };
    }
    return data as RecoverPaymentStatusResponse;
  } catch {
    return {
      ok: false,
      error: 'Network error while checking payment status.',
    };
  }
}

export async function fetchOrderStatusFromServer(
  orderNumber: string,
  guestToken?: string,
  bearerToken?: string,
): Promise<{
  fulfillmentStatus?: FulfillmentStatus;
  paymentStatus?: PaymentStatus;
  courierName?: string | null;
  trackingNumber?: string | null;
  updatedAt?: string;
} | null> {
  try {
    const headers: Record<string, string> = {};
    if (guestToken) headers['x-order-token'] = guestToken;
    if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
    const res = await fetch(`/api/orders/${encodeURIComponent(orderNumber)}`, { headers });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Looks up a protected order via POST /api/orders/lookup (token in JSON body, never in URL)
 * or authenticated Bearer header.
 */
export async function fetchGuestOrderTracking(
  orderNumber: string,
  guestToken?: string,
  bearerToken?: string,
): Promise<
  | { ok: true; order: TrackedOrderDetails }
  | { ok: false; status: number; error: string }
> {
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;

    const res = await fetch('/api/orders/lookup', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        orderNumber: orderNumber.trim(),
        accessToken: (guestToken || '').trim(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error:
          data?.error ||
          'Could not retrieve order details. Check your order reference and private access code.',
      };
    }
    return { ok: true, order: data as TrackedOrderDetails };
  } catch {
    return {
      ok: false,
      status: 0,
      error: 'Unable to reach order tracking service right now. Please try again.',
    };
  }
}

export function loadRazorpayCheckoutScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') {
      resolve(false);
      return;
    }
    if (window.Razorpay) {
      resolve(true);
      return;
    }
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)));
      existing.addEventListener('error', () => resolve(false));
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

// =========================================================================
// ADMIN API HELPERS (Bearer token kept strictly in React memory)
// =========================================================================
export interface AdminActorSummary {
  id: string | null;
  email: string | null;
  role: 'admin' | 'super_admin';
  authMethod: 'supabase_jwt';
  aal?: string | null;
  permissions: string[];
  expiresAt?: number | null;
}

export interface AdminRoleAssignmentRecord {
  userId: string;
  email: string;
  fullName: string;
  role: 'customer' | 'admin' | 'super_admin';
  assignedBy?: string | null;
  createdAt: string;
}

export async function fetchAdminAuthStatus(): Promise<{
  authMethod: 'supabase_jwt';
  supabaseAuthEnabled: boolean;
  mfaEnforced: boolean;
  turnstileRequired: boolean;
}> {
  const res = await fetch('/api/admin/auth/status');
  if (!res.ok) throw new Error('Unable to check admin authentication status.');
  return (await res.json()) as {
    authMethod: 'supabase_jwt';
    supabaseAuthEnabled: boolean;
    mfaEnforced: boolean;
    turnstileRequired: boolean;
  };
}

export async function verifyAdminSession(token: string): Promise<
  | { ok: true; actor: AdminActorSummary }
  | { ok: false; status: number; code?: string; error: string }
> {
  try {
    const res = await fetch('/api/admin/auth/verify', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: data?.code,
        error: data?.error || 'Admin session is not authorized.',
      };
    }
    return { ok: true, actor: data.actor as AdminActorSummary };
  } catch {
    return { ok: false, status: 0, error: 'Unable to verify admin session with server.' };
  }
}

export async function logoutAdminSession(token: string): Promise<void> {
  try {
    await fetch('/api/admin/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Best-effort server token revocation; caller always clears local session memory
  }
}

export async function fetchAdminOrders(token: string): Promise<DemoOrderRecord[] | null> {
  const res = await fetch('/api/admin/orders', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return Array.isArray(data?.orders) ? (data.orders as DemoOrderRecord[]) : [];
}

export async function patchAdminOrderFulfillment(
  token: string,
  orderNumber: string,
  patch: {
    fulfillmentStatus?: FulfillmentStatus;
    paymentStatus?: PaymentStatus;
    courierName?: string;
    trackingNumber?: string;
    fulfillmentNotes?: string;
  },
): Promise<{ ok: true; order: DemoOrderRecord } | { ok: false; error: string }> {
  const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderNumber)}/fulfillment`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(patch),
  });
  const data = await res.json();
  if (!res.ok) return { ok: false, error: data?.error || 'Could not update order fulfillment.' };
  return { ok: true, order: data.order as DemoOrderRecord };
}

export async function fetchAdminEnquiries(token: string): Promise<TradeEnquiryRecord[] | null> {
  const res = await fetch('/api/admin/enquiries', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return Array.isArray(data?.enquiries) ? (data.enquiries as TradeEnquiryRecord[]) : [];
}

export async function patchAdminEnquiry(
  token: string,
  referenceId: string,
  patch: { status?: EnquiryStatus; adminNotes?: string },
): Promise<{ ok: true; enquiry: TradeEnquiryRecord } | { ok: false; error: string }> {
  const res = await fetch(`/api/admin/enquiries/${encodeURIComponent(referenceId)}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(patch),
  });
  const data = await res.json();
  if (!res.ok) return { ok: false, error: data?.error || 'Could not update enquiry.' };
  return { ok: true, enquiry: data.enquiry as TradeEnquiryRecord };
}

export async function patchAdminGatewaySettings(
  token: string,
  patch: {
    preferredProvider?: 'auto' | 'razorpay' | 'paypal' | 'stripe' | 'cashfree';
    enabledMethods?: Partial<Record<PaymentMethodId, boolean>>;
  },
): Promise<
  | { ok: true; config: PaymentGatewayPublicConfig }
  | { ok: false; status: number; error: string }
> {
  try {
    const res = await fetch('/api/admin/gateway-settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: data?.error || 'Could not update gateway settings.',
      };
    }
    return { ok: true, config: data as PaymentGatewayPublicConfig };
  } catch {
    return {
      ok: false,
      status: 0,
      error: 'Network error while updating gateway settings.',
    };
  }
}

export interface R2UploadResult {
  ok: true;
  storage: 'r2';
  objectKey: string;
  url: string;
  contentType: string;
  sizeBytes: number;
}

export interface R2UploadError {
  ok: false;
  status: number;
  code?: string;
  error: string;
}

export type R2UploadResponse = R2UploadResult | R2UploadError;

export type R2DeleteResponse =
  | { ok: true }
  | { ok: false; status: number; code?: string; error: string };

export async function fetchR2UploadStatus(token: string): Promise<{
  r2BindingConfigured: boolean;
  publicBaseUrlConfigured: boolean;
} | null> {
  try {
    const res = await fetch('/api/admin/uploads/status', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as {
      r2BindingConfigured: boolean;
      publicBaseUrlConfigured: boolean;
    };
  } catch {
    return null;
  }
}

export async function uploadImageToR2(
  token: string,
  file: File,
  options?: { folder?: 'products' | 'categories' | 'banners' | 'uploads'; slug?: string; productId?: string },
): Promise<R2UploadResponse> {
  try {
    const formData = new FormData();
    formData.append('file', file);
    if (options?.folder) formData.append('folder', options.folder);
    if (options?.slug) formData.append('slug', options.slug);
    if (options?.productId) formData.append('productId', options.productId);

    const res = await fetch('/api/admin/uploads/r2', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    });
    const data = (await res.json().catch(() => ({}))) as Partial<R2UploadResult> & {
      error?: string;
      code?: string;
    };
    if (!res.ok || !data.url) {
      return {
        ok: false,
        status: res.status,
        code: data.code,
        error:
          data.error ||
          (res.status === 503
            ? 'Cloud image uploads are not available in this environment. Use the Photo Library or a valid HTTPS image URL.'
            : 'Image upload failed. Please check the file format and try again.'),
      };
    }
    return {
      ok: true,
      storage: 'r2',
      objectKey: data.objectKey || '',
      url: data.url,
      contentType: data.contentType || file.type,
      sizeBytes: data.sizeBytes || file.size,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      error: 'Unable to reach the media upload service. Please try again or use a valid image URL.',
    };
  }
}

export async function deleteImageFromR2(
  token: string,
  objectKey: string,
): Promise<R2DeleteResponse> {
  try {
    const encodedPath = objectKey
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const res = await fetch(`/api/admin/uploads/r2/${encodedPath}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      return {
        ok: false,
        status: res.status,
        code: data.code,
        error: data.error || 'Unable to delete media object from storage.',
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      error: 'Network error while deleting media object.',
    };
  }
}

export async function fetchAdminAuditLogs(token: string): Promise<AuditLogRecord[]> {
  try {
    const res = await fetch('/api/admin/audit-logs', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.logs) ? (data.logs as AuditLogRecord[]) : [];
  } catch {
    return [];
  }
}

export async function fetchAdminShippingStatus(
  token: string,
): Promise<ShippingProviderStatus | null> {
  try {
    const res = await fetch('/api/admin/shipping/status', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as ShippingProviderStatus;
  } catch {
    return null;
  }
}

export async function createManualShipment(
  token: string,
  orderNumber: string,
  payload: { courierName: string; trackingNumber: string; notes?: string },
): Promise<{ ok: true; order: DemoOrderRecord } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderNumber)}/shipment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data?.error || 'Could not record shipment.' };
    return { ok: true, order: data.order as DemoOrderRecord };
  } catch {
    return { ok: false, error: 'Network error while recording shipment.' };
  }
}

export async function saveAdminProduct(
  token: string,
  product: Record<string, unknown>,
  mode: 'create' | 'edit',
): Promise<{ ok: true; product?: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  try {
    const url =
      mode === 'edit' && typeof product.id === 'string'
        ? `/api/admin/products/${encodeURIComponent(product.id)}`
        : '/api/admin/products';
    const res = await fetch(url, {
      method: mode === 'edit' ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(product),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, status: res.status, error: data?.error || 'Could not save product.' };
    }
    return {
      ok: true,
      product: data?.product && typeof data.product === 'object' ? (data.product as Record<string, unknown>) : undefined,
    };
  } catch {
    return { ok: false, status: 0, error: 'Network error while saving product.' };
  }
}

export async function deleteAdminProduct(
  token: string,
  productId: string,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(`/api/admin/products/${encodeURIComponent(productId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, status: res.status, error: data?.error || 'Could not delete product.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 0, error: 'Network error while deleting product.' };
  }
}

export async function patchAdminCategory(
  token: string,
  slug: string,
  patch: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(`/api/admin/categories/${encodeURIComponent(slug)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, status: res.status, error: data?.error || 'Could not update category.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 0, error: 'Network error while updating category.' };
  }
}

export async function patchAdminInventory(
  token: string,
  productId: string,
  patch: {
    variantId?: string;
    stockQuantity?: number;
    lowStockThreshold?: number;
    availability?: string;
    status?: string;
  },
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(`/api/admin/inventory/${encodeURIComponent(productId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, status: res.status, error: data?.error || 'Could not update inventory.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 0, error: 'Network error while updating inventory.' };
  }
}

export async function patchAdminSettings(
  token: string,
  settings: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch('/api/admin/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(settings),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, status: res.status, error: data?.error || 'Could not update business settings.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 0, error: 'Network error while saving settings.' };
  }
}

export async function fetchAdminRoles(token: string): Promise<{
  ok: true;
  roles: AdminRoleAssignmentRecord[];
  canManageRoles: boolean;
  source: string;
} | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch('/api/admin/roles', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, status: res.status, error: data?.error || 'Could not load admin roles.' };
    }
    return {
      ok: true,
      roles: Array.isArray(data?.roles) ? (data.roles as AdminRoleAssignmentRecord[]) : [],
      canManageRoles: Boolean(data?.canManageRoles),
      source: String(data?.source || 'worker-memory'),
    };
  } catch {
    return { ok: false, status: 0, error: 'Network error while loading admin roles.' };
  }
}

export async function assignAdminRole(
  token: string,
  payload: { email: string; role: 'admin' | 'super_admin' | 'customer' },
): Promise<{ ok: true; assignment: AdminRoleAssignmentRecord } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch('/api/admin/roles', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, status: res.status, error: data?.error || 'Could not assign role.' };
    }
    return { ok: true, assignment: data.assignment as AdminRoleAssignmentRecord };
  } catch {
    return { ok: false, status: 0, error: 'Network error while assigning role.' };
  }
}

export async function revokeAdminRole(
  token: string,
  userId: string,
  role: 'admin' | 'super_admin',
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(
      `/api/admin/roles/${encodeURIComponent(userId)}?role=${encodeURIComponent(role)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, status: res.status, error: data?.error || 'Could not revoke role.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 0, error: 'Network error while revoking role.' };
  }
}

// =========================================================================
// PART 2 ADMIN API HELPERS (ANALYTICS, EXPORTS, INVENTORY, PRODUCTS, ORDERS)
// =========================================================================

export async function fetchAdminAnalytics(
  token: string,
  params: { from?: string; to?: string; granularity?: 'day' | 'week' | 'month' },
): Promise<
  | { ok: true; analytics: AdminAnalyticsPayload }
  | { ok: false; status: number; error: string }
> {
  try {
    const qs = new URLSearchParams();
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    if (params.granularity) qs.set('granularity', params.granularity);
    const res = await fetch(`/api/admin/analytics?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.analytics) {
      return { ok: false, status: res.status, error: data?.error || 'Could not load analytics.' };
    }
    return { ok: true, analytics: data.analytics as AdminAnalyticsPayload };
  } catch {
    return { ok: false, status: 0, error: 'Network error while loading analytics.' };
  }
}

export async function downloadAdminCsvExport(
  token: string,
  resource: 'orders' | 'customers' | 'products' | 'inventory' | 'revenue',
  queryParams?: Record<string, string>,
): Promise<{ ok: true; filename: string } | { ok: false; error: string }> {
  try {
    const qs = new URLSearchParams(queryParams || {});
    const url = `/api/admin/exports/${resource}${qs.toString() ? `?${qs.toString()}` : ''}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return { ok: false, error: data?.error || `Could not export ${resource} CSV.` };
    }
    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/i);
    const filename = match?.[1] || `mk-traders-${resource}.csv`;

    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
    return { ok: true, filename };
  } catch {
    return { ok: false, error: 'Network error while downloading CSV export.' };
  }
}

export async function adjustAdminInventory(
  token: string,
  payload: {
    productId: string;
    variantId?: string;
    sku?: string;
    delta: number;
    reason: string;
    lowStockThreshold?: number;
  },
): Promise<
  | {
      ok: true;
      previousQty: number | null;
      newQty: number | null;
      lowStockThreshold: number;
      crossedLowStock: boolean;
      lowStockAlertSent: boolean;
    }
  | { ok: false; error: string }
> {
  try {
    const res = await fetch('/api/admin/inventory/adjust', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Could not adjust stock.' };
    }
    return {
      ok: true,
      previousQty: data.previousQty ?? null,
      newQty: data.newQty ?? null,
      lowStockThreshold: Number(data.lowStockThreshold ?? 10),
      crossedLowStock: Boolean(data.crossedLowStock),
      lowStockAlertSent: Boolean(data.lowStockAlertSent),
    };
  } catch {
    return { ok: false, error: 'Network error while adjusting stock.' };
  }
}

export async function fetchStockMovements(
  token: string,
  params?: { page?: number; limit?: number; productId?: string },
): Promise<{ movements: StockMovementRecord[]; pagination: PaginationMeta } | null> {
  try {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.productId) qs.set('productId', params.productId);
    const res = await fetch(`/api/admin/inventory/movements?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      movements: Array.isArray(data?.movements) ? (data.movements as StockMovementRecord[]) : [],
      pagination: (data?.pagination || {
        page: 1,
        limit: 30,
        total: 0,
        totalPages: 1,
      }) as PaginationMeta,
    };
  } catch {
    return null;
  }
}

export async function bulkImportInventoryCsv(
  token: string,
  csvText: string,
  dryRun: boolean,
): Promise<
  | {
      ok: true;
      dryRun: boolean;
      totalRows?: number;
      validCount?: number;
      appliedCount?: number;
      errorCount: number;
      errors: Array<{ row: number; message: string }>;
      preview?: Array<{
        row: number;
        productId: string;
        productName: string;
        sku: string;
        previousQty: number;
        delta: number;
        newQty: number;
        reason: string;
      }>;
    }
  | { ok: false; error: string }
> {
  try {
    const res = await fetch('/api/admin/inventory/bulk-import', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ csvText, dryRun }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Could not process inventory CSV.' };
    }
    return { ok: true, ...data };
  } catch {
    return { ok: false, error: 'Network error while uploading inventory CSV.' };
  }
}

export async function releaseExpiredStockReservations(
  token: string,
): Promise<{ ok: true; releasedCount: number } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/admin/inventory/release-expired', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Could not release reservations.' };
    return { ok: true, releasedCount: Number(data?.releasedCount || 0) };
  } catch {
    return { ok: false, error: 'Network error while releasing stock reservations.' };
  }
}

export async function duplicateAdminProduct(
  token: string,
  productId: string,
): Promise<{ ok: true; product: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/admin/products/${encodeURIComponent(productId)}/duplicate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.product) {
      return { ok: false, error: data?.error || 'Could not duplicate product.' };
    }
    return { ok: true, product: data.product as Record<string, unknown> };
  } catch {
    return { ok: false, error: 'Network error while duplicating product.' };
  }
}

export async function bulkUpdateAdminProductStatus(
  token: string,
  ids: string[],
  status: 'draft' | 'published' | 'archived',
): Promise<{ ok: true; updatedCount: number } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/admin/products/bulk-status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ids, status }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Could not update product statuses.' };
    return { ok: true, updatedCount: Number(data?.updatedCount || ids.length) };
  } catch {
    return { ok: false, error: 'Network error during bulk status update.' };
  }
}

export async function bulkImportProductsCsv(
  token: string,
  csvText: string,
  dryRun: boolean,
): Promise<
  | {
      ok: true;
      dryRun: boolean;
      totalRows?: number;
      validCount?: number;
      importedCount?: number;
      errorCount: number;
      errors: Array<{ row: number; message: string }>;
      preview?: Array<{
        id: string;
        slug: string;
        name: string;
        category: string;
        status: string;
        availability: string;
        priceINR: number;
        stockQuantity: number | null;
      }>;
    }
  | { ok: false; error: string }
> {
  try {
    const res = await fetch('/api/admin/products/bulk-import', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ csvText, dryRun }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Could not process product CSV.' };
    return { ok: true, ...data };
  } catch {
    return { ok: false, error: 'Network error while importing product CSV.' };
  }
}

export async function fetchAdminOrderDetails(
  token: string,
  orderNumber: string,
): Promise<
  | {
      ok: true;
      order: DemoOrderRecord;
      events: OrderTimelineEvent[];
      notes: OrderInternalNote[];
      refunds: OrderRefundRecord[];
      disputes: PaymentDisputeRecord[];
      returnRestocks: OrderReturnRestockItem[];
    }
  | { ok: false; error: string }
> {
  try {
    const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderNumber)}/details`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Could not load order details.' };
    return {
      ok: true,
      order: data.order as DemoOrderRecord,
      events: Array.isArray(data.events) ? (data.events as OrderTimelineEvent[]) : [],
      notes: Array.isArray(data.notes) ? (data.notes as OrderInternalNote[]) : [],
      refunds: Array.isArray(data.refunds) ? (data.refunds as OrderRefundRecord[]) : [],
      disputes: Array.isArray(data.disputes) ? (data.disputes as PaymentDisputeRecord[]) : [],
      returnRestocks: Array.isArray(data.returnRestocks)
        ? (data.returnRestocks as OrderReturnRestockItem[])
        : [],
    };
  } catch {
    return { ok: false, error: 'Network error while loading order timeline.' };
  }
}

export async function addAdminOrderNote(
  token: string,
  orderNumber: string,
  note: string,
): Promise<{ ok: true; note: OrderInternalNote } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderNumber)}/notes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ note }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Could not save order note.' };
    return { ok: true, note: data.note as OrderInternalNote };
  } catch {
    return { ok: false, error: 'Network error while saving order note.' };
  }
}

export async function bulkUpdateAdminOrderStatus(
  token: string,
  orderNumbers: string[],
  fulfillmentStatus: FulfillmentStatus,
): Promise<{ ok: true; updatedCount: number } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/admin/orders/bulk-status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ orderNumbers, fulfillmentStatus }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Could not bulk update orders.' };
    return { ok: true, updatedCount: Number(data?.updatedCount || 0) };
  } catch {
    return { ok: false, error: 'Network error during bulk order status update.' };
  }
}

export async function processAdminOrderRefund(
  token: string,
  orderNumber: string,
  payload: {
    amountINR?: number;
    amountSubunits?: number;
    currency?: CurrencyCode;
    reason: string;
    restock?: boolean;
    returnApproved?: boolean;
    returnCondition?: 'restockable' | 'damaged';
    idempotencyKey?: string;
  },
): Promise<
  | { ok: true; refund: OrderRefundRecord; order: DemoOrderRecord }
  | { ok: false; error: string; code?: string; status?: number }
> {
  try {
    const idempotencyKey =
      (payload.idempotencyKey || '').trim() ||
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `refund-${crypto.randomUUID()}`
        : `refund-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);
    const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderNumber)}/refund`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({ ...payload, idempotencyKey }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error: data?.error || 'Refund request failed.',
        code: typeof data?.code === 'string' ? data.code : undefined,
        status: res.status,
      };
    }
    return {
      ok: true,
      refund: data.refund as OrderRefundRecord,
      order: data.order as DemoOrderRecord,
    };
  } catch {
    return { ok: false, error: 'Network error while processing refund.', code: 'NETWORK_ERROR' };
  }
}

export async function approveAdminOrderReturnRestock(
  token: string,
  orderNumber: string,
  payload: {
    condition: 'restockable' | 'damaged';
    reason?: string;
    items?: Array<{
      productId: string;
      variantId?: string;
      quantity?: number;
      condition?: 'restockable' | 'damaged';
      restockedQty?: number;
      damagedQty?: number;
    }>;
  },
): Promise<{ ok: true; order: DemoOrderRecord } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderNumber)}/return-restock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Return inspection failed.' };
    return { ok: true, order: data.order as DemoOrderRecord };
  } catch {
    return { ok: false, error: 'Network error while approving return inspection.' };
  }
}

export async function verifyAdminBankTransfer(
  token: string,
  orderNumber: string,
  payload: {
    wireReference: string;
    receivedAmountSubunits?: number;
    receivedCurrency?: CurrencyCode;
    notes?: string;
  },
): Promise<{ ok: true; order: DemoOrderRecord } | { ok: false; error: string }> {
  try {
    const res = await fetch(
      `/api/admin/orders/${encodeURIComponent(orderNumber)}/verify-bank-transfer`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Could not verify bank transfer.' };
    return { ok: true, order: data.order as DemoOrderRecord };
  } catch {
    return { ok: false, error: 'Network error while verifying bank transfer.' };
  }
}

export async function fetchAdminOrderProofBlob(
  token: string,
  orderNumber: string,
): Promise<{ ok: true; blobUrl: string; contentType: string } | { ok: false; error: string }> {
  try {
    const res = await fetch(
      `/api/admin/orders/${encodeURIComponent(orderNumber)}/payment-proof`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return { ok: false, error: data?.error || 'Could not load payment proof file.' };
    }
    const blob = await res.blob();
    return {
      ok: true,
      blobUrl: URL.createObjectURL(blob),
      contentType: blob.type || 'application/octet-stream',
    };
  } catch {
    return { ok: false, error: 'Network error while loading payment proof.' };
  }
}

export async function fetchAdminPaymentsLedger(
  token: string,
  params?: { page?: number; limit?: number; status?: string; provider?: string; q?: string },
): Promise<{
  payments: PaymentLedgerRecord[];
  pagination: PaginationMeta;
  source: string;
} | null> {
  try {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.status) qs.set('status', params.status);
    if (params?.provider) qs.set('provider', params.provider);
    if (params?.q) qs.set('q', params.q);
    const res = await fetch(`/api/admin/payments?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      payments: Array.isArray(data?.payments) ? (data.payments as PaymentLedgerRecord[]) : [],
      pagination: (data?.pagination || {
        page: 1,
        limit: 25,
        total: 0,
        totalPages: 1,
      }) as PaginationMeta,
      source: String(data?.source || 'worker-memory'),
    };
  } catch {
    return null;
  }
}

export async function fetchAdminDisputes(
  token: string,
  params?: { page?: number; limit?: number; status?: string },
): Promise<{
  disputes: PaymentDisputeRecord[];
  pagination: PaginationMeta;
  source: string;
} | null> {
  try {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.status) qs.set('status', params.status);
    const res = await fetch(`/api/admin/disputes?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      disputes: Array.isArray(data?.disputes) ? (data.disputes as PaymentDisputeRecord[]) : [],
      pagination: (data?.pagination || {
        page: 1,
        limit: 25,
        total: 0,
        totalPages: 1,
      }) as PaginationMeta,
      source: String(data?.source || 'worker-memory'),
    };
  } catch {
    return null;
  }
}

export async function fetchAdminCustomersPaginated(
  token: string,
  params?: { page?: number; limit?: number; q?: string; accountType?: string },
): Promise<{
  customers: Array<Record<string, unknown>>;
  pagination: PaginationMeta;
  source: string;
} | null> {
  try {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.q) qs.set('q', params.q);
    if (params?.accountType) qs.set('accountType', params.accountType);
    const res = await fetch(`/api/admin/customers?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      customers: Array.isArray(data?.customers) ? data.customers : [],
      pagination: (data?.pagination || {
        page: 1,
        limit: 25,
        total: 0,
        totalPages: 1,
      }) as PaginationMeta,
      source: String(data?.source || 'worker-memory'),
    };
  } catch {
    return null;
  }
}

// =========================================================================
// PART 3 & PART 4 API HELPERS (PAYMENTS CHECKLIST/RECONCILE, WISHLIST, RESTOCK, REVIEWS)
// =========================================================================

export async function fetchAdminPaymentChecklist(
  token: string,
): Promise<import('../types/store').PaymentSetupChecklist | null> {
  try {
    const res = await fetch('/api/admin/payments/checklist', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as import('../types/store').PaymentSetupChecklist;
  } catch {
    return null;
  }
}

export async function triggerAdminPaymentReconcile(
  token: string,
): Promise<
  | { ok: true; result: import('../types/store').PaymentReconcileResult }
  | { ok: false; error: string }
> {
  try {
    const res = await fetch('/api/admin/payments/reconcile', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.result) {
      return { ok: false, error: data?.error || 'Could not run payment reconciliation.' };
    }
    return { ok: true, result: data.result as import('../types/store').PaymentReconcileResult };
  } catch {
    return { ok: false, error: 'Network error while running payment reconciliation.' };
  }
}

export async function fetchCustomerWishlist(token: string): Promise<string[] | null> {
  try {
    const res = await fetch('/api/customer/wishlist', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data?.productIds) ? (data.productIds as string[]) : [];
  } catch {
    return null;
  }
}

export async function addCustomerWishlistItem(token: string, productId: string): Promise<boolean> {
  try {
    const res = await fetch('/api/customer/wishlist', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ productId }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function removeCustomerWishlistItem(
  token: string,
  productId: string,
): Promise<boolean> {
  try {
    const res = await fetch(`/api/customer/wishlist/${encodeURIComponent(productId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function subscribeBackInStock(
  productId: string,
  payload: { email: string; phone?: string; variantId?: string; policyVersion?: string },
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/products/${encodeURIComponent(productId)}/notify-restock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Could not save restock alert.' };
    }
    return {
      ok: true,
      message: data?.message || 'We will notify you when this item is back in stock.',
    };
  } catch {
    return { ok: false, error: 'Network error while subscribing for restock alert.' };
  }
}

export async function fetchProductReviews(productId: string): Promise<ProductReviewsResult> {
  const key = productId.trim();
  if (!key) return { reviews: [], reviewCount: 0, averageRating: null };

  const now = Date.now();
  const cached = productReviewsCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const existing = productReviewsInFlight.get(key);
  if (existing) {
    return existing;
  }

  const requestPromise = (async (): Promise<ProductReviewsResult> => {
    try {
      const res = await fetch(`/api/products/${encodeURIComponent(key)}/reviews`);
      if (!res.ok) return { reviews: [], reviewCount: 0, averageRating: null };
      const data = await res.json();
      const result: ProductReviewsResult = {
        reviews: Array.isArray(data?.reviews)
          ? (data.reviews as import('../types/store').ProductReviewRecord[])
          : [],
        reviewCount: Number(data?.reviewCount || 0),
        averageRating: typeof data?.averageRating === 'number' ? data.averageRating : null,
      };
      productReviewsCache.set(key, {
        data: result,
        expiresAt: Date.now() + PRODUCT_REVIEWS_TTL_MS,
      });
      return result;
    } catch {
      return { reviews: [], reviewCount: 0, averageRating: null };
    }
  })();

  productReviewsInFlight.set(key, requestPromise);
  void requestPromise.finally(() => {
    if (productReviewsInFlight.get(key) === requestPromise) {
      productReviewsInFlight.delete(key);
    }
  });
  return requestPromise;
}

export async function submitVerifiedProductReview(
  customerToken: string,
  productId: string,
  payload: { rating: number; title: string; body: string; reviewerName?: string },
): Promise<{ ok: true; message: string } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(`/api/products/${encodeURIComponent(productId)}/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: data?.error || 'Could not submit your review.',
      };
    }
    productReviewsCache.delete(productId.trim());
    return {
      ok: true,
      message: data?.message || 'Your verified review has been submitted for moderation.',
    };
  } catch {
    return { ok: false, status: 0, error: 'Network error while submitting review.' };
  }
}

export async function fetchAdminReviews(
  adminToken: string,
  params?: { page?: number; limit?: number; status?: string },
): Promise<{
  reviews: import('../types/store').ProductReviewRecord[];
  pagination: PaginationMeta;
} | null> {
  try {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.status) qs.set('status', params.status);
    const res = await fetch(`/api/admin/reviews?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      reviews: Array.isArray(data?.reviews)
        ? (data.reviews as import('../types/store').ProductReviewRecord[])
        : [],
      pagination: (data?.pagination || {
        page: 1,
        limit: 25,
        total: 0,
        totalPages: 1,
      }) as PaginationMeta,
    };
  } catch {
    return null;
  }
}

export async function moderateAdminReview(
  adminToken: string,
  reviewId: string,
  payload: { status: 'approved' | 'rejected' | 'pending'; moderationNote?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/admin/reviews/${encodeURIComponent(reviewId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Could not moderate review.' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error while moderating review.' };
  }
}

export async function uploadBankTransferProof(
  orderNumber: string,
  file: File,
  auth: { accessToken?: string | null; guestAccessToken?: string | null },
  wireReference?: string,
): Promise<
  | {
      ok: true;
      orderNumber: string;
      paymentStatus: string;
      proofKey: string;
      message: string;
    }
  | { ok: false; error: string; code?: string }
> {
  try {
    const form = new FormData();
    form.append('file', file);
    if (wireReference && wireReference.trim()) {
      form.append('wireReference', wireReference.trim());
    }
    const headers: Record<string, string> = {};
    if (auth.accessToken) {
      headers.Authorization = `Bearer ${auth.accessToken}`;
    } else if (auth.guestAccessToken) {
      headers['X-Guest-Order-Token'] = auth.guestAccessToken;
    }
    const res = await fetch(
      `/api/orders/${encodeURIComponent(orderNumber)}/payment-proof`,
      {
        method: 'POST',
        headers,
        body: form,
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        code: data?.code,
        error: data?.error || 'Could not upload payment proof.',
      };
    }
    return {
      ok: true,
      orderNumber: String(data.orderNumber || orderNumber),
      paymentStatus: String(data.paymentStatus || 'pending'),
      proofKey: String(data.proofKey || ''),
      message: String(data.message || 'Payment proof uploaded for manual verification.'),
    };
  } catch {
    return { ok: false, error: 'Network error while uploading payment proof.' };
  }
}

export async function fetchAdminUnresolvedWebhooks(
  adminToken: string,
  params?: {
    page?: number;
    limit?: number;
    queue?: 'action_required' | 'resolved' | 'all';
    provider?: string;
  },
): Promise<{
  items: UnresolvedWebhookRecord[];
  pagination: PaginationMeta;
  source: string;
} | null> {
  try {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.queue) qs.set('queue', params.queue);
    if (params?.provider) qs.set('provider', params.provider);
    const res = await fetch(`/api/admin/payments/unresolved-webhooks?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      items: Array.isArray(data?.items) ? (data.items as UnresolvedWebhookRecord[]) : [],
      pagination: (data?.pagination || {
        page: 1,
        limit: 25,
        total: 0,
        totalPages: 1,
      }) as PaginationMeta,
      source: String(data?.source || 'worker-memory'),
    };
  } catch {
    return null;
  }
}

export async function retryAdminUnresolvedWebhook(
  adminToken: string,
  provider: string,
  eventId: string,
): Promise<
  | { ok: true; kind: string; statusCode: number; result?: Record<string, unknown> }
  | { ok: false; error: string; code?: string }
> {
  try {
    const res = await fetch(
      `/api/admin/payments/unresolved-webhooks/${encodeURIComponent(provider)}/${encodeURIComponent(eventId)}/retry`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
        },
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error: data?.error || 'Could not retry webhook event.',
        code: typeof data?.code === 'string' ? data.code : undefined,
      };
    }
    return {
      ok: true,
      kind: String(data?.kind || 'processed'),
      statusCode: Number(data?.statusCode || res.status),
      result:
        data?.result && typeof data.result === 'object'
          ? (data.result as Record<string, unknown>)
          : undefined,
    };
  } catch {
    return { ok: false, error: 'Network error while retrying webhook event.' };
  }
}

export async function resolveAdminUnresolvedWebhook(
  adminToken: string,
  provider: string,
  eventId: string,
  payload: {
    action: 'mark_resolved' | 'dismiss';
    resolutionNotes?: string;
    orderNumber?: string;
  },
): Promise<{ ok: true; record?: UnresolvedWebhookRecord } | { ok: false; error: string; code?: string }> {
  try {
    const res = await fetch(
      `/api/admin/payments/unresolved-webhooks/${encodeURIComponent(provider)}/${encodeURIComponent(eventId)}/resolve`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify(payload),
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error: data?.error || 'Could not resolve webhook event.',
        code: typeof data?.code === 'string' ? data.code : undefined,
      };
    }
    return {
      ok: true,
      record: data?.record ? (data.record as UnresolvedWebhookRecord) : undefined,
    };
  } catch {
    return { ok: false, error: 'Network error while resolving webhook event.' };
  }
}

export async function fetchAdminHeldRefundReservations(
  adminToken: string,
  params?: {
    page?: number;
    limit?: number;
    queue?: 'held' | 'resolved' | 'all';
    provider?: string;
    orderNumber?: string;
  },
): Promise<
  | {
      ok: true;
      items: HeldRefundReservationRecord[];
      pagination: PaginationMeta;
      source: string;
      dbRequired?: boolean;
    }
  | { ok: false; error: string; code?: string }
> {
  try {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.queue) qs.set('queue', params.queue);
    if (params?.provider) qs.set('provider', params.provider);
    if (params?.orderNumber) qs.set('orderNumber', params.orderNumber);
    const query = qs.toString();
    const res = await fetch(`/api/admin/payments/held-refunds${query ? `?${query}` : ''}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error: String(data?.error || data?.message || 'Unable to load held refund reservations.'),
        code: typeof data?.code === 'string' ? data.code : undefined,
      };
    }
    return {
      ok: true,
      items: Array.isArray(data?.items) ? (data.items as HeldRefundReservationRecord[]) : [],
      pagination: (data?.pagination || {
        page: 1,
        limit: 25,
        total: 0,
        totalPages: 1,
      }) as PaginationMeta,
      source: String(data?.source || 'supabase'),
      dbRequired: Boolean(data?.dbRequired),
    };
  } catch {
    return {
      ok: false,
      error: 'Network error while loading held refund reservations.',
      code: 'NETWORK_ERROR',
    };
  }
}

export async function resolveAdminHeldRefundReservation(
  adminToken: string,
  refundId: string,
  payload: {
    action: HeldRefundResolutionAction;
    notes: string;
    gatewayRefundId?: string;
    idempotencyKey?: string;
  },
): Promise<ResolveHeldRefundReservationResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${adminToken}`,
  };
  if (payload.idempotencyKey) {
    headers['Idempotency-Key'] = payload.idempotencyKey;
  }

  try {
    const res = await fetch(
      `/api/admin/payments/held-refunds/${encodeURIComponent(refundId)}/resolve`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: payload.action,
          notes: payload.notes,
          ...(payload.gatewayRefundId ? { gatewayRefundId: payload.gatewayRefundId } : {}),
          ...(payload.idempotencyKey ? { idempotencyKey: payload.idempotencyKey } : {}),
        }),
      },
    );
    const data = (await res.json().catch(() => ({}))) as Partial<
      ResolveHeldRefundReservationResponse & { error?: string }
    >;
    const code = String(data?.code || (res.ok ? 'RESOLVED' : 'RESOLUTION_FAILED'));
    const fallbackOutcome = res.ok
      ? data?.idempotentReplay || code === 'ALREADY_RESOLVED'
        ? 'already_resolved'
        : 'resolved'
      : res.status === 409
        ? 'conflict'
        : 'failed';
    return {
      ok: Boolean(res.ok && data?.ok !== false),
      outcome: data?.outcome || fallbackOutcome,
      code,
      message: String(
        data?.message || data?.error || (res.ok ? 'Held refund reservation resolved.' : 'Unable to resolve held refund reservation.'),
      ),
      idempotentReplay: Boolean(data?.idempotentReplay || code === 'ALREADY_RESOLVED'),
      refundId: String(data?.refundId || refundId),
      orderNumber: data?.orderNumber ?? null,
      refundStatus: data?.refundStatus ?? null,
      action: data?.action ?? payload.action,
      gatewayRefundId: data?.gatewayRefundId ?? null,
      cumulativeRefundedSubunits: Number(data?.cumulativeRefundedSubunits || 0),
      cumulativeRefundedINR: Number(data?.cumulativeRefundedINR || 0),
      orderPaymentStatus: data?.orderPaymentStatus ?? null,
      auditId: data?.auditId ?? null,
    };
  } catch {
    return {
      ok: false,
      outcome: 'failed',
      code: 'NETWORK_ERROR',
      message: 'Network error while resolving held refund reservation. You can safely retry.',
      idempotentReplay: false,
      refundId,
      orderNumber: null,
      refundStatus: null,
      action: payload.action,
      gatewayRefundId: payload.gatewayRefundId || null,
      cumulativeRefundedSubunits: 0,
      cumulativeRefundedINR: 0,
      orderPaymentStatus: null,
      auditId: null,
    };
  }
}

