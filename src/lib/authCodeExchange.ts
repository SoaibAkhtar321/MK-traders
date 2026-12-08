import type { AuthError, Session, SupabaseClient, User } from '@supabase/supabase-js';

type ExchangeResult = {
  data: { session: Session | null; user: User | null };
  error: AuthError | null;
};

const inFlight = new Map<string, Promise<ExchangeResult>>();

/**
 * Single, idempotent PKCE code exchange for every browser auth redirect
 * (`/auth/callback` OAuth + email links, `/reset-password` recovery).
 *
 * An OAuth/PKCE `code` is single-use and its `code_verifier` is deleted from storage as soon as the
 * first exchange runs. A second exchange of the same code therefore fails with
 * "PKCE code verifier not found in storage". Two things used to trigger that second exchange:
 *   1. supabase-js `detectSessionInUrl: true` (now disabled in `supabaseClient.ts`) auto-exchanged
 *      `?code=` on client init, before the callback page exchanged it again; and
 *   2. React Strict Mode (dev) / effect re-runs invoking the callback effect more than once.
 * Sharing one promise per code makes concurrent and repeated calls resolve to the same result
 * while PKCE verification itself is untouched.
 */
export function exchangeAuthCodeOnce(client: SupabaseClient, code: string): Promise<ExchangeResult> {
  const existing = inFlight.get(code);
  if (existing) return existing;

  const pending = client.auth.exchangeCodeForSession(code) as Promise<ExchangeResult>;
  inFlight.set(code, pending);
  // Keep the settled result so a re-run of the same effect cannot re-exchange a consumed code,
  // but bound memory: forget the entry after a short window.
  void pending.finally(() => {
    setTimeout(() => inFlight.delete(code), 60_000);
  });
  return pending;
}
