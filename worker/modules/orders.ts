import { BUSINESS_CONFIG } from '../../src/config/business';
import { getApplicableVolumeDiscount, PRODUCTS } from '../../src/data/products';
import type { Product, ProductVariant } from '../../src/types/store';
import { randomHex, sha256Hex, timingSafeEqualString } from '../lib/crypto';
import { assertProductionPersistence } from '../lib/env';
import {
  buildPaginationMeta,
  isValidEmail,
  jsonError,
  jsonResponse,
  parseContentRangeTotal,
  parseJsonBody,
  parsePaginationParams,
} from '../lib/http';
import { enforceRateLimit } from '../lib/rateLimit';
import {
  findIdempotentOrder,
  isSupabaseConfigured,
  recordAuditLog,
  recordOrderEvent,
  recordStockMovement,
  runtimeState,
  saveIdempotentOrder,
  supabaseAdminFetch,
  upsertRuntimeOrder,
  type OrderInternalNote,
  type OrderRefundRecord,
} from '../lib/state';
import { verifyTurnstileToken } from '../lib/turnstile';
import type { Env, FulfillmentStatusValue, PaymentMethodKey, PaymentStatusValue } from '../types';
import { requireAdmin, verifySupabaseCustomerJwt } from './auth';
import { sendLowStockAdminNotification, sendOrderNotification } from './notifications';
import { buildPublicTrackingUrl, detectGatewayConfig, isCodEnabled } from './payments';

const VALID_FULFILLMENT_STATUSES = new Set<FulfillmentStatusValue>([
  'pending',
  'confirmed',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
]);

const VALID_PAYMENT_STATUSES = new Set<PaymentStatusValue>([
  'paid',
  'sandbox_paid',
  'pending',
  'failed',
  'refunded',
]);

const ONLINE_PAYMENT_METHODS = new Set<PaymentMethodKey>([
  'upi',
  'card',
  'netbanking',
  'international_card',
]);

const INDIA_PIN_REGEX = /^[1-9][0-9]{5}$/;
const INDIA_MOBILE_REGEX = /^[6-9][0-9]{9}$/;

interface VerifiedOrderItem {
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
  baseUnitPriceINR: number;
  unitPriceINR: number;
  volumeDiscountPercent: number;
  minOrderQty: number;
  quantity: number;
  lineTotalINR: number;
}

interface ValidatedCustomerAddress {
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

function findAuthoritativeProduct(productId: string): Product | null {
  const runtimeMatch = runtimeState.products.find(
    (p) => String(p.id) === productId,
  ) as Product | undefined;
  if (runtimeMatch && Array.isArray(runtimeMatch.variants)) {
    return runtimeMatch;
  }
  return PRODUCTS.find((p) => p.id === productId) || null;
}

function findAuthoritativeVariant(product: Product, variantId: string): ProductVariant | null {
  return product.variants.find((v) => v.id === variantId) || null;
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

function validateCustomerAddress(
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
  } else if (postalCode.length < 3) {
    fieldErrors.postalCode = 'Postal code is required.';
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

function validateAndPriceOrderItems(
  rawItems: unknown[],
  options: {
    shippingMethod: string;
    countryCode: string;
    promoCode?: string;
  },
):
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
  | { ok: false; status: number; code: string; message: string } {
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

  const verifiedItems: VerifiedOrderItem[] = [];
  let subtotalINR = 0;
  let volumeSavingsINR = 0;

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

    const catalogProduct = findAuthoritativeProduct(productId);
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
      catalogProduct.availability === 'out_of_stock'
    ) {
      return {
        ok: false,
        status: 400,
        code: 'PRODUCT_UNAVAILABLE',
        message: `"${catalogProduct.name}" is currently unavailable for purchase.`,
      };
    }

    const baseVariantId = variantId.split('__')[0];
    const catalogVariant = findAuthoritativeVariant(catalogProduct, baseVariantId);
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

    if (
      typeof catalogProduct.stockQuantity === 'number' &&
      catalogProduct.stockQuantity > 0 &&
      qty > catalogProduct.stockQuantity
    ) {
      return {
        ok: false,
        status: 400,
        code: 'INSUFFICIENT_STOCK',
        message: `Only ${catalogProduct.stockQuantity} unit(s) of "${catalogProduct.name}" are available.`,
      };
    }

    const volDiscount = getApplicableVolumeDiscount(catalogVariant.volumeDiscounts, qty);
    const unitPriceINR = Math.round(catalogVariant.priceINR * (1 - volDiscount / 100));
    const lineTotalINR = unitPriceINR * qty;

    subtotalINR += lineTotalINR;
    volumeSavingsINR += Math.max(0, (catalogVariant.priceINR - unitPriceINR) * qty);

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
      selectedSize:
        typeof item.selectedSize === 'string' && item.selectedSize.trim()
          ? item.selectedSize.trim().slice(0, 40)
          : undefined,
      selectedColor:
        typeof item.selectedColor === 'string' && item.selectedColor.trim()
          ? item.selectedColor.trim().slice(0, 40)
          : undefined,
      baseUnitPriceINR: catalogVariant.priceINR,
      unitPriceINR,
      volumeDiscountPercent: volDiscount,
      minOrderQty: moq,
      quantity: qty,
      lineTotalINR,
    });
  }

  const rawPromo = (options.promoCode || '').trim().toUpperCase();
  const promoRule = rawPromo ? BUSINESS_CONFIG.demoPromoCodes[rawPromo] : undefined;
  const discountINR = promoRule ? Math.round((subtotalINR * promoRule.percentOff) / 100) : 0;
  const appliedPromoCode = promoRule ? rawPromo : null;

  const isIndia = options.countryCode === 'IN';
  let resolvedShippingMethod = isIndia
    ? options.shippingMethod === 'domestic_express'
      ? 'domestic_express'
      : 'domestic_standard'
    : 'international_quote';
  let shippingLabel = 'Standard Domestic Courier (India)';
  let shippingINR: number | null = 0;

  if (!isIndia) {
    resolvedShippingMethod = 'international_quote';
    shippingLabel = 'International Export Freight (Quoted Separately)';
    shippingINR = null;
  } else if (resolvedShippingMethod === 'domestic_express') {
    shippingLabel = 'Priority Express Parcel (India)';
    shippingINR = BUSINESS_CONFIG.domesticShipping.expressRateINR;
  } else {
    shippingLabel = 'Standard Domestic Courier (India)';
    shippingINR =
      subtotalINR >= BUSINESS_CONFIG.domesticShipping.freeThresholdINR
        ? 0
        : BUSINESS_CONFIG.domesticShipping.standardRateINR;
  }

  const taxableAmount = Math.max(0, subtotalINR - discountINR);
  const taxRatePercent = isIndia ? BUSINESS_CONFIG.domesticShipping.estimatedGstPercent : 0;
  const taxINR =
    isIndia && taxRatePercent > 0 ? Math.round((taxableAmount * taxRatePercent) / 100) : 0;
  const totalINR = Math.max(1, taxableAmount + (shippingINR ?? 0) + taxINR);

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

async function persistOrderAtomically(
  env: Env,
  order: Record<string, unknown>,
  items: VerifiedOrderItem[],
  customer: ValidatedCustomerAddress,
  idempotencyKey?: string,
): Promise<void> {
  if (!isSupabaseConfigured(env)) return;

  // Prefer transactional PostgreSQL RPC that inserts orders + order_items atomically
  const rpcRes = await supabaseAdminFetch(env, 'rpc/create_order_atomic', {
    method: 'POST',
    body: JSON.stringify({
      p_order_number: order.orderNumber,
      p_idempotency_key: idempotencyKey || null,
      p_user_id: order.userId || null,
      p_is_guest: order.isGuestOrder !== false,
      p_guest_access_token_hash: order.guestAccessTokenHash || null,
      p_status: order.status || 'order_placed',
      p_fulfillment_status: order.fulfillmentStatus || 'pending',
      p_payment_status: order.paymentStatus || 'pending',
      p_payment_provider: order.paymentProvider || 'cod',
      p_payment_method: order.paymentMethod || 'cod',
      p_payment_label: order.paymentLabel || '',
      p_currency: order.currency || 'INR',
      p_subtotal_inr: Number(order.subtotalINR) || 0,
      p_discount_inr: Number(order.discountINR) || 0,
      p_shipping_inr: order.shippingINR === null ? null : Number(order.shippingINR) || 0,
      p_tax_inr: Number(order.taxINR) || 0,
      p_total_inr: Number(order.totalINR) || 0,
      p_customer_name: customer.fullName,
      p_customer_email: customer.email || '',
      p_customer_phone: customer.phone,
      p_shipping_address: customer,
      p_payload: order,
      p_items: items.map((item) => ({
        product_id: item.productId,
        variant_id: item.variantId,
        sku: item.sku,
        product_name: item.productName,
        variant_label: item.variantLabel,
        selected_size: item.selectedSize || null,
        selected_color: item.selectedColor || null,
        unit_price_inr: item.unitPriceINR,
        quantity: item.quantity,
        line_total_inr: item.lineTotalINR,
      })),
    }),
  });

  if (rpcRes && rpcRes.ok) {
    return;
  }

  // Fallback to direct orders table upsert if migration 0003 RPC hasn't been applied yet
  await supabaseAdminFetch(env, 'orders', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      order_number: order.orderNumber,
      guest_access_token_hash: order.guestAccessTokenHash || null,
      status: order.status || 'order_placed',
      fulfillment_status: order.fulfillmentStatus || 'pending',
      payment_status: order.paymentStatus || 'pending',
      payment_provider: order.paymentProvider || 'cod',
      total_inr: Number(order.totalINR) || 0,
      payload: order,
      updated_at: String(order.updatedAt || new Date().toISOString()),
    }),
  });
}

async function applyOrderStockDelta(
  env: Env,
  rawItems: unknown,
  direction: -1 | 1,
  reason: string,
  orderNumber: string,
  actor?: { id?: string | null; role?: string },
): Promise<void> {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return;

  const isUuid =
    typeof actor?.id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor.id);

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, unknown>;
    const productId = typeof item.productId === 'string' ? item.productId.trim() : '';
    const variantId = typeof item.variantId === 'string' ? item.variantId.trim() : null;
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
        }),
      });
      if (rpcRes && rpcRes.ok) {
        const rows = (await rpcRes.json()) as Array<{
          ok?: boolean;
          new_qty?: number | null;
          low_stock_threshold?: number;
          crossed_low_stock?: boolean;
        }>;
        const res = rows[0];
        if (direction === -1 && res?.ok && res.crossed_low_stock && typeof res.new_qty === 'number') {
          const salesEmail =
            typeof runtimeState.businessSettings?.salesEmail === 'string'
              ? runtimeState.businessSettings.salesEmail
              : BUSINESS_CONFIG.emailPlaceholder;
          if (salesEmail && !salesEmail.includes('example.com')) {
            await sendLowStockAdminNotification(env, salesEmail, {
              productId,
              productName,
              sku,
              newQuantity: res.new_qty,
              threshold: res.low_stock_threshold ?? 10,
              reason: `${reason} (${orderNumber})`,
            });
          }
        }
      }
      continue;
    }

    // Local development fallback
    const prod = findAuthoritativeProduct(productId);
    const prevOverride = runtimeState.inventoryOverrides.get(productId);
    const prevQty =
      typeof prevOverride?.stockQuantity === 'number'
        ? (prevOverride.stockQuantity as number)
        : typeof prod?.stockQuantity === 'number'
        ? prod.stockQuantity
        : null;

    if (prevQty !== null) {
      const nextQty = Math.max(0, prevQty + delta);
      const threshold = Number(prevOverride?.lowStockThreshold ?? prod?.lowStockThreshold ?? 10);
      const availability =
        nextQty === 0
          ? 'out_of_stock'
          : (prevOverride?.availability ?? prod?.availability) === 'out_of_stock' && nextQty > 0
          ? 'in_stock'
          : String(prevOverride?.availability ?? prod?.availability ?? 'in_stock');

      runtimeState.inventoryOverrides.set(productId, {
        ...(prevOverride || {}),
        productId,
        stockQuantity: nextQty,
        lowStockThreshold: threshold,
        availability,
        updatedAt: new Date().toISOString(),
      });

      await recordStockMovement(env, {
        productId,
        variantId,
        sku,
        delta,
        previousQty: prevQty,
        newQty: nextQty,
        reason,
        referenceId: orderNumber,
        actorUserId: actor?.id || null,
        actorRole: actor?.role || 'system',
      });
    }
  }
}

async function syncOrderToSupabase(env: Env, order: Record<string, unknown>): Promise<void> {
  await supabaseAdminFetch(env, 'orders', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      order_number: order.orderNumber,
      guest_access_token_hash: order.guestAccessTokenHash || null,
      status: order.status || 'order_placed',
      fulfillment_status: order.fulfillmentStatus || 'pending',
      payment_status: order.paymentStatus || 'pending',
      payment_provider: order.paymentProvider || 'cod',
      total_inr: Number(order.totalINR) || 0,
      payload: order,
      updated_at: String(order.updatedAt || new Date().toISOString()),
    }),
  });
}

function stripSensitiveOrderFields(order: Record<string, unknown>): Record<string, unknown> {
  const clone = { ...order };
  delete clone.guestAccessTokenHash;
  return clone;
}

function formatTrackedOrderResponse(order: Record<string, unknown>): Record<string, unknown> {
  const customerObj = (order.customer || {}) as Record<string, unknown>;
  return {
    orderNumber: order.orderNumber,
    isGuestOrder: order.isGuestOrder !== false,
    status: order.status || 'order_placed',
    fulfillmentStatus: order.fulfillmentStatus || 'pending',
    paymentStatus: order.paymentStatus || 'pending',
    paymentMethod: order.paymentMethod || null,
    paymentLabel: order.paymentLabel || null,
    shippingLabel: order.shippingLabel || null,
    courierName: order.courierName || null,
    trackingNumber: order.trackingNumber || null,
    items: Array.isArray(order.items) ? order.items : [],
    subtotalINR: Number(order.subtotalINR) || 0,
    discountINR: Number(order.discountINR) || 0,
    shippingINR: order.shippingINR === null ? null : Number(order.shippingINR) || 0,
    taxINR: Number(order.taxINR) || 0,
    totalINR: Number(order.totalINR) || 0,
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

async function findOrderByNumber(
  env: Env,
  orderNumber: string,
): Promise<Record<string, unknown> | null> {
  const memMatch = runtimeState.orders.find((o) => String(o.orderNumber) === orderNumber) || null;
  if (memMatch) return memMatch;

  if (isSupabaseConfigured(env)) {
    const supaRes = await supabaseAdminFetch(
      env,
      `orders?order_number=eq.${encodeURIComponent(orderNumber)}&select=payload&limit=1`,
      { method: 'GET' },
    );
    if (supaRes && supaRes.ok) {
      const rows = (await supaRes.json()) as { payload?: Record<string, unknown> }[];
      if (rows[0]?.payload) {
        return rows[0].payload;
      }
    }
  }
  return null;
}

// Customer JWT verification is centralized in ./auth (verifySupabaseCustomerJwt)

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

    const priced = validateAndPriceOrderItems(rawItems, {
      shippingMethod,
      countryCode,
      promoCode,
    });
    if (!priced.ok) {
      return jsonError(priced.message, priced.status, priced.code);
    }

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
      },
      paymentAvailability: {
        codEnabled,
        codAvailableForOrder,
        codUnavailableReason,
        codMaxOrderINR,
        onlinePaymentsConfigured: gatewayConfig.onlinePaymentsConfigured,
        activeOnlineProvider: gatewayConfig.onlinePaymentsConfigured
          ? gatewayConfig.activeProvider
          : null,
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

    // Path C: Authenticated Supabase customer — strictly matched ONLY by verified user_id.
    // NEVER exposes guest orders solely by matching email or phone numbers.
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

    return jsonResponse(formatTrackedOrderResponse(order));
  }

  // 2. Authoritative Server-Side Order Creation (Idempotent, Never Trusts Client Prices/Totals)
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

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'order_create',
      limit: 12,
      windowSeconds: 300,
      identifier: idEmail || idPhone || null,
      identifierLimit: 8,
    });
    if (rateLimited) return rateLimited;

    // 2a. Persisted idempotency protection against accidental double-clicks or network retries
    const rawIdempotencyKey =
      request.headers.get('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    const idempotencyKey = rawIdempotencyKey ? rawIdempotencyKey.slice(0, 128) : '';

    if (idempotencyKey) {
      const persistedIdemp = await findIdempotentOrder(env, idempotencyKey);
      if (persistedIdemp) {
        const existingOrder = await findOrderByNumber(env, persistedIdemp.orderNumber);
        if (existingOrder) {
          return jsonResponse(
            {
              ok: true,
              idempotentReplay: true,
              orderNumber: persistedIdemp.orderNumber,
              guestAccessToken: persistedIdemp.guestAccessToken,
              order: stripSensitiveOrderFields(existingOrder),
            },
            200,
          );
        }
      }

      if (isSupabaseConfigured(env)) {
        const supaIdemp = await supabaseAdminFetch(
          env,
          `orders?idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&select=order_number,payload&limit=1`,
          { method: 'GET' },
        );
        if (supaIdemp && supaIdemp.ok) {
          const rows = (await supaIdemp.json()) as {
            order_number?: string;
            payload?: Record<string, unknown>;
          }[];
          if (rows[0]?.order_number && rows[0]?.payload) {
            return jsonResponse(
              {
                ok: true,
                idempotentReplay: true,
                orderNumber: rows[0].order_number,
                order: stripSensitiveOrderFields(rows[0].payload),
              },
              200,
            );
          }
        }
      }
    }

    // Derive customer ownership strictly from verified Bearer JWT; enforce Turnstile for guests
    const verifiedCustomer = await verifySupabaseCustomerJwt(request, env);
    if (!verifiedCustomer) {
      const turnstile = await verifyTurnstileToken(request, env, body.turnstileToken);
      if (!turnstile.ok) return turnstile.response;
    }

    // 2b. Server-side validation of customer & delivery address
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

    // 2c. Authoritative server-side catalog & price verification (completely ignores browser prices/totals)
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const shippingMethod =
      typeof body.shippingMethod === 'string'
        ? body.shippingMethod.trim()
        : isIndia
        ? 'domestic_standard'
        : 'international_quote';
    const promoCode = typeof body.promoCode === 'string' ? body.promoCode : '';

    const priced = validateAndPriceOrderItems(rawItems, {
      shippingMethod,
      countryCode: customer.countryCode,
      promoCode,
    });
    if (!priced.ok) {
      return jsonError(priced.message, priced.status, priced.code);
    }

    // 2d. Honest payment method validation (never marks unpaid orders as paid)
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
      paymentProvider = 'bank_transfer';
      orderStatus = isIndia ? 'order_placed' : 'export_enquiry_logged';
      paymentLabel = isIndia
        ? 'Bank Transfer (NEFT / RTGS — Verification Pending)'
        : 'International Export Quote & Proforma Invoice Pending';
    } else {
      return jsonError('Unsupported payment method.', 400, 'UNSUPPORTED_PAYMENT_METHOD');
    }

    // 2e. Generate unpredictable non-sequential order reference & 256-bit guest access token
    const orderNumber = generateUniqueOrderNumber();
    const guestAccessToken = randomHex(32);
    const guestAccessTokenHash = await sha256Hex(guestAccessToken);
    const now = new Date().toISOString();

    const currency =
      typeof body.currency === 'string' && ['INR', 'USD', 'GBP', 'EUR', 'AED'].includes(body.currency)
        ? body.currency
        : 'INR';

    const orderNotes =
      typeof body.orderNotes === 'string' ? body.orderNotes.trim().slice(0, 600) : '';

    const verifiedUserId = verifiedCustomer ? verifiedCustomer.id : null;
    const isGuestOrder = !verifiedUserId;

    // Always force honest initial paymentStatus & fulfillmentStatus server-side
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
    };

    upsertRuntimeOrder(record);
    await persistOrderAtomically(env, record, priced.items, customer, idempotencyKey || undefined);
    await applyOrderStockDelta(env, priced.items, -1, 'Order placed — stock allocated', orderNumber, {
      id: verifiedUserId,
      role: verifiedUserId ? 'customer' : 'system',
    });
    await recordOrderEvent(env, {
      orderNumber,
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
    if (idempotencyKey) {
      await saveIdempotentOrder(env, idempotencyKey, orderNumber, null, guestAccessToken);
    }

    await recordAuditLog(env, {
      actorRole: 'system',
      action: 'guest_order_created',
      entityType: 'order',
      entityId: orderNumber,
      changes: {
        paymentMethod: requestedMethod,
        paymentStatus: 'pending',
        fulfillmentStatus: 'pending',
        itemCount: priced.items.length,
        totalINR: priced.totalINR,
      },
    });

    if (customer.email) {
      const trackingUrl = buildPublicTrackingUrl(env, orderNumber);
      await sendOrderNotification(env, 'order_received', customer.email, {
        orderNumber,
        customerName: customer.fullName,
        totalINR: priced.totalINR,
        trackingUrl,
      });
    }

    return jsonResponse(
      {
        ok: true,
        idempotentReplay: false,
        orderNumber,
        guestAccessToken,
        order: stripSensitiveOrderFields(record),
      },
      201,
    );
  }

  // 3. Secure Order Tracking Status (requires X-Order-Token header or Bearer JWT; NEVER reads ?token= from URL)
  if (pathname.startsWith('/api/orders/') && request.method === 'GET') {
    const orderNumber = decodeURIComponent(pathname.slice('/api/orders/'.length)).trim();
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

    // Security: NEVER accept guest access tokens from URL query parameters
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

    // Path A: Admin Bearer session
    if (hasAuthHeader) {
      const adminGuard = await requireAdmin(request, env);
      if (adminGuard.authorized) {
        authorized = true;
      }
    }

    // Path B: Valid Guest Order Access Token (constant-time SHA-256 comparison)
    if (!authorized && providedGuestToken && typeof order.guestAccessTokenHash === 'string') {
      const providedHash = await sha256Hex(providedGuestToken);
      if (timingSafeEqualString(providedHash, order.guestAccessTokenHash)) {
        authorized = true;
      }
    }

    // Path C: Authenticated Supabase customer — strictly matched ONLY by verified user_id.
    // NEVER exposes guest orders solely by matching email or phone numbers.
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

    return jsonResponse(formatTrackedOrderResponse(order));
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
        const safeQ = q.replace(/[*(),]/g, '');
        filters.push(
          `or=(order_number.ilike.*${encodeURIComponent(safeQ)}*,customer_name.ilike.*${encodeURIComponent(safeQ)}*,customer_email.ilike.*${encodeURIComponent(safeQ)}*,customer_phone.ilike.*${encodeURIComponent(safeQ)}*)`,
        );
      }

      const query = [
        ...filters,
        'select=payload',
        'order=updated_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');

      const supaRes = await supabaseAdminFetch(env, `orders?${query}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as { payload?: Record<string, unknown> }[];
        const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
        const orders = rows
          .map((r) => (r.payload ? stripSensitiveOrderFields(r.payload) : null))
          .filter((p): p is Record<string, unknown> => Boolean(p));
        return jsonResponse({
          orders,
          pagination: buildPaginationMeta(page, limit, total),
          source: 'supabase',
        });
      }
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
    for (const orderNumber of orderNumbers) {
      const existing = await findOrderByNumber(env, orderNumber);
      if (!existing) continue;
      const prevStatus = String(existing.fulfillmentStatus || 'pending');
      if (prevStatus === targetStatus) continue;

      const updated: Record<string, unknown> = {
        ...existing,
        fulfillmentStatus: targetStatus,
        updatedAt: new Date().toISOString(),
      };
      upsertRuntimeOrder(updated);
      await syncOrderToSupabase(env, updated);

      if (targetStatus === 'cancelled' && prevStatus !== 'cancelled') {
        await applyOrderStockDelta(
          env,
          existing.items,
          1,
          'Order cancelled — stock restocked',
          orderNumber,
          { id: guard.actor.id, role: guard.actor.role },
        );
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

      updatedCount += 1;
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'orders_bulk_status_updated',
      entityType: 'order',
      entityId: `bulk:${updatedCount}`,
      changes: { targetStatus, updatedCount, orderNumbers: orderNumbers.slice(0, 20) },
    });

    return jsonResponse({ ok: true, updatedCount, fulfillmentStatus: targetStatus });
  }

  // 4c. Admin Order Details: Timeline Events + Internal Notes + Refunds (`orders:manage`)
  if (
    pathname.startsWith('/api/admin/orders/') &&
    pathname.endsWith('/details') &&
    request.method === 'GET'
  ) {
    const guard = await requireAdmin(request, env, 'orders:manage');
    if (!guard.authorized) return guard.response;

    const orderNumber = decodeURIComponent(
      pathname.slice('/api/admin/orders/'.length, -'/details'.length),
    ).trim();
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }

    const order = await findOrderByNumber(env, orderNumber);
    if (!order) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    let events = runtimeState.orderEvents.filter((e) => e.orderNumber === orderNumber);
    let notes = runtimeState.orderNotes.filter((n) => n.orderNumber === orderNumber);
    let refunds = runtimeState.orderRefunds.filter((r) => r.orderNumber === orderNumber);

    if (isSupabaseConfigured(env)) {
      const [evRes, noteRes, refRes] = await Promise.all([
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
          reason: String(r.reason || ''),
          status: (r.status as OrderRefundRecord['status']) || 'processed',
          actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
          createdAt: String(r.created_at),
        }));
      }
    }

    return jsonResponse({
      ok: true,
      order: stripSensitiveOrderFields(order),
      events,
      notes,
      refunds,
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

    const orderNumber = decodeURIComponent(
      pathname.slice('/api/admin/orders/'.length, -'/notes'.length),
    ).trim();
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

    runtimeState.orderNotes.unshift(record);
    const isUuid =
      typeof guard.actor.id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(guard.actor.id);

    await supabaseAdminFetch(env, 'order_notes', {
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

  // 4e. Admin Live Gateway Refund (`payments:manage`) — NEVER simulates gateway refunds
  if (
    pathname.startsWith('/api/admin/orders/') &&
    pathname.endsWith('/refund') &&
    request.method === 'POST'
  ) {
    const guard = await requireAdmin(request, env, 'payments:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const orderNumber = decodeURIComponent(
      pathname.slice('/api/admin/orders/'.length, -'/refund'.length),
    ).trim();
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }

    const parsed = await parseJsonBody<{
      amountINR?: unknown;
      reason?: unknown;
      restock?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const existing = await findOrderByNumber(env, orderNumber);
    if (!existing) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    if (String(existing.paymentStatus || '') === 'refunded') {
      return jsonError('This order has already been marked refunded.', 409, 'ALREADY_REFUNDED');
    }

    const orderTotal = Number(existing.totalINR) || 0;
    const requestedAmount =
      parsed.data.amountINR !== undefined && parsed.data.amountINR !== null
        ? Number(parsed.data.amountINR)
        : orderTotal;
    if (!Number.isFinite(requestedAmount) || requestedAmount <= 0 || requestedAmount > orderTotal) {
      return jsonError(
        `Refund amount must be between ₹1 and ₹${orderTotal.toLocaleString('en-IN')}.`,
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
    const amountSubunits = Math.round(requestedAmount * 100);
    let gatewayRefundId: string | null = null;

    if (provider === 'razorpay') {
      const keyId = env.RAZORPAY_KEY_ID?.trim();
      const keySecret = env.RAZORPAY_KEY_SECRET?.trim();
      if (!keyId || !keySecret) {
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
      const res = await fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(gatewayPaymentId)}/refund`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            amount: amountSubunits,
            notes: { order_number: orderNumber, reason },
          }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        id?: string;
        error?: { description?: string };
      };
      if (!res.ok || !data.id) {
        return jsonError(
          data.error?.description || 'Razorpay refund request failed.',
          502,
          'RAZORPAY_REFUND_FAILED',
        );
      }
      gatewayRefundId = data.id;
    } else if (provider === 'stripe') {
      const stripeSecret = env.STRIPE_SECRET_KEY?.trim();
      if (!stripeSecret) {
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
      const form = new URLSearchParams({
        payment_intent: gatewayPaymentId,
        amount: String(amountSubunits),
        'metadata[order_number]': orderNumber,
        'metadata[reason]': reason,
      });
      const res = await fetch('https://api.stripe.com/v1/refunds', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeSecret}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
      const data = (await res.json().catch(() => ({}))) as {
        id?: string;
        error?: { message?: string };
      };
      if (!res.ok || !data.id) {
        return jsonError(
          data.error?.message || 'Stripe refund request failed.',
          502,
          'STRIPE_REFUND_FAILED',
        );
      }
      gatewayRefundId = data.id;
    } else if (provider === 'cashfree') {
      const cfId = env.CASHFREE_CLIENT_ID?.trim();
      const cfSecret = env.CASHFREE_CLIENT_SECRET?.trim();
      if (!cfId || !cfSecret) {
        return jsonError(
          'Cashfree credentials are not configured on the server; cannot execute live refund.',
          503,
          'GATEWAY_NOT_CONFIGURED',
        );
      }
      const cfBase =
        env.CASHFREE_ENV === 'production'
          ? 'https://api.cashfree.com/pg/orders'
          : 'https://sandbox.cashfree.com/pg/orders';
      const refundId = `ref_${orderNumber}_${Date.now()}`.slice(0, 40);
      const res = await fetch(`${cfBase}/${encodeURIComponent(gatewayOrderId)}/refunds`, {
        method: 'POST',
        headers: {
          'x-client-id': cfId,
          'x-client-secret': cfSecret,
          'x-api-version': '2023-08-01',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refund_amount: requestedAmount,
          refund_id: refundId,
          refund_note: reason,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        cf_refund_id?: string;
        refund_id?: string;
        message?: string;
      };
      if (!res.ok) {
        return jsonError(
          data.message || 'Cashfree refund request failed.',
          502,
          'CASHFREE_REFUND_FAILED',
        );
      }
      gatewayRefundId = data.cf_refund_id || data.refund_id || refundId;
    } else if (provider !== 'cod' && provider !== 'bank_transfer') {
      return jsonError(
        `Provider "${provider}" does not support automated refunds.`,
        400,
        'UNSUPPORTED_REFUND_PROVIDER',
      );
    }

    const now = new Date().toISOString();
    const refundRecord: OrderRefundRecord = {
      id: `rfnd_${Date.now()}_${randomHex(3)}`,
      orderNumber,
      provider,
      gatewayRefundId,
      amountINR: requestedAmount,
      reason,
      status: 'processed',
      actorUserId: guard.actor.id,
      createdAt: now,
    };
    runtimeState.orderRefunds.unshift(refundRecord);

    const isUuid =
      typeof guard.actor.id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(guard.actor.id);

    await supabaseAdminFetch(env, 'order_refunds', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        order_number: orderNumber,
        provider,
        gateway_refund_id: gatewayRefundId,
        amount_inr: requestedAmount,
        reason,
        status: 'processed',
        ...(isUuid ? { actor_user_id: guard.actor.id } : {}),
        created_at: now,
      }),
    });

    const updatedOrder: Record<string, unknown> = {
      ...existing,
      paymentStatus: 'refunded',
      updatedAt: now,
    };
    upsertRuntimeOrder(updatedOrder);
    await syncOrderToSupabase(env, updatedOrder);

    if (parsed.data.restock !== false && String(existing.fulfillmentStatus || '') !== 'cancelled') {
      await applyOrderStockDelta(
        env,
        existing.items,
        1,
        `Order refunded (${reason.slice(0, 80)}) — stock restocked`,
        orderNumber,
        { id: guard.actor.id, role: guard.actor.role },
      );
    }

    await recordOrderEvent(env, {
      orderNumber,
      eventType: 'order_refunded',
      title: `Refund processed (₹${requestedAmount.toLocaleString('en-IN')}) via ${provider.toUpperCase()}`,
      details: { amountINR: requestedAmount, provider, gatewayRefundId, reason },
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
    });

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'order_refunded',
      entityType: 'payment',
      entityId: orderNumber,
      changes: { provider, gatewayRefundId, amountINR: requestedAmount, reason },
    });

    const customerObj = (updatedOrder.customer || {}) as Record<string, unknown>;
    const recipient = String(customerObj.email || '');
    if (recipient) {
      await sendOrderNotification(env, 'refund_update', recipient, {
        orderNumber,
        customerName: String(customerObj.fullName || 'Customer'),
        totalINR: requestedAmount,
      });
    }

    return jsonResponse({
      ok: true,
      refund: refundRecord,
      order: stripSensitiveOrderFields(updatedOrder),
    });
  }

  // 5. Admin update order fulfillment / tracking / payment status (with audit log, restock & notifications)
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
    const orderNumber = decodeURIComponent(rawSegment).trim();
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

    const updated: Record<string, unknown> = {
      ...existing,
      updatedAt: new Date().toISOString(),
    };

    if (typeof patch.fulfillmentStatus === 'string') {
      if (!VALID_FULFILLMENT_STATUSES.has(patch.fulfillmentStatus as FulfillmentStatusValue)) {
        return jsonError('Invalid fulfillment status.', 400, 'INVALID_FULFILLMENT_STATUS');
      }
      updated.fulfillmentStatus = patch.fulfillmentStatus;
    }

    if (typeof patch.paymentStatus === 'string') {
      if (!VALID_PAYMENT_STATUSES.has(patch.paymentStatus as PaymentStatusValue)) {
        return jsonError('Invalid payment status.', 400, 'INVALID_PAYMENT_STATUS');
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

    upsertRuntimeOrder(updated);
    await syncOrderToSupabase(env, updated);

    const becameCancelled = updated.fulfillmentStatus === 'cancelled' && prevFulfillment !== 'cancelled';
    const becameRefunded = updated.paymentStatus === 'refunded' && prevPayment !== 'refunded';
    if (becameCancelled || (becameRefunded && prevFulfillment !== 'cancelled')) {
      await applyOrderStockDelta(
        env,
        existing.items,
        1,
        becameCancelled ? 'Order cancelled — stock restocked' : 'Order refunded — stock restocked',
        orderNumber,
        { id: guard.actor.id, role: guard.actor.role },
      );
    }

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

    if (recipient) {
      if (updated.fulfillmentStatus === 'shipped' && prevFulfillment !== 'shipped') {
        const res = await sendOrderNotification(env, 'order_shipped', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
          courierName: String(updated.courierName || ''),
          trackingNumber: String(updated.trackingNumber || ''),
        });
        notificationSent = res.sent;
      } else if (updated.fulfillmentStatus === 'delivered' && prevFulfillment !== 'delivered') {
        const res = await sendOrderNotification(env, 'order_delivered', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
        });
        notificationSent = res.sent;
      } else if (becameCancelled) {
        const res = await sendOrderNotification(env, 'order_cancelled', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
        });
        notificationSent = res.sent;
      } else if (becameRefunded) {
        const res = await sendOrderNotification(env, 'refund_update', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
        });
        notificationSent = res.sent;
      }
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
      if (entityType) filters.push(`entity_type=eq.${encodeURIComponent(entityType)}`);
      if (q) {
        const safeQ = q.replace(/[*(),]/g, '');
        filters.push(
          `or=(action.ilike.*${encodeURIComponent(safeQ)}*,entity_id.ilike.*${encodeURIComponent(safeQ)}*)`,
        );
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
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
        return jsonResponse({
          logs: rows,
          pagination: buildPaginationMeta(page, limit, total),
          source: 'supabase',
        });
      }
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

  return null;
}
