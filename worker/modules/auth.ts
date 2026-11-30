import {
  createAdminToken,
  getSigningSecret,
  hashPasscode,
  randomHex,
  timingSafeEqualString,
  verifyAdminToken,
  type SignedAdminRole,
} from '../lib/crypto';
import { jsonError, jsonResponse, parseJsonBody } from '../lib/http';
import {
  isSupabaseConfigured,
  recordAuditLog,
  runtimeState,
  supabaseAdminFetch,
} from '../lib/state';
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
}

export interface AdminActor {
  id: string | null;
  email: string | null;
  role: SignedAdminRole;
  authMethod: 'supabase_jwt' | 'admin_passcode';
  permissions: readonly AdminPermission[];
  expiresAt?: number;
  jti?: string;
}

export function hasRolePermission(role: CustomerRole, permission: AdminPermission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

function getEnvAdminPasscode(env: Env): string | null {
  const val = env.ADMIN_PASSCODE?.trim();
  return val && val.length >= 4 ? val : null;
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
      app_metadata?: { provider?: string; role?: string; roles?: string[] };
      user_metadata?: { full_name?: string; name?: string; phone?: string; company_name?: string };
    };
    if (!user?.id || !user?.email) return null;

    // Database-backed `public.user_roles` is the authoritative source of truth.
    // Never read `user_metadata` (which users can self-edit via supabase.auth.updateUser).
    let resolvedRole: CustomerRole = 'customer';
    let checkedDbRoles = false;

    if (isSupabaseConfigured(env)) {
      const roleRes = await supabaseAdminFetch(
        env,
        `user_roles?user_id=eq.${encodeURIComponent(user.id)}&select=role&limit=10`,
        { method: 'GET' },
      );
      if (roleRes && roleRes.ok) {
        checkedDbRoles = true;
        const rows = (await roleRes.json()) as { role?: string }[];
        if (rows.some((r) => r.role === 'super_admin')) {
          resolvedRole = 'super_admin';
        } else if (rows.some((r) => r.role === 'admin')) {
          resolvedRole = 'admin';
        }
      }
    }

    // Fallback to server-only Supabase `app_metadata` ONLY if DB role table lookup was unavailable
    if (!checkedDbRoles) {
      const appRole = user.app_metadata?.role;
      const appRoles = user.app_metadata?.roles;
      if (appRole === 'super_admin' || (Array.isArray(appRoles) && appRoles.includes('super_admin'))) {
        resolvedRole = 'super_admin';
      } else if (appRole === 'admin' || (Array.isArray(appRoles) && appRoles.includes('admin'))) {
        resolvedRole = 'admin';
      }
    }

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
 * Verifies:
 *  1. Valid Bearer token (either verified Supabase Auth JWT or signed server admin token).
 *  2. Session has not expired or been revoked via logout.
 *  3. Authoritative admin role (`admin` or `super_admin`) — rejects valid `customer` JWTs with `403`.
 *  4. Granular action permission (`requiredPermission`) — rejects `admin` on `super_admin`-only
 *     operations (such as `roles:manage`) with `403 INSUFFICIENT_PERMISSIONS`.
 */
export async function requireAdmin(
  request: Request,
  env: Env,
  requiredPermission?: AdminPermission,
): Promise<{ authorized: true; actor: AdminActor } | { authorized: false; response: Response }> {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return {
      authorized: false,
      response: jsonError('Admin authentication required.', 401, 'AUTH_REQUIRED'),
    };
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return {
      authorized: false,
      response: jsonError('Admin authentication required.', 401, 'AUTH_REQUIRED'),
    };
  }

  let actor: AdminActor | null = null;

  // Path 1: Signed Worker admin token (issued by server passcode auth / first-run setup)
  const secret = getSigningSecret(env.SESSION_SECRET);
  const signedClaims = await verifyAdminToken(token, secret);
  if (signedClaims) {
    if (runtimeState.revokedAdminJtis.has(signedClaims.jti)) {
      return {
        authorized: false,
        response: jsonError(
          'This admin session has been signed out. Please sign in again.',
          401,
          'SESSION_REVOKED',
        ),
      };
    }
    actor = {
      id: null,
      email: null,
      role: signedClaims.role,
      authMethod: 'admin_passcode',
      permissions: ROLE_PERMISSIONS[signedClaims.role],
      expiresAt: signedClaims.exp,
      jti: signedClaims.jti,
    };
  }

  // Path 2: Verified Supabase Auth JWT backed by `public.user_roles`
  if (!actor) {
    const supaUser = await verifySupabaseCustomerJwt(request, env);
    if (supaUser) {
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
      actor = {
        id: supaUser.id,
        email: supaUser.email,
        role: supaUser.role,
        authMethod: 'supabase_jwt',
        permissions: ROLE_PERMISSIONS[supaUser.role],
      };
    }
  }

  if (!actor) {
    return {
      authorized: false,
      response: jsonError('Admin session expired or invalid. Please sign in again.', 401, 'AUTH_INVALID'),
    };
  }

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

export async function handleAuthRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  if (pathname === '/api/admin/auth/status' && request.method === 'GET') {
    const envPass = getEnvAdminPasscode(env);
    return jsonResponse({
      configured: Boolean(envPass || runtimeState.adminAuth),
      envManaged: Boolean(envPass),
      supabaseAuthEnabled: Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_ANON_KEY?.trim()),
    });
  }

  if (pathname === '/api/admin/auth/setup' && request.method === 'POST') {
    const envPass = getEnvAdminPasscode(env);
    if (envPass) {
      return jsonError(
        'Admin password is managed by server environment secret (ADMIN_PASSCODE). Please sign in.',
        409,
        'AUTH_ENV_MANAGED',
      );
    }
    if (runtimeState.adminAuth) {
      return jsonError(
        'Admin password has already been configured. Please sign in.',
        409,
        'AUTH_ALREADY_CONFIGURED',
      );
    }

    const parsed = await parseJsonBody<{ passcode?: unknown }>(request);
    if (!parsed.ok) return parsed.response;

    const passcode = typeof parsed.data.passcode === 'string' ? parsed.data.passcode.trim() : '';
    if (passcode.length < 6 || passcode.length > 128) {
      return jsonError('Choose an admin password between 6 and 128 characters.', 400, 'INVALID_PASSCODE');
    }

    const salt = randomHex(16);
    const hash = await hashPasscode(passcode, salt);
    runtimeState.adminAuth = {
      salt,
      hash,
      createdAt: new Date().toISOString(),
    };

    const issued = await createAdminToken(getSigningSecret(env.SESSION_SECRET), 'super_admin');
    await recordAuditLog(env, {
      actorRole: 'super_admin',
      action: 'admin_first_run_setup_completed',
      entityType: 'auth',
      entityId: 'admin_passcode',
      changes: { method: 'first_run_setup' },
    });

    return jsonResponse(
      {
        token: issued.token,
        expiresAt: issued.exp,
        role: 'super_admin',
        permissions: ROLE_PERMISSIONS.super_admin,
        configured: true,
      },
      201,
    );
  }

  if (pathname === '/api/admin/auth/login' && request.method === 'POST') {
    const parsed = await parseJsonBody<{ passcode?: unknown }>(request);
    if (!parsed.ok) return parsed.response;

    const passcode = typeof parsed.data.passcode === 'string' ? parsed.data.passcode.trim() : '';
    if (!passcode) {
      return jsonError('Please enter the admin password.', 400, 'MISSING_PASSCODE');
    }

    const envPass = getEnvAdminPasscode(env);
    let valid = false;

    if (envPass) {
      valid = timingSafeEqualString(passcode, envPass);
    } else if (runtimeState.adminAuth) {
      const candidateHash = await hashPasscode(passcode, runtimeState.adminAuth.salt);
      valid = timingSafeEqualString(candidateHash, runtimeState.adminAuth.hash);
    } else {
      return jsonError(
        'Admin password not set up yet. Complete first-time setup.',
        409,
        'AUTH_NOT_CONFIGURED',
      );
    }

    if (!valid) {
      return jsonError('Incorrect admin password.', 401, 'INVALID_CREDENTIALS');
    }

    const issued = await createAdminToken(getSigningSecret(env.SESSION_SECRET), 'super_admin');
    await recordAuditLog(env, {
      actorRole: 'super_admin',
      action: 'admin_session_started',
      entityType: 'auth',
      entityId: 'admin_passcode',
      changes: { method: envPass ? 'env_passcode' : 'local_setup_passcode' },
    });

    return jsonResponse({
      token: issued.token,
      expiresAt: issued.exp,
      role: 'super_admin',
      permissions: ROLE_PERMISSIONS.super_admin,
    });
  }

  if (pathname === '/api/admin/auth/logout' && request.method === 'POST') {
    const guard = await requireAdmin(request, env);
    if (!guard.authorized) return guard.response;

    if (guard.actor.jti) {
      runtimeState.revokedAdminJtis.add(guard.actor.jti);
      if (runtimeState.revokedAdminJtis.size > 1000) {
        const recent = Array.from(runtimeState.revokedAdminJtis).slice(-500);
        runtimeState.revokedAdminJtis = new Set(recent);
      }
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'admin_session_logged_out',
      entityType: 'auth',
      entityId: guard.actor.id || 'admin_passcode',
      changes: { authMethod: guard.actor.authMethod },
    });

    return jsonResponse({ ok: true, signedOut: true });
  }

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
        permissions: guard.actor.permissions,
        expiresAt: guard.actor.expiresAt ?? null,
      },
    });
  }

  return null;
}
