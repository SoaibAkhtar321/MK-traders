# MK Traders — Authentication & Authorization

MK Traders supports **compulsory Guest Checkout**, **optional Customer Accounts** (Email/Password + Google OAuth via Supabase Auth), and **server-verified Admin Control Center access**.

## 1. Role & Permission Matrix

| Capability | Guest | Customer | Admin | Super Admin |
|---|:---:|:---:|:---:|:---:|
| Browse catalog, search, cart & Guest Checkout | Yes | Yes | Yes | Yes |
| Track guest order with secure order token (`/track-order`) | Yes | Yes | Yes | Yes |
| Saved profile, addresses & order history (`/account`) | No | Yes | Yes | Yes |
| Manage products, drafts, inventory, categories, banners | No | No | Yes | Yes |
| Fulfill orders, dispatch shipments, manage bulk enquiries | No | No | Yes | Yes |
| Configure payment gateways, store settings & view audit logs | No | No | Yes | Yes |
| Manage admin roles & Supabase RLS governance | No | No | No | Yes |

## 2. Customer Authentication (Supabase Auth)

- **Client Initialization**: `src/lib/supabaseClient.ts` initializes `@supabase/supabase-js` strictly from `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. When these variables are unset, `isSupabaseClientConfigured` is `false` and auth screens honestly display a configuration-pending notice without creating fake sessions.
- **Auth Service**: `src/services/authService.ts` exposes typed wrappers for `loginWithEmail`, `signUpWithEmail`, `signInWithGoogleOAuth`, `requestPasswordReset`, `updatePassword`, `resendVerificationEmail`, `getSession`, `getUserRole`, `getUserProfile`, `updateUserProfile`, and `logout`.
- **Auth Context**: `src/context/AuthContext.tsx` subscribes to `supabase.auth.onAuthStateChange` and resolves the user's role and profile.
- **Customer Auth Routes**:
  - `/login` — Email/Password + Google OAuth + Guest Checkout shortcut
  - `/signup` — Registration with password strength validation, terms consent, and query-param prefill (`?name=&email=&phone=`) from post-order guest conversion
  - `/forgot-password` — Password reset email request
  - `/reset-password` — Set new password from Supabase recovery link
  - `/verify-email` — Email confirmation notice & resend action
  - `/auth/callback` — OAuth & email confirmation redirect handler

## 3. Guest Checkout & Secure Guest Order Access Tokens

- Guests are **never** redirected to `/login` during checkout.
- When a guest order is confirmed (`POST /api/payments/verify` or `POST /api/orders`), the Cloudflare Worker generates a random cryptographically-strong `guestAccessToken` (returned once to the buyer on the confirmation screen and copyable as a `/track-order?order=...&token=...` link).
- The Worker stores **only** `guestAccessTokenHash = sha256Hex(guestAccessToken)` on the order record.
- `GET /api/orders/:orderNumber` enforces strict authorization:
  - Returns **HTTP 401** if neither a guest token (`?token=` or `x-order-token` header) nor an `Authorization: Bearer` header is supplied.
  - Returns **HTTP 403** if the supplied token hash does not match `guestAccessTokenHash` (compared via constant-time equality) or if a customer JWT belongs to a different user.
  - Returns **HTTP 200** only for a matching guest token, the owning authenticated customer, or a verified Admin.

## 4. Admin Authentication

- All `/admin/*` frontend routes are gated by `AdminPage.tsx` until a valid server-issued Bearer token is held in React memory (never persisted in `localStorage`).
- All `/api/admin/*` Worker routes verify the `Authorization: Bearer <token>` header via `requireAdminAuth()` in `worker/modules/auth.ts`.
- Passcode verification uses constant-time comparison (`timingSafeEqual`). In production, configure `ADMIN_PASSCODE` as a Cloudflare Worker Secret.
- Supabase JWT verification is also supported in `worker/modules/auth.ts` for verifying authenticated customer/admin sessions when `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are configured.
