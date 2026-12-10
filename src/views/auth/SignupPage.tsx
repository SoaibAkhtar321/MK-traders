'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Phone,
  User,
} from 'lucide-react';
import {
  TurnstileWidget,
  isTurnstileClientConfigured,
} from '../../components/TurnstileWidget';
import { LEGAL_POLICY_VERSION } from '../../config/legal';
import { useAuth } from '../../context/AuthContext';
import { usePageMeta } from '../../hooks/usePageMeta';
import {
  authService,
  resolvePostAuthDestination,
  storePendingOAuthConsent,
} from '../../services/authService';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getPasswordStrength(password: string): { score: number; label: string; color: string } {
  if (!password) return { score: 0, label: '', color: 'bg-[#E5DEC9]' };
  let score = 0;
  if (password.length >= 8) score += 1;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  if (score <= 1) return { score: 1, label: 'Weak (minimum 8 characters required)', color: 'bg-[#C44536]' };
  if (score === 2) return { score: 2, label: 'Fair', color: 'bg-[#C78C26]' };
  if (score === 3) return { score: 3, label: 'Good', color: 'bg-[#3D7A5B]' };
  return { score: 4, label: 'Strong', color: 'bg-[#173F32]' };
}

export function SignupPage() {
  usePageMeta({
    title: 'Create Account | MK Traders',
    description:
      'Create an MK Traders customer account to track orders easily, save delivery addresses, and manage wholesale requests.',
  });

  const router = useRouter();
  const searchParams = useSearchParams();
  const returnTo = resolvePostAuthDestination(searchParams?.get('redirect') ?? null, {
    isAdmin: false,
  });
  const { isConfigured, isAuthenticated, refreshAuth } = useAuth();

  const [fullName, setFullName] = useState(searchParams?.get('name') || '');
  const [email, setEmail] = useState(searchParams?.get('email') || '');
  const [phone, setPhone] = useState(searchParams?.get('phone') || '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState('');
  const [integrationNotice, setIntegrationNotice] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  useEffect(() => {
    if (isAuthenticated) {
      router.replace(returnTo);
    }
  }, [isAuthenticated, router, returnTo]);

  const strength = useMemo(() => getPasswordStrength(password), [password]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIntegrationNotice('');

    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    const trimmedPhone = phone.trim();
    const phoneDigits = trimmedPhone.replace(/\D/g, '');

    if (trimmedName.length < 2) {
      setError('Please enter your full name (at least 2 characters).');
      return;
    }
    if (!EMAIL_REGEX.test(trimmedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (phoneDigits.length < 7 || phoneDigits.length > 15) {
      setError('Please enter a valid mobile number (7–15 digits).');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (!acceptedTerms) {
      setError('Please agree to the Terms and Conditions and Privacy Policy to continue.');
      return;
    }

    if (isTurnstileClientConfigured() && !turnstileToken) {
      setError('Please complete the human verification challenge before creating your account.');
      return;
    }

    setSubmitting(true);
    const result = await authService.signUpWithEmail({
      fullName: trimmedName,
      email: trimmedEmail,
      phone: trimmedPhone,
      password,
      turnstileToken,
      acceptedTerms: true,
      marketingConsent,
      policyVersion: LEGAL_POLICY_VERSION,
    });
    setSubmitting(false);

    if (!result.ok) {
      setTurnstileResetKey((k) => k + 1);
      if (result.integrationPending) {
        setIntegrationNotice(result.error || 'Supabase Auth is pending configuration.');
      } else {
        setError(result.error || 'Unable to create account.');
      }
      return;
    }

    if (result.requiresEmailVerification) {
      router.replace(`/verify-email?email=${encodeURIComponent(trimmedEmail)}`);
      return;
    }

    await refreshAuth();
    router.replace(returnTo);
  };

  const handleGoogleSignUp = async () => {
    setError('');
    setIntegrationNotice('');
    if (!acceptedTerms) {
      setError(
        'Please agree to the Terms and Conditions and Privacy Policy below before signing up with Google.',
      );
      return;
    }
    storePendingOAuthConsent({
      policyVersion: LEGAL_POLICY_VERSION,
      marketingConsent,
      source: 'oauth_acknowledgement',
    });
    setGoogleLoading(true);
    const result = await authService.signInWithGoogleOAuth(returnTo);
    setGoogleLoading(false);
    if (!result.ok) {
      if (result.integrationPending) setIntegrationNotice(result.error || '');
      else setError(result.error || 'Could not start Google sign-up.');
    }
  };

  const loginHref =
    returnTo && returnTo !== '/'
      ? `/login?redirect=${encodeURIComponent(returnTo)}`
      : '/login';

  return (
    <div className="bg-[#F8F6F1] min-h-[75vh] py-10 sm:py-14">
      <div className="mx-auto max-w-md px-4 sm:px-6">
        <div className="bg-white border border-[#DED6C6] rounded-xl p-6 sm:p-8 shadow-sm">
          <div className="mb-6">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#8A6A34]">
              New Customer Registration
            </p>
            <h1 className="font-serif text-2xl sm:text-3xl text-[#141914] mt-1">
              Create your account
            </h1>
            <p className="text-sm text-[#2E352D] mt-1.5">
              Save delivery addresses and keep all retail &amp; bulk orders in one place.
            </p>
          </div>

          {!isConfigured && (
            <div className="mb-5 p-3.5 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] leading-relaxed">
              <strong className="font-semibold block mb-0.5">
                Account Registration Temporarily Unavailable
              </strong>
              Account creation is currently being set up for this storefront. You can place orders
              immediately using Guest Checkout.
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
            onClick={handleGoogleSignUp}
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
            <span className="text-xs uppercase tracking-wider text-[#4A5248]">
              or register via email
            </span>
            <div className="h-px flex-1 bg-[#E5DEC9]" />
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div>
              <label
                htmlFor="signup-name"
                className="block text-xs font-semibold text-[#141914] mb-1.5"
              >
                Full Name *
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-[#4A5248] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="signup-name"
                  type="text"
                  autoComplete="name"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full h-11 pl-10 pr-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:outline-none focus:border-[#173F32]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="signup-email"
                className="block text-xs font-semibold text-[#141914] mb-1.5"
              >
                Email Address *
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#4A5248] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="signup-email"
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
              <label
                htmlFor="signup-phone"
                className="block text-xs font-semibold text-[#141914] mb-1.5"
              >
                Mobile Number *
              </label>
              <div className="relative">
                <Phone className="w-4 h-4 text-[#4A5248] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="signup-phone"
                  type="tel"
                  autoComplete="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full h-11 pl-10 pr-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:outline-none focus:border-[#173F32]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="signup-password"
                className="block text-xs font-semibold text-[#141914] mb-1.5"
              >
                Password *
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#4A5248] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="signup-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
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
              {password && (
                <div className="mt-2">
                  <div className="flex gap-1 h-1.5">
                    {[1, 2, 3, 4].map((step) => (
                      <div
                        key={step}
                        className={`flex-1 rounded-full ${
                          step <= strength.score ? strength.color : 'bg-[#E5DEC9]'
                        }`}
                      />
                    ))}
                  </div>
                  <p className="text-[11px] text-[#4A5248] mt-1">{strength.label}</p>
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="signup-confirm"
                className="block text-xs font-semibold text-[#141914] mb-1.5"
              >
                Confirm Password *
              </label>
              <div className="relative">
                <CheckCircle2 className="w-4 h-4 text-[#4A5248] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="signup-confirm"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  className="w-full h-11 pl-10 pr-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:outline-none focus:border-[#173F32]"
                />
              </div>
            </div>

            <div className="space-y-3 pt-1">
              <label className="flex items-start gap-2.5 text-xs text-[#1F2620] cursor-pointer">
                <input
                  id="signup-accept-terms"
                  type="checkbox"
                  checked={acceptedTerms}
                  onChange={(e) => setAcceptedTerms(e.target.checked)}
                  required
                  className="mt-0.5 rounded border-[#C4B89F] text-[#173F32] focus:ring-[#173F32]"
                />
                <span className="leading-relaxed">
                  I agree to the{' '}
                  <Link href="/terms" className="text-[#173F32] font-semibold underline underline-offset-2 hover:text-[#102B24]">
                    Terms and Conditions
                  </Link>{' '}
                  and acknowledge that I have read the{' '}
                  <Link href="/privacy-policy" className="text-[#173F32] font-semibold underline underline-offset-2 hover:text-[#102B24]">
                    Privacy Policy
                  </Link>
                  . <span className="text-[#9E2A2B] font-semibold">*</span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 text-xs text-[#3C463F] cursor-pointer">
                <input
                  id="signup-marketing-consent"
                  type="checkbox"
                  checked={marketingConsent}
                  onChange={(e) => setMarketingConsent(e.target.checked)}
                  className="mt-0.5 rounded border-[#C4B89F] text-[#173F32] focus:ring-[#173F32]"
                />
                <span className="leading-relaxed">
                  I would like to receive promotional updates and offers from MK Traders.{' '}
                  <span className="text-[#6B746D]">(Optional — withdraw anytime in Account Settings.)</span>
                </span>
              </label>
            </div>

            <TurnstileWidget
              action="signup"
              resetKey={turnstileResetKey}
              onToken={setTurnstileToken}
            />

            <button
              type="submit"
              disabled={submitting || googleLoading}
              className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
            >
              {submitting ? 'Creating Account...' : 'Create Account'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <p className="mt-6 pt-5 border-t border-[#E8E1D3] text-center text-sm text-[#2E352D]">
            Already have an account?{' '}
            <Link href={loginHref} className="font-semibold text-[#173F32] hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
