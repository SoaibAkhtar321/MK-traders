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
  | 'paypal'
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

export type DisputeStatusValue = 'none' | 'open' | 'under_review' | 'won' | 'lost' | 'closed';

export interface PaymentDisputeRecord {
  id: string;
  orderNumber: string | null;
  provider: string;
  providerDisputeId: string;
  gatewayPaymentId: string | null;
  amountSubunits: number;
  currency: string;
  reasonCode: string | null;
  status: Exclude<DisputeStatusValue, 'none'>;
  evidenceDueAt: string | null;
  rawMeta: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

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
  providerCurrency?: string;
  settlementCurrency?: string;
  settlementAmountSubunits?: number | null;
  paymentMethodDetail?: string | null;
  cardNetwork?: string | null;
  threeDsStatus?: string | null;
  reconciliationStatus?: 'pending' | 'matched' | 'manual_verified' | 'discrepancy' | 'disputed';
  disputeStatus?: DisputeStatusValue;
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
  status: 'processing' | 'processed' | 'failed' | 'unresolved';
  attemptCount: number;
  lastError: string | null;
  nextRetryAt?: string | null;
  resolvedAt?: string | null;
  orderNumber?: string | null;
  reviewRequired?: boolean;
  quarantineReason?: string | null;
  resolvedBy?: string | null;
  resolvedAction?: string | null;
  resolutionNotes?: string | null;
  payload?: Record<string, unknown> | null;
  payloadFingerprint?: string | null;
  startedAt: string;
  processedAt: string | null;
  updatedAt: string;
}

export type FinancialReconciliationRecordType =
  | 'backfill_legacy_refund_discrepancy'
  | 'backfill_over_refund_discrepancy'
  | 'backfill_0022_payload_mismatch'
  | 'backfill_refund_total_increased'
  | 'backfill_status_inconsistency'
  | 'ambiguous_refund_pair'
  | 'linked_refund_pair'
  | 'cross_order_refund_conflict'
  | 'tiny_positive_zero_inr_refund'
  | 'tiny_positive_refund_recorded'
  | 'over_refund_blocked'
  | 'stale_refund_unmatched'
  | 'fx_rounding_residual'
  | 'duplicate_gateway_refund_review'
  | 'gateway_refund_id_mismatch_review'
  | 'ambiguous_webhook_refund_match'
  | 'held_reservation_conflict_review'
  | 'gateway_refund_reference_mismatch'
  | 'webhook_event_payload_conflict'
  | 'webhook_payment_identifier_conflict'
  | 'cross_order_payment_conflict'
  | 'webhook_out_of_order_conflict'
  | 'webhook_dispute_conflict'
  | 'duplicate_captured_payment'
  | 'late_capture_oversell_review';

export interface ProviderRefundLedgerRecord {
  id: string;
  orderNumber: string;
  provider: string;
  gatewayRefundId: string;
  currency: string;
  minorUnits: number;
  amountINR: number;
  status: 'pending' | 'processed' | 'failed' | 'unknown';
  source: string;
  rawMeta?: Record<string, unknown>;
  createdAt: string;
  updatedAt?: string;
}

export type FinancialReconciliationStatus = 'open' | 'acknowledged' | 'resolved' | 'dismissed';

export interface FinancialReconciliationRecord {
  id: string;
  dedupKey: string;
  recordType: FinancialReconciliationRecordType;
  status: FinancialReconciliationStatus;
  orderNumber: string | null;
  relatedOrderNumber: string | null;
  provider: string | null;
  gatewayRefundId: string | null;
  refundId: string | null;
  currency: string | null;
  minorUnits: number | null;
  expectedINR: number | null;
  observedINR: number | null;
  details: Record<string, unknown>;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export type EnquiryStatusValue = 'new' | 'contacted' | 'quoted' | 'closed';

export type PaymentModeSetting = 'test' | 'live' | 'disabled';
export type ProviderCredentialEnvironment = 'live' | 'test' | 'invalid' | 'unconfigured';
export type PaymentEnvironmentStatus = 'live' | 'test' | 'disabled' | 'misconfigured';
export type PaymentGatewayMode = 'live' | 'test' | 'sandbox';

export interface Env {
  // Cloudflare bindings
  ASSETS?: WorkerAssetsFetcher;
  MEDIA_BUCKET?: WorkerR2Bucket;

  // Non-secret Worker environment variables
  APP_ENV?: string;
  APP_URL?: string;
  API_WORKER_URL?: string;
  R2_PUBLIC_BASE_URL?: string;
  PAYMENT_MODE?: string;
  PAYMENT_PROVIDER?: string;
  ENABLE_COD?: string;
  ENABLE_DEMO_PROMOS?: string;
  CASHFREE_ENV?: string;
  PAYPAL_ENV?: string;
  RAZORPAY_INTERNATIONAL_ENABLED?: string;
  RAZORPAY_SUPPORTED_CURRENCIES?: string;
  RAZORPAY_ENABLED_NETWORKS?: string;
  PAYPAL_SUPPORTED_CURRENCIES?: string;
  STRIPE_INDIA_ELIGIBLE?: string;
  APPLE_PAY_ENABLED?: string;
  GOOGLE_PAY_ENABLED?: string;
  FX_RATE_API_URL?: string;
  FX_RATES_JSON?: string;
  FX_RATE_MAX_AGE_SECONDS?: string;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  RAZORPAY_KEY_ID?: string;
  PAYPAL_CLIENT_ID?: string;
  STRIPE_PUBLISHABLE_KEY?: string;
  EMAIL_FROM?: string;
  REQUIRE_ADMIN_MFA?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_SUBJECT?: string;

  // Server-only Secrets (Cloudflare Secrets / local .dev.vars — NEVER NEXT_PUBLIC_*)
  SESSION_SECRET?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
  PAYPAL_CLIENT_SECRET?: string;
  PAYPAL_WEBHOOK_ID?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  CASHFREE_CLIENT_ID?: string;
  CASHFREE_CLIENT_SECRET?: string;
  CASHFREE_WEBHOOK_SECRET?: string;
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  EMAIL_API_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  SHIPROCKET_EMAIL?: string;
  SHIPROCKET_PASSWORD?: string;
  CRON_SECRET?: string;
}

export interface GatewayPrefs {
  preferredProvider: 'auto' | 'razorpay' | 'paypal' | 'stripe' | 'cashfree';
  enabledMethods: Record<PaymentMethodKey, boolean>;
}

export interface PendingPaymentSession {
  orderNumber: string;
  provider: 'razorpay' | 'paypal' | 'stripe' | 'cashfree' | 'bank_transfer' | 'sandbox';
  paymentEnvironment?: 'live' | 'test';
  gatewayOrderId: string;
  amountSubunits: number;
  currency: string;
  providerCurrency?: string;
  catalogCurrency?: string;
  settlementCurrency?: string;
  fxRate?: number;
  fxRateSource?: string;
  fxRateTimestamp?: string;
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
