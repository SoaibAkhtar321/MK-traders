import { BUSINESS_CONFIG } from '../../src/config/business';
import { getApplicableVolumeDiscount, PRODUCTS } from '../../src/data/products';
import type { Product, ProductVariant } from '../../src/types/store';
import {
  hmacSha256Base64,
  hmacSha256Hex,
  randomHex,
  sha256Hex,
  timingSafeEqualString,
} from '../lib/crypto';
import { isValidEmail, jsonError, jsonResponse, parseJsonBody } from '../lib/http';
import {
  cleanupExpiredPaymentSessions,
  recordAuditLog,
  runtimeState,
  supabaseAdminFetch,
  upsertRuntimeOrder,
} from '../lib/state';
import type { Env, PaymentMethodKey } from '../types';
import { requireAdmin, verifySupabaseCustomerJwt } from './auth';
import { sendOrderNotification } from './notifications';

const ALLOWED_METHODS: PaymentMethodKey[] = [
  'cod',
  'upi',
  'card',
  'netbanking',
  'international_card',
  'bank_transfer',
];

const ONLINE_METHODS = new Set<PaymentMethodKey>([
  'upi',
  'card',
  'netbanking',
  'international_card',
]);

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

function findAuthoritativeProduct(productId: string): Product | null {
  const runtimeMatch = runtimeState.products.find(
    (p) => String(p.id) === productId,
  ) as unknown as Product | undefined;
  if (runtimeMatch && Array.isArray(runtimeMatch.variants)) {
    return runtimeMatch;
  }
  return PRODUCTS.find((p) => p.id === productId) || null;
}

function findAuthoritativeVariant(product: Product, variantId: string): ProductVariant | null {
  return product.variants.find((v) => v.id === variantId) || null;
}

function sanitizeOrderForClient(order: Record<string, unknown>): Record<string, unknown> {
  const clone = { ...order };
  delete clone.guestAccessTokenHash;
  return clone;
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
  const razorpayKeyId = env.RAZORPAY_KEY_ID?.trim() || null;
  const razorpaySecret = env.RAZORPAY_KEY_SECRET?.trim() || null;
  const razorpayReady = Boolean(razorpayKeyId && razorpaySecret);

  const stripePublishable = env.STRIPE_PUBLISHABLE_KEY?.trim() || null;
  const stripeSecret = env.STRIPE_SECRET_KEY?.trim() || null;
  const stripeReady = Boolean(stripePublishable && stripeSecret);

  const cashfreeId = env.CASHFREE_CLIENT_ID?.trim() || null;
  const cashfreeSecret = env.CASHFREE_CLIENT_SECRET?.trim() || null;
  const cashfreeReady = Boolean(cashfreeId && cashfreeSecret);
  const cashfreeEnv = env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';

  const envPreferred = (env.PAYMENT_PROVIDER || '').trim().toLowerCase();
  const preferred =
    runtimeState.gatewayPrefs.preferredProvider !== 'auto'
      ? runtimeState.gatewayPrefs.preferredProvider
      : envPreferred === 'razorpay' || envPreferred === 'stripe' || envPreferred === 'cashfree'
      ? envPreferred
      : 'auto';

  let activeProvider: 'razorpay' | 'stripe' | 'cashfree' | 'sandbox' = 'sandbox';
  if (preferred === 'razorpay' && razorpayReady) activeProvider = 'razorpay';
  else if (preferred === 'stripe' && stripeReady) activeProvider = 'stripe';
  else if (preferred === 'cashfree' && cashfreeReady) activeProvider = 'cashfree';
  else if (razorpayReady) activeProvider = 'razorpay';
  else if (stripeReady) activeProvider = 'stripe';
  else if (cashfreeReady) activeProvider = 'cashfree';

  const codEnabled = isCodEnabled(env);
  const onlinePaymentsConfigured = activeProvider !== 'sandbox';

  return {
    mode: onlinePaymentsConfigured ? ('live' as const) : ('sandbox' as const),
    activeProvider,
    preferredProvider: runtimeState.gatewayPrefs.preferredProvider,
    codEnabled,
    codMaxOrderINR: BUSINESS_CONFIG.paymentSettings.codMaxOrderINR,
    onlinePaymentsConfigured,
    providers: {
      razorpay: {
        configured: razorpayReady,
        keyId: razorpayReady ? razorpayKeyId : null,
        webhookConfigured: Boolean(env.RAZORPAY_WEBHOOK_SECRET?.trim()),
      },
      stripe: {
        configured: stripeReady,
        publishableKey: stripeReady ? stripePublishable : null,
        webhookConfigured: Boolean(env.STRIPE_WEBHOOK_SECRET?.trim()),
      },
      cashfree: {
        configured: cashfreeReady,
        env: cashfreeEnv as 'sandbox' | 'production',
        webhookConfigured: Boolean(env.CASHFREE_WEBHOOK_SECRET?.trim()),
      },
    },
    enabledMethods: {
      ...runtimeState.gatewayPrefs.enabledMethods,
      cod: codEnabled,
    },
    webhookPaths: {
      razorpay: '/api/payments/webhook/razorpay',
      stripe: '/api/payments/webhook/stripe',
      cashfree: '/api/payments/webhook/cashfree',
    },
  };
}

async function persistOrderToSupabase(env: Env, order: Record<string, unknown>): Promise<void> {
  await supabaseAdminFetch(env, 'orders', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      order_number: order.orderNumber,
      guest_access_token_hash: order.guestAccessTokenHash || null,
      status: order.status,
      fulfillment_status: order.fulfillmentStatus || 'pending',
      payment_status: order.paymentStatus || 'pending',
      payment_provider: order.paymentProvider || 'cod',
      payment_method: order.paymentMethod || 'cod',
      payment_label: order.paymentLabel || '',
      total_inr: order.totalINR,
      payload: order,
      updated_at: new Date().toISOString(),
    }),
  });
}

export async function handlePaymentRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // 1. Public safe payment gateway configuration (never returns secret keys)
  if (pathname === '/api/payments/config' && request.method === 'GET') {
    return jsonResponse(detectGatewayConfig(env));
  }

  // 2. Admin update gateway preferences (`payments:manage`)
  if (pathname === '/api/admin/gateway-settings' && request.method === 'PATCH') {
    const guard = await requireAdmin(request, env, 'payments:manage');
    if (!guard.authorized) return guard.response;

    const parsed = await parseJsonBody<{
      preferredProvider?: unknown;
      enabledMethods?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const preferred = parsed.data.preferredProvider;
    if (
      typeof preferred === 'string' &&
      ['auto', 'razorpay', 'stripe', 'cashfree'].includes(preferred)
    ) {
      runtimeState.gatewayPrefs.preferredProvider = preferred as
        | 'auto'
        | 'razorpay'
        | 'stripe'
        | 'cashfree';
    }

    if (parsed.data.enabledMethods && typeof parsed.data.enabledMethods === 'object') {
      const methodsObj = parsed.data.enabledMethods as Record<string, unknown>;
      for (const k of ALLOWED_METHODS) {
        if (typeof methodsObj[k] === 'boolean') {
          runtimeState.gatewayPrefs.enabledMethods[k] = methodsObj[k] as boolean;
        }
      }
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'gateway_settings_updated',
      entityType: 'settings',
      entityId: 'payment_gateway',
      changes: {
        preferredProvider: runtimeState.gatewayPrefs.preferredProvider,
        enabledMethods: runtimeState.gatewayPrefs.enabledMethods,
      },
    });

    return jsonResponse(detectGatewayConfig(env));
  }

  // 3. Create Online Payment Order (live gateways only; never simulates paid online orders)
  if (pathname === '/api/payments/create-order' && request.method === 'POST') {
    cleanupExpiredPaymentSessions();
    const config = detectGatewayConfig(env);

    const parsed = await parseJsonBody<Record<string, unknown>>(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const rawItems = Array.isArray(body.items) ? body.items : [];
    const customer =
      body.customer && typeof body.customer === 'object'
        ? (body.customer as Record<string, unknown>)
        : null;
    const method = String(body.paymentMethod || 'upi') as PaymentMethodKey;
    const currency = typeof body.currency === 'string' ? body.currency.toUpperCase() : 'INR';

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

    // Honest payment handling: refuse online payments when no live gateway is configured
    if (ONLINE_METHODS.has(method) && !config.onlinePaymentsConfigured) {
      return jsonError(
        'Online payment gateway setup is pending. Please use Cash on Delivery at checkout or configure live Razorpay, Stripe, or Cashfree keys.',
        503,
        'PAYMENT_SETUP_PENDING',
      );
    }

    if (!config.enabledMethods[method]) {
      return jsonError(
        'This payment method is currently disabled by store administration.',
        400,
        'METHOD_DISABLED',
      );
    }

    const emailVal = typeof customer?.email === 'string' ? customer.email.trim() : '';
    if (
      rawItems.length === 0 ||
      !customer ||
      typeof customer.fullName !== 'string' ||
      !customer.fullName.trim() ||
      (emailVal && !isValidEmail(emailVal))
    ) {
      return jsonError(
        'Valid order items and customer contact details are required.',
        400,
        'INVALID_ORDER_PAYLOAD',
      );
    }

    // Authoritative server-side price, MOQ, and stock validation (NEVER trust client totals)
    let computedSubtotalINR = 0;
    const verifiedItems: Record<string, unknown>[] = [];

    for (const rawItem of rawItems) {
      const item = rawItem as Record<string, unknown>;
      const productId = typeof item?.productId === 'string' ? item.productId.trim() : '';
      const variantId = typeof item?.variantId === 'string' ? item.variantId.trim() : '';
      const qty = Number(item?.quantity);

      if (!productId || !variantId || !Number.isInteger(qty) || qty < 1 || qty > 500) {
        return jsonError(
          'Each cart item must specify a valid product, variant, and quantity (1–500).',
          400,
          'INVALID_LINE_ITEM',
        );
      }

      const catalogProduct = findAuthoritativeProduct(productId);
      if (!catalogProduct) {
        return jsonError(
          `Product "${productId}" is no longer available in the catalog.`,
          400,
          'PRODUCT_NOT_FOUND',
        );
      }

      if (
        catalogProduct.status === 'draft' ||
        catalogProduct.status === 'archived' ||
        catalogProduct.availability === 'out_of_stock'
      ) {
        return jsonError(
          `"${catalogProduct.name}" is currently unavailable for purchase.`,
          400,
          'PRODUCT_UNAVAILABLE',
        );
      }

      const baseVariantId = variantId.split('__')[0];
      const catalogVariant = findAuthoritativeVariant(catalogProduct, baseVariantId);
      if (!catalogVariant) {
        return jsonError(
          `Selected pack/variant "${variantId}" for "${catalogProduct.name}" was not found.`,
          400,
          'VARIANT_NOT_FOUND',
        );
      }

      if (catalogVariant.inStock === false) {
        return jsonError(
          `"${catalogProduct.name} (${catalogVariant.label})" is currently out of stock.`,
          400,
          'OUT_OF_STOCK',
        );
      }

      const moq =
        catalogVariant.minOrderQty && catalogVariant.minOrderQty > 1
          ? catalogVariant.minOrderQty
          : 1;
      if (qty < moq) {
        return jsonError(
          `"${catalogProduct.name}" requires a minimum order quantity of ${moq}.`,
          400,
          'BELOW_MOQ',
        );
      }

      if (
        typeof catalogProduct.stockQuantity === 'number' &&
        catalogProduct.stockQuantity > 0 &&
        qty > catalogProduct.stockQuantity
      ) {
        return jsonError(
          `Only ${catalogProduct.stockQuantity} unit(s) of "${catalogProduct.name}" are currently in stock.`,
          400,
          'INSUFFICIENT_STOCK',
        );
      }

      const volDiscount = getApplicableVolumeDiscount(catalogVariant.volumeDiscounts, qty);
      const authoritativeUnitPriceINR = Math.round(
        catalogVariant.priceINR * (1 - volDiscount / 100),
      );

      computedSubtotalINR += authoritativeUnitPriceINR * qty;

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
          typeof item.selectedSize === 'string' ? item.selectedSize.slice(0, 40) : undefined,
        selectedColor:
          typeof item.selectedColor === 'string' ? item.selectedColor.slice(0, 40) : undefined,
        baseUnitPriceINR: catalogVariant.priceINR,
        unitPriceINR: authoritativeUnitPriceINR,
        volumeDiscountPercent: volDiscount,
        minOrderQty: moq,
        quantity: qty,
      });
    }

    // Authoritative promo code validation
    const rawPromo = typeof body.promoCode === 'string' ? body.promoCode.trim().toUpperCase() : '';
    const promoRule = rawPromo ? BUSINESS_CONFIG.demoPromoCodes[rawPromo] : undefined;
    const discountINR = promoRule
      ? Math.round((computedSubtotalINR * promoRule.percentOff) / 100)
      : 0;
    const appliedPromoCode = promoRule ? rawPromo : null;

    // Authoritative shipping & tax calculation
    const shippingMethod = String(body.shippingMethod || 'domestic_standard');
    const isDomestic = shippingMethod.startsWith('domestic_');
    let shippingINR: number | null = 0;

    if (shippingMethod === 'domestic_express') {
      shippingINR = BUSINESS_CONFIG.domesticShipping.expressRateINR;
    } else if (shippingMethod === 'domestic_standard') {
      shippingINR =
        computedSubtotalINR >= BUSINESS_CONFIG.domesticShipping.freeThresholdINR
          ? 0
          : BUSINESS_CONFIG.domesticShipping.standardRateINR;
    } else if (shippingMethod === 'international_quote' || shippingMethod === 'export_freight_quote') {
      shippingINR = null;
    } else {
      shippingINR =
        computedSubtotalINR >= BUSINESS_CONFIG.domesticShipping.freeThresholdINR
          ? 0
          : BUSINESS_CONFIG.domesticShipping.standardRateINR;
    }

    const taxableAmount = Math.max(0, computedSubtotalINR - discountINR);
    const taxINR = isDomestic
      ? Math.round((taxableAmount * BUSINESS_CONFIG.domesticShipping.estimatedGstPercent) / 100)
      : 0;

    const totalINR = Math.max(1, taxableAmount + (shippingINR ?? 0) + taxINR);
    const amountSubunits = totalINR * 100;
    const orderNumber = generateOrderNumber();

    // Generate cryptographically random 256-bit guest access token (only SHA-256 hash stored at rest)
    const guestAccessToken = randomHex(32);
    const guestAccessTokenHash = await sha256Hex(guestAccessToken);
    const verifiedCustomer = await verifySupabaseCustomerJwt(request, env);
    const verifiedUserId = verifiedCustomer ? verifiedCustomer.id : null;
    const isGuestOrder = !verifiedUserId;

    const draftOrder: Record<string, unknown> = {
      orderNumber,
      guestAccessTokenHash,
      isGuestOrder,
      userId: verifiedUserId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: method === 'bank_transfer' ? 'order_placed' : 'confirmed_live',
      fulfillmentStatus: 'pending',
      paymentStatus: 'pending',
      paymentProvider: method === 'bank_transfer' ? 'bank_transfer' : config.activeProvider,
      currency,
      items: verifiedItems,
      customer,
      shippingMethod,
      shippingLabel: String(body.shippingLabel || 'Standard Domestic Courier'),
      paymentMethod: method,
      paymentLabel: String(body.paymentLabel || method),
      orderNotes: typeof body.orderNotes === 'string' ? body.orderNotes.slice(0, 600) : '',
      subtotalINR: computedSubtotalINR,
      discountINR,
      promoCode: appliedPromoCode,
      shippingINR,
      taxINR,
      totalINR,
    };

    try {
      // Live Razorpay Order Creation (Primary Gateway)
      if (config.activeProvider === 'razorpay' && method !== 'bank_transfer') {
        const keyId = env.RAZORPAY_KEY_ID!.trim();
        const keySecret = env.RAZORPAY_KEY_SECRET!.trim();
        const auth = btoa(`${keyId}:${keySecret}`);

        const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            amount: amountSubunits,
            currency: 'INR',
            receipt: orderNumber,
            notes: {
              customer_name: String(customer.fullName).slice(0, 120),
              customer_email: emailVal.slice(0, 120),
              payment_method_hint: method,
            },
          }),
        });

        const rzpData = (await rzpRes.json()) as { id?: string; error?: { description?: string } };
        if (!rzpRes.ok || !rzpData.id) {
          return jsonError(
            rzpData?.error?.description || 'Razorpay order creation failed. Check API credentials.',
            502,
            'RAZORPAY_CREATE_FAILED',
          );
        }

        runtimeState.pendingPayments.set(rzpData.id, {
          orderNumber,
          provider: 'razorpay',
          gatewayOrderId: rzpData.id,
          amountSubunits,
          currency: 'INR',
          method,
          createdAt: Date.now(),
          guestAccessToken,
          draftOrder: { ...draftOrder, gatewayOrderId: rzpData.id },
        });

        return jsonResponse({
          mode: 'live',
          provider: 'razorpay',
          orderNumber,
          gatewayOrderId: rzpData.id,
          razorpayKeyId: keyId,
          amountSubunits,
          currency: 'INR',
          verifiedPricing: {
            subtotalINR: computedSubtotalINR,
            discountINR,
            shippingINR,
            taxINR,
            totalINR,
          },
        });
      }

      // Live Stripe PaymentIntent Creation
      if (config.activeProvider === 'stripe' && method !== 'bank_transfer') {
        const stripeSecret = env.STRIPE_SECRET_KEY!.trim();
        const params = new URLSearchParams({
          amount: String(amountSubunits),
          currency: 'inr',
          'automatic_payment_methods[enabled]': 'true',
          'metadata[order_number]': orderNumber,
          ...(emailVal ? { receipt_email: emailVal } : {}),
        });

        const stripeRes = await fetch('https://api.stripe.com/v1/payment_intents', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${stripeSecret}`,
            'Content-Type': 'application/x-www-form-urlencoded',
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

        runtimeState.pendingPayments.set(stripeData.id, {
          orderNumber,
          provider: 'stripe',
          gatewayOrderId: stripeData.id,
          amountSubunits,
          currency: 'INR',
          method,
          createdAt: Date.now(),
          guestAccessToken,
          draftOrder: { ...draftOrder, gatewayOrderId: stripeData.id },
        });

        return jsonResponse({
          mode: 'live',
          provider: 'stripe',
          orderNumber,
          gatewayOrderId: stripeData.id,
          clientSecret: stripeData.client_secret,
          stripePublishableKey: env.STRIPE_PUBLISHABLE_KEY?.trim() || null,
          amountSubunits,
          currency: 'INR',
          verifiedPricing: {
            subtotalINR: computedSubtotalINR,
            discountINR,
            shippingINR,
            taxINR,
            totalINR,
          },
        });
      }

      // Live Cashfree Order Creation
      if (config.activeProvider === 'cashfree' && method !== 'bank_transfer') {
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
              customer_name: String(customer.fullName).slice(0, 100),
              customer_email: emailVal || 'guest@mktraders.in',
              customer_phone:
                String(customer.phone || '9999999999')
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

        runtimeState.pendingPayments.set(orderNumber, {
          orderNumber,
          provider: 'cashfree',
          gatewayOrderId: orderNumber,
          amountSubunits,
          currency: 'INR',
          method,
          createdAt: Date.now(),
          guestAccessToken,
          draftOrder: { ...draftOrder, gatewayOrderId: orderNumber },
        });

        return jsonResponse({
          mode: 'live',
          provider: 'cashfree',
          orderNumber,
          gatewayOrderId: orderNumber,
          paymentSessionId: cfData.payment_session_id,
          amountSubunits,
          currency: 'INR',
          verifiedPricing: {
            subtotalINR: computedSubtotalINR,
            discountINR,
            shippingINR,
            taxINR,
            totalINR,
          },
        });
      }

      // Direct Bank Transfer / Wire Order (paymentStatus stays strictly 'pending')
      if (method === 'bank_transfer') {
        const refId = `bnk_ord_${randomHex(6)}`;
        runtimeState.pendingPayments.set(refId, {
          orderNumber,
          provider: 'sandbox',
          gatewayOrderId: refId,
          amountSubunits,
          currency: 'INR',
          method: 'bank_transfer',
          createdAt: Date.now(),
          guestAccessToken,
          draftOrder: { ...draftOrder, gatewayOrderId: refId },
        });

        return jsonResponse({
          mode: 'sandbox',
          provider: 'sandbox',
          orderNumber,
          gatewayOrderId: refId,
          amountSubunits,
          currency: 'INR',
          verifiedPricing: {
            subtotalINR: computedSubtotalINR,
            discountINR,
            shippingINR,
            taxINR,
            totalINR,
          },
        });
      }

      return jsonError(
        'Online payment gateway setup is pending.',
        503,
        'PAYMENT_SETUP_PENDING',
      );
    } catch {
      return jsonError(
        'Unable to reach payment gateway right now. Please try again.',
        502,
        'GATEWAY_NETWORK_ERROR',
      );
    }
  }

  // 4. Verify Payment (Live Razorpay / Stripe / Cashfree or Pending Bank Transfer only)
  if (pathname === '/api/payments/verify' && request.method === 'POST') {
    const parsed = await parseJsonBody<Record<string, unknown>>(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    const gatewayOrderId =
      typeof body.gatewayOrderId === 'string' ? body.gatewayOrderId.trim() : '';
    const session = runtimeState.pendingPayments.get(gatewayOrderId);
    if (!session) {
      return jsonError(
        'Payment session not found or expired. Please retry checkout.',
        400,
        'SESSION_NOT_FOUND',
      );
    }

    const customerObj = (session.draftOrder.customer || {}) as Record<string, unknown>;
    const customerEmail = String(customerObj.email || '');
    const customerName = String(customerObj.fullName || 'Customer');
    const trackingUrl = buildPublicTrackingUrl(env, session.orderNumber);
    const verifiedTotalINR = Number(session.draftOrder.totalINR) || 0;

    // Razorpay HMAC-SHA256 Verification
    if (session.provider === 'razorpay') {
      const paymentId =
        typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
      const orderId =
        typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
      const signature =
        typeof body.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';
      const secret = env.RAZORPAY_KEY_SECRET?.trim() || '';

      if (!paymentId || !orderId || !signature || orderId !== session.gatewayOrderId) {
        return jsonError(
          'Missing or mismatched Razorpay payment verification parameters.',
          400,
          'INVALID_RAZORPAY_PARAMS',
        );
      }

      const expectedSig = await hmacSha256Hex(secret, `${orderId}|${paymentId}`);
      if (!timingSafeEqualString(expectedSig, signature)) {
        return jsonError(
          'Razorpay payment signature verification failed.',
          400,
          'INVALID_SIGNATURE',
        );
      }

      const finalizedOrder = {
        ...session.draftOrder,
        status: 'confirmed_live',
        paymentStatus: 'paid',
        fulfillmentStatus: 'confirmed',
        gatewayOrderId: orderId,
        gatewayPaymentId: paymentId,
        transactionRef: paymentId,
        paymentLabel: `${String(session.draftOrder.paymentLabel)} · Razorpay (${paymentId})`,
      };
      upsertRuntimeOrder(finalizedOrder);
      await persistOrderToSupabase(env, finalizedOrder);
      runtimeState.pendingPayments.delete(gatewayOrderId);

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
            trackingUrl,
          })
        : { sent: false };

      return jsonResponse({
        verified: true,
        transactionRef: paymentId,
        guestAccessToken: session.guestAccessToken,
        notificationSent: emailResult.sent,
        order: { ...sanitizeOrderForClient(finalizedOrder), guestAccessToken: session.guestAccessToken },
      });
    }

    // Stripe Server-Side PaymentIntent Verification
    if (session.provider === 'stripe') {
      const stripeSecret = env.STRIPE_SECRET_KEY?.trim() || '';
      try {
        const stripeRes = await fetch(
          `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(session.gatewayOrderId)}`,
          { headers: { Authorization: `Bearer ${stripeSecret}` } },
        );
        const intent = (await stripeRes.json()) as { status?: string; id?: string };
        if (!stripeRes.ok || intent.status !== 'succeeded') {
          return jsonError(
            `Stripe payment status is "${intent.status || 'unverified'}".`,
            400,
            'STRIPE_NOT_SUCCEEDED',
          );
        }
        const finalizedOrder = {
          ...session.draftOrder,
          status: 'confirmed_live',
          paymentStatus: 'paid',
          fulfillmentStatus: 'confirmed',
          gatewayPaymentId: intent.id,
          transactionRef: intent.id,
          paymentLabel: `${String(session.draftOrder.paymentLabel)} · Stripe (${intent.id})`,
        };
        upsertRuntimeOrder(finalizedOrder);
        await persistOrderToSupabase(env, finalizedOrder);
        runtimeState.pendingPayments.delete(gatewayOrderId);

        const emailResult = customerEmail
          ? await sendOrderNotification(env, 'payment_confirmed', customerEmail, {
              orderNumber: session.orderNumber,
              customerName,
              totalINR: verifiedTotalINR,
              trackingUrl,
            })
          : { sent: false };

        return jsonResponse({
          verified: true,
          transactionRef: intent.id,
          guestAccessToken: session.guestAccessToken,
          notificationSent: emailResult.sent,
          order: { ...sanitizeOrderForClient(finalizedOrder), guestAccessToken: session.guestAccessToken },
        });
      } catch {
        return jsonError('Could not verify Stripe payment status.', 502, 'STRIPE_VERIFY_ERROR');
      }
    }

    // Cashfree Server-Side Order Verification
    if (session.provider === 'cashfree') {
      const cfId = env.CASHFREE_CLIENT_ID?.trim() || '';
      const cfSecret = env.CASHFREE_CLIENT_SECRET?.trim() || '';
      const cfBase =
        env.CASHFREE_ENV === 'production'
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
        const cfData = (await cfRes.json()) as { order_status?: string; cf_order_id?: string };
        if (!cfRes.ok || cfData.order_status !== 'PAID') {
          return jsonError(
            `Cashfree order status is "${cfData.order_status || 'PENDING'}".`,
            400,
            'CASHFREE_NOT_PAID',
          );
        }
        const txRef = cfData.cf_order_id || session.gatewayOrderId;
        const finalizedOrder = {
          ...session.draftOrder,
          status: 'confirmed_live',
          paymentStatus: 'paid',
          fulfillmentStatus: 'confirmed',
          gatewayPaymentId: txRef,
          transactionRef: txRef,
          paymentLabel: `${String(session.draftOrder.paymentLabel)} · Cashfree (${txRef})`,
        };
        upsertRuntimeOrder(finalizedOrder);
        await persistOrderToSupabase(env, finalizedOrder);
        runtimeState.pendingPayments.delete(gatewayOrderId);

        const emailResult = customerEmail
          ? await sendOrderNotification(env, 'payment_confirmed', customerEmail, {
              orderNumber: session.orderNumber,
              customerName,
              totalINR: verifiedTotalINR,
              trackingUrl,
            })
          : { sent: false };

        return jsonResponse({
          verified: true,
          transactionRef: txRef,
          guestAccessToken: session.guestAccessToken,
          notificationSent: emailResult.sent,
          order: { ...sanitizeOrderForClient(finalizedOrder), guestAccessToken: session.guestAccessToken },
        });
      } catch {
        return jsonError('Could not verify Cashfree order status.', 502, 'CASHFREE_VERIFY_ERROR');
      }
    }

    // Bank transfer recording ONLY (never simulates paid online payments)
    if (session.method === 'bank_transfer') {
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
      };
      upsertRuntimeOrder(finalizedOrder);
      await persistOrderToSupabase(env, finalizedOrder);
      runtimeState.pendingPayments.delete(gatewayOrderId);

      const emailResult = customerEmail
        ? await sendOrderNotification(env, 'order_received', customerEmail, {
            orderNumber: session.orderNumber,
            customerName,
            totalINR: verifiedTotalINR,
            trackingUrl,
          })
        : { sent: false };

      return jsonResponse({
        verified: true,
        transactionRef: wireRef || undefined,
        guestAccessToken: session.guestAccessToken,
        notificationSent: emailResult.sent,
        order: { ...sanitizeOrderForClient(finalizedOrder), guestAccessToken: session.guestAccessToken },
      });
    }

    return jsonError(
      'Online payment gateway setup is pending. Unpaid orders cannot be marked as paid.',
      503,
      'PAYMENT_SETUP_PENDING',
    );
  }

  // 5. Payment Webhooks (raw-body HMAC verification + idempotency protection)
  if (pathname.startsWith('/api/payments/webhook/') && request.method === 'POST') {
    const provider = pathname.slice('/api/payments/webhook/'.length).trim().toLowerCase();
    const rawBuffer = await request.arrayBuffer();
    const rawText = new TextDecoder().decode(rawBuffer);

    let payload: Record<string, unknown> = {};
    try {
      payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      return jsonError('Invalid JSON webhook payload.', 400, 'INVALID_WEBHOOK_JSON');
    }

    if (provider === 'razorpay') {
      const secret = env.RAZORPAY_WEBHOOK_SECRET?.trim();
      const signature = request.headers.get('x-razorpay-signature') || '';
      if (!secret || !signature) {
        return jsonError('Razorpay webhook secret or signature missing.', 401, 'WEBHOOK_UNAUTHORIZED');
      }
      const expected = await hmacSha256Hex(secret, rawBuffer);
      if (!timingSafeEqualString(expected, signature)) {
        return jsonError('Invalid Razorpay webhook signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
      }

      const eventId =
        request.headers.get('x-razorpay-event-id') || `rzp_${await sha256Hex(rawText)}`;
      if (runtimeState.processedWebhookIds.has(eventId)) {
        return jsonResponse({ received: true, duplicate: true });
      }
      runtimeState.processedWebhookIds.add(eventId);

      const event = payload.event;
      const entity = (
        (payload.payload as Record<string, unknown>)?.payment as Record<string, unknown>
      )?.entity as Record<string, unknown> | undefined;

      if (event === 'payment.captured' && entity?.order_id) {
        const match = runtimeState.orders.find(
          (o) => String(o.gatewayOrderId) === String(entity.order_id),
        );
        if (match) {
          const updated = {
            ...match,
            paymentStatus: 'paid',
            gatewayPaymentId: entity.id,
            transactionRef: entity.id,
            fulfillmentStatus:
              match.fulfillmentStatus === 'pending' ? 'confirmed' : match.fulfillmentStatus,
          };
          upsertRuntimeOrder(updated);
          await persistOrderToSupabase(env, updated);
          await recordAuditLog(env, {
            actorRole: 'system',
            action: 'webhook_payment_captured',
            entityType: 'payment',
            entityId: String(match.orderNumber),
            changes: { provider: 'razorpay', eventId, paymentId: entity.id },
          });
        }
      }
      return jsonResponse({ received: true, eventId });
    }

    if (provider === 'stripe') {
      const secret = env.STRIPE_WEBHOOK_SECRET?.trim();
      const sigHeader = request.headers.get('stripe-signature') || '';
      if (!secret || !sigHeader) {
        return jsonError('Stripe webhook secret or signature missing.', 401, 'WEBHOOK_UNAUTHORIZED');
      }
      const parts = Object.fromEntries(
        sigHeader.split(',').map((kv) => {
          const [k, v] = kv.split('=');
          return [k?.trim(), v?.trim()];
        }),
      );
      if (!parts.t || !parts.v1) {
        return jsonError('Malformed Stripe signature header.', 401, 'INVALID_WEBHOOK_SIGNATURE');
      }
      const expected = await hmacSha256Hex(secret, `${parts.t}.${rawText}`);
      if (!timingSafeEqualString(expected, parts.v1)) {
        return jsonError('Invalid Stripe webhook signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
      }

      const eventId =
        typeof payload.id === 'string' && payload.id ? payload.id : `str_${await sha256Hex(rawText)}`;
      if (runtimeState.processedWebhookIds.has(eventId)) {
        return jsonResponse({ received: true, duplicate: true });
      }
      runtimeState.processedWebhookIds.add(eventId);

      if (payload.type === 'payment_intent.succeeded') {
        const piId = ((payload.data as Record<string, unknown>)?.object as Record<string, unknown>)
          ?.id;
        const match = runtimeState.orders.find((o) => String(o.gatewayOrderId) === String(piId));
        if (match) {
          const updated = {
            ...match,
            paymentStatus: 'paid',
            gatewayPaymentId: piId,
            transactionRef: piId,
            fulfillmentStatus:
              match.fulfillmentStatus === 'pending' ? 'confirmed' : match.fulfillmentStatus,
          };
          upsertRuntimeOrder(updated);
          await persistOrderToSupabase(env, updated);
          await recordAuditLog(env, {
            actorRole: 'system',
            action: 'webhook_payment_captured',
            entityType: 'payment',
            entityId: String(match.orderNumber),
            changes: { provider: 'stripe', eventId, paymentId: piId },
          });
        }
      }
      return jsonResponse({ received: true, eventId });
    }

    if (provider === 'cashfree') {
      const secret = env.CASHFREE_WEBHOOK_SECRET?.trim();
      const sig = request.headers.get('x-webhook-signature') || '';
      const ts = request.headers.get('x-webhook-timestamp') || '';
      if (!secret || !sig || !ts) {
        return jsonError('Cashfree webhook secret or signature headers missing.', 401, 'WEBHOOK_UNAUTHORIZED');
      }
      const expected = await hmacSha256Base64(secret, `${ts}${rawText}`);
      if (!timingSafeEqualString(expected, sig)) {
        return jsonError('Invalid Cashfree webhook signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
      }

      const eventId = `cf_${ts}_${await sha256Hex(rawText)}`;
      if (runtimeState.processedWebhookIds.has(eventId)) {
        return jsonResponse({ received: true, duplicate: true });
      }
      runtimeState.processedWebhookIds.add(eventId);

      const orderId = (
        (payload.data as Record<string, unknown>)?.order as Record<string, unknown>
      )?.order_id;
      if (payload.type === 'PAYMENT_SUCCESS_WEBHOOK' && orderId) {
        const match = runtimeState.orders.find(
          (o) =>
            String(o.orderNumber) === String(orderId) ||
            String(o.gatewayOrderId) === String(orderId),
        );
        if (match) {
          const updated = {
            ...match,
            paymentStatus: 'paid',
            fulfillmentStatus:
              match.fulfillmentStatus === 'pending' ? 'confirmed' : match.fulfillmentStatus,
          };
          upsertRuntimeOrder(updated);
          await persistOrderToSupabase(env, updated);
          await recordAuditLog(env, {
            actorRole: 'system',
            action: 'webhook_payment_captured',
            entityType: 'payment',
            entityId: String(match.orderNumber),
            changes: { provider: 'cashfree', eventId },
          });
        }
      }
      return jsonResponse({ received: true, eventId });
    }

    return jsonError('Unknown payment webhook provider.', 404, 'UNKNOWN_WEBHOOK_PROVIDER');
  }

  return null;
}
