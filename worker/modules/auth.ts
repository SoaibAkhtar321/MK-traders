import { LEGAL_POLICY_VERSION } from '../../src/config/legal';
import { decodeJwtClaims, sha256Hex, type SignedAdminRole } from '../lib/crypto';
import { assertProductionPersistence, isAdminMfaEnforced, isProductionEnv } from '../lib/env';
import { isValidEmail, jsonError, jsonResponse, parseJsonBody } from '../lib/http';
import {
  buildRateLimitedResponse,
  checkLockoutStatus,
  consumeRateLimitKey,
  enforceRateLimit,
  getClientIp,
} from '../lib/rateLimit';
import {
  checkAdminSessionRevocation,
  isSupabaseConfigured,
  recordAuditLog,
  recordCustomerConsent,
  revokeAdminSession,
  supabaseAdminFetch,
} from '../lib/state';
import { verifyTurnstileToken } from '../lib/turnstile';
import type { Env } from '../types';

export type CustomerRole = 'customer' | 'admin' | 'super_admin';

export type AdminPermission =
  | 'dashboard:read'
  | 'products:write'
  | 'categories:write'
  | 'inventory:write'
  | 'orders:manage'
  | 'customers:read'
  | 'customers:manage'
  | 'enquiries:manage'
  | 'payments:read'
  | 'payments:manage'
  | 'settings:manage'
  | 'media:write'
  | 'audit:read'
  | 'roles:read'
  | 'roles:manage';

const ADMIN_PERMISSIONS: readonly AdminPermission[] = [
  'dashboard:read',
  'products:write',
  'categories:write',
  'inventory:write',
  'orders:manage',
  'customers:read',
  'customers:manage',
  'enquiries:manage',
  'payments:read',
  'payments:manage',
  'settings:manage',
  'media:write',
  'audit:read',
  'roles:read',
];

const SUPER_ADMIN_PERMISSIONS: readonly AdminPermission[] = [
  ...ADMIN_PERMISSIONS,
  'roles:manage',
];

export const ROLE_PERMISSIONS: Record<CustomerRole, readonly AdminPermission[]> = {
  customer: [],
  admin: ADMIN_PERMISSIONS,
  super_admin: SUPER_ADMIN_PERMISSIONS,
};

export interface AuthenticatedCustomer {
  id: string;
  email: string;
  emailVerified: boolean;
  fullName: string;
  phone: string;
  companyName: string;
  provider: string;
  role: CustomerRole;
  aal: string | null;
  tokenKey: string;
  expiresAt: number | null;
}

export interface AdminActor {
  id: string;
  email: string;
  role: SignedAdminRole;
  authMethod: 'supabase_jwt';
  permissions: readonly AdminPermission[];
  aal: string | null;
  expiresAt: number | null;
  tokenKey: string;
}

function sessionCheckUnavailable(): Response {
  return jsonError(
    'Could not verify your admin session because of a server database error. Please try again shortly.',
    503,
    'SESSION_CHECK_UNAVAILABLE',
  );
}

export function hasRolePermission(role: CustomerRole, permission: AdminPermission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

async function resolveTokenKey(token: string, claims: Record<string, unknown> | null): Promise<string> {
  const jti = typeof claims?.jti === 'string' && claims.jti.trim() ? claims.jti.trim() : null;
  const sessionId =
    typeof claims?.session_id === 'string' && claims.session_id.trim()
      ? `sid:${claims.session_id.trim()}`
      : null;
  if (jti) return `jti:${jti}`;
  if (sessionId) return sessionId;
  return `tok:${await sha256Hex(token)}`;
}

async function resolveUserRoleFromDatabase(env: Env, userId: string): Promise<CustomerRole> {
  if (!isSupabaseConfigured(env)) return 'customer';
  const roleRes = await supabaseAdminFetch(
    env,
    `user_roles?user_id=eq.${encodeURIComponent(userId)}&select=role&limit=10`,
    { method: 'GET' },
  );
  if (!roleRes || !roleRes.ok) return 'customer';
  const rows = (await roleRes.json()) as { role?: string }[];
  if (rows.some((r) => r.role === 'super_admin')) return 'super_admin';
  if (rows.some((r) => r.role === 'admin')) return 'admin';
  return 'customer';
}

/**
 * Verifies a user's Supabase Auth JWT directly against Supabase `/auth/v1/user`
 * and resolves their authoritative role from `public.user_roles` in PostgreSQL.
 * NEVER trusts frontend-supplied `userId`, `role`, or `user_metadata` role fields.
 */
export async function verifySupabaseCustomerJwt(
  request: Request,
  env: Env,
): Promise<AuthenticatedCustomer | null> {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const apiKey = env.SUPABASE_ANON_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !apiKey) return null;

  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return null;

    const user = (await res.json()) as {
      id?: string;
      email?: string;
      email_confirmed_at?: string | null;
      app_metadata?: { provider?: string };
      user_metadata?: { full_name?: string; name?: string; phone?: string; company_name?: string };
    };
    if (!user?.id || !user?.email) return null;

    // Authoritative role resolution from public.user_roles ONLY
    const resolvedRole = await resolveUserRoleFromDatabase(env, user.id);

    const claims = decodeJwtClaims(token);
    const aal = typeof claims?.aal === 'string' ? claims.aal : null;
    const expSec = typeof claims?.exp === 'number' ? claims.exp : null;
    const tokenKey = await resolveTokenKey(token, claims);

    const meta = user.user_metadata || {};
    return {
      id: user.id,
      email: user.email.toLowerCase(),
      emailVerified: Boolean(user.email_confirmed_at),
      fullName: String(
        meta.full_name || meta.name || user.email.split('@')[0] || 'MK Traders Customer',
      ).slice(0, 120),
      phone: String(meta.phone || '').slice(0, 32),
      companyName: String(meta.company_name || '').slice(0, 120),
      provider: typeof user.app_metadata?.provider === 'string' ? user.app_metadata.provider : 'email',
      role: resolvedRole,
      aal,
      tokenKey,
      expiresAt: expSec ? expSec * 1000 : null,
    };
  } catch {
    return null;
  }
}

export async function requireCustomer(
  request: Request,
  env: Env,
): Promise<{ authorized: true; user: AuthenticatedCustomer } | { authorized: false; response: Response }> {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ') || !authHeader.slice(7).trim()) {
    return {
      authorized: false,
      response: jsonError(
        'Customer authentication is required. Please sign in to continue.',
        401,
        'CUSTOMER_AUTH_REQUIRED',
      ),
    };
  }

  const user = await verifySupabaseCustomerJwt(request, env);
  if (!user) {
    const supabaseReady = Boolean(
      env.SUPABASE_URL?.trim() && (env.SUPABASE_ANON_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim()),
    );
    return {
      authorized: false,
      response: jsonError(
        supabaseReady
          ? 'Your session is invalid or expired. Please sign in again.'
          : 'Customer authentication verification is pending Supabase configuration.',
        401,
        supabaseReady ? 'CUSTOMER_AUTH_INVALID' : 'AUTH_CONFIG_PENDING',
      ),
    };
  }

  return { authorized: true, user };
}

/**
 * Authoritative server-side Admin & RBAC guard for every `/api/admin/*` endpoint.
 *
 * Strictly requires:
 *  1. Verified Supabase Auth JWT (NO shared passcodes, NO first-run passcode setup).
 *  2. Session has not been revoked in `public.revoked_admin_sessions`.
 *  3. Authoritative role row in `public.user_roles` (`admin` or `super_admin`).
 *  4. TOTP/MFA assurance level `aal2` when MFA enforcement is active (default ON in production).
 *  5. Required granular RBAC permission.
 */
export async function requireAdmin(
  request: Request,
  env: Env,
  requiredPermission?: AdminPermission,
  options?: { allowAal1ForLogout?: boolean },
): Promise<{ authorized: true; actor: AdminActor } | { authorized: false; response: Response }> {
  const prodGuard = assertProductionPersistence(env);
  if (prodGuard) {
    return { authorized: false, response: prodGuard };
  }

  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ') || !authHeader.slice(7).trim()) {
    return {
      authorized: false,
      response: jsonError('Administrator authentication required.', 401, 'AUTH_REQUIRED'),
    };
  }

  const supaUser = await verifySupabaseCustomerJwt(request, env);
  if (!supaUser) {
    return {
      authorized: false,
      response: jsonError('Admin session expired or invalid. Please sign in again.', 401, 'AUTH_INVALID'),
    };
  }

  // Check persisted session revocation table
  const revocation = await checkAdminSessionRevocation(env, supaUser.tokenKey);
  if (revocation === 'unavailable') {
    return { authorized: false, response: sessionCheckUnavailable() };
  }
  if (revocation === 'revoked') {
    return {
      authorized: false,
      response: jsonError(
        'This admin session has been signed out. Please sign in again.',
        401,
        'SESSION_REVOKED',
      ),
    };
  }

  // Enforce DB-backed admin / super_admin role
  if (supaUser.role !== 'admin' && supaUser.role !== 'super_admin') {
    return {
      authorized: false,
      response: jsonError(
        'Administrator privileges are required to access this resource.',
        403,
        'ADMIN_ACCESS_REQUIRED',
      ),
    };
  }

  // Enforce Supabase TOTP MFA (AAL2) in production or whenever REQUIRE_ADMIN_MFA=true
  if (!options?.allowAal1ForLogout && isAdminMfaEnforced(env) && supaUser.aal !== 'aal2') {
    return {
      authorized: false,
      response: jsonError(
        'Multi-factor authentication (TOTP) verification is required for administrator access.',
        403,
        'MFA_REQUIRED',
      ),
    };
  }

  const actor: AdminActor = {
    id: supaUser.id,
    email: supaUser.email,
    role: supaUser.role,
    authMethod: 'supabase_jwt',
    permissions: ROLE_PERMISSIONS[supaUser.role],
    aal: supaUser.aal,
    expiresAt: supaUser.expiresAt,
    tokenKey: supaUser.tokenKey,
  };

  if (requiredPermission && !hasRolePermission(actor.role, requiredPermission)) {
    return {
      authorized: false,
      response: jsonError(
        `Insufficient permissions for this operation (${requiredPermission} requires super_admin).`,
        403,
        'INSUFFICIENT_PERMISSIONS',
      ),
    };
  }

  return { authorized: true, actor };
}

function getSupabaseAuthConfig(env: Env): { url: string; anonKey: string } | null {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, '') || '';
  const anonKey = env.SUPABASE_ANON_KEY?.trim() || '';
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

export function resolveSafeRedirectUrl(env: Env, rawRedirect: unknown): string | undefined {
  if (typeof rawRedirect !== 'string') return undefined;
  const trimmed = rawRedirect.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  // Reject control characters, backslashes, and encoded slash/CRLF tricks
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed)) return undefined;
  if (/^\/%(?:2f|5c|09|0a|0d)/i.test(trimmed) || /%(?:0a|0d|00)/i.test(trimmed)) return undefined;

  const appUrl = env.APP_URL?.trim();
  try {
    let parsed: URL;
    if (trimmed.startsWith('/')) {
      if (trimmed.startsWith('//') || !appUrl) return undefined;
      const pathOnly = trimmed.split(/[?#]/, 1)[0] || '';
      if (pathOnly.includes('@') || /^\/[a-z][a-z0-9+.-]*:/i.test(pathOnly)) return undefined;
      parsed = new URL(trimmed, appUrl);
    } else {
      parsed = new URL(trimmed);
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    if (parsed.pathname.startsWith('//')) return undefined;
    if (isProductionEnv(env) && parsed.protocol !== 'https:') return undefined;

    if (appUrl) {
      const allowed = new URL(appUrl);
      if (isProductionEnv(env) && allowed.protocol !== 'https:') return undefined;
      if (parsed.origin !== allowed.origin) return undefined;
      return parsed.toString();
    }
    // Fail closed in production when APP_URL is unset; only allow localhost in non-prod dev
    if (isProductionEnv(env)) {
      return undefined;
    }
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function handleAuthRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // 1. Public Admin Auth Status (Supabase JWT + RBAC only; passcode auth removed)
  if (pathname === '/api/admin/auth/status' && request.method === 'GET') {
    return jsonResponse({
      authMethod: 'supabase_jwt',
      supabaseAuthEnabled: Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_ANON_KEY?.trim()),
      mfaEnforced: isAdminMfaEnforced(env),
      turnstileRequired: Boolean(env.TURNSTILE_SECRET_KEY?.trim()) || isProductionEnv(env),
    });
  }

  // 2. Rate-limited Admin Login Proxy (Supabase JWT + public.user_roles + 5-failure 15-min lockout)
  if (pathname === '/api/admin/auth/login' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{ email?: unknown; password?: unknown }>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const email = typeof parsed.data.email === 'string' ? parsed.data.email.trim().toLowerCase() : '';
    const password = typeof parsed.data.password === 'string' ? parsed.data.password : '';

    const ipLimit = await enforceRateLimit(request, env, {
      scope: 'admin_login_req',
      limit: 15,
      windowSeconds: 300,
      identifier: email || null,
      identifierLimit: 10,
    });
    if (ipLimit) return ipLimit;

    if (!isValidEmail(email) || password.length < 6 || password.length > 256) {
      return jsonError('Please enter a valid admin email and password.', 400, 'INVALID_CREDENTIALS');
    }

    // Check progressive failure lockouts BEFORE calling Supabase Auth (both IP+email and email-wide)
    const ip = getClientIp(request);
    const [ipEmailLockout, accountLockout] = await Promise.all([
      checkLockoutStatus(env, `admin_login_fail:${ip}:${email}`),
      checkLockoutStatus(env, `admin_login_fail:email:${email}`),
    ]);
    if (ipEmailLockout.locked || accountLockout.locked) {
      const retry = Math.max(ipEmailLockout.retryAfterSeconds, accountLockout.retryAfterSeconds);
      return buildRateLimitedResponse(retry, true);
    }

    const supaCfg = getSupabaseAuthConfig(env);
    if (!supaCfg) {
      return jsonError(
        'Administrator sign-in is currently unavailable. Please try again later.',
        503,
        'AUTH_CONFIG_PENDING',
      );
    }

    try {
      const authRes = await fetch(`${supaCfg.url}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          apikey: supaCfg.anonKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, password }),
      });

      if (!authRes.ok) {
        // Record failed attempt with progressive 5-failure per IP+email and 10-failure account-wide 15-minute lockout
        const [failDecision, accountFailDecision] = await Promise.all([
          consumeRateLimitKey(env, `admin_login_fail:${ip}:${email}`, 4, 900, 5, 900),
          consumeRateLimitKey(env, `admin_login_fail:email:${email}`, 9, 900, 10, 900),
        ]);
        const isBlocked = !failDecision.allowed || !accountFailDecision.allowed;
        const isLocked = failDecision.locked || accountFailDecision.locked;
        const retryAfter = Math.max(
          failDecision.retryAfterSeconds,
          accountFailDecision.retryAfterSeconds,
        );
        await recordAuditLog(env, {
          actorRole: 'system',
          action: 'admin_login_failed',
          entityType: 'auth',
          entityId: email,
          changes: { locked: isLocked, attempts: failDecision.count },
        });
        if (isBlocked) {
          return buildRateLimitedResponse(retryAfter, isLocked);
        }
        return jsonError('Invalid administrator email or password.', 401, 'INVALID_CREDENTIALS');
      }

      const tokenPayload = (await authRes.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        expires_at?: number;
        user?: { id?: string; email?: string };
      };

      const userId = tokenPayload.user?.id;
      if (!userId || !tokenPayload.access_token) {
        return jsonError('Unable to establish administrator session.', 502, 'AUTH_UPSTREAM_ERROR');
      }

      const role = await resolveUserRoleFromDatabase(env, userId);
      if (role !== 'admin' && role !== 'super_admin') {
        const [failDecision, accountFailDecision] = await Promise.all([
          consumeRateLimitKey(env, `admin_login_fail:${ip}:${email}`, 4, 900, 5, 900),
          consumeRateLimitKey(env, `admin_login_fail:email:${email}`, 9, 900, 10, 900),
        ]);
        const isBlocked = !failDecision.allowed || !accountFailDecision.allowed;
        const isLocked = failDecision.locked || accountFailDecision.locked;
        const retryAfter = Math.max(
          failDecision.retryAfterSeconds,
          accountFailDecision.retryAfterSeconds,
        );
        await recordAuditLog(env, {
          actorUserId: userId,
          actorRole: 'system',
          action: 'admin_login_unauthorized_role',
          entityType: 'auth',
          entityId: userId,
          changes: { role },
        });
        if (isBlocked) {
          return buildRateLimitedResponse(retryAfter, isLocked);
        }
        return jsonError(
          'You need an authorized administrator account to access this area.',
          403,
          'ADMIN_ACCESS_REQUIRED',
        );
      }

      const claims = decodeJwtClaims(tokenPayload.access_token);
      const aal = typeof claims?.aal === 'string' ? claims.aal : 'aal1';
      const mfaRequired = isAdminMfaEnforced(env) && aal !== 'aal2';

      await recordAuditLog(env, {
        actorUserId: userId,
        actorRole: role,
        action: 'admin_session_started',
        entityType: 'auth',
        entityId: userId,
        changes: { authMethod: 'supabase_jwt', aal, mfaRequired },
      });

      return jsonResponse({
        ok: true,
        access_token: tokenPayload.access_token,
        refresh_token: tokenPayload.refresh_token,
        expires_in: tokenPayload.expires_in,
        expires_at: tokenPayload.expires_at,
        role,
        permissions: ROLE_PERMISSIONS[role],
        mfaRequired,
      });
    } catch {
      return jsonError('Authentication service temporarily unavailable.', 502, 'AUTH_UNAVAILABLE');
    }
  }

  // 3. Rate-limited Customer Login Proxy
  if (pathname === '/api/auth/login' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{ email?: unknown; password?: unknown }>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const email = typeof parsed.data.email === 'string' ? parsed.data.email.trim().toLowerCase() : '';
    const password = typeof parsed.data.password === 'string' ? parsed.data.password : '';

    const limited = await enforceRateLimit(request, env, {
      scope: 'customer_login',
      limit: 15,
      windowSeconds: 300,
      identifier: email || null,
      identifierLimit: 8,
      lockoutThreshold: 12,
      lockoutSeconds: 900,
    });
    if (limited) return limited;

    if (!isValidEmail(email) || !password || password.length > 256) {
      return jsonError('Please enter a valid email address and password.', 400, 'INVALID_CREDENTIALS');
    }

    const ip = getClientIp(request);
    const [ipEmailLockout, accountLockout] = await Promise.all([
      checkLockoutStatus(env, `customer_login_fail:${ip}:${email}`),
      checkLockoutStatus(env, `customer_login_fail:email:${email}`),
    ]);
    if (ipEmailLockout.locked || accountLockout.locked) {
      const retry = Math.max(ipEmailLockout.retryAfterSeconds, accountLockout.retryAfterSeconds);
      return buildRateLimitedResponse(retry, true);
    }

    const supaCfg = getSupabaseAuthConfig(env);
    if (!supaCfg) {
      return jsonError('Customer login is temporarily unavailable.', 503, 'AUTH_CONFIG_PENDING');
    }

    try {
      const authRes = await fetch(`${supaCfg.url}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          apikey: supaCfg.anonKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, password }),
      });

      if (!authRes.ok) {
        const errBody = (await authRes.json().catch(() => ({}))) as {
          error_code?: string;
          msg?: string;
        };
        if (errBody.error_code === 'email_not_confirmed') {
          return jsonError(
            'Please verify your email address using the link sent to your inbox before signing in.',
            403,
            'EMAIL_NOT_CONFIRMED',
          );
        }
        const [failDecision, accountFailDecision] = await Promise.all([
          consumeRateLimitKey(env, `customer_login_fail:${ip}:${email}`, 5, 900, 6, 900),
          consumeRateLimitKey(env, `customer_login_fail:email:${email}`, 11, 900, 12, 900),
        ]);
        if (!failDecision.allowed || !accountFailDecision.allowed) {
          const retry = Math.max(
            failDecision.retryAfterSeconds,
            accountFailDecision.retryAfterSeconds,
          );
          return buildRateLimitedResponse(retry, failDecision.locked || accountFailDecision.locked);
        }
        return jsonError('Incorrect email address or password.', 401, 'INVALID_CREDENTIALS');
      }

      const sessionData = (await authRes.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        expires_at?: number;
        user?: { id?: string; email?: string };
      };

      const userId = typeof sessionData.user?.id === 'string' ? sessionData.user.id : null;
      const role: CustomerRole = userId ? await resolveUserRoleFromDatabase(env, userId) : 'customer';
      const isAdmin = role === 'admin' || role === 'super_admin';
      const claims = sessionData.access_token ? decodeJwtClaims(sessionData.access_token) : null;
      const aal = typeof claims?.aal === 'string' ? claims.aal : 'aal1';
      const mfaEnforced = isAdminMfaEnforced(env);
      const mfaRequired = isAdmin && mfaEnforced && aal !== 'aal2';

      if (isAdmin && userId) {
        await recordAuditLog(env, {
          actorUserId: userId,
          actorRole: role,
          action: 'admin_session_started',
          entityType: 'auth',
          entityId: userId,
          changes: { authMethod: 'supabase_jwt', source: 'unified_login', aal, mfaRequired },
        });
      }

      return jsonResponse(
        {
          ok: true,
          access_token: sessionData.access_token,
          refresh_token: sessionData.refresh_token,
          expires_in: sessionData.expires_in,
          expires_at: sessionData.expires_at,
          role,
          isAdmin,
          mfaEnforced,
          mfaRequired,
        },
        200,
        { 'Cache-Control': 'no-store' },
      );
    } catch {
      return jsonError('Authentication service temporarily unavailable.', 502, 'AUTH_UNAVAILABLE');
    }
  }

  // 3b. Unified Authenticated Session & Authoritative Server Role Check (used by /login and /auth/callback)
  if (pathname === '/api/auth/session' && request.method === 'GET') {
    const authHeader = request.headers.get('authorization') || '';
    if (!authHeader.startsWith('Bearer ') || !authHeader.slice(7).trim()) {
      return jsonError('Authentication required.', 401, 'AUTH_REQUIRED');
    }

    const user = await verifySupabaseCustomerJwt(request, env);
    if (!user) {
      return jsonError('Session is invalid or expired. Please sign in again.', 401, 'AUTH_INVALID');
    }

    const isAdmin = user.role === 'admin' || user.role === 'super_admin';
    const revocation = isAdmin ? await checkAdminSessionRevocation(env, user.tokenKey) : 'active';
    if (revocation === 'unavailable') return sessionCheckUnavailable();
    if (revocation === 'revoked') {
      return jsonError('This session has been signed out. Please sign in again.', 401, 'SESSION_REVOKED');
    }

    const mfaEnforced = isAdminMfaEnforced(env);
    const mfaRequired = isAdmin && mfaEnforced && user.aal !== 'aal2';

    return jsonResponse(
      {
        ok: true,
        authenticated: true,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          emailVerified: user.emailVerified,
          role: user.role,
          isAdmin,
          aal: user.aal,
        },
        mfaEnforced,
        mfaRequired,
      },
      200,
      { 'Cache-Control': 'no-store' },
    );
  }

  // 4. Rate-limited + Turnstile-verified Customer Signup Proxy
  if (pathname === '/api/auth/signup' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{
      email?: unknown;
      password?: unknown;
      fullName?: unknown;
      phone?: unknown;
      companyName?: unknown;
      emailRedirectTo?: unknown;
      turnstileToken?: unknown;
      acceptedTerms?: unknown;
      marketingConsent?: unknown;
      policyVersion?: unknown;
    }>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const email = typeof parsed.data.email === 'string' ? parsed.data.email.trim().toLowerCase() : '';
    const password = typeof parsed.data.password === 'string' ? parsed.data.password : '';
    const fullName =
      typeof parsed.data.fullName === 'string' ? parsed.data.fullName.trim().slice(0, 120) : '';
    const phone =
      typeof parsed.data.phone === 'string' ? parsed.data.phone.trim().slice(0, 32) : '';
    const companyName =
      typeof parsed.data.companyName === 'string' ? parsed.data.companyName.trim().slice(0, 120) : '';
    const acceptedTerms = parsed.data.acceptedTerms === true;
    const marketingConsent = parsed.data.marketingConsent === true;
    const requestedPolicyVersion =
      typeof parsed.data.policyVersion === 'string' && parsed.data.policyVersion.trim()
        ? parsed.data.policyVersion.trim().slice(0, 40)
        : LEGAL_POLICY_VERSION;

    const limited = await enforceRateLimit(request, env, {
      scope: 'customer_signup',
      limit: 6,
      windowSeconds: 600,
      identifier: email || null,
      identifierLimit: 3,
    });
    if (limited) return limited;

    const turnstile = await verifyTurnstileToken(request, env, parsed.data.turnstileToken);
    if (!turnstile.ok) return turnstile.response;

    if (!acceptedTerms) {
      return jsonError(
        'Please agree to the Terms and Conditions and Privacy Policy to create your account.',
        400,
        'CONSENT_REQUIRED',
      );
    }
    if (requestedPolicyVersion !== LEGAL_POLICY_VERSION) {
      return jsonError(
        'Please review and accept the latest Terms and Conditions and Privacy Policy.',
        400,
        'POLICY_VERSION_OUTDATED',
      );
    }

    if (!isValidEmail(email)) {
      return jsonError('Please enter a valid email address.', 400, 'INVALID_EMAIL');
    }
    if (password.length < 8 || password.length > 128) {
      return jsonError('Password must be between 8 and 128 characters.', 400, 'WEAK_PASSWORD');
    }
    if (fullName.length < 2) {
      return jsonError('Please enter your full name.', 400, 'INVALID_NAME');
    }

    const supaCfg = getSupabaseAuthConfig(env);
    if (!supaCfg) {
      return jsonError('Account registration is temporarily unavailable.', 503, 'AUTH_CONFIG_PENDING');
    }

    const hasExplicitRedirect =
      typeof parsed.data.emailRedirectTo === 'string' && parsed.data.emailRedirectTo.trim().length > 0;
    const redirectTo = resolveSafeRedirectUrl(env, parsed.data.emailRedirectTo);
    if (hasExplicitRedirect && !redirectTo) {
      return jsonError('The requested redirect URL is not allowed.', 400, 'INVALID_REDIRECT_URL');
    }

    const signupUrl = redirectTo
      ? `${supaCfg.url}/auth/v1/signup?redirect_to=${encodeURIComponent(redirectTo)}`
      : `${supaCfg.url}/auth/v1/signup`;

    try {
      const signupRes = await fetch(signupUrl, {
        method: 'POST',
        headers: {
          apikey: supaCfg.anonKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email,
          password,
          data: {
            full_name: fullName,
            phone: phone || undefined,
            company_name: companyName || undefined,
          },
        }),
      });

      if (!signupRes.ok) {
        const errBody = (await signupRes.json().catch(() => ({}))) as { error_code?: string };
        if (errBody.error_code === 'user_already_exists') {
          return jsonError(
            'An account with this email already exists. Please sign in or reset your password.',
            409,
            'USER_EXISTS',
          );
        }
        return jsonError('Unable to create account right now. Please check your details.', 400, 'SIGNUP_FAILED');
      }

      const data = (await signupRes.json()) as {
        access_token?: string;
        refresh_token?: string;
        user?: { id?: string };
        id?: string;
      };

      const createdUserId =
        typeof data.user?.id === 'string' && data.user.id.trim()
          ? data.user.id.trim()
          : typeof data.id === 'string' && data.id.trim()
          ? data.id.trim()
          : null;

      await recordCustomerConsent(env, {
        userId: createdUserId,
        email,
        category: 'terms_and_privacy',
        status: 'granted',
        policyVersion: LEGAL_POLICY_VERSION,
        source: 'signup',
        metadata: { method: 'email_password' },
      });

      if (marketingConsent) {
        await recordCustomerConsent(env, {
          userId: createdUserId,
          email,
          category: 'marketing_communications',
          status: 'granted',
          policyVersion: LEGAL_POLICY_VERSION,
          source: 'signup',
          metadata: { method: 'email_password' },
        });
      }

      await recordAuditLog(env, {
        actorUserId: createdUserId,
        actorRole: 'system',
        action: 'customer_signup_consent_recorded',
        entityType: 'consent',
        entityId: createdUserId || 'signup_pending',
        changes: {
          policyVersion: LEGAL_POLICY_VERSION,
          marketingOptIn: marketingConsent,
          source: 'signup',
        },
      });

      return jsonResponse(
        {
          ok: true,
          access_token: data.access_token || null,
          refresh_token: data.refresh_token || null,
          requiresEmailVerification: !data.access_token,
          policyVersion: LEGAL_POLICY_VERSION,
          marketingOptIn: marketingConsent,
        },
        201,
      );
    } catch {
      return jsonError('Registration service temporarily unavailable.', 502, 'AUTH_UNAVAILABLE');
    }
  }

  // 5. Rate-limited + Turnstile-verified Forgot Password Proxy
  if (pathname === '/api/auth/forgot-password' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{
      email?: unknown;
      redirectTo?: unknown;
      turnstileToken?: unknown;
    }>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const email = typeof parsed.data.email === 'string' ? parsed.data.email.trim().toLowerCase() : '';

    const limited = await enforceRateLimit(request, env, {
      scope: 'forgot_password',
      limit: 5,
      windowSeconds: 900,
      identifier: email || null,
      identifierLimit: 3,
    });
    if (limited) return limited;

    const turnstile = await verifyTurnstileToken(request, env, parsed.data.turnstileToken);
    if (!turnstile.ok) return turnstile.response;

    if (!isValidEmail(email)) {
      return jsonError('Please enter a valid email address.', 400, 'INVALID_EMAIL');
    }

    const supaCfg = getSupabaseAuthConfig(env);
    if (!supaCfg) {
      return jsonError('Password recovery is temporarily unavailable.', 503, 'AUTH_CONFIG_PENDING');
    }

    const hasExplicitRedirect =
      typeof parsed.data.redirectTo === 'string' && parsed.data.redirectTo.trim().length > 0;
    const redirectTo = resolveSafeRedirectUrl(env, parsed.data.redirectTo);
    if (hasExplicitRedirect && !redirectTo) {
      return jsonError('The requested redirect URL is not allowed.', 400, 'INVALID_REDIRECT_URL');
    }
    const recoverUrl = redirectTo
      ? `${supaCfg.url}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`
      : `${supaCfg.url}/auth/v1/recover`;

    try {
      await fetch(recoverUrl, {
        method: 'POST',
        headers: {
          apikey: supaCfg.anonKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email }),
      });

      // Always return generic success to prevent account enumeration
      return jsonResponse({
        ok: true,
        message: 'If an account matches this email, a password reset link has been sent.',
      });
    } catch {
      return jsonError('Password recovery service temporarily unavailable.', 502, 'AUTH_UNAVAILABLE');
    }
  }

  // 5b. Rate-limited + Turnstile-verified Resend Email Verification Proxy
  if (pathname === '/api/auth/resend-verification' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{
      email?: unknown;
      emailRedirectTo?: unknown;
      turnstileToken?: unknown;
    }>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const email = typeof parsed.data.email === 'string' ? parsed.data.email.trim().toLowerCase() : '';

    const limited = await enforceRateLimit(request, env, {
      scope: 'resend_verification',
      limit: 5,
      windowSeconds: 900,
      identifier: email || null,
      identifierLimit: 3,
    });
    if (limited) return limited;

    const turnstile = await verifyTurnstileToken(request, env, parsed.data.turnstileToken);
    if (!turnstile.ok) return turnstile.response;

    if (!isValidEmail(email)) {
      return jsonError('Please enter a valid email address.', 400, 'INVALID_EMAIL');
    }

    const supaCfg = getSupabaseAuthConfig(env);
    if (!supaCfg) {
      return jsonError(
        'Email verification service is temporarily unavailable.',
        503,
        'AUTH_CONFIG_PENDING',
      );
    }

    const hasExplicitRedirect =
      typeof parsed.data.emailRedirectTo === 'string' && parsed.data.emailRedirectTo.trim().length > 0;
    const redirectTo = resolveSafeRedirectUrl(env, parsed.data.emailRedirectTo);
    if (hasExplicitRedirect && !redirectTo) {
      return jsonError('The requested redirect URL is not allowed.', 400, 'INVALID_REDIRECT_URL');
    }

    const resendUrl = redirectTo
      ? `${supaCfg.url}/auth/v1/resend?redirect_to=${encodeURIComponent(redirectTo)}`
      : `${supaCfg.url}/auth/v1/resend`;

    try {
      await fetch(resendUrl, {
        method: 'POST',
        headers: {
          apikey: supaCfg.anonKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: 'signup',
          email,
          ...(redirectTo ? { options: { emailRedirectTo: redirectTo } } : {}),
        }),
      });

      // Always return a generic response to prevent account enumeration
      return jsonResponse({
        ok: true,
        message: 'If an unverified account exists for this email, a verification link has been sent.',
      });
    } catch {
      return jsonError('Verification email service temporarily unavailable.', 502, 'AUTH_UNAVAILABLE');
    }
  }

  // 6. Admin Session Logout (persisted revocation in public.revoked_admin_sessions)
  if (pathname === '/api/admin/auth/logout' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, undefined, { allowAal1ForLogout: true });
    if (!guard.authorized) return guard.response;

    const expiresAtIso = new Date(
      guard.actor.expiresAt && guard.actor.expiresAt > Date.now()
        ? guard.actor.expiresAt
        : Date.now() + 1000 * 60 * 60 * 24,
    ).toISOString();

    const revoked = await revokeAdminSession(env, guard.actor.tokenKey, guard.actor.id, expiresAtIso);
    if (!revoked && isProductionEnv(env)) {
      return jsonError(
        'Could not confirm session revocation. Please try signing out again.',
        503,
        'LOGOUT_REVOCATION_FAILED',
      );
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'admin_session_logged_out',
      entityType: 'auth',
      entityId: guard.actor.id,
      changes: { authMethod: 'supabase_jwt' },
    });

    return jsonResponse({ ok: true, signedOut: true });
  }

  // 7. Verify Admin Session + RBAC Permissions + AAL2 Status
  if (pathname === '/api/admin/auth/verify' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'dashboard:read');
    if (!guard.authorized) return guard.response;
    return jsonResponse({
      authenticated: true,
      actor: {
        id: guard.actor.id,
        email: guard.actor.email,
        role: guard.actor.role,
        authMethod: guard.actor.authMethod,
        aal: guard.actor.aal,
        permissions: guard.actor.permissions,
        expiresAt: guard.actor.expiresAt ?? null,
      },
    });
  }

  return null;
}
