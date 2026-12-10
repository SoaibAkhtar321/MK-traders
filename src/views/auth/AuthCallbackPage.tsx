'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { usePageMeta } from '../../hooks/usePageMeta';
import { exchangeAuthCodeOnce } from '../../lib/authCodeExchange';
import { supabase } from '../../lib/supabaseClient';
import {
  authService,
  consumePendingOAuthConsent,
  consumePostAuthRedirect,
  customerApi,
  resolvePostAuthDestination,
} from '../../services/authService';

export function AuthCallbackPage() {
  usePageMeta({
    title: 'Completing Sign-In | MK Traders',
    description: 'Verifying your MK Traders authentication callback securely.',
  });

  const router = useRouter();
  const { refreshAuth } = useAuth();
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;

    async function completeCallback() {
      if (!supabase) {
        if (active) {
          setError(
            'Account sign-in is temporarily unavailable in this environment. You can continue shopping as a guest.',
          );
        }
        return;
      }

      try {
        const params = new URLSearchParams(window.location.search);
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        const code = params.get('code');
        const errorDesc =
          params.get('error_description') ||
          hashParams.get('error_description') ||
          params.get('error') ||
          hashParams.get('error');

        if (errorDesc) {
          if (active) setError(errorDesc);
          return;
        }

        if (code) {
          const { error: exchangeErr } = await exchangeAuthCodeOnce(supabase, code);
          if (exchangeErr) {
            if (active) setError(exchangeErr.message);
            return;
          }
          // The one-time code is spent; remove it from the address bar/history.
          window.history.replaceState({}, document.title, window.location.pathname);
        }

        const { data } = await supabase.auth.getSession();
        if (!data.session) {
          if (active) {
            setError(
              'No active authentication session was established from this callback. Please sign in again.',
            );
          }
          return;
        }

        const pendingConsent = consumePendingOAuthConsent();
        if (pendingConsent && data.session.access_token) {
          await customerApi.recordConsent(data.session.access_token, {
            acceptCurrentPolicy: true,
            ...(pendingConsent.marketingConsent ? { marketingConsent: true } : {}),
            policyVersion: pendingConsent.policyVersion,
            source: pendingConsent.source,
          });
        }

        // Resolve authoritative role server-side (never trusting client metadata)
        const serverSession = data.session.access_token
          ? await authService.getServerAuthSession(data.session.access_token)
          : null;

        await refreshAuth();
        const requestedRedirect = consumePostAuthRedirect('/');
        const target = resolvePostAuthDestination(requestedRedirect, {
          isAdmin: Boolean(serverSession?.isAdmin),
        });
        if (active) {
          router.replace(target);
        }
      } catch {
        if (active) {
          setError('Could not complete authentication callback. Please try signing in again.');
        }
      }
    }

    completeCallback();
    return () => {
      active = false;
    };
  }, [router, refreshAuth]);

  return (
    <div className="bg-[#F8F6F1] min-h-[65vh] flex items-center justify-center px-4">
      <div className="bg-white border border-[#DED6C6] rounded-xl p-8 max-w-md w-full text-center shadow-sm">
        {error ? (
          <div className="space-y-4">
            <AlertCircle className="w-8 h-8 text-[#9E2A2B] mx-auto" />
            <h1 className="font-serif text-xl text-[#141914]">Sign-in could not be completed</h1>
            <p className="text-sm text-[#2E352D]">{error}</p>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <Link
                href="/login"
                className="inline-flex items-center justify-center h-10 px-5 rounded-lg bg-[#173F32] text-white text-sm font-semibold hover:bg-[#102B24]"
              >
                Back to Sign In
              </Link>
              <Link
                href="/checkout"
                className="inline-flex items-center justify-center h-10 px-4 rounded-lg border border-[#173F32] text-[#173F32] text-sm font-semibold hover:bg-[#F4F8F5]"
              >
                Guest Checkout
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <Loader2 className="w-7 h-7 text-[#173F32] animate-spin mx-auto" />
            <h1 className="font-serif text-xl text-[#141914]">Completing sign-in...</h1>
            <p className="text-xs text-[#4A5248]">
              Verifying your session securely with Supabase Auth.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
