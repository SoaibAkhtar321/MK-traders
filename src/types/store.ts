export type CategorySlug =
  | 'rice'
  | 'honey'
  | 'spices-masala'
  | 'clothing'
  | 'copper-brass'
  | 'gate-hardware';

export type CurrencyCode =
  | 'INR'
  | 'USD'
  | 'GBP'
  | 'EUR'
  | 'AED'
  | 'SGD'
  | 'AUD'
  | 'CAD'
  | 'JPY'
  | 'KWD';

export interface RegionOption {
  countryCode: string;
  countryName: string;
  currency: CurrencyCode;
  symbol: string;
  /** Illustrative conversion rate relative to 1 INR for storefront display only */
  rateFromINR: number;
  isDomestic: boolean;
}

export interface VolumeDiscountTier {
  minQty: number;
  percentOff: number;
  label: string;
}

export interface ProductVariant {
  id: string;
  /** Display label for packaging or pack option (e.g. "5 kg Pack", "50 kg Bag", "Single Piece", "Box of 12") */
  label: string;
  /** Short selling unit shown beside price (e.g. "5 kg pack", "50 kg bag", "piece", "pair", "set") */
  sellingUnit: string;
  weightOrSize: string;
  /** Editable demo price per selling unit in INR */
  priceINR: number;
  /** Optional previous price in INR — shown ONLY when a genuine discount is configured */
  compareAtPriceINR?: number;
  sku: string;
  /** Minimum order quantity in units for this option */
  minOrderQty: number;
  /** Optional wholesale volume discount tiers for multi-unit orders */
  volumeDiscounts?: VolumeDiscountTier[];
  isBulkPack?: boolean;
  inStock: boolean;
  /** Optional variant-level structured attributes (e.g., weight, finish, size, gauge) */
  attributes?: Record<string, string | number | boolean>;
}

export interface ProductGalleryImage {
  id?: string;
  src: string;
  alt: string;
  caption: string;
  cropClass?: string;
  isPrimary?: boolean;
  sortOrder?: number;
  objectKey?: string;
  contentType?: string;
  sizeBytes?: number;
}

export interface ProductColorOption {
  name: string;
  hex: string;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  shortSubtitle: string;
  category: CategorySlug;
  categoryName: string;
  /** Subcategory label used for category-page filtering and mega-menu navigation */
  subcategory?: string;
  bestseller: boolean;
  isNewArrival?: boolean;
  isPopular?: boolean;
  availability: 'in_stock' | 'bulk_enquiry' | 'out_of_stock';
  /** Publishing lifecycle state: storefront displays published products; admin sees all */
  status?: 'draft' | 'published' | 'archived';
  /** Editable stock status label */
  stockStatusLabel: string;
  /** Optional numeric inventory count */
  stockQuantity?: number;
  /** Low stock warning threshold for Admin Inventory view */
  lowStockThreshold?: number;
  /** Allow direct Buy Now purchasing on cards and product detail page (default: true) */
  enableBuyNow?: boolean;
  /** Show Bulk Enquiry / Contact Seller section on product detail page (default: true) */
  enableBulkEnquiry?: boolean;
  /** Short packaging summary for cards/specs */
  packagingSummary: string;
  /** Optional apparel/product sizes (e.g. S, M, L, XL, XXL) */
  sizes?: string[];
  /** Optional color variants */
  colors?: ProductColorOption[];
  description: string;
  highlights: string[];
  images: ProductGalleryImage[];
  variants: ProductVariant[];
  specifications: { label: string; value: string }[];
  packagingInfo: {
    retail: string;
    wholesaleExport: string;
    shelfLifeOrCare: string;
  };
  shippingInfo: {
    domestic: string;
    international: string;
  };
  /** Structured category-specific attributes (validated per category schema) */
  categoryAttributes?: Record<string, string | number | boolean | string[]>;
  seoTitle: string;
  seoDescription: string;
  canonicalUrl?: string;
  ogImage?: string;
  faqEntries?: { question: string; answer: string }[];
  updatedAt?: string;
}

export interface CategoryInfo {
  slug: CategorySlug;
  name: string;
  shortName: string;
  tagline: string;
  subcategories: string[];
  heroImage: string;
  heroImageAlt: string;
  introHeading: string;
  introParagraph: string;
  sourcingFocus: string[];
  exportFormats: string;
  seoTitle: string;
  seoDescription: string;
  canonicalUrl?: string;
  ogImage?: string;
  faqEntries?: { question: string; answer: string }[];
  seoContentHeading: string;
  seoContentBody: string[];
  updatedAt?: string;
}

export interface ManagedCategory extends CategoryInfo {
  isActive: boolean;
  sortOrder: number;
}

export interface PromoBanner {
  id: string;
  title: string;
  subtitle: string;
  ctaText: string;
  ctaLink: string;
  imageSrc: string;
  imageAlt: string;
  isActive: boolean;
  sortOrder: number;
}

export interface CartItem {
  productId: string;
  productSlug: string;
  productName: string;
  categoryName: string;
  imageSrc: string;
  imageAlt: string;
  variantId: string;
  variantLabel: string;
  sellingUnit: string;
  selectedSize?: string;
  selectedColor?: string;
  sku: string;
  /** Base listed unit price before volume discount */
  baseUnitPriceINR: number;
  /** Effective unit price after any applicable volume discount */
  unitPriceINR: number;
  volumeDiscountPercent: number;
  minOrderQty: number;
  volumeDiscounts?: VolumeDiscountTier[];
  quantity: number;
  /** Snapshot of structured category & variant attributes frozen at order time */
  attributesSnapshot?: Record<string, unknown>;
}

export interface CustomerAddress {
  fullName: string;
  email: string;
  phone: string;
  companyName: string;
  gstOrTaxId: string;
  /** House / building number (also synced into addressLine1 for backward compatibility) */
  houseBuilding?: string;
  /** Street / area / locality (also synced into addressLine2 for backward compatibility) */
  streetArea?: string;
  addressLine1: string;
  addressLine2: string;
  landmark?: string;
  deliveryInstructions?: string;
  city: string;
  state: string;
  postalCode: string;
  countryCode: string;
  countryName: string;
}

export interface SavedAddressRecord {
  id: string;
  label: string;
  fullName: string;
  phone: string;
  email?: string;
  companyName?: string;
  gstOrTaxId?: string;
  addressLine1: string;
  addressLine2?: string;
  landmark?: string;
  city: string;
  state: string;
  postalCode: string;
  countryCode: string;
  countryName: string;
  isDefault?: boolean;
}

export interface DemoAccount {
  fullName: string;
  email: string;
  phone: string;
  companyName?: string;
  accountType?: 'retail' | 'business';
  signedInAt: string;
}

export type ShippingMethodId = 'domestic_standard' | 'domestic_express' | 'international_quote';

export type PaymentMethodId =
  | 'cod'
  | 'upi'
  | 'card'
  | 'netbanking'
  | 'international_card'
  | 'paypal'
  | 'bank_transfer';

export interface BillingAddress {
  fullName: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  postalCode: string;
  countryCode: string;
  countryName: string;
}

export interface CheckoutDraft {
  customer: CustomerAddress;
  billingAddress?: BillingAddress | CustomerAddress | null;
  billingSameAsShipping?: boolean;
  shippingMethod: ShippingMethodId;
  selectedPaymentMethod?: PaymentMethodId;
  orderNotes: string;
  isGuestOrder?: boolean;
  acceptedTerms?: boolean;
  marketingConsent?: boolean;
  policyVersion?: string;
}

export type FulfillmentStatus =
  | 'pending'
  | 'confirmed'
  | 'packed'
  | 'shipped'
  | 'delivered'
  | 'failed_delivery'
  | 'returned'
  | 'cancelled';

export type PaymentStatus =
  | 'paid'
  | 'sandbox_paid'
  | 'pending'
  | 'failed'
  | 'abandoned'
  | 'partially_refunded'
  | 'refunded';

export type PaymentProviderId =
  | 'cod'
  | 'razorpay'
  | 'paypal'
  | 'stripe'
  | 'cashfree'
  | 'sandbox'
  | 'bank_transfer';

export interface PaymentLedgerRecord {
  id: string;
  orderId?: string | null;
  orderNumber: string;
  provider: string;
  gatewayOrderId?: string | null;
  gatewayPaymentId?: string | null;
  amountSubunits: number;
  currency: string;
  providerCurrency?: string;
  settlementCurrency?: string;
  settlementAmountSubunits?: number | null;
  cardNetwork?: string | null;
  threeDsStatus?: string | null;
  reconciliationStatus?: string;
  disputeStatus?: string;
  status: string;
  attemptNumber: number;
  failureCode?: string | null;
  failureReason?: string | null;
  refundedAmountSubunits: number;
  refundStatus: string;
  capturedAt?: string | null;
  failedAt?: string | null;
  refundedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DemoOrderRecord {
  orderNumber: string;
  guestAccessToken?: string;
  isGuestOrder?: boolean;
  userId?: string | null;
  createdAt: string;
  updatedAt?: string;
  status: 'order_placed' | 'confirmed_demo' | 'confirmed_live' | 'export_enquiry_logged';
  fulfillmentStatus?: FulfillmentStatus;
  paymentStatus?: PaymentStatus;
  paymentProvider?: PaymentProviderId;
  gatewayOrderId?: string;
  gatewayPaymentId?: string;
  transactionRef?: string;
  courierName?: string;
  trackingNumber?: string;
  fulfillmentNotes?: string;
  orderNotes?: string;
  currency: CurrencyCode;
  catalogCurrency?: CurrencyCode;
  paymentCurrency?: CurrencyCode;
  providerCurrency?: CurrencyCode;
  providerAmountSubunits?: number;
  settlementCurrency?: CurrencyCode;
  settlementAmountSubunits?: number;
  fxRate?: number;
  fxRateSource?: string;
  fxRateTimestamp?: string;
  paymentProofKey?: string | null;
  paymentProofUploadedAt?: string | null;
  paymentVerifiedAt?: string | null;
  disputeStatus?: 'none' | 'open' | 'under_review' | 'won' | 'lost' | 'closed';
  items: CartItem[];
  customer: CustomerAddress;
  billingAddress?: CustomerAddress | null;
  shippingMethod: ShippingMethodId;
  shippingLabel: string;
  paymentMethod: PaymentMethodId;
  paymentLabel: string;
  subtotalINR: number;
  discountINR: number;
  promoCode: string | null;
  shippingINR: number | null; // null indicates quote required (international)
  taxINR: number;
  totalINR: number;
  refundedINR?: number;
  refundedSubunits?: number;
  returnRestockProcessed?: boolean;
  returnCondition?: string;
}

export type EnquiryStatus = 'new' | 'contacted' | 'quoted' | 'closed';

export interface TradeEnquiryRecord {
  referenceId: string;
  submittedAt: string;
  updatedAt?: string;
  type: 'general' | 'wholesale' | 'international';
  status: EnquiryStatus;
  adminNotes?: string;
  payload: {
    type: 'general' | 'wholesale' | 'international';
    name: string;
    email: string;
    phone: string;
    company?: string;
    country?: string;
    destinationPort?: string;
    incoterms?: string;
    categoryInterest?: string;
    estimatedQuantity?: string;
    packagingPreference?: string;
    message: string;
  };
}

export type PaymentModeSetting = 'test' | 'live' | 'disabled';
export type ProviderCredentialEnvironment = 'live' | 'test' | 'invalid' | 'unconfigured';
export type PaymentEnvironmentStatus = 'live' | 'test' | 'disabled' | 'misconfigured';

export interface PaymentGatewayPublicConfig {
  mode: 'live' | 'test' | 'sandbox';
  paymentMode?: PaymentModeSetting;
  paymentEnvironment?: PaymentEnvironmentStatus;
  livePaymentsEnabled?: boolean;
  testCheckoutAllowed?: boolean;
  onlinePaymentsAvailable?: boolean;
  configError?: string | null;
  configErrorCode?: string | null;
  activeProvider: 'razorpay' | 'paypal' | 'stripe' | 'cashfree' | 'sandbox';
  preferredProvider: 'auto' | 'razorpay' | 'paypal' | 'stripe' | 'cashfree';
  codEnabled?: boolean;
  codMaxOrderINR?: number;
  onlinePaymentsConfigured?: boolean;
  internationalOnlinePaymentsConfigured?: boolean;
  bankTransferConfigured?: boolean;
  supportedCurrencies?: CurrencyCode[];
  internationalCurrencies?: CurrencyCode[];
  fxMetadata?: {
    source: string;
    timestamp: string;
    isLiveFeed: boolean;
    availableCurrencies: CurrencyCode[];
  };
  capabilities?: {
    domesticIndia: {
      currency: 'INR';
      upi: boolean;
      cards: boolean;
      netbanking: boolean;
      cod: boolean;
      bankTransfer: boolean;
    };
    international: {
      cardsViaRazorpay: boolean;
      razorpayInternationalCurrencies: CurrencyCode[];
      enabledCardNetworks: string[];
      paypal: boolean;
      paypalCurrencies: CurrencyCode[];
      stripe: boolean;
      stripeIndiaEligible: boolean;
      applePay: boolean;
      googlePay: boolean;
      bankTransferSwift: boolean;
      exportQuotation: boolean;
    };
  };
  providers: {
    razorpay: {
      configured: boolean;
      available?: boolean;
      environment?: ProviderCredentialEnvironment;
      configError?: string | null;
      internationalEnabled?: boolean;
      supportedCurrencies?: CurrencyCode[];
      keyId: string | null;
      webhookConfigured: boolean;
    };
    paypal?: {
      configured: boolean;
      available?: boolean;
      environment?: ProviderCredentialEnvironment;
      configError?: string | null;
      clientId: string | null;
      env: 'sandbox' | 'live';
      supportedCurrencies: CurrencyCode[];
      webhookConfigured: boolean;
    };
    stripe: {
      configured: boolean;
      available?: boolean;
      environment?: ProviderCredentialEnvironment;
      configError?: string | null;
      indiaEligible?: boolean;
      publishableKey: string | null;
      webhookConfigured: boolean;
    };
    cashfree: {
      configured: boolean;
      available?: boolean;
      environment?: ProviderCredentialEnvironment;
      configError?: string | null;
      env: 'sandbox' | 'production';
      webhookConfigured: boolean;
    };
  };
  enabledMethods: Record<PaymentMethodId, boolean>;
  webhookPaths: {
    razorpay: string;
    paypal?: string;
    stripe: string;
    cashfree: string;
  };
}

export interface AuditLogRecord {
  id: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  changes: Record<string, unknown>;
  createdAt: string;
}

export interface ShippingProviderStatus {
  activeProvider: 'manual' | 'shiprocket';
  shiprocketConfigured: boolean;
  supportedCapabilities: {
    rateCalculation: boolean;
    manualTrackingUpdates: boolean;
    automatedShipmentCreation: boolean;
    automatedCancellation: boolean;
  };
}

export interface BusinessSettings {
  brandName: string;
  phoneNumber: string;
  whatsappNumber: string;
  salesEmail: string;
  exportEmail: string;
  address: string;
  businessHours: string;
  showroomLabel?: string;
  showroomLatitude?: number;
  showroomLongitude?: number;
  bulkEnquiryHeading: string;
  bulkEnquiryDescription: string;
  announcementMessages?: string[];
  freeShippingThresholdINR?: number;
  standardShippingINR?: number;
  expressShippingINR?: number;
  gstPercent?: number;
  enabledPaymentMethods?: Record<PaymentMethodId, boolean>;
  socialLinks?: {
    instagram?: string;
    facebook?: string;
    youtube?: string;
  };
  updatedAt?: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface AdminAnalyticsPayload {
  timezone: 'Asia/Kolkata';
  granularity: 'day' | 'week' | 'month';
  from: string;
  to: string;
  source: 'supabase' | 'worker-memory';
  kpis: {
    revenueINR: number;
    grossSalesINR?: number;
    collectedRevenueINR?: number;
    netRevenueINR?: number;
    ordersCount: number;
    totalOrdersCount?: number;
    pendingOrdersCount?: number;
    cancelledOrdersCount?: number;
    aovINR: number;
    newCustomers: number;
    refundsCount: number;
    refundsINR: number;
    partialRefundedAmountINR?: number;
    failedPaymentsCount?: number;
    failedPaymentsAmountINR?: number;
    codOrders: number;
    codRevenueINR: number;
    prepaidOrders: number;
    prepaidRevenueINR: number;
  };
  previousKpis: {
    revenueINR: number;
    ordersCount: number;
    aovINR: number;
    newCustomers: number;
    refundsINR: number;
  };
  series: Array<{ bucket_date: string; revenue_inr: number; orders_count: number }>;
  byCategory: Array<{
    category_slug: string;
    category_name: string;
    revenue_inr: number;
    units_sold: number;
  }>;
  topProducts: Array<{
    product_id: string;
    product_name: string;
    revenue_inr: number;
    units_sold: number;
  }>;
  byStatus: Array<{ status: string; count: number; total_inr: number }>;
  byPaymentMethod: Array<{ method: string; orders_count: number; revenue_inr: number }>;
  byCurrency?: Array<{
    currency: string;
    orders_count: number;
    gross_subunits: number;
    refunded_subunits?: number;
    revenue_inr: number;
  }>;
  lowStock: Array<{
    product_id: string;
    name: string;
    category_slug: string;
    stock_quantity: number;
    low_stock_threshold: number;
    availability: string;
  }>;
}

export interface StockMovementRecord {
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
  refundCurrency?: CurrencyCode;
  refundAmountSubunits?: number;
  idempotencyKey?: string | null;
  reason: string;
  status: 'pending' | 'processed' | 'failed' | 'unknown';
  errorMessage?: string | null;
  actorUserId?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface OrderReturnRestockItem {
  orderNumber: string;
  productId: string;
  variantId: string;
  orderedQty: number;
  restockedQty: number;
  damagedQty: number;
  lastCondition: 'restockable' | 'damaged' | null;
  lastReason?: string | null;
  actorUserId?: string | null;
  updatedAt: string;
}

export interface PaymentDisputeRecord {
  id: string;
  orderId?: string | null;
  orderNumber?: string | null;
  provider: string;
  providerDisputeId: string;
  gatewayPaymentId?: string | null;
  amountSubunits: number;
  currency: string;
  reasonCode?: string | null;
  status: string;
  evidenceDueAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentSetupChecklist {
  environment: string;
  mode: 'live' | 'test' | 'sandbox';
  paymentMode?: PaymentModeSetting;
  paymentEnvironment?: PaymentEnvironmentStatus;
  livePaymentsEnabled?: boolean;
  testCheckoutAllowed?: boolean;
  configError?: string | null;
  providerEnvironments?: {
    razorpay: ProviderCredentialEnvironment;
    paypal: ProviderCredentialEnvironment;
    stripe: ProviderCredentialEnvironment;
    cashfree: ProviderCredentialEnvironment;
  };
  activeProvider: string;
  checks: {
    supabaseConfigured: boolean;
    sessionSecretConfigured: boolean;
    turnstileConfigured: boolean;
    emailConfigured: boolean;
    cronReconcileConfigured: boolean;
    paymentModeValid?: boolean;
    r2BindingConfigured?: boolean;
    r2PublicBaseUrlConfigured?: boolean;
    r2Activated?: boolean;
    razorpayKeyId: boolean;
    razorpayKeySecret: boolean;
    razorpayValidKeyPrefix?: boolean;
    razorpayLiveCredentials?: boolean;
    razorpayWebhookSecret: boolean;
    razorpayInternationalEnabled?: boolean;
    paypalClientId?: boolean;
    paypalClientSecret?: boolean;
    paypalWebhookId?: boolean;
    paypalLiveMode?: boolean;
    stripePublishableKey: boolean;
    stripeSecretKey: boolean;
    stripeValidKeyPair?: boolean;
    stripeWebhookSecret: boolean;
    stripeIndiaEligible?: boolean;
    cashfreeClientId: boolean;
    cashfreeClientSecret: boolean;
    cashfreeWebhookSecret: boolean;
    cashfreeProductionMode: boolean;
  };
}

export interface PaymentReconcileResult {
  checkedCount: number;
  confirmedPaidCount: number;
  markedAbandonedCount: number;
  releasedReservationsCount: number;
  reconciledRefundsCount?: number;
  resolvedWebhooksCount?: number;
  errors: string[];
  ranAt: string;
}

export interface ProductReviewRecord {
  id: string;
  productId: string;
  orderNumber?: string;
  reviewerName: string;
  rating: number;
  title: string;
  body: string;
  verifiedPurchase: boolean;
  status: 'pending' | 'approved' | 'rejected';
  moderationNote?: string | null;
  createdAt: string;
}

export interface UnresolvedWebhookRecord {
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

export type HeldRefundResolutionAction = 'release' | 'confirm_processed';

export type HeldRefundResolutionOutcome =
  | 'resolved'
  | 'already_resolved'
  | 'conflict'
  | 'failed';

export interface HeldRefundResolutionAuditRecord {
  id: string;
  refundId: string;
  orderNumber: string;
  provider: string;
  idempotencyKey: string | null;
  action: HeldRefundResolutionAction;
  outcome: 'resolved' | 'rejected';
  outcomeCode: string;
  actorUserId: string;
  actorRole: 'admin' | 'super_admin';
  priorStatus: string;
  newStatus: string;
  gatewayRefundId: string | null;
  notes: string;
  reconciliationRecordIds: string[];
  createdAt: string;
}

export interface HeldRefundReservationRecord {
  refundId: string;
  orderNumber: string;
  provider: string;
  status: string;
  heldForReview: boolean;
  amountINR: number;
  refundCurrency: string;
  refundAmountSubunits: number;
  gatewayRefundId: string | null;
  conflictCode: string | null;
  owningOrderNumber: string | null;
  owningRefundId: string | null;
  claimedGatewayRefundId: string | null;
  errorMessage: string | null;
  heldAt: string | null;
  createdAt: string;
  updatedAt: string;
  resolution: {
    action: string;
    actor: string | null;
    actorRole: string | null;
    idempotencyKey: string | null;
    notes: string | null;
    at: string | null;
  } | null;
  auditHistory: HeldRefundResolutionAuditRecord[];
}

export interface ResolveHeldRefundReservationResponse {
  ok: boolean;
  outcome: HeldRefundResolutionOutcome;
  code: string;
  message: string;
  idempotentReplay: boolean;
  refundId: string;
  orderNumber: string | null;
  refundStatus: string | null;
  action: HeldRefundResolutionAction | null;
  gatewayRefundId: string | null;
  cumulativeRefundedSubunits: number;
  cumulativeRefundedINR: number;
  orderPaymentStatus: string | null;
  auditId: string | null;
}

