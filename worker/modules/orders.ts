import { BUSINESS_CONFIG } from '../../src/config/business';
import { getApplicableVolumeDiscount, PRODUCTS } from '../../src/data/products';
import type { Product, ProductVariant } from '../../src/types/store';
import { randomHex, sha256Hex, timingSafeEqualString } from '../lib/crypto';
import { isValidEmail, jsonError, jsonResponse, parseJsonBody } from '../lib/http';
import {
  isSupabaseConfigured,
  recordAuditLog,
  runtimeState,
  supabaseAdminFetch,
  upsertRuntimeOrder,
} from '../lib/state';
import type { Env, FulfillmentStatusValue, PaymentMethodKey, PaymentStatusValue } from '../types';
import { requireAdmin, verifySupabaseCustomerJwt } from './auth';
import { sendOrderNotification } from './notifications';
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
    const parsed = await parseJsonBody<Record<string, unknown>>(request);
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
    const parsed = await parseJsonBody<{ orderNumber?: unknown; accessToken?: unknown }>(request);
    if (!parsed.ok) return parsed.response;

    const orderNumber =
      typeof parsed.data.orderNumber === 'string' ? parsed.data.orderNumber.trim() : '';
    const accessToken =
      typeof parsed.data.accessToken === 'string' ? parsed.data.accessToken.trim() : '';
    const hasAuthHeader = Boolean(request.headers.get('authorization')?.startsWith('Bearer '));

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
    const parsed = await parseJsonBody<Record<string, unknown>>(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    // 2a. Idempotency protection against accidental double-clicks or network retries
    const rawIdempotencyKey =
      request.headers.get('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    const idempotencyKey = rawIdempotencyKey ? rawIdempotencyKey.slice(0, 128) : '';

    if (idempotencyKey) {
      const cached = runtimeState.idempotentOrders.get(idempotencyKey);
      if (cached) {
        const existingOrder = runtimeState.orders.find(
          (o) => String(o.orderNumber) === cached.orderNumber,
        );
        if (existingOrder) {
          return jsonResponse(
            {
              ok: true,
              idempotentReplay: true,
              orderNumber: cached.orderNumber,
              guestAccessToken: cached.guestAccessToken,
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

    // Derive customer ownership strictly from verified Bearer JWT (NEVER trust client body.userId)
    const verifiedCustomer = await verifySupabaseCustomerJwt(request, env);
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
    if (idempotencyKey) {
      runtimeState.idempotentOrders.set(idempotencyKey, {
        orderNumber,
        guestAccessToken,
        createdAt: Date.now(),
      });
    }

    await persistOrderAtomically(env, record, priced.items, customer, idempotencyKey || undefined);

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

  // 4. Admin list all orders (`orders:manage`)
  if (pathname === '/api/admin/orders' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'orders:manage');
    if (!guard.authorized) return guard.response;

    if (isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        'orders?select=payload&order=updated_at.desc&limit=250',
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as { payload?: Record<string, unknown> }[];
        const orders = rows
          .map((r) => (r.payload ? stripSensitiveOrderFields(r.payload) : null))
          .filter((p): p is Record<string, unknown> => Boolean(p));
        return jsonResponse({ orders, source: 'supabase' });
      }
    }

    return jsonResponse({
      orders: runtimeState.orders.map(stripSensitiveOrderFields),
      source: 'worker-memory',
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
      } else if (updated.fulfillmentStatus === 'cancelled' && prevFulfillment !== 'cancelled') {
        const res = await sendOrderNotification(env, 'order_cancelled', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
        });
        notificationSent = res.sent;
      } else if (updated.paymentStatus === 'refunded' && prevPayment !== 'refunded') {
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

  // 6. Admin Audit Logs viewer (`audit:read`)
  if (pathname === '/api/admin/audit-logs' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'audit:read');
    if (!guard.authorized) return guard.response;

    if (isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        'audit_logs?select=*&order=created_at.desc&limit=100',
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const rows = await supaRes.json();
        return jsonResponse({ logs: rows, source: 'supabase' });
      }
    }

    return jsonResponse({ logs: runtimeState.auditLogs, source: 'worker-memory' });
  }

  return null;
}
