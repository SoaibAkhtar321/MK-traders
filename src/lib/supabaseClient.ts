import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Official Browser-Safe Supabase Client for MK Traders
 *
 * Security rule: Reads ONLY public `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
 * NEVER imports or references `SUPABASE_SERVICE_ROLE_KEY` in client code.
 */
const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

export const isSupabaseClientConfigured = Boolean(
  supabaseUrl &&
    supabaseAnonKey &&
    /^https?:\/\//i.test(supabaseUrl) &&
    !supabaseUrl.includes('your-project'),
);

export const supabase: SupabaseClient | null = isSupabaseClientConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
    })
  : null;
