import type { Session, User } from '@supabase/supabase-js';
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
  fieldErrors?: Record<string, string>;
  integrationPending?: boolean;
  requiresEmailVerification?: boolean;
}

const POST_AUTH_REDIRECT_KEY = 'mk_traders_post_auth_redirect_v1';

const PENDING_MSG =
  'Live Supabase authentication is not yet connected in this environment. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to enable real account sign-in, or continue shopping as a guest.';

/**
 * Validates that a post-authentication redirect path is a safe same-origin relative path.
 * Prevents open-redirect attacks (rejects protocol-relative `//`, full URLs, or `javascript:`).
 */
export function sanitizeRedirectPath(
  raw: string | null | undefined,
  fallback = '/account',
): string {
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback;
  }
  if (/^\/(login|signup|auth\/callback)/i.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export function storePostAuthRedirect(path: string | null | undefined): void {
  if (typeof window === 'undefined') return;
  try {
    const safe = sanitizeRedirectPath(path, '/account');
    sessionStorage.setItem(POST_AUTH_REDIRECT_KEY, safe);
  } catch {
    // Ignore storage quota errors
  }
}

export function consumePostAuthRedirect(fallback = '/account'): string {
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

  async loginWithEmail(email: string, password: string): Promise<AuthActionResult<AuthUserProfile>> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error || !data.user) {
      return { ok: false, error: error?.message || 'Invalid email or password.' };
    }
    const profile = await this.getUserProfile(data.user);
    return { ok: true, data: profile };
  },

  async signUpWithEmail(payload: {
    fullName: string;
    email: string;
    phone: string;
    password: string;
    companyName?: string;
  }): Promise<AuthActionResult<AuthUserProfile>> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }

    const redirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : undefined;

    const { data, error } = await supabase.auth.signUp({
      email: payload.email.trim(),
      password: payload.password,
      options: {
        emailRedirectTo: redirectTo,
        data: {
          full_name: payload.fullName.trim(),
          phone: payload.phone.trim(),
          company_name: payload.companyName?.trim() || '',
        },
      },
    });

    if (error || !data.user) {
      return { ok: false, error: error?.message || 'Unable to create account right now.' };
    }

    const requiresVerification = !data.session;
    const profile = mapSupabaseUserToProfile(data.user, 'customer');
    return {
      ok: true,
      data: profile,
      requiresEmailVerification: requiresVerification,
    };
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

  async requestPasswordReset(email: string): Promise<AuthActionResult> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }
    const redirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/reset-password` : undefined;
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  },

  async updatePassword(newPassword: string): Promise<AuthActionResult> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  },

  async resendVerificationEmail(email: string): Promise<AuthActionResult> {
    if (!supabase) {
      return { ok: false, integrationPending: true, error: PENDING_MSG };
    }
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: email.trim(),
    });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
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

  async logout(): Promise<AuthActionResult> {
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
};
