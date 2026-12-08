// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { exchangeAuthCodeOnce } from '../../src/lib/authCodeExchange';

const URL_ = 'https://proj.supabase.co';
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

function mockFetch(calls: string[], validCode = 'abc') {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const jwt = 'h.' + Buffer.from(JSON.stringify({ exp, sub: 'u1' })).toString('base64url') + '.s';
  const user = { id: 'u1', aud: 'authenticated', email: 'g@x.com', app_metadata: { provider: 'google' }, user_metadata: {}, created_at: '2026-01-01' };
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('grant_type=pkce')) {
      calls.push(url);
      const body = JSON.parse(String(init?.body || '{}'));
      if (body.auth_code !== validCode || !body.code_verifier) return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: jwt, refresh_token: 'rt', token_type: 'bearer', expires_in: 3600, expires_at: exp, user });
    }
    if (url.includes('/auth/v1/user')) return json(user);
    return json({});
  };
}

async function startGoogleSignIn(detectSessionInUrl: boolean, calls: string[], code = 'abc') {
  localStorage.clear();
  window.history.replaceState({}, '', '/login');
  const opts = { auth: { flowType: 'pkce' as const, detectSessionInUrl, persistSession: true, autoRefreshToken: false }, global: { fetch: mockFetch(calls, code) } };
  const c1 = createClient(URL_, 'anon', opts);
  const { data, error } = await c1.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: 'http://localhost:3000/auth/callback', skipBrowserRedirect: true } });
  expect(error).toBeNull();
  expect(new URL(data.url!).searchParams.get('code_challenge_method')).toBe('s256'); // PKCE still on
  window.history.replaceState({}, '', `/auth/callback?code=${code}`); // Google -> Supabase -> app
  return createClient(URL_, 'anon', opts); // full page load of the callback
}

describe('Google OAuth PKCE callback', () => {
  it('REGRESSION: auto-detect + manual exchange double-spends the code (old config)', async () => {
    const calls: string[] = [];
    const c2 = await startGoogleSignIn(true, calls);
    await new Promise((r) => setTimeout(r, 300));
    const res = await c2.auth.exchangeCodeForSession('abc');
    expect(res.error?.message).toMatch(/PKCE code verifier not found/);
  });

  it('fixed config: exactly one exchange creates and persists the session', async () => {
    const calls: string[] = [];
    const c2 = await startGoogleSignIn(false, calls, 'fixed-code');
    await new Promise((r) => setTimeout(r, 300));
    const res = await exchangeAuthCodeOnce(c2, 'fixed-code');
    expect(res.error).toBeNull();
    expect(res.data.session?.user.email).toBe('g@x.com');
    expect(calls).toHaveLength(1);
    const { data } = await c2.auth.getSession();
    expect(data.session?.refresh_token).toBe('rt');
    // persisted: a fresh client on the next page load sees the session
    const c3 = createClient(URL_, 'anon', { auth: { flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: false }, global: { fetch: mockFetch([]) } });
    expect((await c3.auth.getSession()).data.session?.user.id).toBe('u1');
  });

  it('Strict-Mode style concurrent/repeated calls share one exchange', async () => {
    const calls: string[] = [];
    const c2 = await startGoogleSignIn(false, calls, 'strict-code');
    const [a, b] = await Promise.all([exchangeAuthCodeOnce(c2, 'strict-code'), exchangeAuthCodeOnce(c2, 'strict-code')]);
    const c = await exchangeAuthCodeOnce(c2, 'strict-code');
    expect([a.error, b.error, c.error]).toEqual([null, null, null]);
    expect(calls).toHaveLength(1);
  });

  it('a wrong/forged code is still rejected (verification not bypassed)', async () => {
    const calls: string[] = [];
    const c2 = await startGoogleSignIn(false, calls, 'real-code');
    const res = await exchangeAuthCodeOnce(c2, 'forged');
    expect(res.error).not.toBeNull();
    expect(res.data.session).toBeNull();
  });

  it('browser client keeps PKCE and has URL auto-detection disabled', () => {
    const src = readFileSync('src/lib/supabaseClient.ts', 'utf8');
    expect(src).toMatch(/flowType:\s*'pkce'/);
    expect(src).toMatch(/detectSessionInUrl:\s*false/);
  });
});
