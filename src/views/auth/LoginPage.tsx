'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  Eye,
  EyeOff,
  Lock,
  Mail,
  ShieldCheck,
  ShoppingBag,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { usePageMeta } from '../../hooks/usePageMeta';
import {
  authService,
  isAdminPath,
  resolvePostAuthDestination,
  sanitizeRedirectPath,
} from '../../services/authService';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginPage() {
  usePageMeta({
    title: 'Sign In | MK Traders',
    description:
      'Sign in to your MK Traders account to view orders, saved addresses, and bulk enquiries, or continue shopping as a guest.',
  });

  const router = useRouter();
  const searchParams = useSearchParams();
  const rawRedirect = searchParams?.get('redirect') ?? null;
  const safeRequestedRedirect = sanitizeRedirectPath(rawRedirect, '/');
  const { isConfigured, isLoading, isAuthenticated, role, refreshAuth } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState('');
  const [integrationNotice, setIntegrationNotice] = useState('');

  useEffect(() => {
    if (!isLoading && isAuthenticated) {
      const isAdmin = role === 'admin' || role === 'super_admin';
      const destination = resolvePostAuthDestination(rawRedirect, { isAdmin });
      router.replace(destination);
    }
  }, [isLoading, isAuthenticated, role, router, rawRedirect]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIntegrationNotice('');

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !EMAIL_REGEX.test(trimmedEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }

    setSubmitting(true);
    const result = await authService.loginWithEmail(trimmedEmail, password);
    setSubmitting(false);

    if (!result.ok) {
      if (result.integrationPending) {
        setIntegrationNotice(
          'Account sign-in is temporarily unavailable while authentication setup completes. You can continue shopping as a guest.',
        );
      } else {
        setError(result.error || 'Invalid email or password.');
      }
      return;
    }

    await refreshAuth();
    const isAdmin =
      result.isAdmin === true ||
      result.role === 'admin' ||
      result.role === 'super_admin' ||
      result.data?.role === 'admin' ||
      result.data?.role === 'super_admin';
    const destination = resolvePostAuthDestination(rawRedirect, { isAdmin });
    router.replace(destination);
  };

  const handleGoogleSignIn = async () => {
    setError('');
    setIntegrationNotice('');
    setGoogleLoading(true);
    const result = await authService.signInWithGoogleOAuth(rawRedirect || undefined);
    setGoogleLoading(false);

    if (!result.ok) {
      if (result.integrationPending) {
        setIntegrationNotice(
          'Google Sign-In is currently unavailable while authentication setup completes. You can continue shopping as a guest.',
        );
      } else {
        setError(result.error || 'Could not start Google Sign-In.');
      }
    }
  };

  const signupHref =
    safeRequestedRedirect &&
    safeRequestedRedirect !== '/' &&
    !isAdminPath(safeRequestedRedirect)
      ? `/signup?redirect=${encodeURIComponent(safeRequestedRedirect)}`
      : '/signup';

  return (
    <div className="bg-[#F8F6F1] min-h-[75vh] py-10 sm:py-16">
      <div className="mx-auto max-w-md px-4 sm:px-6">
        <div className="bg-white border border-[#DED6C6] rounded-xl p-6 sm:p-8 shadow-sm">
          <div className="mb-6">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#8A6A34]">
              MK Traders Account
            </p>
            <h1 className="font-serif text-2xl sm:text-3xl text-[#141914] mt-1">
              Sign in to your account
            </h1>
            <p className="text-sm text-[#2E352D] mt-1.5">
              Sign in to continue shopping, manage saved addresses, and track your orders.
            </p>
          </div>

          {!isConfigured && (
            <div className="mb-5 p-3.5 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] leading-relaxed">
              <strong className="font-semibold block mb-0.5">
                Account Sign-In Temporarily Unavailable
              </strong>
              Account sign-in is currently being set up for this storefront. You can continue
              browsing and placing orders anytime using Guest Checkout.
            </div>
          )}

          {integrationNotice && (
            <div className="mb-4 p-3.5 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6A34]" />
              <span>{integrationNotice}</span>
            </div>
          )}

          {error && (
            <div className="mb-4 p-3.5 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B] flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={googleLoading || submitting}
            className="w-full h-11 rounded-lg border border-[#D4CBB8] bg-white hover:bg-[#FAF7F0] text-[#141914] text-sm font-medium flex items-center justify-center gap-2.5 transition-colors disabled:opacity-60 cursor-pointer"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
              />
              <path
                fill="#34A853"
                d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"
              />
              <path
                fill="#EA4335"
                d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
              />
            </svg>
            {googleLoading ? 'Connecting to Google...' : 'Continue with Google'}
          </button>

          <div className="my-5 flex items-center gap-3">
            <div className="h-px flex-1 bg-[#E5DEC9]" />
            <span className="text-xs uppercase tracking-wider text-[#4A5248]">or with email</span>
            <div className="h-px flex-1 bg-[#E5DEC9]" />
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div>
              <label
                htmlFor="login-email"
                className="block text-xs font-semibold text-[#141914] mb-1.5"
              >
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#4A5248] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full h-11 pl-10 pr-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:outline-none focus:border-[#173F32]"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="login-password"
                  className="block text-xs font-semibold text-[#141914]"
                >
                  Password
                </label>
                <Link
                  href="/forgot-password"
                  className="text-xs font-medium text-[#173F32] hover:underline"
                >
                  Forgot password?
                </Link>
              </div>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#4A5248] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full h-11 pl-10 pr-10 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:outline-none focus:border-[#173F32]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#4A5248] hover:text-[#141914] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || googleLoading}
              className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
            >
              {submitting ? 'Signing in...' : 'Sign In'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-[#E8E1D3] space-y-3 text-center">
            <p className="text-sm text-[#2E352D]">
              New to MK Traders?{' '}
              <Link href={signupHref} className="font-semibold text-[#173F32] hover:underline">
                Create an account
              </Link>
            </p>
            <Link
              href="/checkout"
              className="w-full h-10 rounded-lg border border-[#173F32]/25 bg-[#F4F8F5] hover:bg-[#E7F0EA] text-[#173F32] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
            >
              <ShoppingBag className="w-4 h-4" />
              Continue Shopping &amp; Checkout as Guest
            </Link>
            <p className="text-[11px] text-[#4A5248] flex items-center justify-center gap-1.5 pt-1">
              <ShieldCheck className="w-3.5 h-3.5 text-[#173F32]" />
              Guest checkout is always available — no account required to order.
            </p>
            <p className="text-[11px] text-[#5C665F] pt-1">
              Review our{' '}
              <Link href="/privacy-policy" className="text-[#173F32] font-medium hover:underline">
                Privacy Policy
              </Link>{' '}
              and{' '}
              <Link href="/terms" className="text-[#173F32] font-medium hover:underline">
                Terms &amp; Conditions
              </Link>
              .
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
