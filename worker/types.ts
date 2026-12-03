export interface WorkerAssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerR2ObjectBody {
  body: ReadableStream<Uint8Array> | null;
  httpEtag: string;
  writeHttpMetadata(headers: Headers): void;
}

export interface WorkerR2ListResult {
  objects: { key: string; size?: number; uploaded?: Date }[];
  truncated: boolean;
  cursor?: string;
}

export interface WorkerR2Bucket {
  get(key: string): Promise<WorkerR2ObjectBody | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream | string | Blob | null,
    options?: {
      httpMetadata?: { contentType?: string; cacheControl?: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  list?(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<WorkerR2ListResult>;
}

export type PaymentMethodKey =
  | 'cod'
  | 'upi'
  | 'card'
  | 'netbanking'
  | 'international_card'
  | 'bank_transfer';

export type FulfillmentStatusValue =
  | 'pending'
  | 'confirmed'
  | 'packed'
  | 'shipped'
  | 'delivered'
  | 'failed_delivery'
  | 'returned'
  | 'cancelled';

export type PaymentStatusValue =
  | 'paid'
  | 'sandbox_paid'
  | 'pending'
  | 'failed'
  | 'abandoned'
  | 'partially_refunded'
  | 'refunded';

export type PaymentLedgerStatus =
  | 'initiated'
  | 'pending'
  | 'created'
  | 'authorized'
  | 'captured'
  | 'failed'
  | 'cancelled'
  | 'refund_initiated'
  | 'partially_refunded'
  | 'fully_refunded'
  | 'refunded';

export type PaymentRefundStatus =
  | 'none'
  | 'initiated'
  | 'partially_refunded'
  | 'fully_refunded'
  | 'failed';

export interface PaymentLedgerRecord {
  id: string;
  orderId: string | null;
  orderNumber: string;
  provider: string;
  gatewayOrderId: string | null;
  gatewayPaymentId: string | null;
  webhookEventId: string | null;
  amountSubunits: number;
  currency: string;
  status: PaymentLedgerStatus;
  attemptNumber: number;
  failureCode: string | null;
  failureReason: string | null;
  refundedAmountSubunits: number;
  refundStatus: PaymentRefundStatus;
  verifiedAt: string | null;
  capturedAt: string | null;
  failedAt: string | null;
  refundedAt: string | null;
  rawMeta: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookProcessingRecord {
  provider: string;
  eventId: string;
  eventType: string | null;
  status: 'processing' | 'processed' | 'failed';
  attemptCount: number;
  lastError: string | null;
  startedAt: string;
  processedAt: string | null;
  updatedAt: string;
}

export type EnquiryStatusValue = 'new' | 'contacted' | 'quoted' | 'closed';

export interface Env {
  // Cloudflare bindings
  ASSETS?: WorkerAssetsFetcher;
  MEDIA_BUCKET?: WorkerR2Bucket;

  // Non-secret Worker environment variables
  APP_ENV?: string;
  APP_URL?: string;
  R2_PUBLIC_BASE_URL?: string;
  PAYMENT_PROVIDER?: string;
  ENABLE_COD?: string;
  ENABLE_DEMO_PROMOS?: string;
  CASHFREE_ENV?: string;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  RAZORPAY_KEY_ID?: string;
  STRIPE_PUBLISHABLE_KEY?: string;
  EMAIL_FROM?: string;
  REQUIRE_ADMIN_MFA?: string;

  // Server-only Secrets (Cloudflare Secrets / local .dev.vars — NEVER NEXT_PUBLIC_*)
  SESSION_SECRET?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  CASHFREE_CLIENT_ID?: string;
  CASHFREE_CLIENT_SECRET?: string;
  CASHFREE_WEBHOOK_SECRET?: string;
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  EMAIL_API_KEY?: string;
  SHIPROCKET_EMAIL?: string;
  SHIPROCKET_PASSWORD?: string;
  CRON_SECRET?: string;
}

export interface GatewayPrefs {
  preferredProvider: 'auto' | 'razorpay' | 'stripe' | 'cashfree';
  enabledMethods: Record<PaymentMethodKey, boolean>;
}

export interface PendingPaymentSession {
  orderNumber: string;
  provider: 'razorpay' | 'stripe' | 'cashfree' | 'sandbox';
  gatewayOrderId: string;
  amountSubunits: number;
  currency: string;
  method: PaymentMethodKey;
  createdAt: number;
  guestAccessToken?: string;
  guestAccessTokenHash: string;
  draftOrder: Record<string, unknown>;
}

export interface IdempotentOrderRecord {
  orderNumber: string;
  orderId?: string | null;
  requestHash?: string | null;
  guestAccessToken?: string;
  createdAt: number;
}
