import {
  BUSINESS_CONFIG,
  areBankTransferDetailsConfigured,
} from '../../src/config/business';
import {
  convertInrMajorToCurrencyMinor,
  formatCurrencyMinorUnits,
  isSupportedCurrency,
  majorToMinorUnits,
  validatePostalCodeForCountry,
  type SupportedCurrencyCode,
} from '../../src/config/currency';
import { LEGAL_POLICY_VERSION } from '../../src/config/legal';
import { PRODUCTS } from '../../src/data/products';
import { isRemovedSampleProduct } from '../../src/data/removedSampleProducts';
import type { Product, ProductVariant } from '../../src/types/store';
import { randomHex, sha256Hex, timingSafeEqualString } from '../lib/crypto';
import { assertProductionPersistence, isProductionEnv } from '../lib/env';
import { resolveFxRateForCurrency } from '../lib/fxRates';
import {
  buildPaginationMeta,
  isValidEmail,
  jsonError,
  jsonResponse,
  parseContentRangeTotal,
  parseJsonBody,
  parsePaginationParams,
  safeDecodeURIComponent,
} from '../lib/http';
import {
  attachBaseline,
  guardUnversionedPaymentStatus,
  mergeOntoFresh,
  nextUpdatedAtIso,
  readBaseline,
  type OrderBaseline,
} from '../lib/orderConcurrency';
import { refundPayPalCapture } from '../lib/paymentProviders';
import {
  SAFE_FILTER_TOKEN_RE,
  buildPostgrestEqFilter,
  buildPostgrestInFilter,
  buildPostgrestOrIlikeFilter,
} from '../lib/postgrest';
import { enforceRateLimit } from '../lib/rateLimit';
import {
  inspectSupabaseError,
  isSupabaseConfigured,
  listPaymentsForOrder,
  loadPersistedGatewayPrefs,
  quarantineWebhookProcessing,
  recordAuditLog,
  recordCustomerConsent,
  recordOrderEvent,
  recordStockMovement,
  runtimeState,
  supabaseAdminFetch,
  upsertFinancialReconciliationRecord,
  upsertPaymentLedger,
  upsertRuntimeOrder,
  withKeyLock,
  type OrderInternalNote,
  type OrderRefundRecord,
  type StockMovementType,
} from '../lib/state';
import { verifyTurnstileToken } from '../lib/turnstile';
import type {
  Env,
  FinancialReconciliationRecordType,
  FulfillmentStatusValue,
  PaymentMethodKey,
  PaymentStatusValue,
} from '../types';
import { requireAdmin, verifySupabaseCustomerJwt } from './auth';
import { sendLowStockAdminNotification, sendOrderNotification } from './notifications';
import {
  buildPublicTrackingUrl,
  detectGatewayConfig,
  isCodEnabled,
  isLocalReservationSafeToAutoExpire,
  reconcileSinglePendingOrder,
  releaseStockReservationForPayment,
} from './payments';
import { dispatchAdminAlertPush, dispatchCustomerOrderPush } from './push';

export const VALID_FULFILLMENT_STATUSES = new Set<FulfillmentStatusValue>([
  'pending',
  'confirmed',
  'packed',
  'shipped',
  'delivered',
  'failed_delivery',
  'returned',
  'cancelled',
]);

export const VALID_PAYMENT_STATUSES = new Set<PaymentStatusValue>([
  'paid',
  'sandbox_paid',
  'pending',
  'failed',
  'abandoned',
  'partially_refunded',
  'refunded',
]);

const ALLOWED_FULFILLMENT_TRANSITIONS: Record<FulfillmentStatusValue, ReadonlySet<FulfillmentStatusValue>> = {
  pending: new Set(['confirmed', 'packed', 'shipped', 'delivered', 'cancelled']),
  confirmed: new Set(['packed', 'shipped', 'delivered', 'cancelled']),
  packed: new Set(['shipped', 'delivered', 'cancelled']),
  shipped: new Set(['delivered', 'failed_delivery', 'returned']),
  failed_delivery: new Set(['shipped', 'delivered', 'returned', 'cancelled']),
  delivered: new Set(['returned']),
  returned: new Set([]),
  cancelled: new Set([]),
};

export function isFulfillmentTransitionAllowed(fromRaw: string, toRaw: string): boolean {
  const rawFrom = fromRaw.trim().toLowerCase();
  const from = (rawFrom === 'processing' ? 'confirmed' : rawFrom) as FulfillmentStatusValue;
  const to = toRaw.trim().toLowerCase() as FulfillmentStatusValue;
  if (rawFrom === to || from === to) return true;
  const allowed = ALLOWED_FULFILLMENT_TRANSITIONS[from];
  if (!allowed) return false;
  return allowed.has(to);
}

const PAID_OR_REFUNDED_PAYMENT_STATES = new Set(['paid', 'sandbox_paid', 'partially_refunded', 'refunded']);
const UNPAID_PAYMENT_STATES = new Set(['pending', 'failed', 'abandoned']);
const ONLINE_GATEWAY_PROVIDERS = new Set(['razorpay', 'paypal', 'stripe', 'cashfree']);

export function isPaymentStatusRegression(fromRaw: string, toRaw: string): boolean {
  const from = fromRaw.trim().toLowerCase();
  const to = toRaw.trim().toLowerCase();
  if (from === to) return false;
  if (PAID_OR_REFUNDED_PAYMENT_STATES.has(from) && UNPAID_PAYMENT_STATES.has(to)) {
    return true;
  }
  if (from === 'refunded' && to !== 'refunded') {
    return true;
  }
  if (from === 'partially_refunded' && (to === 'paid' || to === 'sandbox_paid')) {
    return true;
  }
  return false;
}

function shouldReleaseReservationInsteadOfRestock(order: Record<string, unknown>): boolean {
  const provider = String(order.paymentProvider || '').trim().toLowerCase();
  const paymentStatus = String(order.paymentStatus || '').trim().toLowerCase();
  return ONLINE_GATEWAY_PROVIDERS.has(provider) && UNPAID_PAYMENT_STATES.has(paymentStatus);
}

const ONLINE_PAYMENT_METHODS = new Set<PaymentMethodKey>([
  'upi',
  'card',
  'netbanking',
  'international_card',
]);

const PRE_DISPATCH_STATUSES = new Set<string>(['pending', 'confirmed', 'packed']);

const INDIA_PIN_REGEX = /^[1-9][0-9]{5}$/;
const INDIA_MOBILE_REGEX = /^[6-9][0-9]{9}$/;

export interface VerifiedOrderItem {
  productId: string;
  productSlug: string;
  productName: string;
  categoryName: string;
  imageSrc: string;
  imageAlt: string;
  variantId: string;
  variantLabel: string;
  sellingUnit: string;
  sku: string;
  selectedSize?: string;
  selectedColor?: string;
  attributesSnapshot?: Record<string, unknown>;
  baseUnitPriceINR: number;
  unitPriceINR: number;
  volumeDiscountPercent: number;
  minOrderQty: number;
  quantity: number;
  lineTotalINR: number;
}

export interface ValidatedCustomerAddress {
  fullName: string;
  email: string;
  phone: string;
  companyName: string;
  gstOrTaxId: string;
  houseBuilding: string;
  streetArea: string;
  addressLine1: string;
  addressLine2: string;
  landmark: string;
  deliveryInstructions: string;
  city: string;
  state: string;
  postalCode: string;
  countryCode: string;
  countryName: string;
}

function getStockKey(productId: string, variantId?: string | null): string {
  const baseVariant = variantId ? variantId.split('__')[0] : '';
  return baseVariant ? `${productId}::${baseVariant}` : productId;
}

function findLocalCatalogProduct(productId: string): Product | null {
  const runtimeMatch = runtimeState.products.find(
    (p) => String(p.id) === productId,
  ) as Product | undefined;
  if (runtimeMatch && !isRemovedSampleProduct(runtimeMatch) && Array.isArray(runtimeMatch.variants)) {
    return runtimeMatch;
  }
  return PRODUCTS.find((p) => p.id === productId) || null;
}

export type AuthoritativeProductsResult =
  | { ok: true; products: Map<string, Product> }
  | { ok: false; status: number; code: string; message: string };

/**
 * Loads authoritative product pricing, variant definitions, and availability.
 *
 * Security & correctness guarantees:
 * - Whenever Supabase is configured, Supabase is the sole source of truth: DB failures fail
 *   closed with 503 CATALOG_UNAVAILABLE and missing IDs are NEVER backfilled from static data.
 * - In production without Supabase configured, fails closed with 503 CATALOG_UNAVAILABLE.
 * - Static/local catalog fallback is permitted ONLY in non-production environments when Supabase
 *   is not configured (local dev & unit tests).
 */
export async function loadAuthoritativeProducts(
  env: Env,
  productIds: string[],
): Promise<AuthoritativeProductsResult> {
  const uniqueIds = Array.from(new Set(productIds.filter(Boolean)));
  const result = new Map<string, Product>();

  if (uniqueIds.length === 0) {
    return { ok: true, products: result };
  }

  if (isSupabaseConfigured(env)) {
    const idFilter = buildPostgrestInFilter('id', uniqueIds, {
      maxItems: 100,
      maxItemLength: 128,
    });
    if (!idFilter) {
      return { ok: true, products: result };
    }
    const res = await supabaseAdminFetch(
      env,
      `products?${idFilter}&select=id,slug,name,category_slug,in_stock,stock_quantity,low_stock_threshold,availability,status,payload`,
      { method: 'GET' },
    );

    if (!res || !res.ok) {
      const inspected = await inspectSupabaseError(
        'load_authoritative_products',
        res,
        'Product catalog is temporarily unavailable. Please retry checkout shortly.',
      );
      return {
        ok: false,
        status: 503,
        code: 'CATALOG_UNAVAILABLE',
        message: inspected.safeMessage,
      };
    }

    const rows = (await res.json().catch(() => null)) as
      | Array<{
          id: string;
          in_stock?: boolean;
          stock_quantity?: number | null;
          low_stock_threshold?: number | null;
          availability?: string | null;
          status?: string | null;
          payload?: Product;
        }>
      | null;

    if (!Array.isArray(rows)) {
      console.error('[supabase:load_authoritative_products] malformed JSON response');
      return {
        ok: false,
        status: 503,
        code: 'CATALOG_UNAVAILABLE',
        message: 'Product catalog is temporarily unavailable. Please retry checkout shortly.',
      };
    }

    for (const row of rows) {
      if (isRemovedSampleProduct({ id: row.id, slug: row.payload?.slug })) continue;
      if (row.payload && Array.isArray(row.payload.variants)) {
        result.set(row.id, {
          ...row.payload,
          id: row.id,
          stockQuantity:
            row.stock_quantity !== undefined && row.stock_quantity !== null
              ? Number(row.stock_quantity)
              : row.payload.stockQuantity,
          lowStockThreshold:
            row.low_stock_threshold !== undefined && row.low_stock_threshold !== null
              ? Number(row.low_stock_threshold)
              : row.payload.lowStockThreshold,
          availability: (row.availability || row.payload.availability || 'in_stock') as Product['availability'],
          status: (row.status || row.payload.status || 'published') as Product['status'],
        });
      }
    }

    return { ok: true, products: result };
  }

  if (isProductionEnv(env)) {
    return {
      ok: false,
      status: 503,
      code: 'CATALOG_UNAVAILABLE',
      message: 'Live product catalog persistence is required in production.',
    };
  }

  // Non-production local dev / unit test fallback when Supabase is not configured
  for (const id of uniqueIds) {
    const local = findLocalCatalogProduct(id);
    if (local) {
      const override = runtimeState.inventoryOverrides.get(id);
      if (override) {
        result.set(id, {
          ...local,
          stockQuantity:
            typeof override.stockQuantity === 'number'
              ? (override.stockQuantity as number)
              : local.stockQuantity,
          availability: (override.availability as Product['availability']) || local.availability,
        });
      } else {
        result.set(id, local);
      }
    }
  }

  return { ok: true, products: result };
}

function findAuthoritativeVariant(product: Product, variantId: string): ProductVariant | null {
  const baseId = variantId.split('__')[0];
  return product.variants.find((v) => v.id === variantId || v.id === baseId) || null;
}

function normalizePhoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits;
}

export function formatDeliveryAddressString(c: ValidatedCustomerAddress): string {
  return [
    c.houseBuilding,
    c.streetArea,
    c.landmark ? `Near ${c.landmark}` : '',
    c.city,
    c.state,
    c.postalCode,
    c.countryName,
  ]
    .filter(Boolean)
    .join(', ')
    .slice(0, 600);
}

export function validateCustomerAddress(
  raw: unknown,
):
  | { ok: true; customer: ValidatedCustomerAddress }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  if (!raw || typeof raw !== 'object') {
    return {
      ok: false,
      message: 'Customer contact and delivery address details are required.',
      fieldErrors: { customer: 'Customer contact and delivery address details are required.' },
    };
  }

  const c = raw as Record<string, unknown>;
  const fieldErrors: Record<string, string> = {};

  const fullName = typeof c.fullName === 'string' ? c.fullName.trim().slice(0, 120) : '';
  const countryCode =
    typeof c.countryCode === 'string' && c.countryCode.trim()
      ? c.countryCode.trim().toUpperCase().slice(0, 6)
      : 'IN';
  const countryName =
    typeof c.countryName === 'string' && c.countryName.trim()
      ? c.countryName.trim().slice(0, 80)
      : countryCode === 'IN'
      ? 'India'
      : 'International';
  const isIndia = countryCode === 'IN';

  const phoneRaw = typeof c.phone === 'string' ? c.phone.trim().slice(0, 32) : '';
  const normalizedPhone = normalizePhoneDigits(phoneRaw);

  const email = typeof c.email === 'string' ? c.email.trim().slice(0, 160) : '';
  const companyName = typeof c.companyName === 'string' ? c.companyName.trim().slice(0, 120) : '';
  const gstOrTaxId = typeof c.gstOrTaxId === 'string' ? c.gstOrTaxId.trim().slice(0, 40) : '';

  const houseBuildingInput =
    typeof c.houseBuilding === 'string' ? c.houseBuilding.trim().slice(0, 140) : '';
  const streetAreaInput =
    typeof c.streetArea === 'string' ? c.streetArea.trim().slice(0, 180) : '';
  const addressLine1Input =
    typeof c.addressLine1 === 'string' ? c.addressLine1.trim().slice(0, 220) : '';
  const addressLine2Input =
    typeof c.addressLine2 === 'string' ? c.addressLine2.trim().slice(0, 220) : '';

  const houseBuilding = houseBuildingInput || addressLine1Input;
  const streetArea = streetAreaInput || addressLine2Input || addressLine1Input;
  const addressLine1 =
    addressLine1Input || [houseBuilding, streetArea].filter(Boolean).join(', ').slice(0, 240);
  const addressLine2 = addressLine2Input || (houseBuildingInput ? streetAreaInput : '');

  const landmark = typeof c.landmark === 'string' ? c.landmark.trim().slice(0, 140) : '';
  const deliveryInstructions =
    typeof c.deliveryInstructions === 'string' ? c.deliveryInstructions.trim().slice(0, 300) : '';
  const city = typeof c.city === 'string' ? c.city.trim().slice(0, 80) : '';
  const state = typeof c.state === 'string' ? c.state.trim().slice(0, 80) : '';
  const postalCode = typeof c.postalCode === 'string' ? c.postalCode.trim().slice(0, 20) : '';

  if (fullName.length < 2) {
    fieldErrors.fullName = 'Please enter your full name (at least 2 characters).';
  }

  if (isIndia) {
    if (!INDIA_MOBILE_REGEX.test(normalizedPhone)) {
      fieldErrors.phone = 'Enter a valid 10-digit Indian mobile number.';
    }
  } else if (normalizedPhone.length < 7 || normalizedPhone.length > 15) {
    fieldErrors.phone = 'Enter a valid contact phone number (7–15 digits).';
  }

  if (email) {
    if (!isValidEmail(email)) {
      fieldErrors.email = 'Enter a valid email address.';
    }
  } else if (!isIndia) {
    fieldErrors.email = 'Email address is required for international orders and export quotes.';
  }

  if (!houseBuilding) {
    fieldErrors.houseBuilding = 'House, flat, or building number is required.';
  }

  if (!streetArea) {
    fieldErrors.streetArea = 'Street, locality, or area is required.';
  }

  if (!city || city.length < 2) {
    fieldErrors.city = 'City or town is required.';
  }

  if (!state || state.length < 2) {
    fieldErrors.state = isIndia ? 'Please select your state.' : 'State or province is required.';
  }

  if (isIndia) {
    if (!INDIA_PIN_REGEX.test(postalCode)) {
      fieldErrors.postalCode = 'Enter a valid 6-digit Indian PIN code.';
    }
  } else {
    const postalCheck = validatePostalCodeForCountry(postalCode, countryCode);
    if (!postalCheck.valid) {
      fieldErrors.postalCode = postalCheck.error || 'Postal code is required.';
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    const firstErr = Object.values(fieldErrors)[0];
    return { ok: false, message: firstErr, fieldErrors };
  }

  return {
    ok: true,
    customer: {
      fullName,
      email,
      phone: isIndia ? `+91 ${normalizedPhone.slice(0, 5)} ${normalizedPhone.slice(5)}` : phoneRaw,
      companyName,
      gstOrTaxId,
      houseBuilding,
      streetArea,
      addressLine1,
      addressLine2,
      landmark,
      deliveryInstructions,
      city,
      state,
      postalCode,
      countryCode,
      countryName,
    },
  };
}

export async function validateAndPriceOrderItems(
  env: Env,
  rawItems: unknown[],
  options: {
    shippingMethod: string;
    countryCode: string;
    promoCode?: string;
  },
): Promise<
  | {
      ok: true;
      items: VerifiedOrderItem[];
      subtotalINR: number;
      volumeSavingsINR: number;
      discountINR: number;
      promoCode: string | null;
      shippingMethod: string;
      shippingLabel: string;
      shippingINR: number | null;
      taxRatePercent: number;
      taxINR: number;
      totalINR: number;
    }
  | { ok: false; status: number; code: string; message: string }
> {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'EMPTY_ORDER_ITEMS',
      message: 'At least one valid product item is required.',
    };
  }
  if (rawItems.length > 100) {
    return {
      ok: false,
      status: 400,
      code: 'TOO_MANY_ITEMS',
      message: 'An order cannot exceed 100 distinct line items.',
    };
  }

  const productIds = rawItems
    .map((r) => (r && typeof r === 'object' ? String((r as Record<string, unknown>).productId || '').trim() : ''))
    .filter(Boolean);
  const loadedProducts = await loadAuthoritativeProducts(env, productIds);
  if (!loadedProducts.ok) {
    return loadedProducts;
  }
  const productMap = loadedProducts.products;

  const verifiedItems: VerifiedOrderItem[] = [];
  const cumulativeQtyByProduct = new Map<string, number>();
  let subtotalINR = 0;
  const volumeSavingsINR = 0;

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object') {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_LINE_ITEM',
        message: 'Invalid cart item payload.',
      };
    }

    const item = rawItem as Record<string, unknown>;
    const productId = typeof item.productId === 'string' ? item.productId.trim() : '';
    const variantId = typeof item.variantId === 'string' ? item.variantId.trim() : '';
    const qty = Number(item.quantity);

    if (!productId || !variantId || !Number.isInteger(qty) || qty < 1 || qty > 500) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_LINE_ITEM',
        message: 'Each item must specify a valid product, variant, and whole quantity (1–500).',
      };
    }

    const catalogProduct = productMap.get(productId);
    if (!catalogProduct) {
      return {
        ok: false,
        status: 400,
        code: 'PRODUCT_NOT_FOUND',
        message: `Product "${productId}" is no longer available in the catalog.`,
      };
    }

    if (
      (catalogProduct.status || 'published') !== 'published' ||
      catalogProduct.availability === 'out_of_stock' ||
      (catalogProduct.availability === 'bulk_enquiry' && catalogProduct.enableBuyNow === false)
    ) {
      return {
        ok: false,
        status: 400,
        code: 'PRODUCT_UNAVAILABLE',
        message: `"${catalogProduct.name}" is currently unavailable for direct online purchase.`,
      };
    }

    const catalogVariant = findAuthoritativeVariant(catalogProduct, variantId);
    if (!catalogVariant) {
      return {
        ok: false,
        status: 400,
        code: 'VARIANT_NOT_FOUND',
        message: `Selected pack/variant for "${catalogProduct.name}" is no longer offered.`,
      };
    }

    if (catalogVariant.inStock === false) {
      return {
        ok: false,
        status: 400,
        code: 'OUT_OF_STOCK',
        message: `"${catalogProduct.name} (${catalogVariant.label})" is currently out of stock.`,
      };
    }

    const moq =
      catalogVariant.minOrderQty && catalogVariant.minOrderQty > 1
        ? catalogVariant.minOrderQty
        : 1;
    if (qty < moq) {
      return {
        ok: false,
        status: 400,
        code: 'BELOW_MOQ',
        message: `"${catalogProduct.name}" (${catalogVariant.label}) requires a minimum order quantity of ${moq}.`,
      };
    }

    const nextProductTotalQty = (cumulativeQtyByProduct.get(productId) || 0) + qty;
    cumulativeQtyByProduct.set(productId, nextProductTotalQty);

    if (
      typeof catalogProduct.stockQuantity === 'number' &&
      catalogProduct.stockQuantity >= 0 &&
      nextProductTotalQty > catalogProduct.stockQuantity
    ) {
      return {
        ok: false,
        status: 409,
        code: 'INSUFFICIENT_STOCK',
        message: `Only ${catalogProduct.stockQuantity} unit(s) of "${catalogProduct.name}" are available.`,
      };
    }

    const volDiscount = 0;
    const unitPriceINR = catalogVariant.priceINR;
    const lineTotalINR = unitPriceINR * qty;

    subtotalINR += lineTotalINR;

    const selectedSize =
      typeof item.selectedSize === 'string' && item.selectedSize.trim()
        ? item.selectedSize.trim().slice(0, 40)
        : undefined;
    const selectedColor =
      typeof item.selectedColor === 'string' && item.selectedColor.trim()
        ? item.selectedColor.trim().slice(0, 40)
        : undefined;

    // Build attributesSnapshot strictly from server-authoritative catalog & variant data (never spread untrusted client attributes)
    const productCategoryAttrs =
      (catalogProduct as unknown as { categoryAttributes?: Record<string, unknown> })
        .categoryAttributes || {};
    const variantAttrs =
      (catalogVariant as unknown as { attributes?: Record<string, unknown> }).attributes || {};
    const attributesSnapshot: Record<string, unknown> = {
      ...productCategoryAttrs,
      ...variantAttrs,
      categorySlug: catalogProduct.category,
      weightOrSize: catalogVariant.weightOrSize || undefined,
      sellingUnit: catalogVariant.sellingUnit,
      ...(selectedSize ? { size: selectedSize } : {}),
      ...(selectedColor ? { color: selectedColor } : {}),
    };

    verifiedItems.push({
      productId: catalogProduct.id,
      productSlug: catalogProduct.slug,
      productName: catalogProduct.name,
      categoryName: catalogProduct.categoryName,
      imageSrc: catalogProduct.images[0]?.src || '',
      imageAlt: catalogProduct.images[0]?.alt || catalogProduct.name,
      variantId,
      variantLabel: catalogVariant.label,
      sellingUnit: catalogVariant.sellingUnit,
      sku: catalogVariant.sku,
      selectedSize,
      selectedColor,
      attributesSnapshot,
      baseUnitPriceINR: catalogVariant.priceINR,
      unitPriceINR,
      volumeDiscountPercent: volDiscount,
      minOrderQty: moq,
      quantity: qty,
      lineTotalINR,
    });
  }

  const discountINR = 0;
  const appliedPromoCode: string | null = null;

  const isIndia = options.countryCode === 'IN';
  const explicitInternational =
    options.shippingMethod === 'international_quote' ||
    options.shippingMethod === 'export_freight_quote';
  const resolvedShippingMethod =
    isIndia && !explicitInternational ? 'domestic_standard' : 'international_quote';
  const shippingLabel =
    isIndia && !explicitInternational
      ? 'Domestic Delivery (India)'
      : 'International Export Freight (Quoted Separately)';
  const shippingINR: number | null = null;

  const taxableAmount = Math.max(0, subtotalINR - discountINR);
  const taxRatePercent = isIndia ? BUSINESS_CONFIG.domesticShipping.estimatedGstPercent : 0;
  const taxINR =
    isIndia && taxRatePercent > 0 ? Math.round((taxableAmount * taxRatePercent) / 100) : 0;
  const totalINR = Math.max(1, taxableAmount + taxINR);

  return {
    ok: true,
    items: verifiedItems,
    subtotalINR,
    volumeSavingsINR,
    discountINR,
    promoCode: appliedPromoCode,
    shippingMethod: resolvedShippingMethod,
    shippingLabel,
    shippingINR,
    taxRatePercent,
    taxINR,
    totalINR,
  };
}

function generateUniqueOrderNumber(): string {
  const year = new Date().getFullYear();
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = `MKT-${year}-${randomHex(3).toUpperCase()}`;
    if (!runtimeState.orders.some((o) => String(o.orderNumber) === candidate)) {
      return candidate;
    }
  }
  return `MKT-${year}-${randomHex(4).toUpperCase()}`;
}

export async function computeOrderRequestHash(input: {
  items: { productId: string; variantId: string; quantity: number; selectedSize?: string; selectedColor?: string }[];
  customer: { fullName: string; phone: string; email?: string; postalCode: string; countryCode: string };
  paymentMethod: string;
  shippingMethod: string;
  promoCode?: string | null;
}): Promise<string> {
  const canonical = {
    items: [...input.items]
      .map((i) => ({
        p: i.productId,
        v: i.variantId,
        q: i.quantity,
        s: i.selectedSize || '',
        c: i.selectedColor || '',
      }))
      .sort((a, b) => `${a.p}:${a.v}:${a.s}:${a.c}`.localeCompare(`${b.p}:${b.v}:${b.s}:${b.c}`)),
    customer: {
      n: input.customer.fullName.toLowerCase(),
      p: input.customer.phone,
      e: (input.customer.email || '').toLowerCase(),
      z: input.customer.postalCode,
      cc: input.customer.countryCode,
    },
    pm: input.paymentMethod,
    sm: input.shippingMethod,
    pc: input.promoCode || '',
  };
  return sha256Hex(JSON.stringify(canonical));
}

export interface AuthoritativeOrderResult {
  ok: boolean;
  statusCode?: number;
  code?: string;
  error?: string;
  orderId?: string | null;
  orderNumber?: string;
  wasDuplicate?: boolean;
  conflict?: boolean;
  order?: Record<string, unknown>;
}

/**
 * Local atomic inventory deduction helper (dev/test mode when Supabase is not configured).
 * Runs inside an exclusive inventory lock to enforce identical overselling prevention
 * as PostgreSQL `FOR UPDATE` row locks.
 */
async function deductLocalInventoryAtomically(
  env: Env,
  items: VerifiedOrderItem[],
  orderNumber: string,
  actor?: { id?: string | null; role?: string },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const grouped = new Map<
    string,
    { productId: string; variantId: string | null; sku: string | null; productName: string; qty: number }
  >();
  for (const item of items) {
    const baseVariantId = item.variantId ? item.variantId.split('__')[0] : null;
    const key = getStockKey(item.productId, baseVariantId);
    const existing = grouped.get(key);
    if (existing) {
      existing.qty += item.quantity;
    } else {
      grouped.set(key, {
        productId: item.productId,
        variantId: baseVariantId,
        sku: item.sku || null,
        productName: item.productName,
        qty: item.quantity,
      });
    }
  }

  const entries = Array.from(grouped.values()).sort((a, b) =>
    `${a.productId}:${a.variantId || ''}`.localeCompare(`${b.productId}:${b.variantId || ''}`),
  );

  // Release ONLY verified-safe expired local reservations before checking free stock.
  // NEVER blindly expire an un-reconciled pending online payment or a paid/refunded order.
  const nowMs = Date.now();
  for (const res of runtimeState.stockReservations.values()) {
    if (res.status === 'reserved' && res.expiresAt < nowMs) {
      if (!isLocalReservationSafeToAutoExpire(res.orderNumber)) {
        continue;
      }
      res.status = 'expired';
      for (const rItem of res.items) {
        const k = getStockKey(rItem.productId, rItem.variantId);
        const bucket = runtimeState.stockLedger.get(k);
        if (bucket) {
          bucket.reserved = Math.max(0, bucket.reserved - rItem.quantity);
        }
        const prodBucket = runtimeState.stockLedger.get(rItem.productId);
        if (prodBucket && k !== rItem.productId) {
          prodBucket.reserved = Math.max(0, prodBucket.reserved - rItem.quantity);
        }
      }
    }
  }

  // First pass: validate ALL items have sufficient free stock (available - reserved >= qty)
  const resolvedLevels: Array<{
    entry: (typeof entries)[number];
    stockKey: string;
    available: number;
    reserved: number;
    tracked: boolean;
  }> = [];

  for (const entry of entries) {
    const prod = findLocalCatalogProduct(entry.productId);
    const override = runtimeState.inventoryOverrides.get(entry.productId);
    const variantKey = entry.variantId ? getStockKey(entry.productId, entry.variantId) : entry.productId;
    const variantBucket = runtimeState.stockLedger.get(variantKey);
    const prodBucket = runtimeState.stockLedger.get(entry.productId);

    let available: number | null = null;
    let reserved = 0;
    let stockKey = entry.productId;

    if (variantBucket) {
      available = variantBucket.available;
      reserved = variantBucket.reserved;
      stockKey = variantKey;
    } else if (prodBucket) {
      available = prodBucket.available;
      reserved = prodBucket.reserved;
      stockKey = entry.productId;
    } else if (typeof override?.stockQuantity === 'number') {
      available = override.stockQuantity as number;
      stockKey = entry.productId;
    } else if (typeof prod?.stockQuantity === 'number') {
      available = prod.stockQuantity;
      stockKey = entry.productId;
    }

    if (available !== null) {
      const free = available - reserved;
      if (free < entry.qty) {
        return {
          ok: false,
          message: `Only ${Math.max(0, free)} unit(s) of "${entry.productName}" are currently available.`,
        };
      }
      resolvedLevels.push({ entry, stockKey, available, reserved, tracked: true });
    } else {
      resolvedLevels.push({ entry, stockKey, available: 0, reserved: 0, tracked: false });
    }
  }

  // Second pass: commit deductions atomically
  for (const level of resolvedLevels) {
    if (!level.tracked) continue;
    const { entry, stockKey, available } = level;
    const nextQty = available - entry.qty;
    const existingBucket = runtimeState.stockLedger.get(stockKey) || {
      available,
      reserved: level.reserved,
      sold: 0,
      received: 0,
      damaged: 0,
      returned: 0,
    };
    existingBucket.available = nextQty;
    existingBucket.sold += entry.qty;
    runtimeState.stockLedger.set(stockKey, existingBucket);

    // Keep product-level override aligned when adjusting product-level or recomputing variant sum
    if (stockKey === entry.productId) {
      const prevOverride = runtimeState.inventoryOverrides.get(entry.productId);
      const prod = findLocalCatalogProduct(entry.productId);
      runtimeState.inventoryOverrides.set(entry.productId, {
        ...(prevOverride || {}),
        productId: entry.productId,
        stockQuantity: nextQty,
        lowStockThreshold: Number(prevOverride?.lowStockThreshold ?? prod?.lowStockThreshold ?? 10),
        availability: nextQty === 0 ? 'out_of_stock' : 'in_stock',
        updatedAt: new Date().toISOString(),
      });
    } else {
      // Recompute product total from tracked variant buckets without overwriting sibling variants
      let totalVariantAvail = 0;
      const prefix = `${entry.productId}::`;
      for (const [k, b] of runtimeState.stockLedger.entries()) {
        if (k.startsWith(prefix)) totalVariantAvail += b.available;
      }
      const prevOverride = runtimeState.inventoryOverrides.get(entry.productId);
      const prod = findLocalCatalogProduct(entry.productId);
      runtimeState.inventoryOverrides.set(entry.productId, {
        ...(prevOverride || {}),
        productId: entry.productId,
        stockQuantity: totalVariantAvail,
        lowStockThreshold: Number(prevOverride?.lowStockThreshold ?? prod?.lowStockThreshold ?? 10),
        availability: totalVariantAvail === 0 ? 'out_of_stock' : 'in_stock',
        updatedAt: new Date().toISOString(),
      });
    }

    await recordStockMovement(env, {
      productId: entry.productId,
      variantId: entry.variantId,
      sku: entry.sku,
      delta: -entry.qty,
      previousQty: available,
      newQty: nextQty,
      movementType: 'sale',
      reason: 'Order placed — atomic inventory deduction',
      referenceId: orderNumber,
      actorUserId: actor?.id || null,
      actorRole: actor?.role || 'system',
    });
  }

  return { ok: true };
}

/**
 * Single authoritative order creation path used by BOTH:
 *   - POST /api/orders (COD & Bank Transfer)
 *   - POST /api/payments/verify & Payment Webhooks (Razorpay / Stripe / Cashfree)
 *
 * Guarantees:
 *   - Exact parameter alignment with SQL `public.create_order_atomic` (Migration 0010)
 *   - Atomic persistence of `orders` + `order_items` + `idempotent_orders`
 *   - Atomic inventory deduction for COD/bank_transfer (`inventoryMode: 'deduct'`)
 *   - Never writes nonexistent columns (no `status` column on `public.orders`)
 *   - Never silently ignores Supabase errors or returns false 201 Created
 */
export async function createAuthoritativeOrder(
  env: Env,
  params: {
    order: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
    customer: {
      fullName?: string;
      email?: string;
      phone?: string;
      companyName?: string;
      gstOrTaxId?: string;
      deliveryInstructions?: string;
      houseBuilding?: string;
      streetArea?: string;
      landmark?: string;
      city?: string;
      state?: string;
      postalCode?: string;
      countryName?: string;
    };
    idempotencyKey?: string | null;
    requestHash?: string | null;
    inventoryMode: 'deduct' | 'none';
    guestAccessToken?: string;
  },
): Promise<AuthoritativeOrderResult> {
  const order = params.order;
  const orderNumber = String(order.orderNumber || '');
  const idempotencyKey = params.idempotencyKey?.trim() || null;
  const requestHash = params.requestHash?.trim() || null;
  const customer = params.customer || {};

  const deliveryAddress =
    [
      customer.houseBuilding,
      customer.streetArea,
      customer.landmark ? `Near ${customer.landmark}` : '',
      customer.city,
      customer.state,
      customer.postalCode,
      customer.countryName,
    ]
      .filter(Boolean)
      .join(', ')
      .slice(0, 600) || 'Address on file';

  const normalizedItems = params.items.map((item) => {
    const qty = Math.max(1, Math.floor(Number(item.quantity) || 1));
    const unitPrice = Math.max(0, Math.round(Number(item.unitPriceINR ?? item.unit_price_inr) || 0));
    const lineTotal = Math.max(
      0,
      Math.round(Number(item.lineTotalINR ?? item.line_total_inr) || unitPrice * qty),
    );
    return {
      productId: String(item.productId || item.product_id || 'unknown'),
      variantId: String(item.variantId || item.variant_id || 'default'),
      sku: item.sku ? String(item.sku) : null,
      productName: String(item.productName || item.product_name || 'Product'),
      variantLabel: String(item.variantLabel || item.variant_label || 'Standard'),
      sellingUnit: String(item.sellingUnit || item.selling_unit || 'per piece'),
      selectedSize: item.selectedSize ? String(item.selectedSize) : null,
      selectedColor: item.selectedColor ? String(item.selectedColor) : null,
      quantity: qty,
      unitPriceINR: unitPrice,
      lineTotalINR: lineTotal,
      attributesSnapshot:
        item.attributesSnapshot && typeof item.attributesSnapshot === 'object'
          ? (item.attributesSnapshot as Record<string, unknown>)
          : {},
    };
  });

  if (isSupabaseConfigured(env)) {
    const isUuid =
      typeof order.userId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(order.userId);

    const rpcRes = await supabaseAdminFetch(env, 'rpc/create_order_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_idempotency_key: idempotencyKey,
        p_request_hash: requestHash,
        p_order_number: orderNumber,
        p_user_id: isUuid ? order.userId : null,
        p_customer_name: String(customer.fullName || 'Customer'),
        p_customer_email: customer.email ? String(customer.email) : null,
        p_customer_phone: String(customer.phone || 'N/A'),
        p_company_name: customer.companyName ? String(customer.companyName) : null,
        p_gstin: customer.gstOrTaxId ? String(customer.gstOrTaxId) : null,
        p_delivery_address: deliveryAddress,
        p_delivery_instructions: customer.deliveryInstructions
          ? String(customer.deliveryInstructions)
          : null,
        p_payment_method: String(order.paymentMethod || 'cod'),
        p_payment_provider: order.paymentProvider ? String(order.paymentProvider) : null,
        p_payment_status: String(order.paymentStatus || 'pending'),
        p_fulfillment_status: String(order.fulfillmentStatus || 'pending'),
        p_shipping_method: order.shippingMethod ? String(order.shippingMethod) : null,
        p_shipping_label: order.shippingLabel ? String(order.shippingLabel) : null,
        p_promo_code: order.promoCode ? String(order.promoCode) : null,
        p_subtotal_inr: Math.max(0, Math.round(Number(order.subtotalINR) || 0)),
        p_discount_inr: Math.max(0, Math.round(Number(order.discountINR) || 0)),
        p_shipping_inr: Math.max(0, Math.round(Number(order.shippingINR) || 0)),
        p_total_inr: Math.max(0, Math.round(Number(order.totalINR) || 0)),
        p_gateway_order_id: order.gatewayOrderId ? String(order.gatewayOrderId) : null,
        p_gateway_payment_id: order.gatewayPaymentId ? String(order.gatewayPaymentId) : null,
        p_transaction_ref: order.transactionRef ? String(order.transactionRef) : null,
        p_guest_access_token_hash: order.guestAccessTokenHash
          ? String(order.guestAccessTokenHash)
          : null,
        p_payload: order,
        p_items: normalizedItems,
        p_inventory_mode: params.inventoryMode,
      }),
    });

    if (!rpcRes || !rpcRes.ok) {
      const inspected = await inspectSupabaseError(
        'create_order_atomic',
        rpcRes,
        'Unable to create order at this time. Please retry shortly.',
      );
      if (inspected.sentinel === 'INSUFFICIENT_STOCK') {
        return {
          ok: false,
          statusCode: 409,
          code: 'INSUFFICIENT_STOCK',
          error: 'One or more items in your order no longer have enough available stock.',
        };
      }
      if (inspected.sentinel === 'PRODUCT_NOT_FOUND') {
        return {
          ok: false,
          statusCode: 400,
          code: 'PRODUCT_NOT_FOUND',
          error: 'One or more products in your order could not be found.',
        };
      }
      return {
        ok: false,
        statusCode: 503,
        code: 'ORDER_PERSISTENCE_FAILED',
        error: inspected.safeMessage,
      };
    }

    const rows = (await rpcRes.json().catch(() => [])) as Array<{
      order_id?: string;
      order_number?: string;
      was_duplicate?: boolean;
      conflict?: boolean;
    }>;
    const row = Array.isArray(rows) ? rows[0] : rows;

    if (!row || !row.order_number) {
      return {
        ok: false,
        statusCode: 503,
        code: 'ORDER_PERSISTENCE_FAILED',
        error: 'Database did not confirm order creation.',
      };
    }

    if (row.conflict) {
      return {
        ok: false,
        statusCode: 409,
        code: 'IDEMPOTENCY_KEY_CONFLICT',
        conflict: true,
        error:
          'This Idempotency-Key was already used with a different order payload. Generate a new key for a new order.',
      };
    }

    if (row.was_duplicate) {
      const existing = await findOrderByNumber(env, row.order_number);
      return {
        ok: true,
        orderId: row.order_id || null,
        orderNumber: row.order_number,
        wasDuplicate: true,
        order: existing || { ...order, id: row.order_id, orderNumber: row.order_number },
      };
    }

    const persistedOrder = { ...order, id: row.order_id || null, orderNumber: row.order_number };
    upsertRuntimeOrder(persistedOrder);
    if (idempotencyKey && params.guestAccessToken) {
      runtimeState.idempotentOrders.set(idempotencyKey, {
        orderNumber: row.order_number,
        orderId: row.order_id || null,
        requestHash,
        guestAccessToken: params.guestAccessToken,
        createdAt: Date.now(),
      });
    }

    return {
      ok: true,
      orderId: row.order_id || null,
      orderNumber: row.order_number,
      wasDuplicate: false,
      order: persistedOrder,
    };
  }

  if (isProductionEnv(env)) {
    return {
      ok: false,
      statusCode: 503,
      code: 'PERSISTENCE_UNAVAILABLE',
      error: 'Database persistence is required to create orders in production.',
    };
  }

  // Local dev / automated test transactional lock path
  const lockKey = idempotencyKey ? `order_idem:${idempotencyKey}` : `order_write:global`;
  return withKeyLock(lockKey, async () => {
    if (idempotencyKey) {
      const existingIdemp = runtimeState.idempotentOrders.get(idempotencyKey);
      if (existingIdemp) {
        if (requestHash && existingIdemp.requestHash && existingIdemp.requestHash !== requestHash) {
          return {
            ok: false,
            statusCode: 409,
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            conflict: true,
            error:
              'This Idempotency-Key was already used with a different order payload. Generate a new key for a new order.',
          };
        }
        const existingOrder = runtimeState.orders.find(
          (o) => String(o.orderNumber) === existingIdemp.orderNumber,
        );
        return {
          ok: true,
          orderId: existingIdemp.orderId || null,
          orderNumber: existingIdemp.orderNumber,
          wasDuplicate: true,
          order: existingOrder || order,
        };
      }
    }

    const existingByNumber = runtimeState.orders.find((o) => String(o.orderNumber) === orderNumber);
    if (existingByNumber) {
      return {
        ok: true,
        orderId: (existingByNumber.id as string) || null,
        orderNumber,
        wasDuplicate: true,
        order: existingByNumber,
      };
    }

    if (params.inventoryMode === 'deduct') {
      const stockResult = await withKeyLock('inventory:global', async () =>
        deductLocalInventoryAtomically(env, params.items as unknown as VerifiedOrderItem[], orderNumber, {
          id: order.userId ? String(order.userId) : null,
          role: order.userId ? 'customer' : 'system',
        }),
      );
      if (!stockResult.ok) {
        return {
          ok: false,
          statusCode: 409,
          code: 'INSUFFICIENT_STOCK',
          error: stockResult.message,
        };
      }
    }

    const localId = `ord_${Date.now()}_${randomHex(4)}`;
    const persistedOrder = { ...order, id: localId, requestHash };
    upsertRuntimeOrder(persistedOrder);
    runtimeState.orderItems.set(orderNumber, normalizedItems);

    if (idempotencyKey) {
      runtimeState.idempotentOrders.set(idempotencyKey, {
        orderNumber,
        orderId: localId,
        requestHash,
        guestAccessToken: params.guestAccessToken,
        createdAt: Date.now(),
      });
    }

    return {
      ok: true,
      orderId: localId,
      orderNumber,
      wasDuplicate: false,
      order: persistedOrder,
    };
  });
}

/**
 * Authoritative PATCH update of an existing order in `public.orders`.
 * Writes ONLY real columns (never nonexistent `status` column!) and checks `res.ok`.
 */
export const ORDER_STALE_WRITE_CODE = 'ORDER_STALE_WRITE';
export const ORDER_STALE_WRITE_MESSAGE =
  'This order was changed by another operation. Reload the order and try again.';

export type AuthoritativeOrderUpdateResult = {
  ok: boolean;
  error?: string;
  /** true when the write was rejected because the row changed since the snapshot was loaded. */
  stale?: boolean;
  code?: string;
};

const MAX_ORDER_CAS_ATTEMPTS = 3;

/** Atomic compare-and-set filter: the row must still match the version the snapshot was loaded from. */
function buildOrderCasFilter(baseline: OrderBaseline): string {
  const parts: string[] = [];
  if (baseline.updatedAt) parts.push(`updated_at=eq.${encodeURIComponent(baseline.updatedAt)}`);
  // Belt and braces for any writer that does not bump updated_at: the money-bearing columns must also match.
  try {
    const pay = baseline.fields.paymentStatus ? JSON.parse(baseline.fields.paymentStatus) : null;
    if (typeof pay === 'string' && pay) parts.push(`payment_status=eq.${encodeURIComponent(pay)}`);
    const refunded = baseline.fields.refundedINR ? JSON.parse(baseline.fields.refundedINR) : null;
    if (typeof refunded === 'number' && Number.isFinite(refunded)) {
      parts.push(`refunded_inr=eq.${refunded}`);
    }
  } catch {
    /* an unparsable baseline simply contributes no extra conditions */
  }
  return parts.length ? `&${parts.join('&')}` : '';
}

function buildOrderPatchBody(order: Record<string, unknown>, updatedAtIso: string): string {
  const verifiedByUuid =
    typeof order.paymentVerifiedBy === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(order.paymentVerifiedBy)
      ? order.paymentVerifiedBy
      : null;
  // A5 / I1: refunded_inr is deliberately NOT written here. It is owned by the refund RPCs
  // (reserve/finalize_order_refund_atomic, record_webhook_refund_atomic); a Worker snapshot must never replace it.
  return JSON.stringify({
    fulfillment_status: String(order.fulfillmentStatus || 'pending'),
    payment_status: String(order.paymentStatus || 'pending'),
    payment_provider: order.paymentProvider ? String(order.paymentProvider) : null,
    gateway_order_id: order.gatewayOrderId ? String(order.gatewayOrderId) : null,
    gateway_payment_id: order.gatewayPaymentId ? String(order.gatewayPaymentId) : null,
    transaction_ref: order.transactionRef ? String(order.transactionRef) : null,
    courier_name: order.courierName ? String(order.courierName) : null,
    tracking_number: order.trackingNumber ? String(order.trackingNumber) : null,
    fulfillment_notes: order.fulfillmentNotes ? String(order.fulfillmentNotes) : null,
    dispute_status: order.disputeStatus ? String(order.disputeStatus) : 'none',
    payment_proof_key: order.paymentProofKey ? String(order.paymentProofKey) : null,
    payment_proof_uploaded_at: order.paymentProofUploadedAt
      ? String(order.paymentProofUploadedAt)
      : null,
    payment_verified_at: order.paymentVerifiedAt ? String(order.paymentVerifiedAt) : null,
    ...(verifiedByUuid ? { payment_verified_by: verifiedByUuid } : {}),
    payload: order,
    updated_at: updatedAtIso,
  });
}

export async function updateAuthoritativeOrder(
  env: Env,
  order: Record<string, unknown>,
): Promise<AuthoritativeOrderUpdateResult> {
  const orderNumber = String(order.orderNumber || '').trim();
  if (!orderNumber) return { ok: false, error: 'Missing orderNumber' };

  const nowIso = String(order.updatedAt || new Date().toISOString());

  if (isSupabaseConfigured(env)) {
    let snapshot: Record<string, unknown> = order;
    let baseline = readBaseline(order);

    if (!baseline) {
      // Unversioned snapshot: we cannot know what it was loaded from. Re-read now, never write a
      // refund-owned value, and never regress a paid/refunded state to a negative one.
      const fresh = await findOrderByNumber(env, orderNumber);
      if (!fresh) return { ok: false, code: 'ORDER_NOT_FOUND', error: 'Order record not found.' };
      baseline = readBaseline(fresh);
      if (!baseline) return { ok: false, error: 'Failed to update order record.' };
      snapshot = {
        ...order,
        paymentStatus: guardUnversionedPaymentStatus(fresh.paymentStatus, order.paymentStatus),
        refundedINR: fresh.refundedINR,
        ...(fresh.refundedSubunits !== undefined ? { refundedSubunits: fresh.refundedSubunits } : {}),
      };
      console.warn(
        JSON.stringify({ event: 'order_update_unversioned_snapshot', orderNumber }),
      );
    }

    for (let attempt = 0; attempt < MAX_ORDER_CAS_ATTEMPTS; attempt += 1) {
      const writeIso = nextUpdatedAtIso(nowIso, baseline.updatedAt);
      const toWrite: Record<string, unknown> = { ...snapshot, updatedAt: writeIso };

      const res = await supabaseAdminFetch(
        env,
        `orders?order_number=eq.${encodeURIComponent(orderNumber)}${buildOrderCasFilter(baseline)}&select=id`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: buildOrderPatchBody(toWrite, writeIso),
        },
      );

      if (!res || !res.ok) {
        const inspected = await inspectSupabaseError(
          'update_order',
          res,
          'Failed to update order record.',
        );
        return { ok: false, error: inspected.safeMessage };
      }

      const rows: unknown = await res.json().catch(() => null);
      if (!Array.isArray(rows)) {
        // Fail closed: we cannot prove the compare-and-set matched.
        return { ok: false, error: 'Failed to update order record.' };
      }
      if (rows.length > 0) {
        upsertRuntimeOrder(toWrite);
        return { ok: true };
      }

      // Zero rows: the row changed since this snapshot was loaded (or no longer exists).
      const fresh = await findOrderByNumber(env, orderNumber);
      if (!fresh) return { ok: false, code: 'ORDER_NOT_FOUND', error: 'Order record not found.' };
      const decision = mergeOntoFresh(fresh, toWrite, baseline);
      if (decision.kind === 'conflict') {
        console.warn(
          JSON.stringify({
            event: 'order_update_stale_write_rejected',
            orderNumber,
            conflictingKeys: decision.conflictingKeys,
          }),
        );
        return {
          ok: false,
          stale: true,
          code: ORDER_STALE_WRITE_CODE,
          error: ORDER_STALE_WRITE_MESSAGE,
        };
      }
      if (decision.ignoredRefundKeys.length > 0) {
        console.warn(
          JSON.stringify({
            event: 'order_update_refund_fields_not_written',
            orderNumber,
            keys: decision.ignoredRefundKeys,
          }),
        );
      }
      snapshot = decision.order;
      baseline = readBaseline(fresh) ?? baseline;
    }

    return {
      ok: false,
      stale: true,
      code: ORDER_STALE_WRITE_CODE,
      error: ORDER_STALE_WRITE_MESSAGE,
    };
  }

  if (isProductionEnv(env)) {
    return { ok: false, error: 'Database persistence is required in production.' };
  }

  upsertRuntimeOrder(order);
  return { ok: true };
}

function getRefundPaymentStatusRank(status: unknown): number {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized === 'refunded') return 3;
  if (normalized === 'partially_refunded') return 2;
  if (normalized === 'paid' || normalized === 'sandbox_paid') return 1;
  return 0;
}

/**
 * Sync non-column payload fields (refundedSubunits, returnRestockProcessed, returnCondition) after a
 * refund RPC has already committed `payment_status` and `refunded_inr` in PostgreSQL.
 * Reloading the authoritative row post-RPC prevents concurrent partial refunds from racing on a
 * stale pre-RPC `paymentStatus` baseline and triggering a false 409 ORDER_STALE_WRITE.
 */
export async function syncOrderSnapshotAfterRefund(
  env: Env,
  orderNumber: string,
  fallbackOrder: Record<string, unknown>,
  params: {
    paymentStatus: PaymentStatusValue;
    refundedINR: number;
    refundedSubunits: number;
    updatedAt: string;
    returnRestockProcessed?: boolean;
    returnCondition?: 'restockable' | 'damaged';
  },
): Promise<{
  res: AuthoritativeOrderUpdateResult;
  order: Record<string, unknown>;
}> {
  let baseOrder = fallbackOrder;
  if (isSupabaseConfigured(env)) {
    const freshAfterRpc = await findOrderByNumber(env, orderNumber);
    if (freshAfterRpc) {
      baseOrder = freshAfterRpc;
    }
  }

  const resolvedPaymentStatus =
    getRefundPaymentStatusRank(baseOrder.paymentStatus) >=
    getRefundPaymentStatusRank(params.paymentStatus)
      ? (String(baseOrder.paymentStatus) as PaymentStatusValue)
      : params.paymentStatus;

  const nextRefundedINR = Math.max(
    Number(baseOrder.refundedINR || 0),
    Number(params.refundedINR || 0),
  );
  const nextRefundedSubunits = Math.max(
    Number(baseOrder.refundedSubunits || 0),
    Number(params.refundedSubunits || 0),
  );

  const syncedOrder: Record<string, unknown> = {
    ...baseOrder,
    paymentStatus: resolvedPaymentStatus,
    refundedINR: nextRefundedINR,
    refundedSubunits: nextRefundedSubunits,
    updatedAt: params.updatedAt,
    ...(params.returnRestockProcessed !== undefined
      ? { returnRestockProcessed: params.returnRestockProcessed }
      : {}),
    ...(params.returnCondition !== undefined ? { returnCondition: params.returnCondition } : {}),
  };

  const res = await updateAuthoritativeOrder(env, syncedOrder);
  return { res, order: syncedOrder };
}

export async function applyOrderStockDelta(
  env: Env,
  rawItems: unknown,
  direction: -1 | 1,
  reason: string,
  orderNumber: string,
  actor?: { id?: string | null; role?: string },
  movementType?: StockMovementType,
): Promise<{ ok: boolean; error?: string }> {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return { ok: true };

  const resolvedMovementType: StockMovementType =
    movementType || (direction === -1 ? 'sale' : 'restock');

  const isUuid =
    typeof actor?.id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor.id);

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, unknown>;
    const productId = typeof item.productId === 'string' ? item.productId.trim() : '';
    const rawVariantId = typeof item.variantId === 'string' ? item.variantId.trim() : null;
    const variantId = rawVariantId ? rawVariantId.split('__')[0] : null;
    const sku = typeof item.sku === 'string' ? item.sku.trim() : null;
    const productName = typeof item.productName === 'string' ? item.productName : productId;
    const qty = Math.max(1, Math.floor(Number(item.quantity) || 1));
    if (!productId) continue;

    const delta = direction * qty;

    if (isSupabaseConfigured(env)) {
      const rpcRes = await supabaseAdminFetch(env, 'rpc/adjust_inventory_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_product_id: productId,
          p_variant_id: variantId,
          p_sku: sku,
          p_delta: delta,
          p_reason: reason,
          p_reference_id: orderNumber,
          p_actor_user_id: isUuid ? actor?.id : null,
          p_actor_role: actor?.role || 'system',
          p_movement_type: resolvedMovementType,
        }),
      });
      if (!rpcRes || !rpcRes.ok) {
        const inspected = await inspectSupabaseError(
          'adjust_inventory_atomic',
          rpcRes,
          'Inventory adjustment could not be completed.',
        );
        return { ok: false, error: inspected.safeMessage };
      }

      const rows = (await rpcRes.json().catch(() => [])) as Array<{
        ok?: boolean;
        previous_qty?: number | null;
        new_qty?: number | null;
        error_code?: string | null;
      }>;
      const resRow = Array.isArray(rows) ? rows[0] : rows;
      if (resRow && resRow.ok === false) {
        return {
          ok: false,
          error:
            resRow.error_code === 'INSUFFICIENT_STOCK'
              ? `Insufficient stock for ${productName} (available: ${resRow.previous_qty ?? 0}).`
              : `Inventory adjustment failed (${resRow.error_code || 'UNKNOWN'}).`,
        };
      }
      if (direction === -1 && typeof resRow?.new_qty === 'number' && resRow.new_qty <= 10) {
        const salesEmail =
          typeof runtimeState.businessSettings?.salesEmail === 'string'
            ? runtimeState.businessSettings.salesEmail
            : BUSINESS_CONFIG.emailPlaceholder;
        if (salesEmail && !salesEmail.includes('example.com')) {
          await sendLowStockAdminNotification(env, salesEmail, {
            productId,
            productName,
            sku,
            newQuantity: resRow.new_qty,
            threshold: 10,
            reason: `${reason} (${orderNumber})`,
          });
        }
      }
      continue;
    }

    // Local development / test fallback (isolated variant vs product tracking)
    const prod = findLocalCatalogProduct(productId);
    const variantKey = variantId ? getStockKey(productId, variantId) : productId;
    const hasVariantBucket = Boolean(variantId && runtimeState.stockLedger.has(variantKey));
    const stockKey = hasVariantBucket ? variantKey : productId;

    const prevBucket = runtimeState.stockLedger.get(stockKey);
    const prevOverride = runtimeState.inventoryOverrides.get(productId);
    const prevQty = prevBucket
      ? prevBucket.available
      : typeof prevOverride?.stockQuantity === 'number'
      ? (prevOverride.stockQuantity as number)
      : typeof prod?.stockQuantity === 'number'
      ? prod.stockQuantity
      : null;

    if (prevQty !== null) {
      const nextQty = prevQty + delta;
      if (nextQty < 0) {
        return {
          ok: false,
          error: `Insufficient stock for ${productName} (available: ${prevQty}).`,
        };
      }
      const bucket = prevBucket || {
        available: prevQty,
        reserved: 0,
        sold: 0,
        received: 0,
        damaged: 0,
        returned: 0,
      };
      bucket.available = nextQty;
      if (resolvedMovementType === 'sale' && delta < 0) bucket.sold += Math.abs(delta);
      if ((resolvedMovementType === 'restock' || resolvedMovementType === 'received') && delta > 0) {
        bucket.received += delta;
      }
      if (resolvedMovementType === 'return_restocked' && delta > 0) {
        bucket.returned += delta;
      }
      runtimeState.stockLedger.set(stockKey, bucket);

      if (stockKey === productId) {
        const threshold = Number(prevOverride?.lowStockThreshold ?? prod?.lowStockThreshold ?? 10);
        runtimeState.inventoryOverrides.set(productId, {
          ...(prevOverride || {}),
          productId,
          stockQuantity: nextQty,
          lowStockThreshold: threshold,
          availability: nextQty === 0 ? 'out_of_stock' : 'in_stock',
          updatedAt: new Date().toISOString(),
        });
        if (delta < 0 && prevQty > threshold && nextQty <= threshold) {
          const dayKey = new Date().toISOString().slice(0, 10);
          await dispatchAdminAlertPush(env, {
            event: 'admin_low_stock',
            referenceId: productId,
            productName: prod?.name || productId,
            eventKeySuffix: `${dayKey}:${nextQty}`,
          });
        }
      }

      await recordStockMovement(env, {
        productId,
        variantId,
        sku,
        delta,
        previousQty: prevQty,
        newQty: nextQty,
        movementType: resolvedMovementType,
        reason,
        referenceId: orderNumber,
        actorUserId: actor?.id || null,
        actorRole: actor?.role || 'system',
      });
    }
  }

  return { ok: true };
}

export function stripSensitiveOrderFields(order: Record<string, unknown>): Record<string, unknown> {
  const clone = { ...order };
  delete clone.guestAccessTokenHash;
  return clone;
}

function formatTrackedOrderResponse(order: Record<string, unknown>): Record<string, unknown> {
  const customerObj = (order.customer || {}) as Record<string, unknown>;
  const lockedCurrency = String(
    order.providerCurrency || order.presentmentCurrency || order.paymentCurrency || order.currency || 'INR',
  ).toUpperCase();
  const lockedSubunits =
    typeof order.providerAmountSubunits === 'number' && order.providerAmountSubunits > 0
      ? Math.round(order.providerAmountSubunits)
      : typeof order.presentmentAmountSubunits === 'number' && order.presentmentAmountSubunits > 0
      ? Math.round(order.presentmentAmountSubunits)
      : null;

  return {
    orderNumber: order.orderNumber,
    isGuestOrder: order.isGuestOrder !== false,
    status: order.status || 'order_placed',
    fulfillmentStatus: order.fulfillmentStatus || 'pending',
    paymentStatus: order.paymentStatus || 'pending',
    paymentMethod: order.paymentMethod || null,
    paymentProvider: order.paymentProvider || null,
    paymentLabel: order.paymentLabel || null,
    shippingLabel: order.shippingLabel || null,
    courierName: order.courierName || null,
    trackingNumber: order.trackingNumber || null,
    currency: lockedCurrency,
    presentmentCurrency: String(order.presentmentCurrency || lockedCurrency).toUpperCase(),
    presentmentAmountSubunits: lockedSubunits,
    providerCurrency: lockedCurrency,
    providerAmountSubunits: lockedSubunits,
    settlementCurrency: String(order.settlementCurrency || 'INR').toUpperCase(),
    settlementAmountSubunits:
      typeof order.settlementAmountSubunits === 'number'
        ? Math.round(order.settlementAmountSubunits)
        : Math.round((Number(order.totalINR) || 0) * 100),
    fxRateUsed:
      typeof order.fxRateUsed === 'number'
        ? order.fxRateUsed
        : typeof order.fxRate === 'number'
        ? order.fxRate
        : 1,
    fxRateSource: order.fxRateSource || null,
    fxRateTimestamp: order.fxRateTimestamp || null,
    paymentProofKey: order.paymentProofKey || null,
    paymentProofUploadedAt: order.paymentProofUploadedAt || null,
    disputeStatus: order.disputeStatus || 'none',
    items: Array.isArray(order.items) ? order.items : [],
    subtotalINR: Number(order.subtotalINR) || 0,
    discountINR: Number(order.discountINR) || 0,
    shippingINR: order.shippingINR === null ? null : Number(order.shippingINR) || 0,
    taxINR: Number(order.taxINR) || 0,
    totalINR: Number(order.totalINR) || 0,
    refundedINR: Number(order.refundedINR) || 0,
    customerName: typeof customerObj.fullName === 'string' ? customerObj.fullName : '',
    deliveryDestination: {
      houseBuilding: typeof customerObj.houseBuilding === 'string' ? customerObj.houseBuilding : '',
      streetArea: typeof customerObj.streetArea === 'string' ? customerObj.streetArea : '',
      landmark: typeof customerObj.landmark === 'string' ? customerObj.landmark : '',
      city: typeof customerObj.city === 'string' ? customerObj.city : '',
      state: typeof customerObj.state === 'string' ? customerObj.state : '',
      postalCode: typeof customerObj.postalCode === 'string' ? customerObj.postalCode : '',
      country:
        typeof customerObj.countryName === 'string'
          ? customerObj.countryName
          : typeof customerObj.country === 'string'
          ? customerObj.country
          : '',
      deliveryInstructions:
        typeof customerObj.deliveryInstructions === 'string'
          ? customerObj.deliveryInstructions
          : '',
    },
    createdAt: order.createdAt || null,
    updatedAt: order.updatedAt || order.createdAt || null,
  };
}

/**
 * Authoritative DB-first order lookup (never returns stale Worker isolate memory when Supabase is configured).
 */
export async function findOrderByNumber(
  env: Env,
  orderNumber: string,
): Promise<Record<string, unknown> | null> {
  if (isSupabaseConfigured(env)) {
    const supaRes = await supabaseAdminFetch(
      env,
      `orders?order_number=eq.${encodeURIComponent(orderNumber)}&select=id,order_number,user_id,payment_method,payment_provider,payment_status,fulfillment_status,refunded_inr,total_inr,currency,payment_currency,provider_currency,provider_amount_subunits,settlement_currency,settlement_amount_subunits,fx_rate,fx_rate_source,fx_rate_timestamp,payment_proof_key,payment_proof_uploaded_at,payment_verified_at,dispute_status,return_restock_processed,return_condition,gateway_order_id,gateway_payment_id,transaction_ref,courier_name,tracking_number,fulfillment_notes,guest_access_token_hash,created_at,updated_at,payload&limit=1`,
      { method: 'GET' },
    );
    if (supaRes && supaRes.ok) {
      const rows = (await supaRes.json()) as Array<Record<string, unknown>>;
      const row = rows[0];
      if (!row) return null;
      const payload = (row.payload && typeof row.payload === 'object'
        ? row.payload
        : {}) as Record<string, unknown>;
      // A5: record the row version this snapshot was built from (see worker/lib/orderConcurrency.ts).
      return attachBaseline({
        ...payload,
        id: row.id,
        orderNumber: row.order_number || payload.orderNumber,
        userId: row.user_id ?? payload.userId ?? null,
        paymentMethod: row.payment_method || payload.paymentMethod,
        paymentProvider: row.payment_provider || payload.paymentProvider,
        paymentStatus: row.payment_status || payload.paymentStatus,
        fulfillmentStatus: row.fulfillment_status || payload.fulfillmentStatus,
        refundedINR: Number(row.refunded_inr ?? payload.refundedINR ?? 0),
        totalINR: Number(row.total_inr ?? payload.totalINR ?? 0),
        currency: row.currency || payload.currency || 'INR',
        paymentCurrency: row.payment_currency || payload.paymentCurrency || row.currency || 'INR',
        providerCurrency: row.provider_currency || payload.providerCurrency || row.currency || 'INR',
        providerAmountSubunits:
          typeof row.provider_amount_subunits === 'number'
            ? row.provider_amount_subunits
            : payload.providerAmountSubunits,
        settlementCurrency: row.settlement_currency || payload.settlementCurrency || 'INR',
        settlementAmountSubunits:
          typeof row.settlement_amount_subunits === 'number'
            ? row.settlement_amount_subunits
            : payload.settlementAmountSubunits,
        fxRate: typeof row.fx_rate === 'number' ? row.fx_rate : Number(payload.fxRate ?? 1),
        fxRateUsed: typeof row.fx_rate === 'number' ? row.fx_rate : Number(payload.fxRateUsed ?? payload.fxRate ?? 1),
        fxRateSource: row.fx_rate_source || payload.fxRateSource,
        fxRateTimestamp: row.fx_rate_timestamp || payload.fxRateTimestamp,
        paymentProofKey: row.payment_proof_key ?? payload.paymentProofKey ?? null,
        paymentProofUploadedAt:
          row.payment_proof_uploaded_at ?? payload.paymentProofUploadedAt ?? null,
        paymentVerifiedAt: row.payment_verified_at ?? payload.paymentVerifiedAt ?? null,
        disputeStatus: row.dispute_status || payload.disputeStatus || 'none',
        returnRestockProcessed: Boolean(
          row.return_restock_processed ?? payload.returnRestockProcessed ?? false,
        ),
        returnCondition: row.return_condition ?? payload.returnCondition ?? null,
        gatewayOrderId: row.gateway_order_id ?? payload.gatewayOrderId,
        gatewayPaymentId: row.gateway_payment_id ?? payload.gatewayPaymentId,
        transactionRef: row.transaction_ref ?? payload.transactionRef,
        courierName: row.courier_name ?? payload.courierName,
        trackingNumber: row.tracking_number ?? payload.trackingNumber,
        fulfillmentNotes: row.fulfillment_notes ?? payload.fulfillmentNotes,
        guestAccessTokenHash: row.guest_access_token_hash ?? payload.guestAccessTokenHash,
        createdAt: row.created_at || payload.createdAt,
        updatedAt: row.updated_at || payload.updatedAt,
      }, row.updated_at);
    }
    return null;
  }

  return runtimeState.orders.find((o) => String(o.orderNumber) === orderNumber) || null;
}

type ReturnInspectionResult =
  | {
      ok: true;
      restocked: boolean;
      restockedUnits: number;
      damagedUnits: number;
      remainingQty: number;
      fullyProcessed: boolean;
    }
  | { ok: false; status: number; code: string; error: string };

const RETURN_ELIGIBLE_FULFILLMENT_STATUSES = new Set([
  'shipped',
  'delivered',
  'failed_delivery',
  'returned',
]);

function validateOrderEligibleForReturn(
  existing: Record<string, unknown>,
): { ok: true } | { ok: false; status: number; code: string; error: string } {
  const fulfillment = String(existing.fulfillmentStatus || '').trim().toLowerCase();
  const payment = String(existing.paymentStatus || '').trim().toLowerCase();

  if (fulfillment === 'cancelled') {
    return {
      ok: false,
      status: 409,
      code: 'RETURN_INVALID_ORDER_STATE',
      error: 'Cancelled orders cannot be return-restocked because stock is already handled during cancellation.',
    };
  }
  if (!RETURN_ELIGIBLE_FULFILLMENT_STATUSES.has(fulfillment)) {
    return {
      ok: false,
      status: 409,
      code: 'RETURN_INVALID_ORDER_STATE',
      error: `Return inspection is only permitted for shipped, delivered, failed_delivery, or returned orders (current status: "${fulfillment || 'unknown'}").`,
    };
  }
  if (payment === 'failed') {
    return {
      ok: false,
      status: 409,
      code: 'RETURN_INVALID_ORDER_STATE',
      error: 'Orders with failed payment status cannot be return-restocked.',
    };
  }
  return { ok: true };
}

async function buildRazorpayRefundIdempotencyHeader(seed: string): Promise<string> {
  const trimmed = seed.trim();
  if (/^[A-Za-z0-9_-]{10,36}$/.test(trimmed)) {
    return trimmed;
  }
  const digest = await sha256Hex(trimmed);
  return `rfnd_${digest.slice(0, 27)}`;
}

async function executeIdempotentReturnInspection(
  env: Env,
  params: {
    orderNumber: string;
    existing: Record<string, unknown>;
    condition: 'restockable' | 'damaged';
    reason: string;
    items?: Array<Record<string, unknown>>;
    actor?: { id?: string | null; role?: string };
  },
): Promise<ReturnInspectionResult> {
  const { orderNumber, existing, condition, reason, items, actor } = params;

  const eligibility = validateOrderEligibleForReturn(existing);
  if (!eligibility.ok) {
    return eligibility;
  }

  if (Array.isArray(items) && items.length > 0) {
    const orderLines = Array.isArray(existing.items)
      ? (existing.items as Array<Record<string, unknown>>)
      : [];
    for (const rawItem of items) {
      const rQty = rawItem.restockedQty;
      const dQty = rawItem.damagedQty;
      const qQty = rawItem.quantity;
      if (
        (rQty !== undefined && (!Number.isFinite(Number(rQty)) || Number(rQty) < 0)) ||
        (dQty !== undefined && (!Number.isFinite(Number(dQty)) || Number(dQty) < 0)) ||
        (qQty !== undefined && (!Number.isFinite(Number(qQty)) || Number(qQty) < 0))
      ) {
        return {
          ok: false,
          status: 400,
          code: 'RETURN_INVALID_QTY',
          error: 'Return restock and damaged quantities must be non-negative.',
        };
      }
      const reqProd = String(rawItem.productId || '').trim();
      const reqVar = rawItem.variantId ? String(rawItem.variantId).trim() : '';
      if (!reqProd) {
        return {
          ok: false,
          status: 400,
          code: 'RETURN_ITEM_NOT_IN_ORDER',
          error: 'One or more return items do not match this order.',
        };
      }
      const lineMatch = orderLines.find(
        (li) =>
          String(li.productId || '').trim() === reqProd &&
          (reqVar ? String(li.variantId || '').trim() === reqVar : true),
      );
      if (!lineMatch) {
        return {
          ok: false,
          status: 400,
          code: 'RETURN_ITEM_NOT_IN_ORDER',
          error: 'One or more return items do not match this order.',
        };
      }
    }
  }

  if (isSupabaseConfigured(env)) {
    const isUuid =
      typeof actor?.id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor.id);

    const rpcRes = await supabaseAdminFetch(env, 'rpc/approve_return_restock_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_order_number: orderNumber,
        p_condition: condition,
        p_reason: reason,
        p_actor_user_id: isUuid ? actor?.id : null,
        p_actor_role: actor?.role || 'admin',
        p_items: Array.isArray(items) && items.length > 0 ? items : null,
      }),
    });

    if (!rpcRes || !rpcRes.ok) {
      const inspected = await inspectSupabaseError(
        'approve_return_restock_atomic',
        rpcRes,
        'Failed to process return inspection.',
      );
      if (inspected.sentinel === 'RETURN_INVALID_ORDER_STATE') {
        return {
          ok: false,
          status: 409,
          code: 'RETURN_INVALID_ORDER_STATE',
          error: 'Order state is not eligible for return inspection or restocking.',
        };
      }
      if (inspected.sentinel === 'RETURN_ALREADY_PROCESSED') {
        return {
          ok: false,
          status: 409,
          code: 'RETURN_ALREADY_PROCESSED',
          error: 'Return restock has already been completed for this order.',
        };
      }
      if (inspected.sentinel === 'RETURN_INVALID_QTY') {
        return {
          ok: false,
          status: 400,
          code: 'RETURN_INVALID_QTY',
          error: 'Return inspection quantities must be non-negative integers.',
        };
      }
      if (inspected.sentinel === 'RETURN_VARIANT_REQUIRED') {
        return {
          ok: false,
          status: 400,
          code: 'RETURN_VARIANT_REQUIRED',
          error: 'Specify variantId when inspecting products that have multiple variants in this order.',
        };
      }
      if (inspected.sentinel === 'RETURN_QTY_EXCEEDS_REMAINING') {
        return {
          ok: false,
          status: 400,
          code: 'RETURN_QTY_EXCEEDS_REMAINING',
          error: 'Requested return inspection quantity exceeds remaining uninspected order units.',
        };
      }
      if (inspected.sentinel === 'RETURN_ITEM_NOT_IN_ORDER') {
        return {
          ok: false,
          status: 400,
          code: 'RETURN_ITEM_NOT_IN_ORDER',
          error: 'One or more requested items or variants do not belong to this order.',
        };
      }
      if (inspected.sentinel === 'ORDER_NOT_FOUND') {
        return {
          ok: false,
          status: 404,
          code: 'ORDER_NOT_FOUND',
          error: 'Order not found.',
        };
      }
      return {
        ok: false,
        status: 503,
        code: 'RETURN_INSPECTION_FAILED',
        error: inspected.safeMessage,
      };
    }

    const payload = (await rpcRes.json().catch(() => null)) as
      | {
          ok?: boolean;
          restockedUnits?: number;
          damagedUnits?: number;
          remainingQty?: number;
          fullyProcessed?: boolean;
        }
      | null;

    const restockedUnits = Math.max(0, Number(payload?.restockedUnits || 0));
    const damagedUnits = Math.max(0, Number(payload?.damagedUnits || 0));
    const remainingQty = Math.max(0, Number(payload?.remainingQty || 0));
    const fullyProcessed = Boolean(payload?.fullyProcessed ?? remainingQty === 0);

    return {
      ok: true,
      restocked: restockedUnits > 0,
      restockedUnits,
      damagedUnits,
      remainingQty,
      fullyProcessed,
    };
  }

  // Local / Vitest fallback guarded by per-order lock
  return withKeyLock(`return_restock:${orderNumber}`, async () => {
    if (existing.returnRestockProcessed === true) {
      return {
        ok: false as const,
        status: 409,
        code: 'RETURN_ALREADY_PROCESSED',
        error: 'Return restock has already been completed for this order.',
      };
    }

    const orderItems = Array.isArray(existing.items)
      ? (existing.items as Array<Record<string, unknown>>)
      : [];
    if (orderItems.length === 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'NO_ORDER_ITEMS',
        error: 'No order items found to inspect.',
      };
    }

    // Initialize local per-item return ledger if missing
    let activeLedger = runtimeState.returnRestocks.get(orderNumber);
    if (!activeLedger) {
      const itemMap = new Map<
        string,
        {
          productId: string;
          variantId: string;
          sku: string | null;
          productName: string;
          orderedQty: number;
          restockedQty: number;
          damagedQty: number;
        }
      >();
      for (const rawItem of orderItems) {
        const productId = String(rawItem.productId || '').trim();
        if (!productId) continue;
        const baseVid = rawItem.variantId ? String(rawItem.variantId).trim().split('__')[0] : '';
        const key = `${productId}::${baseVid}`;
        const qty = Math.max(1, Math.floor(Number(rawItem.quantity) || 1));
        const prev = itemMap.get(key);
        if (prev) {
          prev.orderedQty += qty;
        } else {
          itemMap.set(key, {
            productId,
            variantId: baseVid,
            sku: typeof rawItem.sku === 'string' ? rawItem.sku : null,
            productName: typeof rawItem.productName === 'string' ? rawItem.productName : productId,
            orderedQty: qty,
            restockedQty: 0,
            damagedQty: 0,
          });
        }
      }
      activeLedger = {
        orderNumber,
        items: Array.from(itemMap.values()).map((entry) => ({
          productId: entry.productId,
          variantId: entry.variantId,
          orderedQty: entry.orderedQty,
          restockedQty: entry.restockedQty,
          damagedQty: entry.damagedQty,
          lastCondition: null,
        })),
        updatedAt: new Date().toISOString(),
      };
      runtimeState.returnRestocks.set(orderNumber, activeLedger);
    }

    let restockedUnits = 0;
    let damagedUnits = 0;
    let processedCount = 0;

    if (Array.isArray(items) && items.length > 0) {
      // Validate ALL requested item rows before applying any mutations
      const planned: Array<{
        entry: (typeof activeLedger.items)[number];
        restockAdd: number;
        damagedAdd: number;
      }> = [];

      for (const reqItem of items) {
        if (!reqItem || typeof reqItem !== 'object') continue;
        const pid = String(reqItem.productId || reqItem.product_id || '').trim();
        const vid = String(reqItem.variantId || reqItem.variant_id || '')
          .trim()
          .split('__')[0];

        const hasExplicitSplit =
          reqItem.restockedQty !== undefined ||
          reqItem.restocked_qty !== undefined ||
          reqItem.damagedQty !== undefined ||
          reqItem.damaged_qty !== undefined;
        let restockAdd = 0;
        let damagedAdd = 0;

        if (hasExplicitSplit) {
          const rawRestock = Number(reqItem.restockedQty ?? reqItem.restocked_qty ?? 0);
          const rawDamaged = Number(reqItem.damagedQty ?? reqItem.damaged_qty ?? 0);
          if (!Number.isFinite(rawRestock) || !Number.isFinite(rawDamaged) || rawRestock < 0 || rawDamaged < 0) {
            return {
              ok: false as const,
              status: 400,
              code: 'RETURN_INVALID_QTY',
              error: 'Return inspection quantities must be non-negative integers.',
            };
          }
          restockAdd = Math.floor(rawRestock);
          damagedAdd = Math.floor(rawDamaged);
        } else {
          const rawQty = Number(reqItem.quantity ?? 0);
          if (!Number.isFinite(rawQty) || rawQty < 0) {
            return {
              ok: false as const,
              status: 400,
              code: 'RETURN_INVALID_QTY',
              error: 'Return inspection quantity must be a non-negative integer.',
            };
          }
          const qty = Math.floor(rawQty);
          const itemCond =
            typeof reqItem.condition === 'string' && reqItem.condition.toLowerCase() === 'damaged'
              ? 'damaged'
              : condition;
          if (itemCond === 'damaged') damagedAdd = qty;
          else restockAdd = qty;
        }

        if (restockAdd + damagedAdd <= 0) continue;

        let target: (typeof activeLedger.items)[number] | undefined;
        if (vid !== '') {
          // Strict variant match when variantId is supplied — never fall back to a different variant
          target = activeLedger.items.find((i) => i.productId === pid && i.variantId === vid);
        } else {
          const productMatches = activeLedger.items.filter((i) => i.productId === pid);
          if (productMatches.length > 1) {
            return {
              ok: false as const,
              status: 400,
              code: 'RETURN_VARIANT_REQUIRED',
              error: `Product "${pid}" has multiple variants in this order; specify variantId.`,
            };
          }
          target = productMatches[0];
        }
        if (!target) {
          return {
            ok: false as const,
            status: 400,
            code: 'RETURN_ITEM_NOT_IN_ORDER',
            error: `Item "${pid}"${vid ? ` (variant "${vid}")` : ''} does not belong to this order.`,
          };
        }

        const alreadyPlanned = planned
          .filter((p) => p.entry === target)
          .reduce((s, p) => s + p.restockAdd + p.damagedAdd, 0);
        const remaining = target.orderedQty - target.restockedQty - target.damagedQty - alreadyPlanned;
        if (restockAdd + damagedAdd > remaining) {
          return {
            ok: false as const,
            status: 400,
            code: 'RETURN_QTY_EXCEEDS_REMAINING',
            error: `Requested return quantity (${restockAdd + damagedAdd}) exceeds remaining units (${Math.max(0, remaining)}) for ${target.productId}.`,
          };
        }

        planned.push({ entry: target, restockAdd, damagedAdd });
      }

      if (planned.length === 0) {
        return {
          ok: false as const,
          status: 400,
          code: 'INVALID_RETURN_ITEMS',
          error: 'Provide positive quantities for at least one order item.',
        };
      }

      for (const plan of planned) {
        const sourceMeta = orderItems.find(
          (i) =>
            String(i.productId || '') === plan.entry.productId &&
            (plan.entry.variantId === '' || String(i.variantId || '').startsWith(plan.entry.variantId)),
        );
        if (plan.restockAdd > 0) {
          const deltaRes = await applyOrderStockDelta(
            env,
            [
              {
                productId: plan.entry.productId,
                variantId: plan.entry.variantId || undefined,
                sku: sourceMeta?.sku,
                productName: sourceMeta?.productName || plan.entry.productId,
                quantity: plan.restockAdd,
              },
            ],
            1,
            reason,
            orderNumber,
            actor,
            'return_restocked',
          );
          if (!deltaRes.ok) {
            return {
              ok: false as const,
              status: 500,
              code: 'RESTOCK_FAILED',
              error: deltaRes.error || 'Failed to restock returned items.',
            };
          }
          plan.entry.restockedQty += plan.restockAdd;
          restockedUnits += plan.restockAdd;
        }
        if (plan.damagedAdd > 0) {
          const stockKey = getStockKey(plan.entry.productId, plan.entry.variantId || null);
          const bucket = runtimeState.stockLedger.get(stockKey);
          if (bucket) {
            bucket.damaged += plan.damagedAdd;
            bucket.returned += plan.damagedAdd;
          }
          await recordStockMovement(env, {
            productId: plan.entry.productId,
            variantId: plan.entry.variantId || null,
            sku: typeof sourceMeta?.sku === 'string' ? sourceMeta.sku : null,
            delta: 0,
            previousQty: bucket?.available ?? 0,
            newQty: bucket?.available ?? 0,
            movementType: 'damaged',
            reason,
            referenceId: orderNumber,
            actorUserId: actor?.id || null,
            actorRole: actor?.role || 'admin',
          });
          plan.entry.damagedQty += plan.damagedAdd;
          damagedUnits += plan.damagedAdd;
        }
        plan.entry.lastCondition =
          plan.damagedAdd > 0 && plan.restockAdd === 0 ? 'damaged' : 'restockable';
        processedCount += 1;
      }
    } else {
      for (const entry of activeLedger.items) {
        const remaining = entry.orderedQty - entry.restockedQty - entry.damagedQty;
        if (remaining <= 0) continue;
        const sourceMeta = orderItems.find(
          (i) =>
            String(i.productId || '') === entry.productId &&
            (entry.variantId === '' || String(i.variantId || '').startsWith(entry.variantId)),
        );
        if (condition === 'restockable') {
          const deltaRes = await applyOrderStockDelta(
            env,
            [
              {
                productId: entry.productId,
                variantId: entry.variantId || undefined,
                sku: sourceMeta?.sku,
                productName: sourceMeta?.productName || entry.productId,
                quantity: remaining,
              },
            ],
            1,
            reason,
            orderNumber,
            actor,
            'return_restocked',
          );
          if (!deltaRes.ok) {
            return {
              ok: false as const,
              status: 500,
              code: 'RESTOCK_FAILED',
              error: deltaRes.error || 'Failed to restock returned items.',
            };
          }
          entry.restockedQty += remaining;
          restockedUnits += remaining;
        } else {
          const stockKey = getStockKey(entry.productId, entry.variantId || null);
          const bucket = runtimeState.stockLedger.get(stockKey);
          if (bucket) {
            bucket.damaged += remaining;
            bucket.returned += remaining;
          }
          await recordStockMovement(env, {
            productId: entry.productId,
            variantId: entry.variantId || null,
            sku: typeof sourceMeta?.sku === 'string' ? sourceMeta.sku : null,
            delta: 0,
            previousQty: bucket?.available ?? 0,
            newQty: bucket?.available ?? 0,
            movementType: 'damaged',
            reason,
            referenceId: orderNumber,
            actorUserId: actor?.id || null,
            actorRole: actor?.role || 'admin',
          });
          entry.damagedQty += remaining;
          damagedUnits += remaining;
        }
        entry.lastCondition = condition;
        processedCount += 1;
      }
    }

    if (processedCount === 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'RETURN_ALREADY_PROCESSED',
        error: 'Return restock has already been completed for this order.',
      };
    }

    activeLedger.updatedAt = new Date().toISOString();
    const remainingQty = activeLedger.items.reduce(
      (sum, item) => sum + Math.max(0, item.orderedQty - item.restockedQty - item.damagedQty),
      0,
    );

    return {
      ok: true as const,
      restocked: restockedUnits > 0,
      restockedUnits,
      damagedUnits,
      remainingQty,
      fullyProcessed: remainingQty === 0,
    };
  });
}

export async function handleOrderRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // 0. Authoritative Server-Side Order Quote (recalculates prices, stock, MOQ, shipping, GST)
  if (pathname === '/api/orders/quote' && request.method === 'POST') {
    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'order_quote',
      limit: 40,
      windowSeconds: 60,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 65_536);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const rawItems = Array.isArray(body.items) ? body.items : [];
    const countryCode =
      typeof body.countryCode === 'string' && body.countryCode.trim()
        ? body.countryCode.trim().toUpperCase().slice(0, 6)
        : 'IN';
    const shippingMethod =
      typeof body.shippingMethod === 'string' ? body.shippingMethod.trim() : 'domestic_standard';
    const promoCode = typeof body.promoCode === 'string' ? body.promoCode : '';

    const priced = await validateAndPriceOrderItems(env, rawItems, {
      shippingMethod,
      countryCode,
      promoCode,
    });
    if (!priced.ok) {
      return jsonError(priced.message, priced.status, priced.code);
    }

    const requestedCurrencyRaw = body.currency;
    let presentmentCurrency: SupportedCurrencyCode = 'INR';
    if (requestedCurrencyRaw !== undefined && requestedCurrencyRaw !== null && requestedCurrencyRaw !== '') {
      if (typeof requestedCurrencyRaw !== 'string' || !isSupportedCurrency(requestedCurrencyRaw)) {
        return jsonError(
          `Unsupported quote currency "${String(requestedCurrencyRaw)}".`,
          400,
          'UNSUPPORTED_CURRENCY',
        );
      }
      presentmentCurrency = requestedCurrencyRaw.trim().toUpperCase() as SupportedCurrencyCode;
    }

    const fxLookup = await resolveFxRateForCurrency(env, presentmentCurrency, { isIndicative: true });
    const presentmentTotalSubunits = fxLookup.ok
      ? presentmentCurrency === 'INR'
        ? majorToMinorUnits(priced.totalINR, 'INR')
        : convertInrMajorToCurrencyMinor(priced.totalINR, presentmentCurrency, fxLookup.quote.rate)
      : majorToMinorUnits(priced.totalINR, 'INR');
    const effectivePresentmentCurrency: SupportedCurrencyCode = fxLookup.ok ? presentmentCurrency : 'INR';

    await loadPersistedGatewayPrefs(env);
    const gatewayConfig = detectGatewayConfig(env);
    const codEnabled = isCodEnabled(env);
    const codMaxOrderINR = BUSINESS_CONFIG.paymentSettings.codMaxOrderINR;
    const isIndia = countryCode === 'IN';
    let codAvailableForOrder = codEnabled && isIndia && priced.totalINR <= codMaxOrderINR;
    let codUnavailableReason: string | null = null;

    if (!codEnabled) {
      codAvailableForOrder = false;
      codUnavailableReason = 'Cash on Delivery is currently disabled.';
    } else if (!isIndia) {
      codAvailableForOrder = false;
      codUnavailableReason = 'Cash on Delivery is available only for domestic India orders.';
    } else if (priced.totalINR > codMaxOrderINR) {
      codAvailableForOrder = false;
      codUnavailableReason = `Cash on Delivery is available for orders up to ₹${codMaxOrderINR.toLocaleString('en-IN')}.`;
    }

    return jsonResponse({
      ok: true,
      items: priced.items,
      pricing: {
        catalogCurrency: 'INR',
        subtotalINR: priced.subtotalINR,
        volumeSavingsINR: priced.volumeSavingsINR,
        discountINR: priced.discountINR,
        promoCode: priced.promoCode,
        shippingMethod: priced.shippingMethod,
        shippingLabel: priced.shippingLabel,
        shippingINR: priced.shippingINR,
        taxRatePercent: priced.taxRatePercent,
        taxINR: priced.taxINR,
        totalINR: priced.totalINR,
        presentmentCurrency: effectivePresentmentCurrency,
        presentmentTotalSubunits,
        formattedPayableAmount: formatCurrencyMinorUnits(
          presentmentTotalSubunits,
          effectivePresentmentCurrency,
        ),
        fxRate: fxLookup.ok ? fxLookup.quote.rate : 1,
        fxRateSource: fxLookup.ok ? fxLookup.quote.source : 'catalog-base',
        fxRateTimestamp: fxLookup.ok ? fxLookup.quote.timestamp : new Date().toISOString(),
        isIndicative: effectivePresentmentCurrency !== 'INR',
        fxUnavailableReason: fxLookup.ok ? null : fxLookup.error,
      },
      paymentAvailability: {
        isDomesticIndia: isIndia,
        codEnabled,
        codAvailableForOrder,
        codUnavailableReason,
        codMaxOrderINR,
        paymentMode: gatewayConfig.paymentMode,
        paymentEnvironment: gatewayConfig.paymentEnvironment,
        livePaymentsEnabled: gatewayConfig.livePaymentsEnabled,
        testCheckoutAllowed: gatewayConfig.testCheckoutAllowed,
        onlinePaymentsConfigured: gatewayConfig.onlinePaymentsConfigured,
        onlinePaymentsAvailable: gatewayConfig.onlinePaymentsAvailable,
        internationalOnlinePaymentsConfigured: gatewayConfig.internationalOnlinePaymentsConfigured,
        activeOnlineProvider: gatewayConfig.onlinePaymentsConfigured
          ? gatewayConfig.activeProvider
          : null,
        configError: gatewayConfig.configError,
        capabilities: gatewayConfig.capabilities,
      },
    });
  }

  // 1. Protected Guest Order Lookup via JSON Body (never puts token in URL)
  if (pathname === '/api/orders/lookup' && request.method === 'POST') {
    const parsed = await parseJsonBody<{ orderNumber?: unknown; accessToken?: unknown }>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const orderNumber =
      typeof parsed.data.orderNumber === 'string' ? parsed.data.orderNumber.trim() : '';
    const accessToken =
      typeof parsed.data.accessToken === 'string' ? parsed.data.accessToken.trim() : '';
    const hasAuthHeader = Boolean(request.headers.get('authorization')?.startsWith('Bearer '));

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'order_lookup',
      limit: 15,
      windowSeconds: 300,
      identifier: orderNumber || null,
      identifierLimit: 10,
      lockoutThreshold: 20,
      lockoutSeconds: 900,
    });
    if (rateLimited) return rateLimited;

    if (!orderNumber) {
      return jsonError('Order reference number is required.', 400, 'MISSING_ORDER_NUMBER');
    }

    if (!accessToken && !hasAuthHeader) {
      return jsonError(
        'A valid order access code or account sign-in is required to view order details.',
        401,
        'ORDER_ACCESS_REQUIRED',
      );
    }

    const order = await findOrderByNumber(env, orderNumber);
    if (!order) {
      return jsonError('Order not found. Please verify your order reference.', 404, 'ORDER_NOT_FOUND');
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
        'Invalid order access code or unauthorized account for this order.',
        403,
        'ORDER_ACCESS_FORBIDDEN',
      );
    }

    let authoritativeOrder = order;
    const orderProv = String(order.paymentProvider || '').trim().toLowerCase();
    if (
      String(order.paymentStatus || '').toLowerCase() === 'pending' &&
      ONLINE_GATEWAY_PROVIDERS.has(orderProv) &&
      String(order.gatewayOrderId || '').trim()
    ) {
      try {
        const rec = await reconcileSinglePendingOrder(env, order, { allowAbandon: false });
        authoritativeOrder = rec.order;
      } catch {
        // Best-effort live recovery; fall back to persisted order state
      }
    }

    return jsonResponse(formatTrackedOrderResponse(authoritativeOrder));
  }

  // 2. Authoritative Server-Side Order Creation (Atomic DB Idempotency + Stock Locking)
  if (pathname === '/api/orders' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 131_072);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const rawCustomer =
      body.customer && typeof body.customer === 'object'
        ? (body.customer as Record<string, unknown>)
        : null;
    const idEmail = typeof rawCustomer?.email === 'string' ? rawCustomer.email.trim() : '';
    const idPhone =
      typeof rawCustomer?.phone === 'string' ? normalizePhoneDigits(rawCustomer.phone) : '';

    const rawIdempotencyKey =
      request.headers.get('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    const idempotencyKey = rawIdempotencyKey ? rawIdempotencyKey.slice(0, 128) : '';

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'order_create',
      limit: 30,
      windowSeconds: 300,
      identifier: idEmail || idPhone || null,
      identifierLimit: 25,
    });
    if (rateLimited) return rateLimited;

    const verifiedCustomer = await verifySupabaseCustomerJwt(request, env);
    if (!verifiedCustomer) {
      const turnstile = await verifyTurnstileToken(request, env, body.turnstileToken);
      if (!turnstile.ok) return turnstile.response;
    }

    // 2a. Server-side validation of legal terms acceptance & customer delivery address
    const acceptedTerms = body.acceptedTerms === true;
    const marketingConsent = body.marketingConsent === true;
    const orderPolicyVersion =
      typeof body.policyVersion === 'string' && body.policyVersion.trim()
        ? body.policyVersion.trim().slice(0, 40)
        : LEGAL_POLICY_VERSION;
    if (!acceptedTerms) {
      return jsonError(
        'Please agree to the Terms and Conditions and Privacy Policy before placing your order.',
        400,
        'ORDER_TERMS_REQUIRED',
      );
    }

    const customerValidation = validateCustomerAddress(body.customer);
    if (!customerValidation.ok) {
      return jsonResponse(
        {
          error: customerValidation.message,
          code: 'VALIDATION_ERROR',
          fieldErrors: customerValidation.fieldErrors,
        },
        400,
      );
    }
    const customer = customerValidation.customer;
    const isIndia = customer.countryCode === 'IN';

    // 2b. Authoritative server-side catalog & price verification
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const shippingMethod =
      typeof body.shippingMethod === 'string'
        ? body.shippingMethod.trim()
        : isIndia
        ? 'domestic_standard'
        : 'international_quote';
    const promoCode = typeof body.promoCode === 'string' ? body.promoCode : '';

    const priced = await validateAndPriceOrderItems(env, rawItems, {
      shippingMethod,
      countryCode: customer.countryCode,
      promoCode,
    });
    if (!priced.ok) {
      return jsonError(priced.message, priced.status, priced.code);
    }

    // 2c. Payment method validation
    const requestedMethod = (
      typeof body.paymentMethod === 'string' ? body.paymentMethod.trim().toLowerCase() : 'cod'
    ) as PaymentMethodKey;
    const gatewayConfig = detectGatewayConfig(env);

    let paymentProvider: 'cod' | 'bank_transfer' = 'cod';
    let paymentLabel = 'Cash on Delivery (Pay upon delivery)';
    let orderStatus: 'order_placed' | 'export_enquiry_logged' = 'order_placed';

    if (ONLINE_PAYMENT_METHODS.has(requestedMethod)) {
      if (!gatewayConfig.onlinePaymentsConfigured) {
        return jsonError(
          'Online payment gateway setup is pending. Please select Cash on Delivery or configure a live payment gateway.',
          503,
          'PAYMENT_SETUP_PENDING',
        );
      }
      return jsonError(
        'Online payments must be initialized and verified through /api/payments/create-order and /api/payments/verify.',
        400,
        'ONLINE_PAYMENT_REQUIRED',
      );
    } else if (requestedMethod === 'cod') {
      if (!isCodEnabled(env)) {
        return jsonError(
          'Cash on Delivery is currently disabled. Checkout payment setup is pending.',
          503,
          'PAYMENT_METHOD_UNAVAILABLE',
        );
      }
      if (!isIndia) {
        return jsonError(
          'Cash on Delivery is available only for domestic India deliveries. International orders can be logged as an export quote enquiry.',
          400,
          'COD_DOMESTIC_ONLY',
        );
      }
      if (priced.totalINR > BUSINESS_CONFIG.paymentSettings.codMaxOrderINR) {
        return jsonError(
          `Cash on Delivery is limited to orders up to ₹${BUSINESS_CONFIG.paymentSettings.codMaxOrderINR.toLocaleString('en-IN')}. Please request a wholesale quote or bank transfer invoice.`,
          400,
          'COD_LIMIT_EXCEEDED',
        );
      }
      paymentProvider = 'cod';
      paymentLabel = 'Cash on Delivery (Pay upon delivery)';
      orderStatus = 'order_placed';
    } else if (requestedMethod === 'bank_transfer') {
      if (isIndia && !areBankTransferDetailsConfigured()) {
        return jsonError(
          'Direct bank transfer details are not configured yet. Please select Cash on Delivery or online payment.',
          503,
          'BANK_TRANSFER_UNAVAILABLE',
        );
      }
      paymentProvider = 'bank_transfer';
      orderStatus = isIndia ? 'order_placed' : 'export_enquiry_logged';
      paymentLabel = isIndia
        ? 'Bank Transfer (NEFT / RTGS — Verification Pending)'
        : 'International Export Quote & Proforma Invoice Pending';
    } else {
      return jsonError('Unsupported payment method.', 400, 'UNSUPPORTED_PAYMENT_METHOD');
    }

    // 2d. Compute deterministic request hash for atomic idempotency conflict detection
    const requestHash = await computeOrderRequestHash({
      items: priced.items,
      customer,
      paymentMethod: requestedMethod,
      shippingMethod: priced.shippingMethod,
      promoCode: priced.promoCode,
    });

    const orderNumber = generateUniqueOrderNumber();
    const guestAccessToken = randomHex(32);
    const guestAccessTokenHash = await sha256Hex(guestAccessToken);
    const now = new Date().toISOString();

    const rawReqCurrency =
      typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : 'INR';
    const presentmentCurrency: SupportedCurrencyCode = isIndia
      ? 'INR'
      : isSupportedCurrency(rawReqCurrency)
      ? rawReqCurrency
      : 'INR';
    const baseAmountSubunits = majorToMinorUnits(priced.totalINR, 'INR');
    let presentmentAmountSubunits = baseAmountSubunits;
    let fxRateUsed = 1;
    let fxRateSource = 'base-inr';
    let fxRateTimestamp = now;

    if (presentmentCurrency !== 'INR') {
      const fx = await resolveFxRateForCurrency(env, presentmentCurrency);
      if (fx.ok) {
        fxRateUsed = fx.quote.rate;
        fxRateSource = fx.quote.source;
        fxRateTimestamp = fx.quote.timestamp;
        presentmentAmountSubunits = convertInrMajorToCurrencyMinor(
          priced.totalINR,
          presentmentCurrency,
          fx.quote.rate,
        );
      } else {
        return jsonError(fx.error, 503, fx.code);
      }
    }

    const currency = presentmentCurrency;
    const billingAddress =
      body.billingAddress && typeof body.billingAddress === 'object'
        ? (body.billingAddress as Record<string, unknown>)
        : null;
    const orderNotes =
      typeof body.orderNotes === 'string' ? body.orderNotes.trim().slice(0, 600) : '';
    const verifiedUserId = verifiedCustomer ? verifiedCustomer.id : null;
    const isGuestOrder = !verifiedUserId;

    const record: Record<string, unknown> = {
      orderNumber,
      guestAccessTokenHash,
      isGuestOrder,
      userId: verifiedUserId,
      createdAt: now,
      updatedAt: now,
      status: orderStatus,
      fulfillmentStatus: 'pending' as FulfillmentStatusValue,
      paymentStatus: 'pending' as PaymentStatusValue,
      paymentProvider,
      paymentMethod: requestedMethod,
      paymentLabel,
      currency,
      paymentCurrency: presentmentCurrency,
      presentmentCurrency,
      presentmentAmountSubunits,
      providerCurrency: presentmentCurrency,
      providerAmountSubunits: presentmentAmountSubunits,
      baseAmountINR: priced.totalINR,
      baseAmountSubunits,
      fxRateUsed,
      fxRateSource,
      fxRateTimestamp,
      settlementCurrency: 'INR',
      disputeStatus: 'none',
      billingAddress,
      items: priced.items,
      customer,
      shippingMethod: priced.shippingMethod,
      shippingLabel: priced.shippingLabel,
      orderNotes,
      subtotalINR: priced.subtotalINR,
      volumeSavingsINR: priced.volumeSavingsINR,
      discountINR: priced.discountINR,
      promoCode: priced.promoCode,
      shippingINR: priced.shippingINR,
      taxINR: priced.taxINR,
      totalINR: priced.totalINR,
      refundedINR: 0,
    };

    // 2e. Single atomic persistence call: checks idempotency + payload hash + locks & deducts stock + inserts order & order_items
    const inventoryMode: 'deduct' | 'none' =
      orderStatus === 'export_enquiry_logged' ? 'none' : 'deduct';

    const persisted = await createAuthoritativeOrder(env, {
      order: record,
      items: priced.items as unknown as Array<Record<string, unknown>>,
      customer,
      idempotencyKey: idempotencyKey || null,
      requestHash,
      inventoryMode,
      guestAccessToken,
    });

    if (!persisted.ok) {
      return jsonError(
        persisted.error || 'Could not create order. Please try again.',
        persisted.statusCode || 503,
        persisted.code || 'ORDER_PERSISTENCE_FAILED',
      );
    }

    if (persisted.wasDuplicate) {
      const memIdemp = idempotencyKey ? runtimeState.idempotentOrders.get(idempotencyKey) : undefined;
      return jsonResponse(
        {
          ok: true,
          idempotentReplay: true,
          orderNumber: persisted.orderNumber,
          guestAccessToken: memIdemp?.guestAccessToken,
          order: stripSensitiveOrderFields(persisted.order || record),
        },
        200,
      );
    }

    // 2f. Record initial pending payment attempt in `public.payments` ledger for complete traceability
    await upsertPaymentLedger(env, {
      orderId: persisted.orderId || null,
      orderNumber: persisted.orderNumber || orderNumber,
      provider: paymentProvider,
      gatewayOrderId: persisted.orderNumber || orderNumber,
      amountSubunits: presentmentAmountSubunits,
      currency: presentmentCurrency,
      status: 'pending',
      rawMeta: {
        paymentMethod: requestedMethod,
        isIndia,
        baseAmountINR: priced.totalINR,
        fxRateUsed,
        fxRateSource,
      },
    });

    await recordOrderEvent(env, {
      orderNumber: persisted.orderNumber || orderNumber,
      eventType: 'order_created',
      title: `Order placed via ${paymentProvider.toUpperCase()}`,
      details: {
        paymentMethod: requestedMethod,
        totalINR: priced.totalINR,
        itemCount: priced.items.length,
      },
      actorUserId: verifiedUserId,
      actorRole: verifiedUserId ? 'customer' : 'system',
    });

    await recordAuditLog(env, {
      actorRole: 'system',
      action: 'guest_order_created',
      entityType: 'order',
      entityId: persisted.orderNumber || orderNumber,
      changes: {
        paymentMethod: requestedMethod,
        paymentStatus: 'pending',
        fulfillmentStatus: 'pending',
        itemCount: priced.items.length,
        totalINR: priced.totalINR,
      },
    });

    if (customer.email) {
      const trackingUrl = buildPublicTrackingUrl(env, persisted.orderNumber || orderNumber);
      await sendOrderNotification(env, 'order_received', customer.email, {
        orderNumber: persisted.orderNumber || orderNumber,
        customerName: customer.fullName,
        totalINR: priced.totalINR,
        presentmentCurrency,
        presentmentAmountSubunits,
        trackingUrl,
      });
    }

    const createdOrderNum = persisted.orderNumber || orderNumber;
    await recordCustomerConsent(env, {
      userId: verifiedUserId,
      email: customer.email || null,
      referenceId: createdOrderNum,
      category: 'order_terms_acknowledgement',
      status: 'granted',
      policyVersion: orderPolicyVersion,
      source: 'checkout',
      metadata: {
        paymentMethod: requestedMethod,
        isGuestOrder: !verifiedUserId,
      },
    });
    if (marketingConsent) {
      await recordCustomerConsent(env, {
        userId: verifiedUserId,
        email: customer.email || null,
        referenceId: createdOrderNum,
        category: 'marketing_communications',
        status: 'granted',
        policyVersion: orderPolicyVersion,
        source: 'checkout',
        metadata: { isGuestOrder: !verifiedUserId },
      });
    }

    await dispatchCustomerOrderPush(env, {
      event: 'order_placed',
      userId: verifiedUserId,
      orderNumber: createdOrderNum,
    });
    await dispatchAdminAlertPush(env, {
      event: 'admin_new_order',
      orderNumber: createdOrderNum,
      paymentMethod: requestedMethod,
      provider: paymentProvider,
    });
    if (requestedMethod === 'bank_transfer') {
      await dispatchAdminAlertPush(env, {
        event: 'admin_manual_verification',
        orderNumber: createdOrderNum,
        paymentMethod: requestedMethod,
        provider: paymentProvider,
      });
    }

    return jsonResponse(
      {
        ok: true,
        idempotentReplay: false,
        orderNumber: persisted.orderNumber || orderNumber,
        guestAccessToken,
        order: stripSensitiveOrderFields(persisted.order || record),
      },
      201,
    );
  }

  // 3. Secure Order Tracking Status (requires X-Order-Token header or Bearer JWT; NEVER reads ?token= from URL)
  if (pathname.startsWith('/api/orders/') && request.method === 'GET') {
    const decodedOrderNumber = safeDecodeURIComponent(pathname.slice('/api/orders/'.length));
    const orderNumber = decodedOrderNumber ? decodedOrderNumber.trim() : '';
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'order_get',
      limit: 25,
      windowSeconds: 300,
      identifier: orderNumber,
      identifierLimit: 15,
    });
    if (rateLimited) return rateLimited;

    const providedGuestToken = request.headers.get('x-order-token')?.trim() || '';
    const hasAuthHeader = Boolean(request.headers.get('authorization')?.startsWith('Bearer '));

    if (!providedGuestToken && !hasAuthHeader) {
      return jsonError(
        'Order access token (via X-Order-Token header or POST /api/orders/lookup) or account authentication is required.',
        401,
        'ORDER_ACCESS_REQUIRED',
      );
    }

    const order = await findOrderByNumber(env, orderNumber);
    if (!order) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    let authorized = false;

    if (hasAuthHeader) {
      const adminGuard = await requireAdmin(request, env);
      if (adminGuard.authorized) {
        authorized = true;
      }
    }

    if (!authorized && providedGuestToken && typeof order.guestAccessTokenHash === 'string') {
      const providedHash = await sha256Hex(providedGuestToken);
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
        'Invalid order access token or unauthorized account for this order.',
        403,
        'ORDER_ACCESS_FORBIDDEN',
      );
    }

    let authoritativeOrder = order;
    const orderProv = String(order.paymentProvider || '').trim().toLowerCase();
    if (
      String(order.paymentStatus || '').toLowerCase() === 'pending' &&
      ONLINE_GATEWAY_PROVIDERS.has(orderProv) &&
      String(order.gatewayOrderId || '').trim()
    ) {
      try {
        const rec = await reconcileSinglePendingOrder(env, order, { allowAbandon: false });
        authoritativeOrder = rec.order;
      } catch {
        // Best-effort live recovery; fall back to persisted order state
      }
    }

    return jsonResponse(formatTrackedOrderResponse(authoritativeOrder));
  }

  // 4. Admin list orders with server-side pagination, search, and filters (`orders:manage`)
  if (pathname === '/api/admin/orders' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'orders:manage');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset, q } = parsePaginationParams(url, 25, 100);
    const status = (url.searchParams.get('status') || '').trim().toLowerCase();
    const paymentStatus = (url.searchParams.get('paymentStatus') || '').trim().toLowerCase();
    const from = (url.searchParams.get('from') || '').trim();
    const to = (url.searchParams.get('to') || '').trim();

    if (isSupabaseConfigured(env)) {
      const filters: string[] = [];
      if (status && VALID_FULFILLMENT_STATUSES.has(status as FulfillmentStatusValue)) {
        filters.push(`fulfillment_status=eq.${encodeURIComponent(status)}`);
      }
      if (paymentStatus && VALID_PAYMENT_STATUSES.has(paymentStatus as PaymentStatusValue)) {
        filters.push(`payment_status=eq.${encodeURIComponent(paymentStatus)}`);
      }
      if (from && !Number.isNaN(new Date(from).getTime())) {
        filters.push(`created_at=gte.${encodeURIComponent(new Date(from).toISOString())}`);
      }
      if (to && !Number.isNaN(new Date(to).getTime())) {
        filters.push(`created_at=lte.${encodeURIComponent(new Date(to).toISOString())}`);
      }
      if (q) {
        const orFilter = buildPostgrestOrIlikeFilter(
          ['order_number', 'customer_name', 'customer_email', 'customer_phone'],
          q,
        );
        if (orFilter) filters.push(orFilter);
      }

      const query = [
        ...filters,
        'select=id,order_number,payment_status,fulfillment_status,refunded_inr,courier_name,tracking_number,payload',
        'order=updated_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');

      const supaRes = await supabaseAdminFetch(env, `orders?${query}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });
      if (!supaRes || !supaRes.ok) {
        return jsonError('Could not load orders from database.', 503, 'ORDERS_FETCH_FAILED');
      }
      const rows = (await supaRes.json()) as Array<{
        id?: string;
        order_number?: string;
        payment_status?: string;
        fulfillment_status?: string;
        refunded_inr?: number;
        courier_name?: string | null;
        tracking_number?: string | null;
        payload?: Record<string, unknown>;
      }>;
      const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
      const orders = rows
        .map((r) => {
          if (!r.payload) return null;
          return stripSensitiveOrderFields({
            ...r.payload,
            id: r.id,
            orderNumber: r.order_number || r.payload.orderNumber,
            paymentStatus: r.payment_status || r.payload.paymentStatus,
            fulfillmentStatus: r.fulfillment_status || r.payload.fulfillmentStatus,
            refundedINR: Number(r.refunded_inr ?? r.payload.refundedINR ?? 0),
            courierName: r.courier_name ?? r.payload.courierName,
            trackingNumber: r.tracking_number ?? r.payload.trackingNumber,
          });
        })
        .filter((p): p is Record<string, unknown> => Boolean(p));
      return jsonResponse({
        orders,
        pagination: buildPaginationMeta(page, limit, total),
        source: 'supabase',
      });
    }

    let list = runtimeState.orders;
    if (status && VALID_FULFILLMENT_STATUSES.has(status as FulfillmentStatusValue)) {
      list = list.filter((o) => String(o.fulfillmentStatus || 'pending') === status);
    }
    if (paymentStatus && VALID_PAYMENT_STATUSES.has(paymentStatus as PaymentStatusValue)) {
      list = list.filter((o) => String(o.paymentStatus || 'pending') === paymentStatus);
    }
    if (q) {
      const qLower = q.toLowerCase();
      list = list.filter((o) => {
        const c = (o.customer || {}) as Record<string, unknown>;
        return (
          String(o.orderNumber || '').toLowerCase().includes(qLower) ||
          String(c.fullName || '').toLowerCase().includes(qLower) ||
          String(c.email || '').toLowerCase().includes(qLower) ||
          String(c.phone || '').toLowerCase().includes(qLower)
        );
      });
    }

    return jsonResponse({
      orders: list.slice(offset, offset + limit).map(stripSensitiveOrderFields),
      pagination: buildPaginationMeta(page, limit, list.length),
      source: 'worker-memory',
    });
  }

  // 4b. Admin Bulk Fulfillment Status Update (`orders:manage`)
  if (pathname === '/api/admin/orders/bulk-status' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'orders:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{ orderNumbers?: unknown; fulfillmentStatus?: unknown }>(
      request,
    );
    if (!parsed.ok) return parsed.response;

    const targetStatus =
      typeof parsed.data.fulfillmentStatus === 'string' ? parsed.data.fulfillmentStatus.trim() : '';
    if (!VALID_FULFILLMENT_STATUSES.has(targetStatus as FulfillmentStatusValue)) {
      return jsonError('Invalid fulfillment status.', 400, 'INVALID_FULFILLMENT_STATUS');
    }

    const orderNumbers = Array.from(
      new Set(
        (Array.isArray(parsed.data.orderNumbers) ? parsed.data.orderNumbers : [])
          .filter((n): n is string => typeof n === 'string' && n.trim().length > 0)
          .map((n) => n.trim().slice(0, 60)),
      ),
    ).slice(0, 50);

    if (orderNumbers.length === 0) {
      return jsonError('Select at least one order.', 400, 'EMPTY_ORDER_NUMBERS');
    }

    let updatedCount = 0;
    const failedOrders: string[] = [];
    for (const orderNumber of orderNumbers) {
      const existing = await findOrderByNumber(env, orderNumber);
      if (!existing) continue;
      const prevStatus = String(existing.fulfillmentStatus || 'pending');
      if (prevStatus === targetStatus) continue;
      if (!isFulfillmentTransitionAllowed(prevStatus, targetStatus)) {
        failedOrders.push(orderNumber);
        continue;
      }

      const nowIso = new Date().toISOString();
      const willRestockOnCancel =
        targetStatus === 'cancelled' &&
        PRE_DISPATCH_STATUSES.has(prevStatus) &&
        !shouldReleaseReservationInsteadOfRestock(existing) &&
        !existing.cancellationRestockedAt;

      const updated: Record<string, unknown> = {
        ...existing,
        fulfillmentStatus: targetStatus,
        ...(willRestockOnCancel ? { cancellationRestockedAt: nowIso } : {}),
        updatedAt: nowIso,
      };
      const persisted = await updateAuthoritativeOrder(env, updated);
      if (!persisted.ok) {
        failedOrders.push(orderNumber);
        continue;
      }

      // Safely release reservation for unpaid online orders, or restock once for paid/COD pre-dispatch orders
      if (targetStatus === 'cancelled' && PRE_DISPATCH_STATUSES.has(prevStatus)) {
        if (shouldReleaseReservationInsteadOfRestock(existing)) {
          const gwOrderId = String(existing.gatewayOrderId || '').trim();
          if (gwOrderId) {
            await releaseStockReservationForPayment(env, gwOrderId, 'Unpaid online order cancelled in bulk');
          }
        } else if (willRestockOnCancel) {
          await applyOrderStockDelta(
            env,
            existing.items,
            1,
            'Unshipped order cancelled — stock restocked',
            orderNumber,
            { id: guard.actor.id, role: guard.actor.role },
            'restock',
          );
        }
      }

      await recordOrderEvent(env, {
        orderNumber,
        eventType: 'status_changed',
        title: `Bulk status update: ${prevStatus} → ${targetStatus}`,
        details: { from: prevStatus, to: targetStatus, bulk: true },
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
      });

      const customerObj = (updated.customer || {}) as Record<string, unknown>;
      const recipient = String(customerObj.email || '');
      const customerName = String(customerObj.fullName || 'Customer');
      if (recipient) {
        if (targetStatus === 'shipped') {
          await sendOrderNotification(env, 'order_shipped', recipient, {
            orderNumber,
            customerName,
            totalINR: Number(updated.totalINR) || 0,
            courierName: String(updated.courierName || ''),
            trackingNumber: String(updated.trackingNumber || ''),
          });
        } else if (targetStatus === 'delivered') {
          await sendOrderNotification(env, 'order_delivered', recipient, {
            orderNumber,
            customerName,
            totalINR: Number(updated.totalINR) || 0,
          });
        } else if (targetStatus === 'cancelled') {
          await sendOrderNotification(env, 'order_cancelled', recipient, {
            orderNumber,
            customerName,
            totalINR: Number(updated.totalINR) || 0,
          });
        }
      }

      const bulkOwnerId = typeof updated.userId === 'string' ? updated.userId : null;
      if (targetStatus === 'confirmed') {
        await dispatchCustomerOrderPush(env, {
          event: 'order_accepted',
          userId: bulkOwnerId,
          orderNumber,
          eventKeySuffix: 'bulk_confirmed',
        });
      } else if (targetStatus === 'packed') {
        await dispatchCustomerOrderPush(env, {
          event: 'order_processing',
          userId: bulkOwnerId,
          orderNumber,
          eventKeySuffix: 'bulk_packed',
        });
      } else if (targetStatus === 'shipped') {
        await dispatchCustomerOrderPush(env, {
          event: 'order_shipped',
          userId: bulkOwnerId,
          orderNumber,
          courierName: String(updated.courierName || ''),
          eventKeySuffix: String(updated.trackingNumber || 'bulk_shipped'),
        });
      } else if (targetStatus === 'delivered') {
        await dispatchCustomerOrderPush(env, {
          event: 'order_delivered',
          userId: bulkOwnerId,
          orderNumber,
          eventKeySuffix: 'bulk_delivered',
        });
      } else if (targetStatus === 'cancelled') {
        await dispatchCustomerOrderPush(env, {
          event: 'order_cancelled',
          userId: bulkOwnerId,
          orderNumber,
          eventKeySuffix: 'bulk_cancelled',
        });
      }

      updatedCount += 1;
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'orders_bulk_status_updated',
      entityType: 'order',
      entityId: `bulk:${updatedCount}`,
      changes: { targetStatus, updatedCount, failedOrders, orderNumbers: orderNumbers.slice(0, 20) },
    });

    return jsonResponse({
      ok: failedOrders.length === 0,
      updatedCount,
      failedOrders,
      fulfillmentStatus: targetStatus,
    });
  }

  // 4c. Admin Order Details: Timeline Events + Internal Notes + Refunds + Payment Ledger (`orders:manage`)
  if (
    pathname.startsWith('/api/admin/orders/') &&
    pathname.endsWith('/details') &&
    request.method === 'GET'
  ) {
    const guard = await requireAdmin(request, env, 'orders:manage');
    if (!guard.authorized) return guard.response;

    const decodedOrderNumber = safeDecodeURIComponent(
      pathname.slice('/api/admin/orders/'.length, -'/details'.length),
    );
    const orderNumber = decodedOrderNumber ? decodedOrderNumber.trim() : '';
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }

    const order = await findOrderByNumber(env, orderNumber);
    if (!order) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    let events = runtimeState.orderEvents.filter((e) => e.orderNumber === orderNumber);
    let notes = runtimeState.orderNotes.filter((n) => n.orderNumber === orderNumber);
    let refunds = runtimeState.orderRefunds.filter(
      (r) => r.orderNumber === orderNumber && r.status !== 'merged',
    );
    let disputes = runtimeState.paymentDisputes.filter((d) => d.orderNumber === orderNumber);
    const payments = await listPaymentsForOrder(
      env,
      orderNumber,
      typeof order.id === 'string' ? order.id : null,
    );

    if (isSupabaseConfigured(env)) {
      const [evRes, noteRes, refRes, dispRes] = await Promise.all([
        supabaseAdminFetch(
          env,
          `order_events?order_number=eq.${encodeURIComponent(orderNumber)}&select=*&order=created_at.desc&limit=100`,
          { method: 'GET' },
        ),
        supabaseAdminFetch(
          env,
          `order_notes?order_number=eq.${encodeURIComponent(orderNumber)}&select=*&order=created_at.desc&limit=100`,
          { method: 'GET' },
        ),
        supabaseAdminFetch(
          env,
          `order_refunds?order_number=eq.${encodeURIComponent(orderNumber)}&select=*&order=created_at.desc&limit=50`,
          { method: 'GET' },
        ),
        supabaseAdminFetch(
          env,
          `payment_disputes?order_number=eq.${encodeURIComponent(orderNumber)}&select=*&order=created_at.desc&limit=50`,
          { method: 'GET' },
        ),
      ]);

      if (evRes && evRes.ok) {
        const rows = (await evRes.json()) as Record<string, unknown>[];
        events = rows.map((r) => ({
          id: String(r.id),
          orderNumber: String(r.order_number),
          eventType: String(r.event_type),
          title: String(r.title),
          details: (r.details || {}) as Record<string, unknown>,
          actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
          actorRole: String(r.actor_role || 'system'),
          createdAt: String(r.created_at),
        }));
      }
      if (noteRes && noteRes.ok) {
        const rows = (await noteRes.json()) as Record<string, unknown>[];
        notes = rows.map((r) => ({
          id: String(r.id),
          orderNumber: String(r.order_number),
          note: String(r.note),
          actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
          actorEmail: r.actor_email ? String(r.actor_email) : null,
          createdAt: String(r.created_at),
        }));
      }
      if (refRes && refRes.ok) {
        const rows = (await refRes.json()) as Record<string, unknown>[];
        refunds = rows.map((r) => ({
          id: String(r.id),
          orderNumber: String(r.order_number),
          provider: String(r.provider),
          gatewayRefundId: r.gateway_refund_id ? String(r.gateway_refund_id) : null,
          amountINR: Number(r.amount_inr) || 0,
          refundCurrency: r.refund_currency ? String(r.refund_currency) : 'INR',
          refundAmountSubunits:
            typeof r.refund_amount_subunits === 'number'
              ? r.refund_amount_subunits
              : Math.round((Number(r.amount_inr) || 0) * 100),
          idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : null,
          reason: String(r.reason || ''),
          status: (r.status as OrderRefundRecord['status']) || 'processed',
          errorMessage: r.error_message ? String(r.error_message) : null,
          actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
          createdAt: String(r.created_at),
          updatedAt: r.updated_at ? String(r.updated_at) : String(r.created_at),
        }));
      }
      if (dispRes && dispRes.ok) {
        const rows = (await dispRes.json()) as Record<string, unknown>[];
        disputes = rows.map((r) => ({
          id: String(r.id),
          orderId: r.order_id ? String(r.order_id) : null,
          orderNumber: String(r.order_number || orderNumber),
          provider: String(r.provider || ''),
          providerDisputeId: String(r.provider_dispute_id || ''),
          gatewayPaymentId: r.gateway_payment_id ? String(r.gateway_payment_id) : null,
          amountSubunits: Number(r.amount_subunits) || 0,
          currency: String(r.currency || 'INR'),
          reasonCode: r.reason_code ? String(r.reason_code) : null,
          status: (r.status as 'open' | 'under_review' | 'won' | 'lost' | 'closed') || 'open',
          evidenceDueAt: r.evidence_due_at ? String(r.evidence_due_at) : null,
          rawMeta: (r.raw_meta || {}) as Record<string, unknown>,
          createdAt: String(r.created_at || ''),
          updatedAt: String(r.updated_at || ''),
        }));
      }
    }

    let returnRestocks: Array<{
      orderNumber: string;
      productId: string;
      variantId: string;
      orderedQty: number;
      restockedQty: number;
      damagedQty: number;
      lastCondition: 'restockable' | 'damaged' | null;
      lastReason: string | null;
      actorUserId: string | null;
      updatedAt: string;
    }> = [];

    const localLedger = runtimeState.returnRestocks.get(orderNumber);
    if (localLedger) {
      returnRestocks = localLedger.items.map((item) => ({
        orderNumber,
        productId: item.productId,
        variantId: item.variantId,
        orderedQty: item.orderedQty,
        restockedQty: item.restockedQty,
        damagedQty: item.damagedQty,
        lastCondition: item.lastCondition,
        lastReason: null,
        actorUserId: null,
        updatedAt: localLedger.updatedAt,
      }));
    }

    if (isSupabaseConfigured(env)) {
      const rrRes = await supabaseAdminFetch(
        env,
        `order_return_restocks?order_number=eq.${encodeURIComponent(orderNumber)}&select=*&order=product_id.asc`,
        { method: 'GET' },
      );
      if (rrRes && rrRes.ok) {
        const rrRows = (await rrRes.json()) as Record<string, unknown>[];
        returnRestocks = rrRows.map((rr) => ({
          orderNumber: String(rr.order_number || orderNumber),
          productId: String(rr.product_id || ''),
          variantId: String(rr.variant_id || ''),
          orderedQty: Number(rr.ordered_qty) || 0,
          restockedQty: Number(rr.restocked_qty) || 0,
          damagedQty: Number(rr.damaged_qty) || 0,
          lastCondition:
            rr.last_condition === 'damaged'
              ? 'damaged'
              : rr.last_condition === 'restockable'
              ? 'restockable'
              : null,
          lastReason: rr.last_reason ? String(rr.last_reason) : null,
          actorUserId: rr.actor_user_id ? String(rr.actor_user_id) : null,
          updatedAt: String(rr.updated_at || ''),
        }));
      }
    }

    return jsonResponse({
      ok: true,
      order: stripSensitiveOrderFields(order),
      events,
      notes,
      refunds,
      disputes,
      payments,
      returnRestocks,
    });
  }

  // 4d. Admin Add Internal Order Note (`orders:manage`)
  if (
    pathname.startsWith('/api/admin/orders/') &&
    pathname.endsWith('/notes') &&
    request.method === 'POST'
  ) {
    const guard = await requireAdmin(request, env, 'orders:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedOrderNumber = safeDecodeURIComponent(
      pathname.slice('/api/admin/orders/'.length, -'/notes'.length),
    );
    const orderNumber = decodedOrderNumber ? decodedOrderNumber.trim() : '';
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }

    const parsed = await parseJsonBody<{ note?: unknown }>(request);
    if (!parsed.ok) return parsed.response;

    const noteText = typeof parsed.data.note === 'string' ? parsed.data.note.trim().slice(0, 1500) : '';
    if (noteText.length < 2) {
      return jsonError('Note must be at least 2 characters.', 400, 'INVALID_NOTE');
    }

    const order = await findOrderByNumber(env, orderNumber);
    if (!order) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    const now = new Date().toISOString();
    const record: OrderInternalNote = {
      id: `note_${Date.now()}_${randomHex(3)}`,
      orderNumber,
      note: noteText,
      actorUserId: guard.actor.id,
      actorEmail: guard.actor.email,
      createdAt: now,
    };

    const isUuid =
      typeof guard.actor.id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(guard.actor.id);

    if (isSupabaseConfigured(env)) {
      const noteRes = await supabaseAdminFetch(env, 'order_notes', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          order_number: orderNumber,
          note: noteText,
          ...(isUuid ? { actor_user_id: guard.actor.id } : {}),
          actor_email: guard.actor.email || null,
          created_at: now,
        }),
      });
      if (!noteRes || !noteRes.ok) {
        return jsonError('Failed to save internal note.', 503, 'NOTE_PERSISTENCE_FAILED');
      }
    }

    runtimeState.orderNotes.unshift(record);

    await recordOrderEvent(env, {
      orderNumber,
      eventType: 'internal_note_added',
      title: 'Internal note added',
      details: { preview: noteText.slice(0, 120) },
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
    });

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'order_note_added',
      entityType: 'order',
      entityId: orderNumber,
      changes: { noteLength: noteText.length },
    });

    return jsonResponse({ ok: true, note: record }, 201);
  }

  // 4e. Admin Live Gateway Refund (`payments:manage`)
  //     Durable transaction lifecycle:
  //     1. Authorize + verify captured payment status & currency
  //     2. Atomically reserve refundable amount (`status='pending'`) via RPC/lock BEFORE gateway call
  //     3. Execute gateway refund with stable idempotency key
  //     4. Finalize as `processed`, deterministic `failed`, or ambiguous `unknown`
  //     5. If `returnApproved=true`, route strictly through idempotent return inspection (never raw double-restock)
  if (
    pathname.startsWith('/api/admin/orders/') &&
    pathname.endsWith('/refund') &&
    request.method === 'POST'
  ) {
    const guard = await requireAdmin(request, env, 'payments:manage');
    if (!guard.authorized) return guard.response;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'admin_order_refund',
      limit: 15,
      windowSeconds: 300,
      identifier: guard.actor.id,
      identifierLimit: 15,
    });
    if (rateLimited) return rateLimited;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedOrderNumber = safeDecodeURIComponent(
      pathname.slice('/api/admin/orders/'.length, -'/refund'.length),
    );
    const orderNumber = decodedOrderNumber ? decodedOrderNumber.trim() : '';
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }

    const parsed = await parseJsonBody<{
      amountINR?: unknown;
      amountSubunits?: unknown;
      currency?: unknown;
      idempotencyKey?: unknown;
      executeGatewayRefund?: unknown;
      reason?: unknown;
      returnApproved?: unknown;
      returnCondition?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const existing = await findOrderByNumber(env, orderNumber);
    if (!existing) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    const currentPayStatus = String(existing.paymentStatus || '').toLowerCase();
    if (currentPayStatus === 'refunded') {
      return jsonError('This order has already been fully refunded.', 409, 'ALREADY_REFUNDED');
    }
    if (
      currentPayStatus === 'pending' ||
      currentPayStatus === 'failed' ||
      currentPayStatus === 'abandoned'
    ) {
      return jsonError(
        `Cannot refund order while payment status is "${currentPayStatus}". Only captured/paid orders can be refunded.`,
        409,
        'PAYMENT_NOT_CAPTURED',
      );
    }

    const orderTotal = Number(existing.totalINR) || 0;
    const rawOrderCurrency = String(
      existing.providerCurrency || existing.paymentCurrency || existing.currency || 'INR',
    )
      .trim()
      .toUpperCase();
    const orderCurrency: SupportedCurrencyCode = isSupportedCurrency(rawOrderCurrency)
      ? rawOrderCurrency
      : 'INR';
    const orderTotalSubunits =
      typeof existing.providerAmountSubunits === 'number' &&
      Number.isFinite(existing.providerAmountSubunits) &&
      existing.providerAmountSubunits > 0
        ? Math.round(existing.providerAmountSubunits)
        : Math.round(orderTotal * 100);

    const ledgerEntries = await listPaymentsForOrder(
      env,
      orderNumber,
      typeof existing.id === 'string' ? existing.id : null,
    );
    const capturedPaymentEntry = ledgerEntries.find((entry) =>
      ['captured', 'partially_refunded', 'fully_refunded', 'refunded'].includes(
        String(entry.status || '').toLowerCase(),
      ),
    );
    const capturedCurrency = capturedPaymentEntry?.currency
      ? String(capturedPaymentEntry.currency).trim().toUpperCase()
      : null;

    if (capturedCurrency && capturedCurrency !== orderCurrency) {
      return jsonError(
        `Order currency "${orderCurrency}" conflicts with captured payment ledger currency "${capturedCurrency}".`,
        400,
        'REFUND_CURRENCY_MISMATCH',
      );
    }

    // Optional explicit currency check (prevents refunding in wrong currency)
    if (typeof parsed.data.currency === 'string' && parsed.data.currency.trim()) {
      const requestedCurrency = parsed.data.currency.trim().toUpperCase();
      if (requestedCurrency !== orderCurrency || (capturedCurrency && requestedCurrency !== capturedCurrency)) {
        return jsonError(
          `Refund currency "${requestedCurrency}" does not match order payment currency "${orderCurrency}".`,
          400,
          'REFUND_CURRENCY_MISMATCH',
        );
      }
    }

    const refundIdempotencyKey =
      request.headers.get('idempotency-key')?.trim() ||
      (typeof parsed.data.idempotencyKey === 'string' ? parsed.data.idempotencyKey.trim() : '');

    if (refundIdempotencyKey && !/^[A-Za-z0-9_.:-]{8,128}$/.test(refundIdempotencyKey)) {
      return jsonError(
        'Idempotency-Key must be 8–128 characters using letters, numbers, "_", ".", ":", or "-".',
        400,
        'INVALID_IDEMPOTENCY_KEY',
      );
    }

    if (isProductionEnv(env) && !refundIdempotencyKey) {
      return jsonError(
        'An explicit Idempotency-Key header is required for refunds in production.',
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
      );
    }

    // Authoritative sum from persisted `order_refunds` (`processed`, `pending`, `unknown`)
    let existingRefundRows: OrderRefundRecord[] = [];
    if (isSupabaseConfigured(env)) {
      const refListRes = await supabaseAdminFetch(
        env,
        `order_refunds?order_number=eq.${encodeURIComponent(orderNumber)}&select=*&order=created_at.desc&limit=100`,
        { method: 'GET' },
      );
      if (!refListRes || !refListRes.ok) {
        const inspected = await inspectSupabaseError(
          'list_order_refunds',
          refListRes,
          'Unable to verify existing refund history. Please retry shortly.',
        );
        return jsonError(inspected.safeMessage, 503, 'REFUND_HISTORY_UNAVAILABLE');
      }
      const rows = (await refListRes.json()) as Record<string, unknown>[];
      existingRefundRows = rows
        .filter((r) => String(r.status || '') !== 'merged')
        .map((r) => ({
          id: String(r.id),
          orderNumber: String(r.order_number || orderNumber),
          provider: String(r.provider || ''),
          gatewayRefundId: r.gateway_refund_id ? String(r.gateway_refund_id) : null,
          amountINR: Number(r.amount_inr) || 0,
          refundCurrency: r.refund_currency ? String(r.refund_currency).toUpperCase() : orderCurrency,
          refundAmountSubunits:
            typeof r.refund_amount_subunits === 'number'
              ? r.refund_amount_subunits
              : Math.round((Number(r.amount_inr) || 0) * 100),
          idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : null,
          reason: String(r.reason || ''),
          status: (r.status as OrderRefundRecord['status']) || 'processed',
          errorMessage: r.error_message ? String(r.error_message) : null,
          actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
          createdAt: String(r.created_at || ''),
        }));
    } else {
      existingRefundRows = runtimeState.orderRefunds.filter(
        (r) => r.orderNumber === orderNumber && r.status !== 'merged',
      );
    }

    const activeGatewayPairs = new Set(
      existingRefundRows
        .filter((r) => r.gatewayRefundId)
        .map((r) => `${r.provider.toLowerCase()}:${String(r.gatewayRefundId)}`),
    );

    let extraPrProcessedSubunits = 0;
    let extraPrInflightSubunits = 0;
    if (isSupabaseConfigured(env)) {
      try {
        const prRes = await supabaseAdminFetch(
          env,
          `provider_refund_ledger?order_number=eq.${encodeURIComponent(orderNumber)}&status=in.(processed,pending,unknown)&select=provider,gateway_refund_id,currency,minor_units,status`,
          { method: 'GET' },
        );
        if (prRes && prRes.ok) {
          const prRows = (await prRes.json().catch(() => [])) as Array<Record<string, unknown>>;
          if (Array.isArray(prRows)) {
            for (const pr of prRows) {
              const prCur = String(pr.currency || orderCurrency).toUpperCase();
              const pairKey = `${String(pr.provider || '').toLowerCase()}:${String(pr.gateway_refund_id || '')}`;
              if (prCur !== orderCurrency || activeGatewayPairs.has(pairKey)) continue;
              const units = Number(pr.minor_units) || 0;
              if (String(pr.status || '') === 'processed') {
                extraPrProcessedSubunits += units;
              } else {
                extraPrInflightSubunits += units;
              }
            }
          }
        }
      } catch {
        // Optional best-effort read if mock doesn't expose provider_refund_ledger; DB RPC still enforces atomically
      }
    } else {
      for (const pr of runtimeState.providerRefundLedger) {
        if (pr.orderNumber !== orderNumber) continue;
        if (String(pr.currency || orderCurrency).toUpperCase() !== orderCurrency) continue;
        const pairKey = `${pr.provider.toLowerCase()}:${pr.gatewayRefundId}`;
        if (activeGatewayPairs.has(pairKey)) continue;
        if (pr.status === 'processed') {
          extraPrProcessedSubunits += Number(pr.minorUnits) || 0;
        } else if (pr.status === 'pending' || pr.status === 'unknown') {
          extraPrInflightSubunits += Number(pr.minorUnits) || 0;
        }
      }
    }

    const sumProcessedSubunits =
      existingRefundRows
        .filter(
          (r) =>
            r.status === 'processed' &&
            String(r.refundCurrency || orderCurrency).toUpperCase() === orderCurrency,
        )
        .reduce(
          (sum, r) => sum + (Number(r.refundAmountSubunits) || Math.round((Number(r.amountINR) || 0) * 100)),
          0,
        ) + extraPrProcessedSubunits;
    const sumInflightSubunits =
      existingRefundRows
        .filter(
          (r) =>
            (r.status === 'pending' || r.status === 'unknown') &&
            String(r.refundCurrency || orderCurrency).toUpperCase() === orderCurrency,
        )
        .reduce(
          (sum, r) => sum + (Number(r.refundAmountSubunits) || Math.round((Number(r.amountINR) || 0) * 100)),
          0,
        ) + extraPrInflightSubunits;
    const sumProcessedINR = Number(
      existingRefundRows
        .filter((r) => r.status === 'processed')
        .reduce((sum, r) => sum + (Number(r.amountINR) || 0), 0)
        .toFixed(2),
    );
    const sumInflightINR = Number(
      existingRefundRows
        .filter((r) => r.status === 'pending' || r.status === 'unknown')
        .reduce((sum, r) => sum + (Number(r.amountINR) || 0), 0)
        .toFixed(2),
    );

    const legacyRefundedINR = Number(Math.max(0, Number(existing.refundedINR) || 0).toFixed(2));
    const legacySubunits =
      orderTotal > 0 && legacyRefundedINR > 0
        ? Math.min(orderTotalSubunits, Math.round((legacyRefundedINR / orderTotal) * orderTotalSubunits))
        : 0;
    const settledSubunits = Math.max(sumProcessedSubunits, legacySubunits);
    const alreadyReservedSubunits = settledSubunits + sumInflightSubunits;
    const alreadyReservedINR = Number(
      (Math.max(legacyRefundedINR, sumProcessedINR) + sumInflightINR).toFixed(2),
    );
    const remainingRefundableSubunits = Math.max(0, orderTotalSubunits - alreadyReservedSubunits);
    const remainingRefundableINR = Number(Math.max(0, orderTotal - alreadyReservedINR).toFixed(2));

    // Compute requested minor-unit amount cleanly without fabricating ₹1 or truncating sub-rupee INR refunds
    let refundSubunits: number;
    let requestedAmountINR: number;
    if (parsed.data.amountSubunits !== undefined && parsed.data.amountSubunits !== null) {
      const rawSubunits = parsed.data.amountSubunits;
      if (
        typeof rawSubunits !== 'number' ||
        !Number.isSafeInteger(rawSubunits) ||
        rawSubunits <= 0
      ) {
        return jsonError(
          'Refund amount in minor units must be a positive safe integer.',
          400,
          'INVALID_REFUND_AMOUNT',
        );
      }
      refundSubunits = rawSubunits;
      if (remainingRefundableSubunits > 0 && refundSubunits >= remainingRefundableSubunits) {
        requestedAmountINR = remainingRefundableINR;
      } else if (orderCurrency === 'INR') {
        requestedAmountINR = Number((refundSubunits / 100).toFixed(2));
      } else if (orderTotalSubunits > 0) {
        const proportionalINR = Number(((refundSubunits / orderTotalSubunits) * orderTotal).toFixed(2));
        if (
          remainingRefundableSubunits > 0 &&
          refundSubunits < remainingRefundableSubunits &&
          remainingRefundableINR >= 0.02
        ) {
          requestedAmountINR = Math.min(
            proportionalINR,
            Number((remainingRefundableINR - 0.01).toFixed(2)),
          );
        } else {
          requestedAmountINR = proportionalINR;
        }
      } else {
        requestedAmountINR = 0;
      }
    } else {
      const requestedAmount =
        parsed.data.amountINR !== undefined && parsed.data.amountINR !== null
          ? Number(parsed.data.amountINR)
          : remainingRefundableINR;
      if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
        return jsonError('Refund amount must be greater than ₹0.', 400, 'INVALID_REFUND_AMOUNT');
      }
      requestedAmountINR = Number(requestedAmount.toFixed(2));
      if (remainingRefundableINR > 0 && requestedAmountINR >= remainingRefundableINR) {
        refundSubunits = remainingRefundableSubunits;
      } else if (orderCurrency === 'INR') {
        refundSubunits = Math.round(requestedAmountINR * 100);
      } else if (orderTotal > 0) {
        refundSubunits = Math.round((requestedAmountINR / orderTotal) * orderTotalSubunits);
        if (remainingRefundableSubunits > 1 && refundSubunits >= remainingRefundableSubunits) {
          refundSubunits = remainingRefundableSubunits - 1;
        }
        if (
          remainingRefundableSubunits > 0 &&
          refundSubunits < remainingRefundableSubunits &&
          remainingRefundableINR >= 0.02
        ) {
          requestedAmountINR = Math.min(
            requestedAmountINR,
            Number((remainingRefundableINR - 0.01).toFixed(2)),
          );
        }
      } else {
        refundSubunits = 0;
      }
    }

    if (requestedAmountINR < 0.01 || refundSubunits <= 0) {
      return jsonError(
        'Refund amount converts to less than ₹0.01 INR and cannot be processed automatically.',
        400,
        'INVALID_REFUND_AMOUNT',
      );
    }

    const reason =
      typeof parsed.data.reason === 'string' && parsed.data.reason.trim().length >= 3
        ? parsed.data.reason.trim().slice(0, 300)
        : '';
    if (!reason) {
      return jsonError('Refund reason is required (minimum 3 characters).', 400, 'REASON_REQUIRED');
    }

    const provider = String(existing.paymentProvider || existing.paymentMethod || 'cod').toLowerCase();
    const gatewayPaymentId = String(existing.gatewayPaymentId || existing.transactionRef || '').trim();
    const gatewayOrderId = String(existing.gatewayOrderId || orderNumber).trim();

    // Check idempotent replay BEFORE failing on remaining-balance bounds
    if (refundIdempotencyKey) {
      const priorMatch = existingRefundRows.find((r) => r.idempotencyKey === refundIdempotencyKey);
      if (priorMatch) {
        const priorSub = Number(priorMatch.refundAmountSubunits) || 0;
        const priorCur = String(priorMatch.refundCurrency || orderCurrency).toUpperCase();
        if (priorSub !== refundSubunits || priorCur !== orderCurrency) {
          return jsonError(
            'Idempotency-Key was already used with a different refund amount or currency.',
            409,
            'IDEMPOTENCY_CONFLICT',
          );
        }
        if (priorMatch.status === 'processed') {
          return jsonResponse({
            ok: true,
            idempotentReplay: true,
            refund: priorMatch,
            paymentStatus: existing.paymentStatus,
            refundedINR: existing.refundedINR,
          });
        }
        if (priorMatch.status === 'pending' || priorMatch.status === 'unknown') {
          return jsonError(
            `Refund with this Idempotency-Key has status "${priorMatch.status}". Run payment reconciliation before retrying to prevent double refunds.`,
            409,
            'REFUND_OUTCOME_UNKNOWN',
          );
        }
        return jsonError(
          'A previous refund attempt with this Idempotency-Key failed. Supply a new Idempotency-Key to retry.',
          409,
          'REFUND_IDEMPOTENCY_FAILED',
        );
      }
    }

    if (remainingRefundableSubunits <= 0 || remainingRefundableINR <= 0) {
      return jsonError(
        'No remaining refundable balance on this order (remaining funds are either refunded or reserved by a pending/unknown refund).',
        409,
        'ALREADY_REFUNDED',
      );
    }

    if (refundSubunits > remainingRefundableSubunits || requestedAmountINR > remainingRefundableINR) {
      return jsonError(
        `Refund amount must be between 1 minor unit and ${formatCurrencyMinorUnits(remainingRefundableSubunits, orderCurrency)}.`,
        400,
        'INVALID_REFUND_AMOUNT',
      );
    }

    // Validate gateway credentials & payment reference BEFORE creating DB reservation row
    if (provider === 'razorpay') {
      if (!env.RAZORPAY_KEY_ID?.trim() || !env.RAZORPAY_KEY_SECRET?.trim()) {
        return jsonError(
          'Razorpay credentials are not configured on the server; cannot execute live refund.',
          503,
          'GATEWAY_NOT_CONFIGURED',
        );
      }
      if (!gatewayPaymentId) {
        return jsonError(
          'No verified Razorpay payment ID is linked to this order.',
          400,
          'MISSING_PAYMENT_ID',
        );
      }
    } else if (provider === 'paypal') {
      if (!env.PAYPAL_CLIENT_ID?.trim() || !env.PAYPAL_CLIENT_SECRET?.trim()) {
        return jsonError(
          'PayPal credentials are not configured on the server; cannot execute live refund.',
          503,
          'GATEWAY_NOT_CONFIGURED',
        );
      }
      if (!gatewayPaymentId) {
        return jsonError(
          'No verified PayPal capture ID is linked to this order.',
          400,
          'MISSING_PAYMENT_ID',
        );
      }
    } else if (provider === 'stripe') {
      if (!env.STRIPE_SECRET_KEY?.trim()) {
        return jsonError(
          'Stripe secret key is not configured on the server; cannot execute live refund.',
          503,
          'GATEWAY_NOT_CONFIGURED',
        );
      }
      if (!gatewayPaymentId) {
        return jsonError(
          'No verified Stripe PaymentIntent ID is linked to this order.',
          400,
          'MISSING_PAYMENT_ID',
        );
      }
    } else if (provider === 'cashfree') {
      if (!env.CASHFREE_CLIENT_ID?.trim() || !env.CASHFREE_CLIENT_SECRET?.trim()) {
        return jsonError(
          'Cashfree credentials are not configured on the server; cannot execute live refund.',
          503,
          'GATEWAY_NOT_CONFIGURED',
        );
      }
    } else if (provider !== 'cod' && provider !== 'bank_transfer') {
      return jsonError(
        `Provider "${provider}" does not support automated refunds.`,
        400,
        'UNSUPPORTED_REFUND_PROVIDER',
      );
    }

    const isUuid =
      typeof guard.actor.id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(guard.actor.id);
    const stableIdempotencyKey =
      refundIdempotencyKey || `mkt-rfnd-${orderNumber}-${Date.now()}-${randomHex(4)}`;
    const now = new Date().toISOString();

    // PHASE 1: Atomically reserve refundable amount & persist 'pending' row BEFORE calling gateway
    let reservedRefundId = '';
    if (isSupabaseConfigured(env)) {
      const reserveRes = await supabaseAdminFetch(env, 'rpc/reserve_order_refund_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_order_number: orderNumber,
          p_provider: provider,
          p_amount_inr: requestedAmountINR,
          p_refund_currency: orderCurrency,
          p_refund_amount_subunits: refundSubunits,
          p_idempotency_key: refundIdempotencyKey || stableIdempotencyKey,
          p_reason: reason,
          p_actor_user_id: isUuid ? guard.actor.id : null,
        }),
      });
      if (!reserveRes || !reserveRes.ok) {
        const inspected = await inspectSupabaseError(
          'reserve_order_refund',
          reserveRes,
          'Could not reserve refundable balance.',
        );
        return jsonError(inspected.safeMessage, 503, 'REFUND_RESERVE_FAILED');
      }
      const rows = (await reserveRes.json().catch(() => [])) as Array<{
        ok?: boolean;
        code?: string;
        was_duplicate?: boolean;
        refund_id?: string;
        status?: OrderRefundRecord['status'];
        gateway_refund_id?: string | null;
        refund_currency?: string;
        refund_amount_subunits?: number;
        amount_inr?: number;
        order_payment_status?: string;
      }>;
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (!row) {
        return jsonError('Refund reservation returned empty result.', 503, 'REFUND_RESERVE_FAILED');
      }
      if (!row.ok) {
        if (row.code === 'ALREADY_REFUNDED') {
          return jsonError('This order has already been fully refunded.', 409, 'ALREADY_REFUNDED');
        }
        if (row.code === 'IDEMPOTENCY_CONFLICT') {
          return jsonError(
            'Idempotency-Key was already used with a different refund amount or currency.',
            409,
            'IDEMPOTENCY_CONFLICT',
          );
        }
        if (row.code === 'REFUND_CURRENCY_MISMATCH') {
          return jsonError('Refund currency does not match order currency.', 400, 'REFUND_CURRENCY_MISMATCH');
        }
        if (row.code === 'ORDER_NOT_FOUND') {
          return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
        }
        return jsonError(
          `Refund amount exceeds remaining refundable balance (${formatCurrencyMinorUnits(remainingRefundableSubunits, orderCurrency)}).`,
          400,
          'INVALID_REFUND_AMOUNT',
        );
      }
      if (row.was_duplicate) {
        if (row.status === 'processed') {
          return jsonResponse({
            ok: true,
            idempotentReplay: true,
            refund: {
              id: row.refund_id,
              orderNumber,
              provider,
              gatewayRefundId: row.gateway_refund_id || null,
              amountINR: Number(row.amount_inr || requestedAmountINR),
              refundCurrency: row.refund_currency || orderCurrency,
              refundAmountSubunits: Number(row.refund_amount_subunits || refundSubunits),
              idempotencyKey: refundIdempotencyKey || stableIdempotencyKey,
              reason,
              status: row.status,
            },
            paymentStatus: row.order_payment_status || existing.paymentStatus,
            refundedINR: existing.refundedINR,
          });
        }
        if (row.status === 'pending' || row.status === 'unknown') {
          return jsonError(
            `Refund with this Idempotency-Key is "${row.status}". Reconcile pending refunds before retrying.`,
            409,
            'REFUND_OUTCOME_UNKNOWN',
          );
        }
        return jsonError(
          'A previous refund with this Idempotency-Key failed. Use a new Idempotency-Key to retry.',
          409,
          'REFUND_IDEMPOTENCY_FAILED',
        );
      }
      reservedRefundId = String(row.refund_id || '');
    } else {
      const localReserve = await withKeyLock(`order_refund:${orderNumber}`, async () => {
        if (refundIdempotencyKey) {
          const dup = runtimeState.orderRefunds.find(
            (r) =>
              r.orderNumber === orderNumber &&
              r.idempotencyKey === refundIdempotencyKey &&
              r.status !== 'merged',
          );
          if (dup) {
            if (
              Number(dup.refundAmountSubunits) !== refundSubunits ||
              String(dup.refundCurrency || orderCurrency).toUpperCase() !== orderCurrency
            ) {
              return { ok: false as const, code: 'IDEMPOTENCY_CONFLICT' as const, existing: dup };
            }
            return { ok: false as const, code: 'IDEMPOTENT_REPLAY' as const, existing: dup };
          }
        }
        const activeOrderRows = runtimeState.orderRefunds.filter(
          (r) => r.orderNumber === orderNumber && r.status !== 'merged',
        );
        const localGatewayPairs = new Set(
          activeOrderRows
            .filter((r) => r.gatewayRefundId)
            .map((r) => `${r.provider.toLowerCase()}:${String(r.gatewayRefundId)}`),
        );
        const prProcessedSub = runtimeState.providerRefundLedger
          .filter(
            (pl) =>
              pl.orderNumber === orderNumber &&
              pl.status === 'processed' &&
              String(pl.currency || orderCurrency).toUpperCase() === orderCurrency &&
              !localGatewayPairs.has(`${pl.provider.toLowerCase()}:${pl.gatewayRefundId}`),
          )
          .reduce((s, pl) => s + (Number(pl.minorUnits) || 0), 0);
        const prInflightSub = runtimeState.providerRefundLedger
          .filter(
            (pl) =>
              pl.orderNumber === orderNumber &&
              (pl.status === 'pending' || pl.status === 'unknown') &&
              String(pl.currency || orderCurrency).toUpperCase() === orderCurrency &&
              !localGatewayPairs.has(`${pl.provider.toLowerCase()}:${pl.gatewayRefundId}`),
          )
          .reduce((s, pl) => s + (Number(pl.minorUnits) || 0), 0);
        const processedNow =
          activeOrderRows
            .filter(
              (r) =>
                r.status === 'processed' &&
                String(r.refundCurrency || orderCurrency).toUpperCase() === orderCurrency,
            )
            .reduce((s, r) => s + (Number(r.refundAmountSubunits) || 0), 0) + prProcessedSub;
        const inflightNow =
          activeOrderRows
            .filter(
              (r) =>
                (r.status === 'pending' || r.status === 'unknown') &&
                String(r.refundCurrency || orderCurrency).toUpperCase() === orderCurrency,
            )
            .reduce((s, r) => s + (Number(r.refundAmountSubunits) || 0), 0) + prInflightSub;
        const localLegacyINR = Math.max(0, Number(existing.refundedINR) || 0);
        const localLegacySub =
          orderTotal > 0 && localLegacyINR > 0 && orderTotalSubunits > 0
            ? Math.min(orderTotalSubunits, Math.round((localLegacyINR / orderTotal) * orderTotalSubunits))
            : 0;
        const effectiveReservedNow = Math.max(processedNow, localLegacySub) + inflightNow;
        if (
          existing.paymentStatus === 'refunded' ||
          (orderTotalSubunits > 0 && effectiveReservedNow >= orderTotalSubunits)
        ) {
          return { ok: false as const, code: 'ALREADY_REFUNDED' as const };
        }
        if (orderTotalSubunits > 0 && effectiveReservedNow + refundSubunits > orderTotalSubunits) {
          return { ok: false as const, code: 'EXCEEDS_REFUNDABLE_BALANCE' as const };
        }
        const pendingRecord: OrderRefundRecord = {
          id: `rfnd_${Date.now()}_${randomHex(4)}`,
          orderNumber,
          provider,
          gatewayRefundId: null,
          amountINR: requestedAmountINR,
          refundCurrency: orderCurrency,
          refundAmountSubunits: refundSubunits,
          idempotencyKey: refundIdempotencyKey || stableIdempotencyKey,
          reason,
          status: 'pending',
          errorMessage: null,
          actorUserId: guard.actor.id,
          createdAt: now,
          updatedAt: now,
        };
        runtimeState.orderRefunds.unshift(pendingRecord);
        return { ok: true as const, record: pendingRecord };
      });
      if (!localReserve.ok) {
        if (localReserve.code === 'IDEMPOTENCY_CONFLICT') {
          return jsonError(
            'Idempotency-Key was already used with a different refund amount or currency.',
            409,
            'IDEMPOTENCY_CONFLICT',
          );
        }
        if (localReserve.code === 'IDEMPOTENT_REPLAY' && localReserve.existing) {
          if (localReserve.existing.status === 'processed') {
            return jsonResponse({
              ok: true,
              idempotentReplay: true,
              refund: localReserve.existing,
              paymentStatus: existing.paymentStatus,
              refundedINR: existing.refundedINR,
            });
          }
          if (localReserve.existing.status === 'failed') {
            return jsonError(
              'A previous refund with this Idempotency-Key failed. Use a new Idempotency-Key to retry.',
              409,
              'REFUND_IDEMPOTENCY_FAILED',
            );
          }
          return jsonError(
            `Refund with this Idempotency-Key is "${localReserve.existing.status}". Reconcile pending refunds before retrying.`,
            409,
            'REFUND_OUTCOME_UNKNOWN',
          );
        }
        if (localReserve.code === 'ALREADY_REFUNDED') {
          return jsonError('Order has already been fully refunded.', 409, 'ALREADY_REFUNDED');
        }
        return jsonError(
          `Refund amount exceeds remaining refundable balance (${formatCurrencyMinorUnits(remainingRefundableSubunits, orderCurrency)}).`,
          400,
          'INVALID_REFUND_AMOUNT',
        );
      }
      reservedRefundId = localReserve.record.id;
    }

    // PHASE 2: Call gateway with stable idempotency key and classify outcome strictly
    let gatewayRefundId: string | null = null;
    let gatewayOutcome: 'processed' | 'pending' | 'failed' | 'unknown' = 'processed';
    let gatewayErrorMsg: string | null = null;
    let gatewayErrorCode = `${provider.toUpperCase()}_REFUND_FAILED`;
    let gatewayReferenceMismatchReason: string | null = null;

    const normalizeGatewayRefundId = (raw: unknown): string | null => {
      if (typeof raw !== 'string') return null;
      const trimmed = raw.trim();
      if (!trimmed || trimmed.length > 255 || /[\s\x00-\x1f\x7f]/.test(trimmed)) return null;
      return trimmed;
    };

    try {
      if (provider === 'razorpay') {
        const keyId = env.RAZORPAY_KEY_ID!.trim();
        const keySecret = env.RAZORPAY_KEY_SECRET!.trim();
        const rzpIdempotencyHeader = await buildRazorpayRefundIdempotencyHeader(
          refundIdempotencyKey || reservedRefundId || stableIdempotencyKey,
        );
        const res = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(gatewayPaymentId)}/refund`,
          {
            method: 'POST',
            headers: {
              Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`,
              'Content-Type': 'application/json',
              'X-Refund-Idempotency': rzpIdempotencyHeader,
            },
            body: JSON.stringify({
              amount: refundSubunits,
              notes: {
                order_number: orderNumber,
                reason,
                currency: orderCurrency,
                refund_record_id: reservedRefundId,
              },
              receipt: (refundIdempotencyKey || reservedRefundId || stableIdempotencyKey).slice(0, 40),
            }),
          },
        );
        const data = (await res.json().catch(() => null)) as {
          id?: string;
          status?: string;
          payment_id?: string;
          currency?: string;
          amount?: number;
          error?: { code?: string; description?: string };
        } | null;

        const rzpId = normalizeGatewayRefundId(data?.id);
        const rzpStatus = typeof data?.status === 'string' ? data.status.trim().toLowerCase() : '';
        if (res.ok && rzpId) {
          if (data?.payment_id && gatewayPaymentId && String(data.payment_id).trim() !== gatewayPaymentId) {
            gatewayReferenceMismatchReason = `Razorpay returned payment_id ${data.payment_id} which does not match ${gatewayPaymentId}.`;
          } else if (data?.currency && String(data.currency).trim().toUpperCase() !== orderCurrency) {
            gatewayReferenceMismatchReason = `Razorpay returned currency ${data.currency} which does not match ${orderCurrency}.`;
          } else if (
            typeof data?.amount === 'number' &&
            Number.isFinite(data.amount) &&
            Number(data.amount) !== refundSubunits
          ) {
            gatewayReferenceMismatchReason = `Razorpay returned amount ${data.amount} which does not match reserved ${refundSubunits}.`;
          }
          if (gatewayReferenceMismatchReason) {
            gatewayRefundId = null;
            gatewayOutcome = 'unknown';
            gatewayErrorCode = 'GATEWAY_REFUND_REFERENCE_MISMATCH';
            gatewayErrorMsg = `${gatewayReferenceMismatchReason} Reservation held pending reconciliation.`;
          } else if (rzpStatus === 'pending' || rzpStatus === 'created') {
            // Razorpay accepted the refund asynchronously — keep status 'pending' until refund.processed webhook or reconciliation!
            gatewayRefundId = rzpId;
            gatewayOutcome = 'pending';
          } else if (rzpStatus === 'failed') {
            gatewayRefundId = rzpId;
            gatewayOutcome = 'failed';
            gatewayErrorMsg = data?.error?.description || 'Razorpay reported refund failed.';
          } else {
            gatewayRefundId = rzpId;
            gatewayOutcome = 'processed';
          }
        } else if (
          res.status >= 400 &&
          res.status < 500 &&
          res.status !== 408 &&
          res.status !== 409 &&
          res.status !== 429
        ) {
          gatewayOutcome = 'failed';
          gatewayErrorMsg = data?.error?.description || `Razorpay rejected refund (${res.status}).`;
        } else {
          // 409 Conflict (in-flight idempotent request), 5xx, 429, 408, or ambiguous 2xx => hold balance for reconciliation!
          gatewayOutcome = 'unknown';
          gatewayErrorCode = 'REFUND_OUTCOME_UNKNOWN';
          gatewayErrorMsg =
            data?.error?.description ||
            `Razorpay refund returned ambiguous status (${res.status}); holding balance for reconciliation.`;
        }
      } else if (provider === 'paypal') {
        const ppRefund = await refundPayPalCapture({
          env,
          captureId: gatewayPaymentId,
          currency: orderCurrency,
          amountSubunits: refundSubunits,
          noteToPayer: reason,
          idempotencyKey: refundIdempotencyKey || stableIdempotencyKey,
        });
        if (ppRefund.ok) {
          const ppId = normalizeGatewayRefundId(ppRefund.refundId);
          if (!ppId) {
            gatewayOutcome = 'unknown';
            gatewayErrorCode = 'REFUND_OUTCOME_UNKNOWN';
            gatewayErrorMsg = 'PayPal refund succeeded without a valid gateway refund ID; holding for reconciliation.';
          } else {
            gatewayRefundId = ppId;
            gatewayOutcome = 'processed';
          }
        } else {
          const isClientError = /\((400|404|422)\)/.test(ppRefund.error);
          gatewayOutcome = isClientError ? 'failed' : 'unknown';
          if (gatewayOutcome === 'unknown') gatewayErrorCode = 'REFUND_OUTCOME_UNKNOWN';
          gatewayErrorMsg = ppRefund.error;
        }
      } else if (provider === 'stripe') {
        const stripeSecret = env.STRIPE_SECRET_KEY!.trim();
        const form = new URLSearchParams({
          payment_intent: gatewayPaymentId,
          amount: String(refundSubunits),
          'metadata[order_number]': orderNumber,
          'metadata[reason]': reason,
          'metadata[currency]': orderCurrency,
          'metadata[refund_record_id]': reservedRefundId,
        });
        const res = await fetch('https://api.stripe.com/v1/refunds', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${stripeSecret}`,
            'Content-Type': 'application/x-www-form-urlencoded',
            'Idempotency-Key': refundIdempotencyKey || stableIdempotencyKey,
          },
          body: form.toString(),
        });
        const data = (await res.json().catch(() => null)) as {
          id?: string;
          payment_intent?: string;
          currency?: string;
          amount?: number;
          error?: { message?: string };
        } | null;
        const stripeId = normalizeGatewayRefundId(data?.id);
        if (res.ok && stripeId) {
          if (
            data?.payment_intent &&
            gatewayPaymentId &&
            String(data.payment_intent).trim() !== gatewayPaymentId
          ) {
            gatewayReferenceMismatchReason = `Stripe returned payment_intent ${data.payment_intent} which does not match ${gatewayPaymentId}.`;
          } else if (data?.currency && String(data.currency).trim().toUpperCase() !== orderCurrency) {
            gatewayReferenceMismatchReason = `Stripe returned currency ${data.currency} which does not match ${orderCurrency}.`;
          } else if (
            typeof data?.amount === 'number' &&
            Number.isFinite(data.amount) &&
            Number(data.amount) !== refundSubunits
          ) {
            gatewayReferenceMismatchReason = `Stripe returned amount ${data.amount} which does not match reserved ${refundSubunits}.`;
          }
          if (gatewayReferenceMismatchReason) {
            gatewayRefundId = null;
            gatewayOutcome = 'unknown';
            gatewayErrorCode = 'GATEWAY_REFUND_REFERENCE_MISMATCH';
            gatewayErrorMsg = `${gatewayReferenceMismatchReason} Reservation held pending reconciliation.`;
          } else {
            gatewayRefundId = stripeId;
            gatewayOutcome = 'processed';
          }
        } else if (
          res.status >= 400 &&
          res.status < 500 &&
          res.status !== 408 &&
          res.status !== 409 &&
          res.status !== 429
        ) {
          gatewayOutcome = 'failed';
          gatewayErrorMsg = data?.error?.message || `Stripe rejected refund (${res.status}).`;
        } else {
          gatewayOutcome = 'unknown';
          gatewayErrorCode = 'REFUND_OUTCOME_UNKNOWN';
          gatewayErrorMsg = data?.error?.message || 'Stripe refund outcome unknown; reconciliation required.';
        }
      } else if (provider === 'cashfree') {
        const cfId = env.CASHFREE_CLIENT_ID!.trim();
        const cfSecret = env.CASHFREE_CLIENT_SECRET!.trim();
        const cfBase =
          env.CASHFREE_ENV === 'production'
            ? 'https://api.cashfree.com/pg/orders'
            : 'https://sandbox.cashfree.com/pg/orders';
        const refundId = (refundIdempotencyKey || stableIdempotencyKey).slice(0, 40);
        const res = await fetch(`${cfBase}/${encodeURIComponent(gatewayOrderId)}/refunds`, {
          method: 'POST',
          headers: {
            'x-client-id': cfId,
            'x-client-secret': cfSecret,
            'x-api-version': '2023-08-01',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            refund_amount: requestedAmountINR,
            refund_id: refundId,
            refund_note: reason,
          }),
        });
        const data = (await res.json().catch(() => null)) as {
          cf_refund_id?: string;
          refund_id?: string;
          order_id?: string;
          refund_currency?: string;
          message?: string;
        } | null;
        const cfGwId = normalizeGatewayRefundId(data?.cf_refund_id || data?.refund_id);
        if (res.ok && cfGwId) {
          if (data?.order_id && gatewayOrderId && String(data.order_id).trim() !== gatewayOrderId) {
            gatewayReferenceMismatchReason = `Cashfree returned order_id ${data.order_id} which does not match ${gatewayOrderId}.`;
          } else if (
            data?.refund_currency &&
            String(data.refund_currency).trim().toUpperCase() !== orderCurrency
          ) {
            gatewayReferenceMismatchReason = `Cashfree returned currency ${data.refund_currency} which does not match ${orderCurrency}.`;
          }
          if (gatewayReferenceMismatchReason) {
            gatewayRefundId = null;
            gatewayOutcome = 'unknown';
            gatewayErrorCode = 'GATEWAY_REFUND_REFERENCE_MISMATCH';
            gatewayErrorMsg = `${gatewayReferenceMismatchReason} Reservation held pending reconciliation.`;
          } else {
            gatewayRefundId = cfGwId;
            gatewayOutcome = 'processed';
          }
        } else if (
          res.status >= 400 &&
          res.status < 500 &&
          res.status !== 408 &&
          res.status !== 409 &&
          res.status !== 429
        ) {
          gatewayOutcome = 'failed';
          gatewayErrorMsg = data?.message || `Cashfree rejected refund (${res.status}).`;
        } else {
          gatewayOutcome = 'unknown';
          gatewayErrorCode = 'REFUND_OUTCOME_UNKNOWN';
          gatewayErrorMsg = data?.message || 'Cashfree refund outcome unknown; reconciliation required.';
        }
      } else {
        // COD / bank_transfer manual refund record
        gatewayOutcome = 'processed';
        gatewayRefundId = `manual_${reservedRefundId.slice(0, 12)}`;
      }
    } catch (err) {
      gatewayOutcome = 'unknown';
      gatewayErrorCode = 'REFUND_OUTCOME_UNKNOWN';
      gatewayErrorMsg =
        err instanceof Error
          ? `Gateway timeout/network error (${err.message}); refund outcome unknown pending reconciliation.`
          : 'Gateway communication error; refund outcome unknown pending reconciliation.';
    }

    if (gatewayReferenceMismatchReason) {
      await upsertFinancialReconciliationRecord(env, {
        dedupKey: `gw_ref_mismatch:${provider}:${reservedRefundId}:${orderNumber}`,
        recordType: 'gateway_refund_reference_mismatch',
        status: 'open',
        orderNumber,
        provider,
        refundId: reservedRefundId,
        currency: orderCurrency,
        minorUnits: refundSubunits,
        observedINR: requestedAmountINR,
        details: {
          source: 'admin_refund_phase2',
          reason: gatewayReferenceMismatchReason,
          gatewayOrderId,
          gatewayPaymentId,
        },
      });
    }

    // PHASE 3: Finalize the reserved refund record atomically
    const finalizedAt = new Date().toISOString();
    let cumulativeRefundedSubunits = 0;
    let cumulativeRefundedINR = Number(sumProcessedINR.toFixed(2));
    let nextPaymentStatus: PaymentStatusValue = (existing.paymentStatus as PaymentStatusValue) || 'paid';

    // Asynchronous pending refund (e.g. Razorpay status: 'pending' | 'created'):
    // Do NOT prematurely mark order as refunded! Attach gateway_refund_id on the pending reservation
    // and wait for `refund.processed` webhook or cron reconciliation to finalize it.
    if (gatewayOutcome === 'pending') {
      if (isSupabaseConfigured(env)) {
        await supabaseAdminFetch(
          env,
          `order_refunds?id=eq.${encodeURIComponent(reservedRefundId)}&status=eq.pending`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              gateway_refund_id: gatewayRefundId,
              raw_meta: {
                provider,
                currency: orderCurrency,
                initiatedAt: finalizedAt,
                gatewayStatus: 'pending',
              },
              updated_at: finalizedAt,
            }),
          },
        );
      } else {
        await withKeyLock(`order_refund:${orderNumber}`, async () => {
          const target = runtimeState.orderRefunds.find((r) => r.id === reservedRefundId);
          if (target && target.status === 'pending') {
            target.gatewayRefundId = gatewayRefundId;
            target.rawMeta = {
              ...(target.rawMeta || {}),
              provider,
              currency: orderCurrency,
              initiatedAt: finalizedAt,
              gatewayStatus: 'pending',
            };
            target.updatedAt = finalizedAt;
          }
        });
      }

      const pendingRefundRecord: OrderRefundRecord = {
        id: reservedRefundId,
        orderNumber,
        provider,
        gatewayRefundId,
        amountINR: requestedAmountINR,
        refundCurrency: orderCurrency,
        refundAmountSubunits: refundSubunits,
        idempotencyKey: refundIdempotencyKey || stableIdempotencyKey,
        reason,
        status: 'pending',
        errorMessage: null,
        actorUserId: guard.actor.id,
        createdAt: now,
        updatedAt: finalizedAt,
      };

      await recordOrderEvent(env, {
        orderNumber,
        eventType: 'refund_pending_confirmation',
        title: `Refund initiated with ${provider.toUpperCase()} (${formatCurrencyMinorUnits(refundSubunits, orderCurrency)}) — awaiting confirmation`,
        details: {
          refundId: reservedRefundId,
          gatewayRefundId,
          currency: orderCurrency,
          amountSubunits: refundSubunits,
          status: 'pending',
        },
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
      });

      await recordAuditLog(env, {
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
        action: 'order_refund_pending_confirmation',
        entityType: 'payment',
        entityId: orderNumber,
        changes: {
          refundId: reservedRefundId,
          provider,
          gatewayRefundId,
          amountSubunits: refundSubunits,
          currency: orderCurrency,
          status: 'pending',
        },
      });

      return jsonResponse(
        {
          ok: true,
          pendingConfirmation: true,
          message:
            'Refund has been accepted by the payment gateway and is pending settlement confirmation.',
          refund: pendingRefundRecord,
          order: stripSensitiveOrderFields(existing),
        },
        202,
      );
    }

    const ADMIN_GATEWAY_CONFLICT_CODES = new Set([
      'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
      'DUPLICATE_GATEWAY_REFUND_ID',
      'GATEWAY_REFUND_ID_MISMATCH',
      'GATEWAY_REFUND_LEDGER_CONFLICT',
      'GATEWAY_REFUND_AMOUNT_MISMATCH',
      'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION',
    ]);

    if (isSupabaseConfigured(env)) {
      const finRes = await supabaseAdminFetch(env, 'rpc/finalize_order_refund_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_refund_id: reservedRefundId,
          p_order_number: orderNumber,
          p_status: gatewayOutcome,
          p_gateway_refund_id: gatewayRefundId,
          p_error_message: gatewayErrorMsg,
          p_raw_meta: {
            provider,
            currency: orderCurrency,
            finalizedAt,
            ...(gatewayReferenceMismatchReason
              ? { heldForReview: true, heldAt: finalizedAt, conflictCode: 'GATEWAY_REFUND_REFERENCE_MISMATCH' }
              : {}),
          },
        }),
      });
      if (!finRes || !finRes.ok) {
        // Phase 8 partial-failure safeguard: persist durable reconciliation evidence with gatewayRefundId
        // so reconciliation/admin recovery never loses the provider reference.
        try {
          await upsertFinancialReconciliationRecord(env, {
            dedupKey: `stale_refund:${reservedRefundId}:${orderNumber}`,
            recordType: 'stale_refund_unmatched',
            status: 'open',
            orderNumber,
            provider,
            gatewayRefundId,
            refundId: reservedRefundId,
            currency: orderCurrency,
            minorUnits: refundSubunits,
            observedINR: requestedAmountINR,
            details: {
              source: 'admin_refund_phase3_finalize_failed',
              gatewayOutcome,
              gatewayRefundId,
              httpStatus: finRes?.status ?? null,
            },
          });
        } catch {
          // Best-effort durable evidence write
        }
        return jsonError(
          'Gateway step completed, but failed to finalize refund state in database. Run reconciliation immediately.',
          503,
          'REFUND_FINALIZE_FAILED',
        );
      }
      const finRows = (await finRes.json().catch(() => [])) as Array<{
        ok?: boolean;
        code?: string;
        status?: string;
        cumulative_refunded_subunits?: number;
        cumulative_refunded_inr?: number;
        order_payment_status?: string;
      }>;
      const finRow = Array.isArray(finRows) ? finRows[0] : finRows;
      const finCode = finRow?.code || undefined;
      if (!finRow || finRow.ok !== true) {
        if (finCode && ADMIN_GATEWAY_CONFLICT_CODES.has(finCode)) {
          const isCrossOrder = finCode === 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT';
          if (gatewayRefundId && isCrossOrder) {
            await quarantineWebhookProcessing(
              env,
              provider,
              `admin_refund_conflict:${orderNumber}:${gatewayRefundId}`,
              'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
              `Admin refund ${reservedRefundId} returned gateway refund ID ${gatewayRefundId} already belonging to another order.`,
              orderNumber,
              true,
            );
          }
          const recType: FinancialReconciliationRecordType = isCrossOrder
            ? 'cross_order_refund_conflict'
            : finCode === 'GATEWAY_REFUND_ID_MISMATCH'
              ? 'gateway_refund_id_mismatch_review'
              : finCode === 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION'
                ? 'held_reservation_conflict_review'
                : finCode === 'GATEWAY_REFUND_LEDGER_CONFLICT' ||
                    finCode === 'GATEWAY_REFUND_AMOUNT_MISMATCH'
                  ? 'gateway_refund_reference_mismatch'
                  : 'duplicate_gateway_refund_review';
          const dedupKey = isCrossOrder
            ? `cross_order:${provider}:${gatewayRefundId || reservedRefundId}:${orderNumber}`
            : `${recType}:${provider}:${gatewayRefundId || reservedRefundId}:${orderNumber}:${reservedRefundId}`;
          await upsertFinancialReconciliationRecord(env, {
            dedupKey,
            recordType: recType,
            orderNumber,
            provider,
            gatewayRefundId,
            refundId: reservedRefundId,
            currency: orderCurrency,
            minorUnits: refundSubunits,
            observedINR: requestedAmountINR,
            details: {
              source: 'admin_refund_phase3',
              conflictCode: finCode,
              gatewayOutcome,
              reservationHeld: true,
            },
          });
          await recordOrderEvent(env, {
            orderNumber,
            eventType: isCrossOrder ? 'cross_order_refund_conflict' : finCode.toLowerCase(),
            title: isCrossOrder
              ? `Cross-order gateway refund ID conflict (${gatewayRefundId || reservedRefundId})`
              : `Gateway refund ID conflict held for review (${finCode})`,
            details: {
              refundId: reservedRefundId,
              provider,
              gatewayRefundId,
              amountSubunits: refundSubunits,
              currency: orderCurrency,
              conflictCode: finCode,
            },
            actorUserId: guard.actor.id,
            actorRole: guard.actor.role,
          });
          await recordAuditLog(env, {
            actorUserId: guard.actor.id,
            actorRole: guard.actor.role,
            action: isCrossOrder ? 'cross_order_refund_conflict' : `admin_refund_${finCode.toLowerCase()}`,
            entityType: 'payment',
            entityId: orderNumber,
            changes: {
              refundId: reservedRefundId,
              provider,
              gatewayRefundId,
              amountSubunits: refundSubunits,
              currency: orderCurrency,
              conflictCode: finCode,
            },
          });
          await dispatchAdminAlertPush(env, {
            event: 'admin_refund_action',
            orderNumber,
            provider,
            eventKeySuffix: `${finCode.toLowerCase()}:${gatewayRefundId || reservedRefundId}`,
          });
          return jsonError(
            isCrossOrder
              ? 'Gateway refund ID belongs to a different order; reservation held for admin review.'
              : `Gateway refund ID conflict (${finCode}); reservation held for admin review.`,
            409,
            finCode,
          );
        }
        return jsonError(
          `Refund finalization was rejected by database state protection (current status: ${finRow?.status || finCode || 'unknown'}). Run reconciliation to verify final state.`,
          409,
          finCode || 'REFUND_FINALIZE_CONFLICT',
        );
      }
      cumulativeRefundedSubunits = Number(finRow.cumulative_refunded_subunits || 0);
      cumulativeRefundedINR = Number(finRow.cumulative_refunded_inr || 0);
      if (finRow.order_payment_status) {
        nextPaymentStatus = finRow.order_payment_status as PaymentStatusValue;
      }
    } else {
      let localTerminalConflict = false;
      let localConflictCode: string | null = null;
      let conflictingOrderNumber: string | null = null;
      let conflictingRecordId: string | null = null;
      let localConflictStatus = 'unknown';

      const runLocalAdminFinalize = async () => {
        const target = runtimeState.orderRefunds.find((r) => r.id === reservedRefundId);
        const preProcessedINR = Number(
          runtimeState.orderRefunds
            .filter((r) => r.orderNumber === orderNumber && r.status === 'processed')
            .reduce((sum, r) => sum + (Number(r.amountINR) || 0), 0)
            .toFixed(2),
        );
        if (target) {
          const targetHeld =
            target.status === 'unknown' &&
            Boolean(
              target.rawMeta &&
                (target.rawMeta.heldForReview === true ||
                  String(target.rawMeta.heldForReview || '').toLowerCase() === 'true'),
            );
          if (targetHeld) {
            localConflictCode = 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION';
            localConflictStatus = target.status;
            return;
          }
          if (target.gatewayRefundId && gatewayRefundId && target.gatewayRefundId.trim() !== gatewayRefundId) {
            localConflictCode = 'GATEWAY_REFUND_ID_MISMATCH';
            conflictingOrderNumber = orderNumber;
            conflictingRecordId = target.id;
            if (target.status === 'pending' || target.status === 'unknown') {
              target.status = 'unknown';
              target.errorMessage = `GATEWAY_REFUND_ID_MISMATCH: gateway refund ID ${gatewayRefundId} conflicts with existing ${target.gatewayRefundId}; reservation HELD for review`.slice(
                0,
                500,
              );
              target.rawMeta = {
                ...(target.rawMeta || {}),
                conflictCode: 'GATEWAY_REFUND_ID_MISMATCH',
                claimedGatewayRefundId: gatewayRefundId,
                existingGatewayRefundId: target.gatewayRefundId,
                heldForReview: true,
                heldAt: finalizedAt,
              };
              target.updatedAt = finalizedAt;
            }
            return;
          }
          if (gatewayRefundId) {
            const dupOrderRow = runtimeState.orderRefunds.find(
              (r) =>
                r.provider.toLowerCase() === provider &&
                r.gatewayRefundId?.trim() === gatewayRefundId &&
                r.id !== reservedRefundId &&
                r.status !== 'merged',
            );
            const crossLedgerRow = !dupOrderRow
              ? runtimeState.providerRefundLedger.find(
                  (pl) =>
                    pl.provider.toLowerCase() === provider &&
                    pl.gatewayRefundId.trim() === gatewayRefundId &&
                    pl.orderNumber !== orderNumber,
                )
              : undefined;
            const sameLedgerRow =
              !dupOrderRow && !crossLedgerRow
                ? runtimeState.providerRefundLedger.find(
                    (pl) =>
                      pl.provider.toLowerCase() === provider &&
                      pl.gatewayRefundId.trim() === gatewayRefundId &&
                      pl.orderNumber === orderNumber,
                  )
                : undefined;

            const owner = dupOrderRow || crossLedgerRow;
            if (owner) {
              const isCrossOrder = owner.orderNumber !== orderNumber;
              localConflictCode = isCrossOrder
                ? 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
                : 'DUPLICATE_GATEWAY_REFUND_ID';
              conflictingOrderNumber = owner.orderNumber;
              conflictingRecordId = owner.id;
              // Phase 3 + Phase 8: NEVER auto-release on gateway-ID collision — HOLD as 'unknown'!
              if (target.status === 'pending' || target.status === 'unknown') {
                target.status = 'unknown';
                target.errorMessage = `${localConflictCode}: Gateway refund ID ${gatewayRefundId} already owned by order ${owner.orderNumber}; reservation HELD for review`.slice(
                  0,
                  500,
                );
                target.rawMeta = {
                  ...(target.rawMeta || {}),
                  conflictCode: localConflictCode,
                  owningOrderNumber: owner.orderNumber,
                  owningRefundId: owner.id,
                  claimedGatewayRefundId: gatewayRefundId,
                  heldForReview: true,
                  heldAt: finalizedAt,
                };
                target.updatedAt = finalizedAt;
              }
              return;
            }
            if (sameLedgerRow) {
              if (
                (sameLedgerRow.status === 'failed' && gatewayOutcome === 'processed') ||
                (sameLedgerRow.status === 'processed' && gatewayOutcome === 'failed')
              ) {
                localConflictCode = 'GATEWAY_REFUND_LEDGER_CONFLICT';
                conflictingOrderNumber = sameLedgerRow.orderNumber;
                conflictingRecordId = sameLedgerRow.id;
              } else if (
                String(sameLedgerRow.currency).toUpperCase() !== orderCurrency ||
                Number(sameLedgerRow.minorUnits) !== refundSubunits
              ) {
                localConflictCode = 'GATEWAY_REFUND_AMOUNT_MISMATCH';
                conflictingOrderNumber = sameLedgerRow.orderNumber;
                conflictingRecordId = sameLedgerRow.id;
              }
              if (localConflictCode) {
                if (target.status === 'pending' || target.status === 'unknown') {
                  target.status = 'unknown';
                  target.errorMessage = `${localConflictCode}: gateway refund ID ${gatewayRefundId} contradicts provider_refund_ledger; reservation HELD for review`.slice(
                    0,
                    500,
                  );
                  target.rawMeta = {
                    ...(target.rawMeta || {}),
                    conflictCode: localConflictCode,
                    owningOrderNumber: sameLedgerRow.orderNumber,
                    owningRefundId: sameLedgerRow.id,
                    claimedGatewayRefundId: gatewayRefundId,
                    heldForReview: true,
                    heldAt: finalizedAt,
                  };
                  target.updatedAt = finalizedAt;
                }
                return;
              }
            }
          }
          if (
            (target.status === 'processed' && gatewayOutcome !== 'processed') ||
            (target.status === 'failed' && gatewayOutcome !== 'failed')
          ) {
            localTerminalConflict = true;
            localConflictStatus = target.status;
          } else {
            target.status = gatewayOutcome;
            target.gatewayRefundId = target.gatewayRefundId || gatewayRefundId;
            target.errorMessage = gatewayOutcome === 'processed' ? null : gatewayErrorMsg;
            if (gatewayReferenceMismatchReason) {
              target.rawMeta = {
                ...(target.rawMeta || {}),
                heldForReview: true,
                heldAt: finalizedAt,
                conflictCode: 'GATEWAY_REFUND_REFERENCE_MISMATCH',
              };
            }
            target.updatedAt = finalizedAt;
          }
        }
        const activeRows = runtimeState.orderRefunds.filter(
          (r) =>
            r.orderNumber === orderNumber &&
            (r.status === 'processed' || r.status === 'pending' || r.status === 'unknown'),
        );
        const processedRows = activeRows.filter((r) => r.status === 'processed');
        const activeGwPairs = new Set(
          activeRows
            .filter((r) => r.gatewayRefundId)
            .map((r) => `${r.provider.toLowerCase()}:${String(r.gatewayRefundId).trim()}`),
        );
        const prProcessedSub = runtimeState.providerRefundLedger
          .filter(
            (pl) =>
              pl.orderNumber === orderNumber &&
              pl.status === 'processed' &&
              String(pl.currency || orderCurrency).toUpperCase() === orderCurrency &&
              !activeGwPairs.has(`${pl.provider.toLowerCase()}:${pl.gatewayRefundId.trim()}`),
          )
          .reduce((sum, pl) => sum + (Number(pl.minorUnits) || 0), 0);
        cumulativeRefundedSubunits =
          processedRows
            .filter(
              (r) => String(r.refundCurrency || orderCurrency).toUpperCase() === orderCurrency,
            )
            .reduce((sum, r) => sum + (Number(r.refundAmountSubunits) || 0), 0) + prProcessedSub;
        const postProcessedINR = Number(
          processedRows.reduce((sum, r) => sum + (Number(r.amountINR) || 0), 0).toFixed(2),
        );
        const deltaINR = Number(Math.max(0, postProcessedINR - preProcessedINR).toFixed(2));
        cumulativeRefundedINR = Number(
          Math.max(
            legacyRefundedINR,
            Math.min(orderTotal, Math.max(legacyRefundedINR + deltaINR, postProcessedINR)),
          ).toFixed(2),
        );
        if (
          orderTotalSubunits > 0 &&
          cumulativeRefundedSubunits >= orderTotalSubunits &&
          orderTotal > cumulativeRefundedINR &&
          orderTotal - cumulativeRefundedINR <= 1.0
        ) {
          cumulativeRefundedINR = Number(Math.max(legacyRefundedINR, orderTotal).toFixed(2));
        }
        if (cumulativeRefundedSubunits <= 0 && cumulativeRefundedINR <= 0) {
          cumulativeRefundedINR = Number(legacyRefundedINR.toFixed(2));
          nextPaymentStatus = (existing.paymentStatus as PaymentStatusValue) || 'paid';
        } else if (existing.paymentStatus === 'refunded') {
          nextPaymentStatus = 'refunded';
        } else if (
          (orderTotalSubunits > 0 && cumulativeRefundedSubunits >= orderTotalSubunits) ||
          (orderTotalSubunits <= 0 && orderTotal > 0 && cumulativeRefundedINR >= orderTotal)
        ) {
          nextPaymentStatus = 'refunded';
        } else if (cumulativeRefundedSubunits > 0 || cumulativeRefundedINR > 0) {
          nextPaymentStatus = 'partially_refunded';
        }
      };

      await withKeyLock(`order_refund:${orderNumber}`, async () => {
        if (gatewayRefundId) {
          await withKeyLock(`gateway_refund:${provider}:${gatewayRefundId}`, runLocalAdminFinalize);
        } else {
          await runLocalAdminFinalize();
        }
      });

      const conflictCode = localConflictCode as string | null;
      if (conflictCode) {
        const isCrossOrder = conflictCode === 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT';
        if (gatewayRefundId && isCrossOrder) {
          await quarantineWebhookProcessing(
            env,
            provider,
            `admin_refund_conflict:${orderNumber}:${gatewayRefundId}`,
            'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
            `Admin refund ${reservedRefundId} returned gateway refund ID ${gatewayRefundId} already belonging to order ${conflictingOrderNumber || 'unknown'}.`,
            orderNumber,
            true,
          );
        }
        const recType: FinancialReconciliationRecordType = isCrossOrder
          ? 'cross_order_refund_conflict'
          : conflictCode === 'GATEWAY_REFUND_ID_MISMATCH'
            ? 'gateway_refund_id_mismatch_review'
            : conflictCode === 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION'
              ? 'held_reservation_conflict_review'
              : conflictCode === 'GATEWAY_REFUND_LEDGER_CONFLICT' ||
                  conflictCode === 'GATEWAY_REFUND_AMOUNT_MISMATCH'
                ? 'gateway_refund_reference_mismatch'
                : 'duplicate_gateway_refund_review';
        const dedupKey = isCrossOrder
          ? `cross_order:${provider}:${gatewayRefundId || reservedRefundId}:${orderNumber}`
          : `${recType}:${provider}:${gatewayRefundId || reservedRefundId}:${orderNumber}:${reservedRefundId}`;
        await upsertFinancialReconciliationRecord(env, {
          dedupKey,
          recordType: recType,
          orderNumber,
          relatedOrderNumber: conflictingOrderNumber,
          provider,
          gatewayRefundId,
          refundId: reservedRefundId,
          currency: orderCurrency,
          minorUnits: refundSubunits,
          observedINR: requestedAmountINR,
          details: {
            source: 'admin_refund_phase3_local',
            conflictCode,
            owningOrderNumber: conflictingOrderNumber,
            owningRefundId: conflictingRecordId,
            gatewayOutcome,
            reservationHeld: true,
          },
        });
        await recordOrderEvent(env, {
          orderNumber,
          eventType: isCrossOrder ? 'cross_order_refund_conflict' : conflictCode.toLowerCase(),
          title: isCrossOrder
            ? `Cross-order gateway refund ID conflict (${gatewayRefundId || reservedRefundId})`
            : `Gateway refund ID conflict held for review (${conflictCode})`,
          details: {
            refundId: reservedRefundId,
            provider,
            gatewayRefundId,
            conflictingOrderNumber,
            amountSubunits: refundSubunits,
            currency: orderCurrency,
            conflictCode,
          },
          actorUserId: guard.actor.id,
          actorRole: guard.actor.role,
        });
        await recordAuditLog(env, {
          actorUserId: guard.actor.id,
          actorRole: guard.actor.role,
          action: isCrossOrder ? 'cross_order_refund_conflict' : `admin_refund_${conflictCode.toLowerCase()}`,
          entityType: 'payment',
          entityId: orderNumber,
          changes: {
            refundId: reservedRefundId,
            provider,
            gatewayRefundId,
            conflictingOrderNumber,
            amountSubunits: refundSubunits,
            currency: orderCurrency,
            conflictCode,
          },
        });
        await dispatchAdminAlertPush(env, {
          event: 'admin_refund_action',
          orderNumber,
          provider,
          eventKeySuffix: `${conflictCode.toLowerCase()}:${gatewayRefundId || reservedRefundId}`,
        });
        return jsonError(
          isCrossOrder
            ? 'Gateway refund ID belongs to a different order; reservation held for admin review.'
            : `Gateway refund ID conflict (${conflictCode}); reservation held for admin review.`,
          409,
          conflictCode,
        );
      }
      if (localTerminalConflict) {
        return jsonError(
          `Refund finalization rejected: record is already in terminal status "${localConflictStatus}".`,
          409,
          'REFUND_FINALIZE_CONFLICT',
        );
      }
    }

    const finalizedRefundRecord: OrderRefundRecord = {
      id: reservedRefundId,
      orderNumber,
      provider,
      gatewayRefundId,
      amountINR: requestedAmountINR,
      refundCurrency: orderCurrency,
      refundAmountSubunits: refundSubunits,
      idempotencyKey: refundIdempotencyKey || stableIdempotencyKey,
      reason,
      status: gatewayOutcome,
      errorMessage: gatewayErrorMsg,
      actorUserId: guard.actor.id,
      createdAt: now,
      updatedAt: finalizedAt,
    };

    if (gatewayOutcome !== 'processed') {
      await recordOrderEvent(env, {
        orderNumber,
        eventType: gatewayOutcome === 'unknown' ? 'refund_outcome_unknown' : 'refund_failed',
        title:
          gatewayOutcome === 'unknown'
            ? `Refund outcome unknown (${formatCurrencyMinorUnits(refundSubunits, orderCurrency)}) — held pending reconciliation`
            : `Refund rejected by ${provider.toUpperCase()} (${formatCurrencyMinorUnits(refundSubunits, orderCurrency)})`,
        details: {
          refundId: reservedRefundId,
          status: gatewayOutcome,
          currency: orderCurrency,
          amountSubunits: refundSubunits,
          error: gatewayErrorMsg,
        },
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
      });

      await recordAuditLog(env, {
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
        action: gatewayOutcome === 'unknown' ? 'order_refund_unknown' : 'order_refund_failed',
        entityType: 'payment',
        entityId: orderNumber,
        changes: {
          refundId: reservedRefundId,
          provider,
          amountSubunits: refundSubunits,
          currency: orderCurrency,
          status: gatewayOutcome,
        },
      });

      await dispatchAdminAlertPush(env, {
        event: 'admin_refund_action',
        orderNumber,
        provider,
        eventKeySuffix: `${reservedRefundId || 'refund'}:${gatewayOutcome}`,
      });

      return jsonResponse(
        {
          error: gatewayErrorMsg || 'Refund request could not be completed.',
          code: gatewayErrorCode,
          refund: finalizedRefundRecord,
          order: stripSensitiveOrderFields(existing),
        },
        502,
      );
    }

    // CRITICAL: NEVER blindly restock inventory inside /refund — route explicit approval through idempotent return inspection!
    let restocked = false;
    let returnRestockProcessedUpdate: boolean | undefined;
    let returnConditionUpdate: 'restockable' | 'damaged' | undefined;
    if (
      parsed.data.returnApproved === true &&
      validateOrderEligibleForReturn(existing).ok &&
      existing.returnRestockProcessed !== true
    ) {
      const cond: 'restockable' | 'damaged' =
        String(parsed.data.returnCondition || 'restockable').toLowerCase() === 'damaged'
          ? 'damaged'
          : 'restockable';
      const returnRes = await executeIdempotentReturnInspection(env, {
        orderNumber,
        existing,
        condition: cond,
        reason: `Return inspected & approved during refund (${reason.slice(0, 80)})`,
        actor: { id: guard.actor.id, role: guard.actor.role },
      });
      if (returnRes.ok) {
        restocked = returnRes.restocked;
        returnRestockProcessedUpdate = returnRes.fullyProcessed;
        returnConditionUpdate = cond;
      }
    }

    // Sync payload snapshot in orders table against fresh post-RPC DB state (single CAS write)
    const isFullRefund = nextPaymentStatus === 'refunded';
    const syncResult = await syncOrderSnapshotAfterRefund(env, orderNumber, existing, {
      paymentStatus: nextPaymentStatus,
      refundedINR: cumulativeRefundedINR,
      refundedSubunits: cumulativeRefundedSubunits,
      updatedAt: finalizedAt,
      ...(returnRestockProcessedUpdate !== undefined
        ? {
            returnRestockProcessed: returnRestockProcessedUpdate,
            returnCondition: returnConditionUpdate,
          }
        : {}),
    });
    if (!syncResult.res.ok) {
      return jsonError(
        syncResult.res.error || 'Failed to update order refund status.',
        syncResult.res.stale ? 409 : 503,
        syncResult.res.code === ORDER_STALE_WRITE_CODE
          ? ORDER_STALE_WRITE_CODE
          : 'ORDER_UPDATE_FAILED',
      );
    }
    const updatedOrder = syncResult.order;
    const ledgerIsFull = isFullRefund || updatedOrder.paymentStatus === 'refunded';
    const ledgerRefundedSubunits = Math.max(
      cumulativeRefundedSubunits,
      Number(updatedOrder.refundedSubunits || 0),
    );

    // Update payment ledger with currency-consistent partial / full refund state
    await upsertPaymentLedger(env, {
      orderId: typeof existing.id === 'string' ? existing.id : null,
      orderNumber,
      provider,
      gatewayOrderId,
      gatewayPaymentId: gatewayPaymentId || null,
      amountSubunits: orderTotalSubunits,
      currency: orderCurrency,
      status: ledgerIsFull ? 'fully_refunded' : 'partially_refunded',
      refundedAmountSubunits: ledgerRefundedSubunits,
      refundStatus: ledgerIsFull ? 'fully_refunded' : 'partially_refunded',
      rawMeta: {
        lastRefundId: gatewayRefundId,
        lastRefundAmountINR: requestedAmountINR,
        lastRefundSubunits: refundSubunits,
        refundCurrency: orderCurrency,
        reason,
      },
    });

    await recordOrderEvent(env, {
      orderNumber,
      eventType: isFullRefund ? 'order_refunded' : 'order_partially_refunded',
      title: `${isFullRefund ? 'Full refund' : 'Partial refund'} processed (${formatCurrencyMinorUnits(refundSubunits, orderCurrency)}) via ${provider.toUpperCase()}`,
      details: {
        amountINR: requestedAmountINR,
        amountSubunits: refundSubunits,
        currency: orderCurrency,
        cumulativeRefundedINR,
        cumulativeRefundedSubunits,
        provider,
        gatewayRefundId,
        reason,
        restocked,
      },
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
    });

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: isFullRefund ? 'order_refunded' : 'order_partially_refunded',
      entityType: 'payment',
      entityId: orderNumber,
      changes: {
        provider,
        gatewayRefundId,
        amountINR: requestedAmountINR,
        amountSubunits: refundSubunits,
        currency: orderCurrency,
        cumulativeRefundedINR,
        cumulativeRefundedSubunits,
        reason,
        restocked,
      },
    });

    const customerObj = (updatedOrder.customer || {}) as Record<string, unknown>;
    const recipient = String(customerObj.email || '');
    if (recipient) {
      await sendOrderNotification(env, 'refund_update', recipient, {
        orderNumber,
        customerName: String(customerObj.fullName || 'Customer'),
        totalINR: requestedAmountINR,
        presentmentCurrency: orderCurrency,
        presentmentAmountSubunits: refundSubunits,
      });
    }

    await dispatchCustomerOrderPush(env, {
      event: 'refund_completed',
      userId: typeof existing.userId === 'string' ? existing.userId : null,
      orderNumber,
      eventKeySuffix: gatewayRefundId || String(cumulativeRefundedSubunits),
    });

    return jsonResponse({
      ok: true,
      refund: finalizedRefundRecord,
      restocked,
      order: stripSensitiveOrderFields(updatedOrder),
    });
  }

  // 4f. Admin Return Inspection & Restock Approval (`inventory:write`)
  //     Supports whole-order and partial item-level inspection with strict double-restock prevention.
  if (
    pathname.startsWith('/api/admin/orders/') &&
    pathname.endsWith('/return-restock') &&
    request.method === 'POST'
  ) {
    const guard = await requireAdmin(request, env, 'inventory:write');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedOrderNumber = safeDecodeURIComponent(
      pathname.slice('/api/admin/orders/'.length, -'/return-restock'.length),
    );
    const orderNumber = decodedOrderNumber ? decodedOrderNumber.trim() : '';
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }

    const parsed = await parseJsonBody<{
      condition?: unknown;
      reason?: unknown;
      items?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const condition: 'restockable' | 'damaged' =
      typeof parsed.data.condition === 'string' &&
      parsed.data.condition.trim().toLowerCase() === 'damaged'
        ? 'damaged'
        : 'restockable';
    const reason =
      typeof parsed.data.reason === 'string' && parsed.data.reason.trim()
        ? parsed.data.reason.trim().slice(0, 300)
        : condition === 'damaged'
        ? 'Returned goods inspected as damaged — not restocked'
        : 'Returned goods inspected and approved for restock';

    const requestedItems = Array.isArray(parsed.data.items)
      ? (parsed.data.items as Array<Record<string, unknown>>)
      : undefined;

    const existing = await findOrderByNumber(env, orderNumber);
    if (!existing) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }
    const returnEligibility = validateOrderEligibleForReturn(existing);
    if (!returnEligibility.ok) {
      return jsonError(returnEligibility.error, returnEligibility.status, returnEligibility.code);
    }
    if (existing.returnRestockProcessed === true) {
      return jsonError(
        'Return restock has already been completed for this order.',
        409,
        'RETURN_ALREADY_PROCESSED',
      );
    }

    const res = await executeIdempotentReturnInspection(env, {
      orderNumber,
      existing,
      condition,
      reason,
      items: requestedItems,
      actor: { id: guard.actor.id, role: guard.actor.role },
    });

    if (!res.ok) {
      return jsonError(res.error, res.status, res.code);
    }

    const updatedOrder: Record<string, unknown> = {
      ...existing,
      fulfillmentStatus: 'returned',
      returnRestockProcessed: res.fullyProcessed,
      returnCondition: condition,
      updatedAt: new Date().toISOString(),
    };
    await updateAuthoritativeOrder(env, updatedOrder);

    await recordOrderEvent(env, {
      orderNumber,
      eventType: 'return_inspected',
      title: res.restocked
        ? `Return approved: ${res.restockedUnits} unit(s) restocked${res.damagedUnits > 0 ? `, ${res.damagedUnits} damaged` : ''}`
        : `Return marked damaged (${res.damagedUnits} unit(s)) — excluded from sellable inventory`,
      details: {
        condition,
        reason,
        restockedUnits: res.restockedUnits,
        damagedUnits: res.damagedUnits,
        remainingQty: res.remainingQty,
        fullyProcessed: res.fullyProcessed,
      },
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
    });

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'order_return_inspected',
      entityType: 'inventory',
      entityId: orderNumber,
      changes: {
        condition,
        reason,
        restockedUnits: res.restockedUnits,
        damagedUnits: res.damagedUnits,
        remainingQty: res.remainingQty,
        fullyProcessed: res.fullyProcessed,
      },
    });

    return jsonResponse({
      ok: true,
      condition,
      restocked: res.restocked,
      restockedUnits: res.restockedUnits,
      damagedUnits: res.damagedUnits,
      remainingQty: res.remainingQty,
      fullyProcessed: res.fullyProcessed,
      order: stripSensitiveOrderFields(updatedOrder),
    });
  }

  // 5. Admin update order fulfillment / tracking / payment status (with audit log & notifications)
  if (
    pathname.startsWith('/api/admin/orders/') &&
    pathname.endsWith('/fulfillment') &&
    request.method === 'PATCH'
  ) {
    const guard = await requireAdmin(request, env, 'orders:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rawSegment = pathname.slice('/api/admin/orders/'.length, -'/fulfillment'.length);
    const decodedOrderNumber = safeDecodeURIComponent(rawSegment);
    const orderNumber = decodedOrderNumber ? decodedOrderNumber.trim() : '';
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }

    const parsed = await parseJsonBody<{
      fulfillmentStatus?: unknown;
      paymentStatus?: unknown;
      courierName?: unknown;
      trackingNumber?: unknown;
      fulfillmentNotes?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const existing = await findOrderByNumber(env, orderNumber);
    if (!existing) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    const patch = parsed.data;
    const prevFulfillment = String(existing.fulfillmentStatus || 'pending');
    const prevPayment = String(existing.paymentStatus || 'pending');

    const nowIso = new Date().toISOString();
    const updated: Record<string, unknown> = {
      ...existing,
      updatedAt: nowIso,
    };

    if (typeof patch.fulfillmentStatus === 'string') {
      if (!VALID_FULFILLMENT_STATUSES.has(patch.fulfillmentStatus as FulfillmentStatusValue)) {
        return jsonError('Invalid fulfillment status.', 400, 'INVALID_FULFILLMENT_STATUS');
      }
      if (!isFulfillmentTransitionAllowed(prevFulfillment, patch.fulfillmentStatus)) {
        return jsonError(
          `Cannot transition order fulfillment status from "${prevFulfillment}" to "${patch.fulfillmentStatus}".`,
          409,
          'INVALID_ORDER_TRANSITION',
        );
      }
      updated.fulfillmentStatus = patch.fulfillmentStatus;
    }

    if (typeof patch.paymentStatus === 'string') {
      if (!VALID_PAYMENT_STATUSES.has(patch.paymentStatus as PaymentStatusValue)) {
        return jsonError('Invalid payment status.', 400, 'INVALID_PAYMENT_STATUS');
      }
      if (isPaymentStatusRegression(prevPayment, patch.paymentStatus)) {
        return jsonError(
          `Cannot regress payment status from "${prevPayment}" to "${patch.paymentStatus}".`,
          409,
          'INVALID_PAYMENT_TRANSITION',
        );
      }
      const orderProvider = String(existing.paymentProvider || '').trim().toLowerCase();
      const onlineGatewayProviders = new Set(['razorpay', 'stripe', 'paypal', 'cashfree']);
      const protectedPaymentStates = new Set([
        'paid',
        'sandbox_paid',
        'partially_refunded',
        'refunded',
      ]);
      if (
        patch.paymentStatus !== prevPayment &&
        onlineGatewayProviders.has(orderProvider) &&
        protectedPaymentStates.has(patch.paymentStatus)
      ) {
        return jsonError(
          'Paid and refund states on online gateway orders cannot be manually overwritten via fulfillment. Use gateway payment verification, webhook reconciliation, or the Refunds workflow.',
          409,
          'MANUAL_PAYMENT_OVERRIDE_FORBIDDEN',
        );
      }
      updated.paymentStatus = patch.paymentStatus;
    }

    if (typeof patch.courierName === 'string') {
      updated.courierName = patch.courierName.trim().slice(0, 120);
    }

    if (typeof patch.trackingNumber === 'string') {
      updated.trackingNumber = patch.trackingNumber.trim().slice(0, 120);
    }

    if (typeof patch.fulfillmentNotes === 'string') {
      updated.fulfillmentNotes = patch.fulfillmentNotes.trim().slice(0, 1000);
    }

    const becameCancelled =
      updated.fulfillmentStatus === 'cancelled' && prevFulfillment !== 'cancelled';
    const willRestockOnCancel =
      becameCancelled &&
      PRE_DISPATCH_STATUSES.has(prevFulfillment) &&
      !shouldReleaseReservationInsteadOfRestock(existing) &&
      !existing.cancellationRestockedAt;
    if (willRestockOnCancel) {
      updated.cancellationRestockedAt = nowIso;
    }

    const saveRes = await updateAuthoritativeOrder(env, updated);
    if (!saveRes.ok) {
      return jsonError(
        saveRes.error || 'Failed to persist order update.',
        saveRes.stale ? 409 : 503,
        saveRes.code === ORDER_STALE_WRITE_CODE ? ORDER_STALE_WRITE_CODE : 'ORDER_UPDATE_FAILED',
      );
    }

    // If COD or bank_transfer order is marked paid by admin, record captured payment in ledger
    if (
      updated.paymentStatus === 'paid' &&
      prevPayment !== 'paid' &&
      (String(updated.paymentProvider || '') === 'cod' ||
        String(updated.paymentProvider || '') === 'bank_transfer')
    ) {
      const lockedSubunits =
        typeof updated.providerAmountSubunits === 'number' && updated.providerAmountSubunits > 0
          ? Math.round(updated.providerAmountSubunits)
          : Math.round((Number(updated.totalINR) || 0) * 100);
      const lockedCurrency = String(
        updated.providerCurrency || updated.paymentCurrency || updated.currency || 'INR',
      ).toUpperCase();
      await upsertPaymentLedger(env, {
        orderId: typeof existing.id === 'string' ? existing.id : null,
        orderNumber,
        provider: String(updated.paymentProvider || updated.paymentMethod || 'cod'),
        gatewayOrderId: orderNumber,
        gatewayPaymentId: `${String(updated.paymentProvider || 'manual')}_${orderNumber}`,
        amountSubunits: lockedSubunits,
        currency: lockedCurrency,
        status: 'captured',
        rawMeta: { markedPaidBy: guard.actor.id },
      });
    }

    // Safely handle inventory when cancelling a pre-dispatch order:
    // - Unpaid online orders only held a reservation -> release reservation (NEVER inflate available stock!)
    // - Paid/COD pre-dispatch orders -> restock available stock at most ONCE (`cancellationRestockedAt`)
    // - Refunds NEVER auto-restock without explicit return inspection approval
    if (becameCancelled && PRE_DISPATCH_STATUSES.has(prevFulfillment)) {
      if (shouldReleaseReservationInsteadOfRestock(existing)) {
        const gwOrderId = String(existing.gatewayOrderId || '').trim();
        if (gwOrderId) {
          await releaseStockReservationForPayment(env, gwOrderId, 'Unpaid online order cancelled by admin');
        }
      } else if (willRestockOnCancel) {
        await applyOrderStockDelta(
          env,
          existing.items,
          1,
          'Unshipped order cancelled — stock restocked',
          orderNumber,
          { id: guard.actor.id, role: guard.actor.role },
          'restock',
        );
      }
    }

    const becameRefunded =
      (updated.paymentStatus === 'refunded' || updated.paymentStatus === 'partially_refunded') &&
      prevPayment !== updated.paymentStatus;

    await recordOrderEvent(env, {
      orderNumber,
      eventType: 'fulfillment_updated',
      title: `Order updated (${String(updated.fulfillmentStatus || prevFulfillment)} / ${String(updated.paymentStatus || prevPayment)})`,
      details: {
        fromFulfillment: prevFulfillment,
        toFulfillment: updated.fulfillmentStatus,
        fromPayment: prevPayment,
        toPayment: updated.paymentStatus,
        courierName: updated.courierName || null,
        trackingNumber: updated.trackingNumber || null,
      },
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
    });

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'order_fulfillment_updated',
      entityType: 'order',
      entityId: orderNumber,
      changes: {
        fromFulfillment: prevFulfillment,
        toFulfillment: updated.fulfillmentStatus,
        fromPayment: prevPayment,
        toPayment: updated.paymentStatus,
        courierName: updated.courierName || null,
        trackingNumber: updated.trackingNumber || null,
      },
    });

    const customerObj = (updated.customer || {}) as Record<string, unknown>;
    const recipient = String(customerObj.email || '');
    const customerName = String(customerObj.fullName || 'Customer');
    let notificationSent = false;

    const orderPresentmentCurrency = String(
      updated.providerCurrency || updated.presentmentCurrency || updated.paymentCurrency || updated.currency || 'INR',
    ).toUpperCase();
    const orderPresentmentSubunits =
      typeof updated.providerAmountSubunits === 'number' && updated.providerAmountSubunits > 0
        ? Math.round(updated.providerAmountSubunits)
        : typeof updated.presentmentAmountSubunits === 'number' && updated.presentmentAmountSubunits > 0
        ? Math.round(updated.presentmentAmountSubunits)
        : undefined;

    if (recipient) {
      if (updated.fulfillmentStatus === 'shipped' && prevFulfillment !== 'shipped') {
        const res = await sendOrderNotification(env, 'order_shipped', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
          presentmentCurrency: orderPresentmentCurrency,
          presentmentAmountSubunits: orderPresentmentSubunits,
          courierName: String(updated.courierName || ''),
          trackingNumber: String(updated.trackingNumber || ''),
        });
        notificationSent = res.sent;
      } else if (updated.fulfillmentStatus === 'delivered' && prevFulfillment !== 'delivered') {
        const res = await sendOrderNotification(env, 'order_delivered', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
          presentmentCurrency: orderPresentmentCurrency,
          presentmentAmountSubunits: orderPresentmentSubunits,
        });
        notificationSent = res.sent;
      } else if (becameCancelled) {
        const res = await sendOrderNotification(env, 'order_cancelled', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
          presentmentCurrency: orderPresentmentCurrency,
          presentmentAmountSubunits: orderPresentmentSubunits,
        });
        notificationSent = res.sent;
      } else if (becameRefunded) {
        const res = await sendOrderNotification(env, 'refund_update', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
          presentmentCurrency: orderPresentmentCurrency,
          presentmentAmountSubunits: orderPresentmentSubunits,
        });
        notificationSent = res.sent;
      }
    }

    const orderOwnerId = typeof updated.userId === 'string' ? updated.userId : null;
    if (updated.fulfillmentStatus === 'confirmed' && prevFulfillment !== 'confirmed') {
      await dispatchCustomerOrderPush(env, {
        event: 'order_accepted',
        userId: orderOwnerId,
        orderNumber,
        eventKeySuffix: 'confirmed',
      });
    } else if (updated.fulfillmentStatus === 'packed' && prevFulfillment !== 'packed') {
      await dispatchCustomerOrderPush(env, {
        event: 'order_processing',
        userId: orderOwnerId,
        orderNumber,
        eventKeySuffix: 'packed',
      });
    } else if (updated.fulfillmentStatus === 'shipped' && prevFulfillment !== 'shipped') {
      await dispatchCustomerOrderPush(env, {
        event: 'order_shipped',
        userId: orderOwnerId,
        orderNumber,
        courierName: String(updated.courierName || ''),
        eventKeySuffix: String(updated.trackingNumber || 'shipped'),
      });
    } else if (updated.fulfillmentStatus === 'delivered' && prevFulfillment !== 'delivered') {
      await dispatchCustomerOrderPush(env, {
        event: 'order_delivered',
        userId: orderOwnerId,
        orderNumber,
      });
    } else if (becameCancelled) {
      await dispatchCustomerOrderPush(env, {
        event: 'order_cancelled',
        userId: orderOwnerId,
        orderNumber,
      });
    } else if (becameRefunded) {
      await dispatchCustomerOrderPush(env, {
        event: 'refund_update',
        userId: orderOwnerId,
        orderNumber,
        eventKeySuffix: String(updated.refundedSubunits ?? updated.refundedINR ?? 'refund'),
      });
    }

    return jsonResponse({
      ok: true,
      notificationSent,
      order: stripSensitiveOrderFields(updated),
    });
  }

  // 6. Admin Audit Logs viewer with server-side pagination (`audit:read`)
  if (pathname === '/api/admin/audit-logs' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'audit:read');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset, q } = parsePaginationParams(url, 30, 100);
    const entityType = (url.searchParams.get('entityType') || '').trim().toLowerCase();

    if (isSupabaseConfigured(env)) {
      const filters: string[] = [];
      if (entityType) {
        const eqFilter = buildPostgrestEqFilter('entity_type', entityType, {
          pattern: SAFE_FILTER_TOKEN_RE,
        });
        if (eqFilter) filters.push(eqFilter);
      }
      if (q) {
        const orFilter = buildPostgrestOrIlikeFilter(['action', 'entity_id'], q);
        if (orFilter) filters.push(orFilter);
      }

      const query = [
        ...filters,
        'select=*',
        'order=created_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');

      const supaRes = await supabaseAdminFetch(env, `audit_logs?${query}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });
      if (!supaRes || !supaRes.ok) {
        return jsonError('Could not load audit logs from database.', 503, 'AUDIT_FETCH_FAILED');
      }
      const rows = (await supaRes.json()) as Record<string, unknown>[];
      const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
      return jsonResponse({
        logs: rows,
        pagination: buildPaginationMeta(page, limit, total),
        source: 'supabase',
      });
    }

    let logs = runtimeState.auditLogs;
    if (entityType) logs = logs.filter((l) => l.entityType === entityType);
    if (q) {
      const qLower = q.toLowerCase();
      logs = logs.filter(
        (l) =>
          l.action.toLowerCase().includes(qLower) ||
          l.entityId.toLowerCase().includes(qLower) ||
          l.entityType.toLowerCase().includes(qLower),
      );
    }

    return jsonResponse({
      logs: logs.slice(offset, offset + limit),
      pagination: buildPaginationMeta(page, limit, logs.length),
      source: 'worker-memory',
    });
  }

  // =========================================================================
  // 9. INTERNATIONAL SWIFT / BANK TRANSFER PROOF-OF-PAYMENT UPLOAD
  //    (Protected by Order Guest Token OR Customer JWT — NEVER auto-marks paid!)
  // =========================================================================
  const proofUploadMatch = pathname.match(/^\/api\/orders\/([^/]+)\/payment-proof$/);
  if (proofUploadMatch && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedOrderNumber = safeDecodeURIComponent(proofUploadMatch[1]);
    const orderNumber = decodedOrderNumber ? decodedOrderNumber.trim() : '';
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }
    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'payment_proof_upload',
      limit: 10,
      windowSeconds: 300,
      identifier: orderNumber,
      identifierLimit: 5,
    });
    if (rateLimited) return rateLimited;

    const order = await findOrderByNumber(env, orderNumber);
    if (!order) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }
    if (String(order.paymentMethod || '') !== 'bank_transfer') {
      return jsonError(
        'Payment proof upload is only accepted for bank transfer / SWIFT orders.',
        400,
        'PROOF_NOT_APPLICABLE',
      );
    }

    // F14: Close proof uploads once an order is already paid, refunded, or cancelled
    const currentPayStatus = String(order.paymentStatus || 'pending').trim().toLowerCase();
    const currentFulfillStatus = String(order.fulfillmentStatus || 'pending').trim().toLowerCase();
    if (currentPayStatus !== 'pending' || currentFulfillStatus === 'cancelled') {
      return jsonError(
        'Payment proof upload is closed because this order is no longer awaiting bank transfer payment.',
        409,
        'PROOF_UPLOAD_CLOSED',
      );
    }

    // F14: Fail closed before parsing multipart body if Content-Length exceeds upper bound (6 MB including multipart overhead)
    const contentLengthHeader = request.headers.get('content-length');
    if (contentLengthHeader) {
      const parsedLength = Number(contentLengthHeader);
      if (Number.isFinite(parsedLength) && parsedLength > 6 * 1024 * 1024) {
        return jsonError('Payment proof payload exceeds maximum allowed size (5 MB).', 413, 'FILE_TOO_LARGE');
      }
    }

    const contentTypeHeader = (request.headers.get('content-type') || '').toLowerCase();
    let accessToken = (
      request.headers.get('x-order-access-token') ||
      request.headers.get('x-guest-order-token') ||
      ''
    ).trim();
    let fileBytes: Uint8Array | null = null;
    let fileName = 'payment-proof';
    let wireReference = '';

    if (contentTypeHeader.includes('multipart/form-data')) {
      const form = await request.formData();
      if (!accessToken) {
        const tokenField = form.get('accessToken');
        if (typeof tokenField === 'string') accessToken = tokenField.trim();
      }
      const refField = form.get('wireReference');
      if (typeof refField === 'string') wireReference = refField.trim().slice(0, 64);
      const file = form.get('file');
      if (file instanceof File) {
        if (file.size > 5 * 1024 * 1024) {
          return jsonError('Payment proof file must be 5 MB or smaller.', 413, 'FILE_TOO_LARGE');
        }
        fileName = file.name.slice(0, 120) || 'payment-proof';
        fileBytes = new Uint8Array(await file.arrayBuffer());
      }
    } else {
      return jsonError(
        'Payment proof must be uploaded as multipart/form-data with a "file" field.',
        400,
        'INVALID_CONTENT_TYPE',
      );
    }

    // Verify ownership (guest token OR authenticated order owner OR admin)
    let authorized = false;
    if (accessToken && typeof order.guestAccessTokenHash === 'string') {
      const providedHash = await sha256Hex(accessToken);
      if (timingSafeEqualString(providedHash, order.guestAccessTokenHash)) {
        authorized = true;
      }
    }
    if (!authorized && request.headers.get('authorization')?.startsWith('Bearer ')) {
      const supaUser = await verifySupabaseCustomerJwt(request, env);
      if (supaUser && order.userId && String(order.userId) === supaUser.id) {
        authorized = true;
      } else {
        const adminGuard = await requireAdmin(request, env, 'payments:manage');
        if (adminGuard.authorized) authorized = true;
      }
    }

    if (!authorized) {
      return jsonError(
        'Valid order access token or account sign-in is required to upload payment proof.',
        403,
        'ORDER_ACCESS_FORBIDDEN',
      );
    }

    if (!fileBytes || fileBytes.byteLength === 0) {
      return jsonError('A proof-of-payment document (PDF, JPEG, PNG, or WebP) is required.', 400, 'FILE_REQUIRED');
    }
    if (fileBytes.byteLength > 5 * 1024 * 1024) {
      return jsonError('Payment proof file must be 5 MB or smaller.', 413, 'FILE_TOO_LARGE');
    }

    // F14: Strict full magic-byte verification (never trust client MIME type or filename)
    let detectedMime: string | null = null;
    let ext = 'bin';
    if (
      fileBytes.byteLength >= 5 &&
      fileBytes[0] === 0x25 &&
      fileBytes[1] === 0x50 &&
      fileBytes[2] === 0x44 &&
      fileBytes[3] === 0x46 &&
      fileBytes[4] === 0x2d
    ) {
      detectedMime = 'application/pdf';
      ext = 'pdf';
    } else if (
      fileBytes.byteLength >= 3 &&
      fileBytes[0] === 0xff &&
      fileBytes[1] === 0xd8 &&
      fileBytes[2] === 0xff
    ) {
      detectedMime = 'image/jpeg';
      ext = 'jpg';
    } else if (
      fileBytes.byteLength >= 8 &&
      fileBytes[0] === 0x89 &&
      fileBytes[1] === 0x50 &&
      fileBytes[2] === 0x4e &&
      fileBytes[3] === 0x47 &&
      fileBytes[4] === 0x0d &&
      fileBytes[5] === 0x0a &&
      fileBytes[6] === 0x1a &&
      fileBytes[7] === 0x0a
    ) {
      detectedMime = 'image/png';
      ext = 'png';
    } else if (
      fileBytes.byteLength >= 12 &&
      fileBytes[0] === 0x52 &&
      fileBytes[1] === 0x49 &&
      fileBytes[2] === 0x46 &&
      fileBytes[3] === 0x46 &&
      fileBytes[8] === 0x57 &&
      fileBytes[9] === 0x45 &&
      fileBytes[10] === 0x42 &&
      fileBytes[11] === 0x50
    ) {
      detectedMime = 'image/webp';
      ext = 'webp';
    }

    if (!detectedMime) {
      return jsonError(
        'Unsupported file format. Upload a valid PDF, JPEG, PNG, or WebP receipt.',
        400,
        'INVALID_FILE_SIGNATURE',
      );
    }

    const safeOrderSlug = orderNumber.replace(/[^A-Za-z0-9_-]/g, '');
    const proofKey = `payment-proofs/${safeOrderSlug}/${Date.now()}-${randomHex(6)}.${ext}`;
    const nowIso = new Date().toISOString();

    if (env.MEDIA_BUCKET) {
      await env.MEDIA_BUCKET.put(proofKey, fileBytes, {
        httpMetadata: {
          contentType: detectedMime,
          cacheControl: 'private, no-store',
        },
        customMetadata: {
          orderNumber,
          originalName: fileName.replace(/[^A-Za-z0-9._-]/g, '_'),
          uploadedAt: nowIso,
        },
      });
    } else if (isProductionEnv(env)) {
      return jsonError(
        'Durable object storage is unavailable; payment proof cannot be stored in production.',
        503,
        'STORAGE_UNAVAILABLE',
      );
    } else {
      runtimeState.paymentProofs.set(proofKey, {
        data: fileBytes,
        contentType: detectedMime,
        filename: fileName,
        uploadedAt: nowIso,
      });
    }

    // CRITICAL: Uploading proof NEVER marks an order as paid — admin verification is mandatory
    const updatedOrder: Record<string, unknown> = {
      ...order,
      paymentStatus: 'pending',
      paymentProofKey: proofKey,
      paymentProofUploadedAt: nowIso,
      ...(wireReference ? { transactionRef: wireReference } : {}),
      updatedAt: nowIso,
    };
    const updRes = await updateAuthoritativeOrder(env, updatedOrder);
    if (!updRes.ok) {
      return jsonError(
        updRes.error || 'Failed to record payment proof.',
        updRes.stale ? 409 : 503,
        updRes.code === ORDER_STALE_WRITE_CODE ? ORDER_STALE_WRITE_CODE : 'ORDER_UPDATE_FAILED',
      );
    }

    await recordOrderEvent(env, {
      orderNumber,
      eventType: 'payment_proof_uploaded',
      title: 'Customer uploaded bank transfer / SWIFT payment proof (verification pending)',
      details: { proofKey, contentType: detectedMime, wireReference: wireReference || null },
      actorRole: 'customer',
    });

    await dispatchAdminAlertPush(env, {
      event: 'admin_bank_transfer_proof',
      orderNumber,
      eventKeySuffix: proofKey,
    });

    return jsonResponse({
      ok: true,
      orderNumber,
      proofKey,
      paymentStatus: updatedOrder.paymentStatus,
      paymentProofUploadedAt: nowIso,
      message:
        'Payment proof received. Our accounts team will verify your SWIFT / bank remittance before confirming shipment.',
    });
  }

  // =========================================================================
  // 10. ADMIN DOWNLOAD PRIVATE PAYMENT PROOF (`payments:read`)
  // =========================================================================
  const adminProofMatch = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/payment-proof$/);
  if (adminProofMatch && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'payments:read');
    if (!guard.authorized) return guard.response;

    const decodedOrderNumber = safeDecodeURIComponent(adminProofMatch[1]);
    const orderNumber = decodedOrderNumber ? decodedOrderNumber.trim() : '';
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }
    const order = await findOrderByNumber(env, orderNumber);
    const proofKey = typeof order?.paymentProofKey === 'string' ? order.paymentProofKey : '';
    const proofKeyMatch = proofKey.match(
      /^payment-proofs\/([A-Za-z0-9_-]+)\/(\d+-[a-f0-9]+)\.(pdf|jpg|png|webp)$/,
    );
    if (!order || !proofKeyMatch) {
      return jsonError('No payment proof uploaded for this order.', 404, 'PROOF_NOT_FOUND');
    }

    const downloadFilename = `payment-proof-${proofKeyMatch[1]}.${proofKeyMatch[3]}`;
    const securityHeaders: Record<string, string> = {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename="${downloadFilename}"`,
      'Content-Security-Policy': "default-src 'none'; sandbox",
    };

    if (env.MEDIA_BUCKET) {
      const obj = await env.MEDIA_BUCKET.get(proofKey);
      if (!obj || !obj.body) {
        return jsonError('Payment proof object not found in storage.', 404, 'PROOF_NOT_FOUND');
      }
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      for (const [k, v] of Object.entries(securityHeaders)) {
        headers.set(k, v);
      }
      return new Response(obj.body, { status: 200, headers });
    }

    const localObj = runtimeState.paymentProofs.get(proofKey);
    if (!localObj) {
      return jsonError('Payment proof object not found.', 404, 'PROOF_NOT_FOUND');
    }
    return new Response(new Uint8Array(localObj.data), {
      status: 200,
      headers: {
        'Content-Type': localObj.contentType,
        ...securityHeaders,
      },
    });
  }

  // =========================================================================
  // 11. ADMIN MANUAL VERIFICATION FOR BANK TRANSFER / SWIFT (`payments:manage`)
  // =========================================================================
  const verifyBankMatch = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/verify-bank-transfer$/);
  if (verifyBankMatch && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'payments:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedOrderNumber = safeDecodeURIComponent(verifyBankMatch[1]);
    const orderNumber = decodedOrderNumber ? decodedOrderNumber.trim() : '';
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }
    const parsed = await parseJsonBody<{
      wireReference?: unknown;
      receivedAmountSubunits?: unknown;
      receivedCurrency?: unknown;
      notes?: unknown;
    }>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const existing = await findOrderByNumber(env, orderNumber);
    if (!existing) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }
    if (String(existing.paymentMethod || '') !== 'bank_transfer') {
      return jsonError(
        'Manual bank verification applies only to bank transfer / SWIFT orders.',
        400,
        'NOT_BANK_TRANSFER',
      );
    }
    if (existing.paymentStatus === 'paid') {
      return jsonError('This order is already marked as paid.', 409, 'ALREADY_PAID');
    }

    const wireRef =
      typeof parsed.data.wireReference === 'string' && parsed.data.wireReference.trim().length >= 4
        ? parsed.data.wireReference.trim().slice(0, 80)
        : '';
    if (!wireRef) {
      return jsonError(
        'Bank / SWIFT UTR or remittance reference (min 4 characters) is required.',
        400,
        'WIRE_REFERENCE_REQUIRED',
      );
    }

    const expectedCurrency = String(
      existing.providerCurrency || existing.paymentCurrency || existing.currency || 'INR',
    ).toUpperCase();
    const receivedCurrency =
      typeof parsed.data.receivedCurrency === 'string' && parsed.data.receivedCurrency.trim()
        ? parsed.data.receivedCurrency.trim().toUpperCase()
        : expectedCurrency;
    if (receivedCurrency !== expectedCurrency) {
      return jsonError(
        `Received currency "${receivedCurrency}" does not match expected order currency "${expectedCurrency}".`,
        400,
        'CURRENCY_MISMATCH',
      );
    }

    const expectedSubunits =
      typeof existing.providerAmountSubunits === 'number' && existing.providerAmountSubunits > 0
        ? Math.round(existing.providerAmountSubunits)
        : Math.round((Number(existing.totalINR) || 0) * 100);
    const receivedSubunits =
      parsed.data.receivedAmountSubunits !== undefined && parsed.data.receivedAmountSubunits !== null
        ? Math.round(Number(parsed.data.receivedAmountSubunits))
        : expectedSubunits;
    if (!Number.isFinite(receivedSubunits) || receivedSubunits < expectedSubunits) {
      return jsonError(
        'Received bank transfer amount is less than the expected order total.',
        400,
        'INSUFFICIENT_REMITTANCE_AMOUNT',
      );
    }

    const notes =
      typeof parsed.data.notes === 'string' ? parsed.data.notes.trim().slice(0, 300) : '';
    const nowIso = new Date().toISOString();

    const updatedOrder: Record<string, unknown> = {
      ...existing,
      status: 'confirmed_live',
      paymentStatus: 'paid',
      fulfillmentStatus:
        existing.fulfillmentStatus === 'pending' ? 'confirmed' : existing.fulfillmentStatus,
      gatewayPaymentId: wireRef,
      transactionRef: wireRef,
      paymentVerifiedBy: guard.actor.id,
      paymentVerifiedAt: nowIso,
      paymentLabel: `Bank Transfer / SWIFT Verified (${wireRef})`,
      updatedAt: nowIso,
    };

    const updRes = await updateAuthoritativeOrder(env, updatedOrder);
    if (!updRes.ok) {
      return jsonError(
        updRes.error || 'Failed to confirm bank transfer order.',
        updRes.stale ? 409 : 503,
        updRes.code === ORDER_STALE_WRITE_CODE ? ORDER_STALE_WRITE_CODE : 'ORDER_UPDATE_FAILED',
      );
    }

    await upsertPaymentLedger(env, {
      orderId: typeof existing.id === 'string' ? existing.id : null,
      orderNumber,
      provider: 'bank_transfer',
      gatewayOrderId: String(existing.gatewayOrderId || orderNumber),
      gatewayPaymentId: wireRef,
      amountSubunits: receivedSubunits,
      currency: expectedCurrency,
      status: 'captured',
      rawMeta: {
        verifiedBy: guard.actor.id,
        reconciliationStatus: 'manual_verified',
        notes,
      },
    });

    await recordOrderEvent(env, {
      orderNumber,
      eventType: 'bank_transfer_verified',
      title: `Bank transfer / SWIFT payment verified (${wireRef})`,
      details: {
        wireReference: wireRef,
        receivedSubunits,
        receivedCurrency,
        notes,
      },
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
    });
    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'bank_transfer_verified',
      entityType: 'payment',
      entityId: orderNumber,
      changes: { wireReference: wireRef, receivedSubunits, receivedCurrency, notes },
    });

    await dispatchCustomerOrderPush(env, {
      event: 'payment_confirmed',
      userId: typeof existing.userId === 'string' ? existing.userId : null,
      orderNumber,
      eventKeySuffix: wireRef,
    });

    return jsonResponse({
      ok: true,
      orderNumber,
      paymentStatus: 'paid',
      fulfillmentStatus: updatedOrder.fulfillmentStatus,
      wireReference: wireRef,
      verifiedAt: nowIso,
    });
  }

  return null;
}
