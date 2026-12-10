'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { AlertCircle, ArrowLeft, CheckCircle2, Mail } from 'lucide-react';
import {
  TurnstileWidget,
  isTurnstileClientConfigured,
} from '../../components/TurnstileWidget';
import { useAuth } from '../../context/AuthContext';
import { usePageMeta } from '../../hooks/usePageMeta';
import { authService } from '../../services/authService';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ForgotPasswordPage() {
  usePageMeta({
    title: 'Forgot Password | MK Traders',
    description: 'Request a password reset email for your MK Traders customer account.',
  });

  const { isConfigured } = useAuth();
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [integrationNotice, setIntegrationNotice] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIntegrationNotice('');

    const trimmed = email.trim();
    if (!trimmed || !EMAIL_REGEX.test(trimmed)) {
      setError('Enter a valid registered email address.');
      return;
    }

    if (isTurnstileClientConfigured() && !turnstileToken) {
      setError('Please complete the human verification challenge before continuing.');
      return;
    }

    setSubmitting(true);
    const result = await authService.requestPasswordReset(trimmed, turnstileToken);
    setSubmitting(false);

    if (!result.ok) {
      setTurnstileResetKey((k) => k + 1);
      if (result.integrationPending) {
        setIntegrationNotice(
          result.error ||
            'Password reset is temporarily unavailable. Please contact our support team for assistance.',
        );
      } else {
        setError(result.error || 'Could not send reset email.');
      }
      return;
    }
    setSent(true);
  };

  return (
    <div className="bg-[#F8F6F1] min-h-[70vh] py-12 sm:py-16">
      <div className="mx-auto max-w-md px-4 sm:px-6">
        <div className="bg-white border border-[#DED6C6] rounded-xl p-6 sm:p-8 shadow-sm">
          <Link
            href="/login"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#173F32] hover:underline mb-5"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Sign In
          </Link>

          <h1 className="font-serif text-2xl text-[#141914]">Reset your password</h1>
          <p className="text-sm text-[#2E352D] mt-1.5 mb-6">
            Enter your registered email address and we will send you a secure password reset link.
          </p>

          {!isConfigured && (
            <div className="mb-4 p-3.5 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] leading-relaxed">
              <strong className="font-semibold block mb-0.5">
                Password Reset Temporarily Unavailable
              </strong>
              Online password reset is currently unavailable. Please contact our customer desk if
              you need help accessing your account.
            </div>
          )}

          {sent ? (
            <div className="p-4 rounded-lg bg-[#EFF7F1] border border-[#BFE0C9] text-sm text-[#173F32] space-y-2">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="w-4 h-4" />
                Reset link sent
              </div>
              <p className="text-xs text-[#2E4A3B] leading-relaxed">
                If an account exists for <strong>{email}</strong>, a password reset link has been
                dispatched. Check your inbox and spam folder.
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              {integrationNotice && (
                <div className="p-3.5 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6A34]" />
                  <span>{integrationNotice}</span>
                </div>
              )}

              {error && (
                <div className="p-3.5 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B] flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="reset-email"
                  className="block text-xs font-semibold text-[#141914] mb-1.5"
                >
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#4A5248] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="reset-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full h-11 pl-10 pr-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:outline-none focus:border-[#173F32]"
                  />
                </div>
              </div>

              <TurnstileWidget
                action="forgot_password"
                resetKey={turnstileResetKey}
                onToken={setTurnstileToken}
              />

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer"
              >
                {submitting ? 'Sending Reset Link...' : 'Send Password Reset Link'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
