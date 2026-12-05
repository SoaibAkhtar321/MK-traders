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
- Every webhook event ID goes through three-state idempotent tracking in `processed_webhooks` (`begin_webhook_processing` → `complete_webhook_processing` / `defer_webhook_processing` / `fail_webhook_processing`). Already-processed webhooks return idempotent `200`, while verified webhooks arriving before an order exists are deferred as `'unresolved'` (HTTP `202`) and replayed automatically by `reconcilePendingPayments`.

## 4. Sandbox vs Live Mode Transparency

- `GET /api/payments/config` exposes only public status, server-verified capability flags (`capabilities.domesticIndia`, `capabilities.international`), and public keys (`RAZORPAY_KEY_ID`, `PAYPAL_CLIENT_ID`, `STRIPE_PUBLISHABLE_KEY`). Private secret keys are never returned to the browser.
- Every international payment method (`international_card`, `paypal`, `stripe`, `applePay`, `googlePay`, `bankTransferSwift`) is strictly capability-gated. Non-activated methods are never misrepresented as active.

## 5. International Multi-Currency Payments & Security Guarantees

1. **Server-Authoritative Currency & Integer Minor Units (`src/config/currency.ts`, `worker/lib/paymentProviders.ts`, `worker/lib/fxRates.ts`)**:
   - Base catalog pricing is stored in **INR** (`base_amount_inr`, `base_amount_subunits`).
   - Supported international presentment currencies (`USD`, `EUR`, `GBP`, `AED`, `SGD`, `AUD`, `CAD`, `JPY`, `KWD`) respect exact ISO 4217 decimal exponents (`0`, `2`, `3`) using BigInt half-up rounding with zero floating-point drift.
   - In `staging` and `production`, foreign currency conversion fails closed (`503 FX_RATES_UNAVAILABLE`) if no server FX feed (`FX_RATE_API_URL` or `FX_RATES_JSON`) is configured.
   - The server-locked `provider_currency` and `provider_amount_subunits` are passed identically to the payment provider, the pending session, the `orders` record, the `payments` ledger, webhooks, and refunds (resolving P1.1 currency mismatch).
2. **Domestic vs International Isolation**:
   - Domestic India orders (`countryCode === 'IN'`) use `INR` (UPI, Indian cards, Net Banking, COD, NEFT/RTGS).
   - International orders (`countryCode !== 'IN'`) never see UPI, Indian Net Banking, or COD; they use Razorpay International Cards (Visa/Mastercard/Amex when `RAZORPAY_INTERNATIONAL_ENABLED=true`), PayPal (`PAYPAL_CLIENT_ID` + `PAYPAL_CLIENT_SECRET`, non-INR only), Stripe (only when `STRIPE_INDIA_ELIGIBLE=true`), or International SWIFT Bank Transfer / Export Proforma Quotation.
3. **PayPal Orders v2 (`POST /api/payments/create-order`, `/api/payments/verify`, `/api/payments/webhook/paypal`)**:
   - Creates orders server-side via PayPal Orders v2, redirects buyer to PayPal approval URL, captures server-side on return, and verifies webhooks cryptographically via `/v1/notifications/verify-webhook-signature` (fails closed when `PAYPAL_WEBHOOK_ID` is unset).
4. **International Bank Transfer / SWIFT Proof Upload & Manual Verification**:
   - Buyers upload transfer proof (`POST /api/orders/:orderNumber/payment-proof`) with customer JWT or guest order token; magic bytes (PDF/JPG/PNG/WebP) are validated and stored privately under `payment-proofs/` in R2. Uploading proof **never** marks an order as paid.
   - Admins review proof via `GET /api/admin/orders/:orderNumber/payment-proof` and confirm settlement via `POST /api/admin/orders/:orderNumber/verify-bank-transfer`.
5. **Cross-Provider Webhook Isolation, Disputes, Durable Refunds & Partial Returns**:
   - All webhooks verify provider ownership (`409 WEBHOOK_PROVIDER_MISMATCH` if a webhook targets an order owned by a different provider) and exact currency + subunit amounts.
   - Chargeback/dispute webhooks (`payment.dispute.*` on Razorpay, `CUSTOMER.DISPUTE.*` on PayPal) are recorded in `payment_disputes` and reflected on the order's `dispute_status`.
   - Partial and full refunds (`POST /api/admin/orders/:orderNumber/refund`) follow a durable three-phase lifecycle:
     1. `reserve_order_refund_atomic` validates locked order currency + remaining refundable balance (`'processed' + 'pending' + 'unknown'`) and inserts a `'pending'` row with `idempotency_key` before calling the gateway.
     2. Gateway call executes in exact locked subunits with stable idempotency header/receipt where supported.
     3. `finalize_order_refund_atomic` transitions the row to `'processed'`, `'failed'` (on definitive 4xx/validation decline, releasing balance), or `'unknown'` (on 5xx/timeout/network ambiguity, holding balance until reconciled via `reconcilePendingPayments`).
   - Return restocks (`POST /api/admin/orders/:orderNumber/approve-return-restock`) support idempotent item-level partial or full QC inspection (`order_return_restocks` + `approve_return_restock_atomic`) without double-restocking damaged or already-inspected quantities.
