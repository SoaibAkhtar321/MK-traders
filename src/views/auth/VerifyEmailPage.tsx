'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AlertCircle, CheckCircle2, MailCheck } from 'lucide-react';
import {
  TurnstileWidget,
  isTurnstileClientConfigured,
} from '../../components/TurnstileWidget';
import { useAuth } from '../../context/AuthContext';
import { usePageMeta } from '../../hooks/usePageMeta';
import { authService } from '../../services/authService';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function VerifyEmailPage() {
  usePageMeta({
    title: 'Verify Your Email | MK Traders',
    description: 'Verify your email address to activate your MK Traders customer account.',
  });

  const { isConfigured } = useAuth();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState(searchParams?.get('email') || '');
  const [resending, setResending] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [integrationNotice, setIntegrationNotice] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  const handleResend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setStatusMessage('');
    setIntegrationNotice('');

    const trimmed = email.trim();
    if (!trimmed || !EMAIL_REGEX.test(trimmed)) {
      setError('Enter the valid email address you registered with.');
      return;
    }

    if (isTurnstileClientConfigured() && !turnstileToken) {
      setError('Please complete the human verification challenge before continuing.');
      return;
    }

    setResending(true);
    const result = await authService.resendVerificationEmail(trimmed, turnstileToken);
    setResending(false);
    setTurnstileResetKey((k) => k + 1);

    if (!result.ok) {
      if (result.integrationPending) {
        setIntegrationNotice(
          result.error || 'Email verification requires Supabase Auth configuration.',
        );
      } else {
        setError(result.error || 'Could not resend verification email.');
      }
      return;
    }
    setStatusMessage(
      'If an unverified account exists for this email, a fresh verification link has been sent. Please check your inbox and spam folder.',
    );
  };

  return (
    <div className="bg-[#F8F6F1] min-h-[70vh] py-12 sm:py-16">
      <div className="mx-auto max-w-md px-4 sm:px-6">
        <div className="bg-white border border-[#DED6C6] rounded-xl p-6 sm:p-8 shadow-sm text-center">
          <div className="w-12 h-12 rounded-full bg-[#EFF7F1] text-[#173F32] flex items-center justify-center mx-auto mb-4">
            <MailCheck className="w-6 h-6" />
          </div>
          <h1 className="font-serif text-2xl text-[#141914]">Check your email</h1>
          <p className="text-sm text-[#2E352D] mt-2 leading-relaxed">
            We sent a verification link{email ? ` to ${email}` : ''}. Click the link in your email
            to verify your account and sign in.
          </p>

          {!isConfigured && (
            <div className="mt-4 p-3 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] text-left">
              Supabase Auth is not yet configured in this environment. Verification emails send
              automatically once live Supabase credentials are configured.
            </div>
          )}

          {statusMessage && (
            <div className="mt-4 p-3 rounded-lg bg-[#EFF7F1] border border-[#BFE0C9] text-xs text-[#173F32] flex items-center justify-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{statusMessage}</span>
            </div>
          )}

          {integrationNotice && (
            <div className="mt-4 p-3 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] flex items-start gap-2 text-left">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6A34]" />
              <span>{integrationNotice}</span>
            </div>
          )}

          {error && (
            <div className="mt-4 p-3 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B] flex items-start gap-2 text-left">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleResend} noValidate className="mt-6 space-y-3 text-left">
            <label
              htmlFor="verify-email-input"
              className="block text-xs font-semibold text-[#141914]"
            >
              Didn&apos;t receive the link? Resend verification email
            </label>
            <input
              id="verify-email-input"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full h-10 px-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:outline-none focus:border-[#173F32]"
            />
            <TurnstileWidget
              action="resend_verification"
              resetKey={turnstileResetKey}
              onToken={setTurnstileToken}
            />
            <button
              type="submit"
              disabled={resending}
              className="w-full h-10 rounded-lg border border-[#173F32] text-[#173F32] hover:bg-[#173F32] hover:text-white text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer"
            >
              {resending ? 'Sending...' : 'Resend Verification Email'}
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-[#E8E1D3] flex flex-col gap-2">
            <Link href="/login" className="text-sm font-semibold text-[#173F32] hover:underline">
              Return to Sign In
            </Link>
            <Link href="/checkout" className="text-xs text-[#4A5248] hover:text-[#141914]">
              Or continue directly to Guest Checkout
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
