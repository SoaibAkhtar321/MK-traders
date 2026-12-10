import type { Session, User } from '@supabase/supabase-js';
import {
  LEGAL_POLICY_VERSION,
  type ConsentCategory,
  type ConsentSource,
  type ConsentStatus,
  type CustomerConsentSummary,
} from '../config/legal';
import { isSupabaseClientConfigured, supabase } from '../lib/supabaseClient';
import type { CartItem, DemoOrderRecord, SavedAddressRecord } from '../types/store';

export type UserRole = 'guest' | 'customer' | 'admin' | 'super_admin';

export interface AuthUserProfile {
  id: string;
  email: string;
  fullName: string;
  phone: string;
  companyName?: string;
  gstin?: string;
  emailVerified: boolean;
  role: UserRole;
  avatarUrl?: string;
  provider?: string;
}

export interface AuthActionResult<T = undefined> {
  ok: boolean;
  data?: T;
  error?: string;
  code?: string;
  status?: number;
  fieldErrors?: Record<string, string>;
  integrationPending?: boolean;
  requiresEmailVerification?: boolean;
  mfaRequired?: boolean;
  role?: UserRole;
  isAdmin?: boolean;
}

export interface ServerAuthSessionInfo {
  authenticated: boolean;
  role: UserRole;
  isAdmin: boolean;
  mfaEnforced: boolean;
  mfaRequired: boolean;
  user?: {
    id: string;
    email: string;
    fullName: string;
    emailVerified: boolean;
    role: UserRole;
    isAdmin: boolean;
    aal: string | null;
  };
}

export interface TotpFactorSummary {
  id: string;
  friendlyName: string | null;
  status: string;
}

export interface TotpEnrollmentData {
  factorId: string;
  qrCode: string;
  secret: string;
  uri: string;
  friendlyName: string;
}

const POST_AUTH_REDIRECT_KEY = 'mk_traders_post_auth_redirect_v1';
const PENDING_OAUTH_CONSENT_KEY = 'mk_traders_pending_oauth_consent_v1';

export interface PendingOAuthConsent {
  policyVersion: string;
  marketingConsent: boolean;
  source: ConsentSource;
}

export function storePendingOAuthConsent(consent: PendingOAuthConsent): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(PENDING_OAUTH_CONSENT_KEY, JSON.stringify(consent));
  } catch {
    // Ignore storage quota errors
  }
}

export function consumePendingOAuthConsent(): PendingOAuthConsent | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(PENDING_OAUTH_CONSENT_KEY);
    sessionStorage.removeItem(PENDING_OAUTH_CONSENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingOAuthConsent>;
    if (typeof parsed.policyVersion !== 'string') return null;
    return {
      policyVersion: parsed.policyVersion,
      marketingConsent: parsed.marketingConsent === true,
      source: parsed.source || 'oauth_acknowledgement',
    };
  } catch {
    return null;
  }
}

const PENDING_MSG =
  'Live Supabase authentication is not yet connected in this environment. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to enable real account sign-in, or continue shopping as a guest.';

/**
 * Validates that a post-authentication redirect path is a safe same-origin relative path.
 * Prevents open-redirect attacks (rejects protocol-relative `//`, encoded slashes/backslashes,
 * control characters, credentials, full URLs, or `javascript:`).
 */
export function sanitizeRedirectPath(
  raw: string | null | undefined,
  fallback = '/account',
): string {
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return fallback;
  // Reject control characters (CR/LF/TAB/NULL), backslashes, and protocol-relative prefixes
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return fallback;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback;
  }
  // Reject percent-encoded slashes, backslashes, or CRLF in the leading path
  if (/^\/%(?:2f|5c|09|0a|0d)/i.test(trimmed) || /%(?:0a|0d|00)/i.test(trimmed)) {
    return fallback;
  }
  // Reject userinfo or scheme-like prefixes such as `/@evil.com` or `/https://`
  const pathOnly = trimmed.split(/[?#]/, 1)[0] || '';
  if (pathOnly.includes('@') || /^\/[a-z][a-z0-9+.-]*:/i.test(pathOnly)) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, 'https://mktraders.local');
    if (
      parsed.origin !== 'https://mktraders.local' ||
      parsed.username ||
      parsed.password ||
      !parsed.pathname.startsWith('/') ||
      parsed.pathname.startsWith('//')
    ) {
      return fallback;
    }
    if (/^\/(login|signup|forgot-password|reset-password|auth\/callback)(\/|$)/i.test(parsed.pathname)) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export function isAdminPath(path: string | null | undefined): boolean {
  if (!path || typeof path !== 'string') return false;
  const trimmed = path.trim();
  return /^\/admin(\/|$|\?|#)/i.test(trimmed);
}

/**
 * Resolves the post-authentication destination strictly based on server-verified role:
 * - Verified admins (`admin` / `super_admin`) go to their requested `/admin/*` path (excluding `/admin/login`) or `/admin/dashboard`.
 * - Standard customers return to their previous safe shopping page or default to `/` (homepage), and are never routed to `/admin*`.
 */
export function resolvePostAuthDestination(
  requestedRedirect: string | null | undefined,
  options: { isAdmin: boolean },
): string {
  if (options.isAdmin) {
    const safeAdmin = sanitizeRedirectPath(requestedRedirect, '/admin/dashboard');
    if (isAdminPath(safeAdmin) && !/^\/admin\/login(\/|$|\?|#)/i.test(safeAdmin)) {
      return safeAdmin === '/admin' ? '/admin/dashboard' : safeAdmin;
    }
    return '/admin/dashboard';
  }

  const safeCustomer = sanitizeRedirectPath(requestedRedirect, '/');
  if (isAdminPath(safeCustomer)) {
    return '/';
  }
  return safeCustomer;
}

export function storePostAuthRedirect(path: string | null | undefined): void {
  if (typeof window === 'undefined') return;
  try {
    const safe = sanitizeRedirectPath(path, '/');
    sessionStorage.setItem(POST_AUTH_REDIRECT_KEY, safe);
  } catch {
    // Ignore storage quota errors
  }
}

export function consumePostAuthRedirect(fallback = '/'): string {
  if (typeof window === 'undefined') return fallback;
  try {
    const stored = sessionStorage.getItem(POST_AUTH_REDIRECT_KEY);
    sessionStorage.removeItem(POST_AUTH_REDIRECT_KEY);
    return sanitizeRedirectPath(stored, fallback);
  } catch {
    return fallback;
  }
}

function mapSupabaseUserToProfile(user: User, role: UserRole = 'customer'): AuthUserProfile {
  const meta = (user.user_metadata || {}) as Record<string, unknown>;
  return {
    id: user.id,
    email: user.email || '',
    fullName: String(
      meta.full_name || meta.name || user.email?.split('@')[0] || 'MK Traders Customer',
    ),
    phone: String(meta.phone || ''),
    companyName: typeof meta.company_name === 'string' ? meta.company_name : undefined,
    emailVerified: Boolean(user.email_confirmed_at),
    role,
    avatarUrl: typeof meta.avatar_url === 'string' ? meta.avatar_url : undefined,
    provider:
      typeof user.app_metadata?.provider === 'string' ? user.app_metadata.provider : 'email',
  };
}

export const authService = {
  isConfigured(): boolean {
    return isSupabaseClientConfigured && Boolean(supabase);
  },

  async getSession(): Promise<{ session: Session | null; user: User | null }> {
    if (!supabase) return { session: null, user: null };
    try {
      const { data } = await supabase.auth.getSession();
      return { session: data.session, user: data.session?.user ?? null };
    } catch {
      return { session: null, user: null };
    }
  },

  async refreshSession(): Promise<{ session: Session | null; user: User | null }> {
    if (!supabase) return { session: null, user: null };
    try {
      const { data } = await supabase.auth.refreshSession();
      return { session: data.session, user: data.session?.user ?? null };
    } catch {
      return { session: null, user: null };
    }
  },

  async getUserRole(userId: string): Promise<UserRole> {
    if (!supabase) return 'guest';
    try {
      const { data, error } = await supabase
        .from('user_roles')
        .select('role')
        .eq('user_id', userId)
        .limit(5);

      if (error || !Array.isArray(data) || data.length === 0) return 'customer';
      const roles = data.map((row) => String(row.role));
      if (roles.includes('super_admin')) return 'super_admin';
      if (roles.includes('admin')) return 'admin';
      return 'customer';
    } catch {
      return 'customer';
    }
  },

  async getUserProfile(user: User): Promise<AuthUserProfile> {
    const role = await this.getUserRole(user.id);
    if (!supabase) return mapSupabaseUserToProfile(user, role);

    try {
      const { data } = await supabase
        .from('profiles')
        .select('full_name, phone, company_name, gstin')
        .eq('id', user.id)
        .maybeSingle();

      const base = mapSupabaseUserToProfile(user, role);
      if (data) {
        return {
          ...base,
          fullName: data.full_name || base.fullName,
          phone: data.phone || base.phone,
          companyName: data.company_name || base.companyName,
          gstin: data.gstin || undefined,
        };
      }
      return base;
    } catch {
      return mapSupabaseUserToProfile(user, role);
    }
  },

  /**
   * Verifies the active Supabase access token server-side via `/api/auth/session`
   * and returns the authoritative role from `public.user_roles`.
   */
  async getServerAuthSession(accessToken: string): Promise<ServerAuthSessionInfo | null> {
    if (!accessToken) return null;
    try {
      const res = await fetch('/api/auth/session', {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: 'no-store',
      });
      if (!res.ok) return null;
      const data = (await res.json().catch(() => ({}))) as {
        authenticated?: boolean;
        user?: {
          id?: string;
          email?: string;
          fullName?: string;
          emailVerified?: boolean;
          role?: UserRole;
          isAdmin?: boolean;
          aal?: string | null;
        };
        mfaEnforced?: boolean;
        mfaRequired?: boolean;
      };
      if (!data.authenticated || !data.user) return null;
      const role: UserRole =
        data.user.role === 'super_admin' || data.user.role === 'admin' ? data.user.role : 'customer';
      const isAdmin = role === 'admin' || role === 'super_admin';
      return {
        authenticated: true,
        role,
        isAdmin,
        mfaEnforced: Boolean(data.mfaEnforced),
        mfaRequired: Boolean(data.mfaRequired),
        user: {
          id: String(data.user.id || ''),
          email: String(data.user.email || ''),
          fullName: String(data.user.fullName || ''),
          emailVerified: Boolean(data.user.emailVerified),
          role,
          isAdmin,
          aal: data.user.aal ?? null,
        },
      };
    } catch {
      return null;
    }
  },

  /**
   * Unified email/password sign-in routed through `/api/auth/login` for both customers and admins.
   * Resolves authoritative role server-side and synchronizes the Supabase session into the browser client.
   */
  async loginWithEmail(email: string, password: string): Promise<AuthActionResult<AuthUserProfile>> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        access_token?: string;
        refresh_token?: string;
        role?: UserRole;
        isAdmin?: boolean;
        mfaRequired?: boolean;
        error?: string;
        code?: string;
      };

      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          code: payload.code,
          integrationPending: payload.code === 'AUTH_CONFIG_PENDING',
          error: payload.error || 'Invalid email or password.',
        };
      }

      if (!payload.access_token || !payload.refresh_token) {
        return { ok: false, error: 'Unable to establish session. Please try again.' };
      }

      const { data, error } = await supabase.auth.setSession({
        access_token: payload.access_token,
        refresh_token: payload.refresh_token,
      });

      if (error || !data.user) {
        return { ok: false, error: error?.message || 'Unable to synchronize session.' };
      }

      const serverRole: UserRole =
        payload.role === 'super_admin' || payload.role === 'admin' ? payload.role : 'customer';
      const isAdmin = payload.isAdmin === true || serverRole === 'admin' || serverRole === 'super_admin';
      const baseProfile = await this.getUserProfile(data.user);
      const profile: AuthUserProfile = {
        ...baseProfile,
        role: isAdmin ? serverRole : baseProfile.role === 'admin' || baseProfile.role === 'super_admin' ? baseProfile.role : serverRole,
      };
      const finalIsAdmin = profile.role === 'admin' || profile.role === 'super_admin';

      return {
        ok: true,
        data: profile,
        role: profile.role,
        isAdmin: finalIsAdmin,
        mfaRequired: Boolean(payload.mfaRequired),
      };
    } catch {
      return { ok: false, error: 'Unable to reach authentication service right now.' };
    }
  },

  /**
   * Routes administrator login through `/api/admin/auth/login` which enforces
   * progressive 5-failure 15-minute lockout, database RBAC (`public.user_roles`),
   * and AAL2 MFA checks.
   */
  async loginAdminWithEmail(
    email: string,
    password: string,
  ): Promise<
    AuthActionResult<{
      accessToken: string;
      role: 'admin' | 'super_admin';
      permissions: string[];
      mfaRequired: boolean;
    }>
  > {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }

    try {
      const res = await fetch('/api/admin/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        access_token?: string;
        refresh_token?: string;
        role?: 'admin' | 'super_admin';
        permissions?: string[];
        mfaRequired?: boolean;
        error?: string;
        code?: string;
      };

      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          code: payload.code,
          integrationPending: payload.code === 'AUTH_CONFIG_PENDING',
          error: payload.error || 'Invalid administrator email or password.',
        };
      }

      if (!payload.access_token || !payload.refresh_token) {
        return { ok: false, error: 'Unable to establish administrator session.' };
      }

      await supabase.auth.setSession({
        access_token: payload.access_token,
        refresh_token: payload.refresh_token,
      });

      return {
        ok: true,
        mfaRequired: Boolean(payload.mfaRequired),
        data: {
          accessToken: payload.access_token,
          role: payload.role === 'super_admin' ? 'super_admin' : 'admin',
          permissions: Array.isArray(payload.permissions) ? payload.permissions : [],
          mfaRequired: Boolean(payload.mfaRequired),
        },
      };
    } catch {
      return { ok: false, error: 'Unable to reach administrator authentication service.' };
    }
  },

  /**
   * Lists verified TOTP factors enrolled on the currently signed-in Supabase user.
   */
  async listVerifiedTotpFactors(): Promise<AuthActionResult<TotpFactorSummary[]>> {
    if (!supabase) return { ok: false, integrationPending: true, error: PENDING_MSG };
    try {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error) return { ok: false, error: error.message };
      const verified = (data?.totp || [])
        .filter((f) => f.status === 'verified')
        .map((f) => ({
          id: f.id,
          friendlyName: f.friendly_name ?? null,
          status: f.status,
        }));
      return { ok: true, data: verified };
    } catch {
      return { ok: false, error: 'Could not load MFA factors.' };
    }
  },

  /**
   * Completes a Supabase TOTP challenge to elevate the session from AAL1 to AAL2.
   */
  async verifyTotpCode(
    factorId: string,
    code: string,
  ): Promise<AuthActionResult<{ accessToken: string }>> {
    if (!supabase) return { ok: false, integrationPending: true, error: PENDING_MSG };
    try {
      const challengeRes = await supabase.auth.mfa.challenge({ factorId });
      if (challengeRes.error || !challengeRes.data) {
        return { ok: false, error: challengeRes.error?.message || 'Could not start MFA challenge.' };
      }
      const verifyRes = await supabase.auth.mfa.verify({
        factorId,
        challengeId: challengeRes.data.id,
        code: code.trim(),
      });
      if (verifyRes.error) {
        return { ok: false, error: verifyRes.error.message || 'Invalid verification code.' };
      }
      const { data } = await supabase.auth.getSession();
      const accessToken = data.session?.access_token;
      if (!accessToken) {
        return { ok: false, error: 'MFA verified, but no updated session token was returned.' };
      }
      return { ok: true, data: { accessToken } };
    } catch {
      return { ok: false, error: 'Unable to verify MFA code right now.' };
    }
  },

  /**
   * Starts in-app TOTP authenticator enrollment for an authenticated user (e.g., first-time admin MFA setup).
   */
  async enrollTotpFactor(
    friendlyName = 'MK Traders Admin',
  ): Promise<AuthActionResult<TotpEnrollmentData>> {
    if (!supabase) return { ok: false, integrationPending: true, error: PENDING_MSG };
    try {
      // Remove any stale unverified TOTP factors so re-enrollment does not collide on friendlyName
      const existing = await supabase.auth.mfa.listFactors().catch(() => null);
      const unverifiedTotp = (existing?.data?.all || []).filter(
        (f) => f.factor_type === 'totp' && f.status === 'unverified',
      );
      for (const stale of unverifiedTotp) {
        await supabase.auth.mfa.unenroll({ factorId: stale.id }).catch(() => null);
      }

      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName,
      });
      if (error || !data || !data.totp) {
        return {
          ok: false,
          error: error?.message || 'Could not start authenticator enrollment.',
        };
      }
      return {
        ok: true,
        data: {
          factorId: data.id,
          qrCode: data.totp.qr_code,
          secret: data.totp.secret,
          uri: data.totp.uri,
          friendlyName: data.friendly_name || friendlyName,
        },
      };
    } catch {
      return { ok: false, error: 'Unable to enroll TOTP authenticator right now.' };
    }
  },

  /**
   * Confirms a newly enrolled TOTP factor with its first 6-digit code and elevates session to AAL2.
   */
  async verifyTotpEnrollment(
    factorId: string,
    code: string,
  ): Promise<AuthActionResult<{ accessToken: string }>> {
    return this.verifyTotpCode(factorId, code);
  },

  /**
   * Routes customer sign-up through the rate-limited, Turnstile-verified `/api/auth/signup` proxy.
   */
  async signUpWithEmail(payload: {
    fullName: string;
    email: string;
    phone: string;
    password: string;
    companyName?: string;
    turnstileToken?: string | null;
    acceptedTerms: boolean;
    marketingConsent?: boolean;
    policyVersion?: string;
  }): Promise<AuthActionResult<AuthUserProfile>> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }

    const emailRedirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : undefined;

    try {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: payload.fullName.trim(),
          email: payload.email.trim().toLowerCase(),
          phone: payload.phone.trim(),
          password: payload.password,
          companyName: payload.companyName?.trim() || '',
          emailRedirectTo,
          turnstileToken: payload.turnstileToken || undefined,
          acceptedTerms: payload.acceptedTerms === true,
          marketingConsent: payload.marketingConsent === true,
          policyVersion: payload.policyVersion || LEGAL_POLICY_VERSION,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        access_token?: string | null;
        refresh_token?: string | null;
        requiresEmailVerification?: boolean;
        error?: string;
        code?: string;
      };

      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          code: data.code,
          integrationPending: data.code === 'AUTH_CONFIG_PENDING',
          error: data.error || 'Unable to create account right now.',
        };
      }

      if (data.access_token && data.refresh_token) {
        const sessionRes = await supabase.auth.setSession({
          access_token: data.access_token,
          refresh_token: data.refresh_token,
        });
        if (sessionRes.data.user) {
          return {
            ok: true,
            data: mapSupabaseUserToProfile(sessionRes.data.user, 'customer'),
            requiresEmailVerification: false,
          };
        }
      }

      return {
        ok: true,
        requiresEmailVerification: data.requiresEmailVerification !== false,
      };
    } catch {
      return { ok: false, error: 'Unable to reach registration service right now.' };
    }
  },

  async signInWithGoogleOAuth(redirectPath?: string): Promise<AuthActionResult> {
    if (!supabase) {
      return {
        ok: false,
        integrationPending: true,
        error:
          'Google Sign-In requires Supabase Auth with Google OAuth enabled in your Supabase project and Google Cloud Console (NEXT_PUBLIC_SUPABASE_URL & NEXT_PUBLIC_SUPABASE_ANON_KEY).',
      };
    }

    if (redirectPath) {
      storePostAuthRedirect(redirectPath);
    }

    const redirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : undefined;

    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        queryParams: { prompt: 'select_account' },
      },
    });

    if (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true };
  },

  /**
   * Routes password reset requests through the rate-limited, Turnstile-verified `/api/auth/forgot-password` proxy.
   */
  async requestPasswordReset(
    email: string,
    turnstileToken?: string | null,
  ): Promise<AuthActionResult> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }
    const redirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/reset-password` : undefined;

    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          redirectTo,
          turnstileToken: turnstileToken || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        code?: string;
      };
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          code: data.code,
          integrationPending: data.code === 'AUTH_CONFIG_PENDING',
          error: data.error || 'Could not send reset email.',
        };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'Unable to reach password recovery service right now.' };
    }
  },

  async updatePassword(newPassword: string): Promise<AuthActionResult> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  },

  async resendVerificationEmail(
    email: string,
    turnstileToken?: string | null,
  ): Promise<AuthActionResult> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }
    const emailRedirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : undefined;
    try {
      const res = await fetch('/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          emailRedirectTo,
          turnstileToken: turnstileToken || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        code?: string;
      };
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          code: data.code,
          integrationPending: data.code === 'AUTH_CONFIG_PENDING',
          error: data.error || 'Could not resend verification email.',
        };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'Unable to reach email verification service right now.' };
    }
  },

  async updateUserProfile(
    userId: string,
    patch: { fullName: string; phone: string; companyName?: string; gstin?: string },
    accessToken?: string | null,
  ): Promise<AuthActionResult> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }

    if (accessToken) {
      const apiResult = await customerApi.updateProfile(accessToken, patch);
      if (!apiResult.ok) {
        return {
          ok: false,
          error: apiResult.error,
          integrationPending: apiResult.integrationPending,
        };
      }
    } else {
      const { error } = await supabase.from('profiles').upsert({
        id: userId,
        full_name: patch.fullName.trim(),
        phone: patch.phone.trim() || null,
        company_name: patch.companyName?.trim() || null,
        gstin: patch.gstin?.trim() || null,
        updated_at: new Date().toISOString(),
      });
      if (error) return { ok: false, error: error.message };
    }

    // Keep auth metadata in sync cleanly (never touches app_metadata or role)
    await supabase.auth
      .updateUser({
        data: {
          full_name: patch.fullName.trim(),
          phone: patch.phone.trim(),
          company_name: patch.companyName?.trim() || '',
        },
      })
      .catch(() => {});

    return { ok: true };
  },

  async logout(options?: { revokeAdminToken?: string | null }): Promise<AuthActionResult> {
    if (options?.revokeAdminToken) {
      try {
        await fetch('/api/admin/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${options.revokeAdminToken}` },
        });
      } catch {
        // Best-effort server revocation; always proceed to clear local Supabase session
      }
    }
    if (!supabase) return { ok: true };
    const { error } = await supabase.auth.signOut();
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  },
};

// ============================================================================
// AUTHENTICATED CUSTOMER API HELPERS (Bearer Supabase JWT verified on Worker)
// ============================================================================
export interface PersistedCartItemRef {
  productId: string;
  variantId: string;
  selectedSize?: string;
  selectedColor?: string;
  quantity: number;
}

export const customerApi = {
  async updateProfile(
    accessToken: string,
    patch: { fullName: string; phone: string; companyName?: string; gstin?: string },
  ): Promise<AuthActionResult<AuthUserProfile>> {
    try {
      const res = await fetch('/api/customer/profile', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          error: data?.error || 'Could not update profile.',
          fieldErrors: data?.fieldErrors,
        };
      }
      return { ok: true, data: data.profile as AuthUserProfile };
    } catch {
      return { ok: false, error: 'Network error while updating profile.' };
    }
  },

  async getOrders(
    accessToken: string,
  ): Promise<AuthActionResult<DemoOrderRecord[]>> {
    try {
      const res = await fetch('/api/customer/orders', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: data?.error || 'Could not load your orders.' };
      }
      return {
        ok: true,
        data: Array.isArray(data?.orders) ? (data.orders as DemoOrderRecord[]) : [],
      };
    } catch {
      return { ok: false, error: 'Unable to reach orders service right now.' };
    }
  },

  async claimGuestOrder(
    accessToken: string,
    orderNumber: string,
    accessCode: string,
  ): Promise<AuthActionResult<DemoOrderRecord | null>> {
    try {
      const res = await fetch('/api/customer/orders/claim', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          orderNumber: orderNumber.trim(),
          accessToken: accessCode.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          error: data?.error || 'Could not verify and link this guest order.',
        };
      }
      return { ok: true, data: (data?.order as DemoOrderRecord) || null };
    } catch {
      return { ok: false, error: 'Network error while linking guest order.' };
    }
  },

  async getAddresses(
    accessToken: string,
  ): Promise<AuthActionResult<SavedAddressRecord[]>> {
    try {
      const res = await fetch('/api/customer/addresses', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: data?.error || 'Could not load saved addresses.' };
      }
      return {
        ok: true,
        data: Array.isArray(data?.addresses) ? (data.addresses as SavedAddressRecord[]) : [],
      };
    } catch {
      return { ok: false, error: 'Unable to load saved addresses.' };
    }
  },

  async createAddress(
    accessToken: string,
    address: Omit<SavedAddressRecord, 'id'>,
  ): Promise<AuthActionResult<SavedAddressRecord>> {
    try {
      const res = await fetch('/api/customer/addresses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(address),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          error: data?.error || 'Could not save address.',
          fieldErrors: data?.fieldErrors,
        };
      }
      return { ok: true, data: data.address as SavedAddressRecord };
    } catch {
      return { ok: false, error: 'Network error while saving address.' };
    }
  },

  async updateAddress(
    accessToken: string,
    id: string,
    patch: Partial<Omit<SavedAddressRecord, 'id'>>,
  ): Promise<AuthActionResult<SavedAddressRecord>> {
    try {
      const res = await fetch(`/api/customer/addresses/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          error: data?.error || 'Could not update address.',
          fieldErrors: data?.fieldErrors,
        };
      }
      return { ok: true, data: data.address as SavedAddressRecord };
    } catch {
      return { ok: false, error: 'Network error while updating address.' };
    }
  },

  async deleteAddress(accessToken: string, id: string): Promise<AuthActionResult> {
    try {
      const res = await fetch(`/api/customer/addresses/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        return { ok: false, error: data?.error || 'Could not delete address.' };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error while deleting address.' };
    }
  },

  async getCart(accessToken: string): Promise<PersistedCartItemRef[] | null> {
    try {
      const res = await fetch('/api/customer/cart', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => ({}));
      return Array.isArray(data?.items) ? (data.items as PersistedCartItemRef[]) : [];
    } catch {
      return null;
    }
  },

  async saveCart(accessToken: string, items: CartItem[]): Promise<boolean> {
    try {
      const res = await fetch('/api/customer/cart', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          items: items.map((i) => ({
            productId: i.productId,
            variantId: i.variantId,
            selectedSize: i.selectedSize,
            selectedColor: i.selectedColor,
            quantity: i.quantity,
          })),
        }),
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  async getConsents(accessToken: string): Promise<AuthActionResult<CustomerConsentSummary>> {
    try {
      const res = await fetch('/api/customer/consents', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          code: data?.code,
          error: data?.error || 'Could not load privacy preferences.',
        };
      }
      return { ok: true, data: data.consents as CustomerConsentSummary };
    } catch {
      return { ok: false, error: 'Network error while loading privacy preferences.' };
    }
  },

  async recordConsent(
    accessToken: string,
    payload: {
      category?: ConsentCategory;
      status?: ConsentStatus;
      acceptCurrentPolicy?: boolean;
      marketingConsent?: boolean;
      policyVersion?: string;
      source?: ConsentSource;
    },
  ): Promise<AuthActionResult<CustomerConsentSummary>> {
    try {
      const res = await fetch('/api/customer/consents', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          ...payload,
          policyVersion: payload.policyVersion || LEGAL_POLICY_VERSION,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          code: data?.code,
          error: data?.error || 'Could not save your preference.',
        };
      }
      return { ok: true, data: data.consents as CustomerConsentSummary };
    } catch {
      return { ok: false, error: 'Network error while saving your preference.' };
    }
  },
};
