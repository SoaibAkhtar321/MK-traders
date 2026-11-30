import {
  AuditLogRecord,
  CartItem,
  CurrencyCode,
  CustomerAddress,
  DemoOrderRecord,
  EnquiryStatus,
  FulfillmentStatus,
  PaymentGatewayPublicConfig,
  PaymentMethodId,
  PaymentStatus,
  ShippingMethodId,
  ShippingProviderStatus,
  TradeEnquiryRecord,
} from '../types/store';

export interface CreatePaymentOrderPayload {
  items: CartItem[];
  customer: CustomerAddress;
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
}

export interface CreatePaymentOrderResponse {
  mode: 'live' | 'sandbox';
  provider: 'razorpay' | 'stripe' | 'cashfree' | 'sandbox';
  orderNumber: string;
  gatewayOrderId: string;
  razorpayKeyId?: string;
  clientSecret?: string;
  stripePublishableKey?: string | null;
  paymentSessionId?: string;
  amountSubunits: number;
  currency: string;
  verifiedPricing?: {
    subtotalINR: number;
    discountINR: number;
    shippingINR: number | null;
    taxINR: number;
    totalINR: number;
  };
}

export interface VerifyPaymentResponse {
  verified: boolean;
  transactionRef?: string;
  guestAccessToken?: string;
  notificationSent?: boolean;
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
  };
  paymentAvailability: {
    codEnabled: boolean;
    codAvailableForOrder: boolean;
    codUnavailableReason: string | null;
    codMaxOrderINR: number;
    onlinePaymentsConfigured: boolean;
    activeOnlineProvider: string | null;
  };
}

export interface CreateGuestOrderPayload {
  items: Pick<
    CartItem,
    'productId' | 'variantId' | 'quantity' | 'selectedSize' | 'selectedColor'
  >[];
  customer: CustomerAddress;
  currency: CurrencyCode;
  shippingMethod: ShippingMethodId;
  paymentMethod: PaymentMethodId;
  promoCode?: string | null;
  orderNotes?: string;
  isGuestOrder?: boolean;
  userId?: string | null;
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
  activeProvider: 'sandbox',
  preferredProvider: 'auto',
  codEnabled: true,
  codMaxOrderINR: 50000,
  onlinePaymentsConfigured: false,
  providers: {
    razorpay: { configured: false, keyId: null, webhookConfigured: false },
    stripe: { configured: false, publishableKey: null, webhookConfigured: false },
    cashfree: { configured: false, env: 'sandbox', webhookConfigured: false },
  },
  enabledMethods: {
    cod: true,
    upi: true,
    card: true,
    netbanking: true,
    international_card: true,
    bank_transfer: true,
  },
  webhookPaths: {
    razorpay: '/api/payments/webhook/razorpay',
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

export async function fetchPaymentGatewayConfig(): Promise<PaymentGatewayPublicConfig> {
  try {
    const res = await fetch('/api/payments/config');
    if (!res.ok) return DEFAULT_PAYMENT_CONFIG;
    return (await res.json()) as PaymentGatewayPublicConfig;
  } catch {
    return DEFAULT_PAYMENT_CONFIG;
  }
}

export async function fetchAuthoritativeOrderQuote(payload: {
  items: Pick<
    CartItem,
    'productId' | 'variantId' | 'quantity' | 'selectedSize' | 'selectedColor'
  >[];
  shippingMethod: ShippingMethodId;
  countryCode: string;
  promoCode?: string | null;
}): Promise<
  | { ok: true; data: AuthoritativeOrderQuoteResponse }
  | { ok: false; code?: string; error: string }
> {
  try {
    const res = await fetch('/api/orders/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        code: data?.code,
        error: data?.error || 'Could not verify order pricing with server.',
      };
    }
    return { ok: true, data: data as AuthoritativeOrderQuoteResponse };
  } catch {
    return {
      ok: false,
      error: 'Unable to reach order pricing service right now. Please try again.',
    };
  }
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
): Promise<{ ok: true; data: CreatePaymentOrderResponse } | { ok: false; error: string }> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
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

export async function verifyPaymentOrder(payload: {
  gatewayOrderId: string;
  wireReference?: string;
  razorpay_payment_id?: string;
  razorpay_order_id?: string;
  razorpay_signature?: string;
}): Promise<VerifyPaymentResponse> {
  try {
    const res = await fetch('/api/payments/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
  authMethod: 'supabase_jwt' | 'admin_passcode';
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
  configured: boolean;
  envManaged: boolean;
  supabaseAuthEnabled?: boolean;
}> {
  const res = await fetch('/api/admin/auth/status');
  if (!res.ok) throw new Error('Unable to check admin authentication status.');
  return (await res.json()) as {
    configured: boolean;
    envManaged: boolean;
    supabaseAuthEnabled?: boolean;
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

export async function setupAdminPasscode(
  passcode: string,
): Promise<
  | { ok: true; token: string; role: 'admin' | 'super_admin'; permissions: string[]; expiresAt?: number }
  | { ok: false; error: string }
> {
  const res = await fetch('/api/admin/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  const data = await res.json();
  if (!res.ok) return { ok: false, error: data?.error || 'Could not save admin password.' };
  return {
    ok: true,
    token: data.token,
    role: data.role === 'admin' ? 'admin' : 'super_admin',
    permissions: Array.isArray(data.permissions) ? data.permissions : [],
    expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
  };
}

export async function loginAdminPasscode(
  passcode: string,
): Promise<
  | { ok: true; token: string; role: 'admin' | 'super_admin'; permissions: string[]; expiresAt?: number }
  | { ok: false; error: string }
> {
  const res = await fetch('/api/admin/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  const data = await res.json();
  if (!res.ok) return { ok: false, error: data?.error || 'Invalid password.' };
  return {
    ok: true,
    token: data.token,
    role: data.role === 'admin' ? 'admin' : 'super_admin',
    permissions: Array.isArray(data.permissions) ? data.permissions : [],
    expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
  };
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
    preferredProvider?: 'auto' | 'razorpay' | 'stripe' | 'cashfree';
    enabledMethods?: Partial<Record<PaymentMethodId, boolean>>;
  },
): Promise<PaymentGatewayPublicConfig | null> {
  const res = await fetch('/api/admin/gateway-settings', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(patch),
  });
  if (!res.ok) return null;
  return (await res.json()) as PaymentGatewayPublicConfig;
}

export interface R2UploadResult {
  ok: true;
  storage: 'r2';
  objectKey: string;
  url: string;
  contentType: string;
  sizeBytes: number;
}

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
): Promise<R2UploadResult | null> {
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
    if (!res.ok) return null;
    return (await res.json()) as R2UploadResult;
  } catch {
    return null;
  }
}

export async function deleteImageFromR2(token: string, objectKey: string): Promise<boolean> {
  try {
    const encodedPath = objectKey
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const res = await fetch(`/api/admin/uploads/r2/${encodedPath}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    return res.ok;
  } catch {
    return false;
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
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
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
    return { ok: true };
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

