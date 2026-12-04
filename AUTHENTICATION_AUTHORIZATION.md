# MK Traders — Authentication & Authorization

MK Traders supports **compulsory Guest Checkout**, **optional Customer Accounts** (Email/Password + Google OAuth via Supabase Auth), and **Supabase JWT + PostgreSQL RBAC + AAL2 MFA Admin Access**.

## 1. Role & Permission Matrix

| Capability | Guest | Customer | Admin | Super Admin |
|---|:---:|:---:|:---:|:---:|
| Browse catalog, search, cart & Guest Checkout | Yes | Yes | Yes | Yes |
| Track guest order with secure order token (`POST /api/orders/lookup` or `X-Order-Token`) | Yes | Yes | Yes | Yes |
| Saved profile, addresses, wishlist & order history (`/account`) | No | Yes | Yes | Yes |
| Manage products, drafts, inventory, categories, banners | No | No | Yes | Yes |
| Fulfill orders, dispatch shipments, process refunds, manage enquiries | No | No | Yes | Yes |
| View IST analytics, export permissioned CSVs, configure store settings & audit logs | No | No | Yes | Yes |
| Manage admin roles & role governance (`roles:manage`) | No | No | No | Yes |

## 2. Customer Authentication (Supabase Auth)

- **Client Initialization**: `src/lib/supabaseClient.ts` initializes `@supabase/supabase-js` strictly from `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. When unset, `isSupabaseClientConfigured` is `false` and auth views display an honest configuration-pending notice without fabricating sessions.
- **Auth Service**: `src/services/authService.ts` wraps `loginWithEmail`, `signUpWithEmail`, `signInWithGoogleOAuth`, `requestPasswordReset`, `updatePassword`, `resendVerificationEmail`, `getSession`, `getUserRole`, `getUserProfile`, `updateUserProfile`, and `logout`.
- **Customer Auth Routes**:
  - `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/verify-email`, `/auth/callback`
  - Redirect targets are validated against an allowlist (`APP_URL` / same-origin relative paths) to prevent open redirects.
  - Forgot-password always returns a generic response to prevent account enumeration.

## 3. Guest Checkout & Secure Guest Order Access Tokens

- Guests are **never** redirected to `/login` during checkout.
- When a guest order is confirmed (`POST /api/orders` or `POST /api/payments/verify`), the Worker generates a high-entropy `guestAccessToken` returned once on confirmation and stores **only** `guest_access_token_hash = sha256Hex(guestAccessToken)` in `public.orders`.
- Guest order tracking NEVER reads secret tokens from URL query parameters (`?token=` is intentionally unsupported to prevent leakage in browser history, Referer headers, and server logs).
- `GET /api/orders/:orderNumber` and `POST /api/orders/lookup` enforce strict authorization:
  - Accepts `X-Order-Token` header or `POST /api/orders/lookup` JSON `{ orderNumber, token }`, or a verified customer/admin `Authorization: Bearer <jwt>`.
  - Compares token hashes using constant-time equality (`timingSafeEqualString`) and enforces persisted rate limiting + lockout.
  - Returns **HTTP 401** when credentials are missing, and **HTTP 403** on invalid token or non-owning user.

## 4. Admin Authentication & RBAC (`worker/modules/auth.ts`)

- All `/api/admin/*` routes enforce `requireAdmin(request, env, requiredPermission)` with zero passcode shortcuts:
  1. Verifies the Supabase Auth JWT directly against Supabase `/auth/v1/user`.
  2. Checks persistent session revocation in `public.revoked_admin_sessions` (fails closed in production if DB check fails).
  3. Resolves the actor's authoritative role strictly from `public.user_roles` (`admin` or `super_admin`) — never trusts JWT `user_metadata` or frontend role hints.
  4. In production (`REQUIRE_ADMIN_MFA !== 'false'`), enforces Supabase TOTP MFA (`aal === 'aal2'`).
  5. Checks fine-grained permission (`dashboard:read`, `products:write`, `orders:manage`, `payments:manage`, `roles:manage`, etc.).
- All `/admin` and `/admin/*` pages emit `noindex, nofollow, nocache` metadata (`src/app/admin/layout.tsx`) and `X-Robots-Tag: noindex, nofollow` HTTP headers (`next.config.ts`).
