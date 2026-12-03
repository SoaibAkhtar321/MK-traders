# MK Traders — Payment Flow & Security Architecture

MK Traders supports **Razorpay** (primary Indian UPI, Cards, NetBanking, International Cards), **Stripe** (global multi-currency), **Cashfree** (Indian UPI/Cards), **Manual Bank Transfer / Export Quote**, and an explicit **Sandbox Mode** when live gateway secrets are not yet configured.

## 1. Authoritative Server-Side Price Verification

Client-submitted prices, totals, shipping fees, and discount amounts are **never trusted**.

When the frontend calls `POST /api/payments/create-order` (`worker/modules/payments.ts`):
1. The Worker looks up every submitted `productId` and base `variantId` (parsing composite variant keys like `<baseVariantId>__sz-M__clr-Indigo`) against the authoritative server catalog (`runtimeState.products` and `PRODUCTS`).
2. It validates:
   - Product exists and is published (`status !== 'draft'` and `status !== 'archived'`).
   - Product availability is not `out_of_stock` and variant `inStock` is true.
   - Requested quantity satisfies the variant's `minOrderQty` (MOQ) and available `stockQuantity` (when numeric stock is tracked).
3. It recalculates:
   - Applicable multi-unit volume discounts (`getApplicableVolumeDiscount`).
   - Demo promo codes (`DEMO10`, `WELCOME5`) apply **only** when `ENABLE_DEMO_PROMOS=true` (disabled by default in production).
   - Domestic shipping rates (`standard`, `express`, free-shipping threshold) or `international_quote`.
   - GST estimate using server configuration.
   - Direct bank transfer (`bank_transfer`) is automatically hidden and disabled on domestic checkout while partner bank credentials remain unconfigured placeholders.
4. The authoritative `verifiedPricing.totalINR` is converted to smallest currency subunits (`Math.round(totalINR * 100)`) and used to create the provider order (Razorpay Orders API / Stripe PaymentIntent / Cashfree Order / Sandbox session).

## 2. End-to-End Checkout & Verification Sequence

```
1. Customer fills delivery form on /checkout (Guest or Logged-in)
2. /payment calls POST /api/payments/create-order
      └── Server validates catalog, MOQ, stock, promo, shipping, GST
      └── Server creates PendingPaymentSession + provider order ID
3. Customer completes payment in Razorpay Checkout modal (or Sandbox confirmation)
4. /payment calls POST /api/payments/verify
      ├── Razorpay Live: verifies HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)
      ├── Stripe Live: verifies PaymentIntent status === "succeeded" directly with Stripe API
      ├── Cashfree Live: verifies order_status === "PAID" directly with Cashfree API
      └── Sandbox: confirms only against an active server-created sandbox session
5. Server creates verified order record, generates guestAccessToken (stores only SHA-256 hash),
   records an audit log entry, triggers transactional confirmation email (if Resend configured),
   and returns { order, guestAccessToken }.
6. /order-confirmation displays order summary, copyable Guest Tracking Link, and optional
   post-order account creation prompt.
```

## 3. Webhook Verification & Idempotency

Webhook endpoints:
- `POST /api/payments/webhook/razorpay` — verifies `x-razorpay-signature` via HMAC-SHA256 (`RAZORPAY_WEBHOOK_SECRET`).
- `POST /api/payments/webhook/stripe` — verifies `stripe-signature` timestamp + HMAC-SHA256 (`STRIPE_WEBHOOK_SECRET`).
- `POST /api/payments/webhook/cashfree` — verifies `x-webhook-signature` + `x-webhook-timestamp` (`CASHFREE_WEBHOOK_SECRET`).

Security guarantees:
- Invalid or missing signatures are rejected with **HTTP 401** (or **HTTP 503** if the webhook secret is not configured).
- Every webhook event ID is tracked in `runtimeState.processedWebhookIds` so duplicate webhook deliveries are safely acknowledged as idempotent without double-updating orders or audit logs.

## 4. Sandbox vs Live Mode Transparency

- `GET /api/payments/config` exposes only public status and public keys (`RAZORPAY_KEY_ID`, `STRIPE_PUBLISHABLE_KEY`, `mode: "live" | "sandbox"`). Private secret keys are never returned to the browser.
- When no live gateway credentials are set, the UI clearly labels checkout as **Sandbox Mode** so test payments are never misrepresented as real financial charges.
