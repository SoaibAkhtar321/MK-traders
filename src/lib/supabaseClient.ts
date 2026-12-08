import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Official Browser-Safe Supabase Client for MK Traders (Next.js App Router)
 *
 * Security rule: Reads ONLY public `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
 * NEVER imports or references `SUPABASE_SERVICE_ROLE_KEY` in client code.
 */
const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
const supabaseAnonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();

export const isSupabaseClientConfigured = Boolean(
  supabaseUrl &&
    supabaseAnonKey &&
    /^https?:\/\//i.test(supabaseUrl) &&
    !supabaseUrl.includes('your-project'),
);

const isBrowser = typeof window !== 'undefined';

export const supabase: SupabaseClient | null = isSupabaseClientConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: isBrowser,
        autoRefreshToken: isBrowser,
        // Disabled on purpose: with PKCE, supabase-js would auto-exchange `?code=` on client init and
        // consume the one-time code_verifier, so the explicit exchange in /auth/callback (and
        // /reset-password) then fails with "PKCE code verifier not found in storage".
        // All code exchanges go through `exchangeAuthCodeOnce` (src/lib/authCodeExchange.ts).
        detectSessionInUrl: false,
        flowType: 'pkce',
      },
    })
  : null;
