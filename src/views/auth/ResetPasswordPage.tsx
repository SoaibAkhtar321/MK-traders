'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, Eye, EyeOff, Lock } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { usePageMeta } from '../../hooks/usePageMeta';
import { exchangeAuthCodeOnce } from '../../lib/authCodeExchange';
import { supabase } from '../../lib/supabaseClient';
import { authService } from '../../services/authService';

export function ResetPasswordPage() {
  usePageMeta({
    title: 'Set New Password | MK Traders',
    description: 'Choose a new password for your MK Traders account.',
  });

  const router = useRouter();
  const { isConfigured } = useAuth();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [integrationNotice, setIntegrationNotice] = useState('');
  const [recoveryState, setRecoveryState] = useState<'checking' | 'ready' | 'invalid'>(
    isConfigured ? 'checking' : 'ready',
  );

  useEffect(() => {
    if (!isConfigured || !supabase) {
      return;
    }

    let active = true;
    const client = supabase;

    const initRecoverySession = async () => {
      try {
        const searchParams = new URLSearchParams(window.location.search);
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        const urlError =
          searchParams.get('error_description') ||
          hashParams.get('error_description') ||
          searchParams.get('error') ||
          hashParams.get('error');

        if (urlError) {
          if (!active) return;
          setError(decodeURIComponent(urlError.replace(/\+/g, ' ')));
          setRecoveryState('invalid');
          return;
        }

        const code = searchParams.get('code');
        if (code) {
          const { error: exchangeError } = await exchangeAuthCodeOnce(client, code);
          window.history.replaceState({}, document.title, window.location.pathname);
          if (exchangeError) {
            if (!active) return;
            setError(
              exchangeError.message ||
                'Your password reset link is invalid or has expired. Request a fresh link.',
            );
            setRecoveryState('invalid');
            return;
          }
        }

        const { data } = await client.auth.getSession();
        if (!active) return;
        if (data.session) {
          setRecoveryState('ready');
        } else {
          setRecoveryState('invalid');
        }
      } catch {
        if (!active) return;
        setError('Could not verify your password reset session. Please request a fresh link.');
        setRecoveryState('invalid');
      }
    };

    void initRecoverySession();

    const { data: listener } = client.auth.onAuthStateChange((event, nextSession) => {
      if (!active) return;
      if ((event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN') && nextSession) {
        setError('');
        setRecoveryState('ready');
      }
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [isConfigured]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIntegrationNotice('');

    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    const result = await authService.updatePassword(password);
    setSubmitting(false);

    if (!result.ok) {
      if (result.integrationPending) {
        setIntegrationNotice(
          'Password updates are temporarily unavailable while authentication setup completes.',
        );
      } else {
        setError(result.error || 'Unable to update password. Your reset link may have expired.');
      }
      return;
    }
    await authService.logout();
    setDone(true);
  };

  return (
    <div className="bg-[#F8F6F1] min-h-[70vh] py-12 sm:py-16">
      <div className="mx-auto max-w-md px-4 sm:px-6">
        <div className="bg-white border border-[#DED6C6] rounded-xl p-6 sm:p-8 shadow-sm">
          <h1 className="font-serif text-2xl text-[#141914]">Set a new password</h1>
          <p className="text-sm text-[#2E352D] mt-1.5 mb-6">
            Choose a strong password of at least 8 characters.
          </p>

          {!isConfigured && (
            <div className="mb-4 p-3.5 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] leading-relaxed">
              <strong className="font-semibold block mb-0.5">
                Supabase Authentication Pending
              </strong>
              Password updates require an active Supabase recovery session once environment
              variables are configured.
            </div>
          )}

          {done ? (
            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-[#EFF7F1] border border-[#BFE0C9] text-sm text-[#173F32] flex items-center gap-2 font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Your password has been updated successfully.
              </div>
              <button
                type="button"
                onClick={() => router.push('/login')}
                className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-semibold cursor-pointer"
              >
                Continue to Sign In
              </button>
            </div>
          ) : isConfigured && recoveryState === 'checking' ? (
            <div className="p-4 rounded-lg bg-[#F8F6F1] border border-[#DED6C6] text-xs text-[#2E352D]">
              Verifying your password recovery link...
            </div>
          ) : isConfigured && recoveryState === 'invalid' ? (
            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B] flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {error ||
                    'Your password reset link is missing, invalid, or has expired. Please request a fresh recovery link.'}
                </span>
              </div>
              <Link
                href="/forgot-password"
                className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-semibold flex items-center justify-center"
              >
                Request New Reset Link
              </Link>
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
                  htmlFor="new-password"
                  className="block text-xs font-semibold text-[#141914] mb-1.5"
                >
                  New Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#4A5248] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="new-password"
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
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#4A5248] cursor-pointer"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="confirm-new-password"
                  className="block text-xs font-semibold text-[#141914] mb-1.5"
                >
                  Confirm New Password
                </label>
                <input
                  id="confirm-new-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your new password"
                  className="w-full h-11 px-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:outline-none focus:border-[#173F32]"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
              >
                {submitting ? 'Updating Password...' : 'Update Password'}
              </button>

              <p className="text-center text-xs text-[#4A5248]">
                Need a fresh reset link?{' '}
                <Link href="/forgot-password" className="text-[#173F32] font-medium hover:underline">
                  Request again
                </Link>
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
