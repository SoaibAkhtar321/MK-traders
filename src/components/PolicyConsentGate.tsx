'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AlertCircle, Loader2, ShieldCheck } from 'lucide-react';
import { LEGAL_POLICY_VERSION } from '../config/legal';
import { useAuth } from '../context/AuthContext';
import { customerApi } from '../services/authService';

const BYPASS_PATHS = ['/privacy-policy', '/terms', '/auth/callback', '/admin'];

/**
 * Prompts signed-in users (e.g., first-time Google OAuth login or after a policy
 * version update) to acknowledge the current Terms & Conditions and Privacy Policy
 * once per policy version. Never fires for guests or on legal reading routes.
 */
export function PolicyConsentGate() {
  const pathname = usePathname() || '/';
  const { isAuthenticated, isLoading, accessToken, profile } = useAuth();

  const [needsConsent, setNeedsConsent] = useState(false);
  const [checkedUserId, setCheckedUserId] = useState<string | null>(null);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const isBypassedRoute = BYPASS_PATHS.some((prefix) => pathname.startsWith(prefix));

  useEffect(() => {
    if (isLoading || !isAuthenticated || !accessToken || !profile?.id) {
      setNeedsConsent(false);
      setCheckedUserId(null);
      return;
    }
    if (checkedUserId === profile.id) return;

    let cancelled = false;
    void (async () => {
      const res = await customerApi.getConsents(accessToken);
      if (cancelled) return;
      setCheckedUserId(profile.id);
      if (res.ok && res.data && !res.data.hasAcceptedCurrentPolicy) {
        setNeedsConsent(true);
      } else {
        setNeedsConsent(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [accessToken, checkedUserId, isAuthenticated, isLoading, profile?.id]);

  if (!needsConsent || isBypassedRoute || !accessToken) {
    return null;
  }

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!acceptedTerms) {
      setError('Please check the box to agree to our Terms and Conditions and Privacy Policy.');
      return;
    }
    setSubmitting(true);
    const res = await customerApi.recordConsent(accessToken, {
      acceptCurrentPolicy: true,
      ...(marketingConsent ? { marketingConsent: true } : {}),
      policyVersion: LEGAL_POLICY_VERSION,
      source: profile?.provider === 'google' ? 'oauth_acknowledgement' : 'account_settings',
    });
    setSubmitting(false);

    if (!res.ok) {
      setError(res.error || 'Could not save your acknowledgement. Please try again.');
      return;
    }
    setNeedsConsent(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="policy-consent-title"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white border border-[#DED6C6] shadow-2xl overflow-hidden">
        <div className="bg-[#102B24] text-[#F6F1E7] px-6 py-5 border-b border-[#C4A46A]/30">
          <div className="flex items-center gap-2.5 text-[#E6C78B] text-xs font-semibold uppercase tracking-[0.14em] mb-1.5">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Account Policy Acknowledgement</span>
          </div>
          <h2 id="policy-consent-title" className="font-serif text-xl sm:text-2xl font-bold text-white">
            Review &amp; Accept MK Traders Policies
          </h2>
          <p className="text-xs text-[#DAE6DF] mt-1.5 leading-relaxed">
            Before continuing with your signed-in account, please confirm that you have reviewed
            our current Terms and Conditions and Privacy Policy (Version {LEGAL_POLICY_VERSION}).
          </p>
        </div>

        <form onSubmit={handleConfirm} className="p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <label className="flex items-start gap-3 p-3.5 rounded-xl bg-[#FAF8F4] border border-[#DFD8CA] cursor-pointer">
            <input
              type="checkbox"
              checked={acceptedTerms}
              onChange={(e) => setAcceptedTerms(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded border-[#B8AE9A] text-[#173F32] focus:ring-[#173F32]"
            />
            <span className="text-xs sm:text-sm text-[#1F2620] leading-relaxed">
              I agree to the{' '}
              <Link
                href="/terms"
                className="font-semibold text-[#173F32] underline underline-offset-2 hover:text-[#102B24]"
              >
                Terms and Conditions
              </Link>{' '}
              and acknowledge that I have read the{' '}
              <Link
                href="/privacy-policy"
                className="font-semibold text-[#173F32] underline underline-offset-2 hover:text-[#102B24]"
              >
                Privacy Policy
              </Link>
              . <span className="text-[#9E2A2B] font-semibold">*</span>
            </span>
          </label>

          <label className="flex items-start gap-3 p-3.5 rounded-xl bg-white border border-[#E7E1D4] cursor-pointer">
            <input
              type="checkbox"
              checked={marketingConsent}
              onChange={(e) => setMarketingConsent(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded border-[#B8AE9A] text-[#173F32] focus:ring-[#173F32]"
            />
            <span className="text-xs text-[#3C463F] leading-relaxed">
              I would like to receive promotional updates and offers from MK Traders.{' '}
              <span className="text-[#6B746D]">(Optional — you can change this anytime in Account Settings.)</span>
            </span>
          </label>

          <div className="pt-1 flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="w-full sm:w-auto h-11 px-6 rounded-xl bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <span>Agree &amp; Continue</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
