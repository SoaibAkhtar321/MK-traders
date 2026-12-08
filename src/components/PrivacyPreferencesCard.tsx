'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import {
  LEGAL_POLICY_VERSION,
  type CustomerConsentSummary,
} from '../config/legal';
import { customerApi } from '../services/authService';

interface PrivacyPreferencesCardProps {
  accessToken: string | null;
}

function formatConsentTimestamp(iso: string | null): string {
  if (!iso) return 'Not recorded yet';
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function PrivacyPreferencesCard({ accessToken }: PrivacyPreferencesCardProps) {
  const [summary, setSummary] = useState<CustomerConsentSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!accessToken) {
      setSummary(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      const res = await customerApi.getConsents(accessToken);
      if (cancelled) return;
      setLoading(false);
      if (res.ok && res.data) {
        setSummary(res.data);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accessToken]);

  const handleToggleMarketing = async () => {
    if (!accessToken || !summary || saving) return;
    setFeedback(null);
    setSaving(true);
    const nextValue = !summary.marketingOptIn;
    const res = await customerApi.recordConsent(accessToken, {
      category: 'marketing_communications',
      status: nextValue ? 'granted' : 'withdrawn',
      policyVersion: LEGAL_POLICY_VERSION,
      source: 'account_settings',
    });
    setSaving(false);

    if (!res.ok || !res.data) {
      setFeedback({
        type: 'error',
        text: res.error || 'Could not update your communication preference right now.',
      });
      return;
    }

    setSummary(res.data);
    setFeedback({
      type: 'success',
      text: nextValue
        ? 'You are now opted in to receive promotional updates and offers from MK Traders.'
        : 'You have withdrawn marketing consent. You will only receive essential transactional order and account notifications.',
    });
  };

  const handleAcceptPolicy = async () => {
    if (!accessToken || saving) return;
    setFeedback(null);
    setSaving(true);
    const res = await customerApi.recordConsent(accessToken, {
      acceptCurrentPolicy: true,
      policyVersion: LEGAL_POLICY_VERSION,
      source: 'account_settings',
    });
    setSaving(false);

    if (!res.ok || !res.data) {
      setFeedback({
        type: 'error',
        text: res.error || 'Could not record policy acknowledgement right now.',
      });
      return;
    }
    setSummary(res.data);
    setFeedback({
      type: 'success',
      text: `Thank you. Policy version ${LEGAL_POLICY_VERSION} acknowledgement recorded.`,
    });
  };

  if (!accessToken) return null;

  return (
    <div className="p-5 rounded-xl bg-white border border-[#DED6C6] space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[#EFEAE0]">
        <div>
          <h3 className="font-serif text-lg font-semibold text-[#141914] flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#173F32]" />
            <span>Privacy, Legal &amp; Communication Preferences</span>
          </h3>
          <p className="text-xs text-[#4A5248] mt-1 leading-relaxed">
            Manage your optional marketing consent and review your recorded Terms &amp; Privacy acknowledgements under India&apos;s DPDP Act, 2023.
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs font-semibold text-[#173F32]">
          <Link href="/privacy-policy" className="hover:underline">
            Privacy Policy
          </Link>
          <span aria-hidden="true" className="text-[#B8AE9A]">·</span>
          <Link href="/terms" className="hover:underline">
            Terms
          </Link>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg text-xs flex items-start gap-2 ${
            feedback.type === 'success'
              ? 'bg-[#EFF7F1] border border-[#BFE0C9] text-[#173F32]'
              : 'bg-[#FDF2F2] border border-[#F2C6C6] text-[#9E2A2B]'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-[#4A5248] py-2">
          <Loader2 className="w-4 h-4 animate-spin text-[#173F32]" />
          <span>Loading your consent records...</span>
        </div>
      ) : summary ? (
        <div className="space-y-4">
          {/* Policy Acknowledgement Status */}
          <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5DEC9] flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 text-xs">
              <p className="font-semibold text-[#141914]">
                Terms &amp; Privacy Policy Acknowledgement
              </p>
              <p className="text-[#4A5248]">
                {summary.hasAcceptedCurrentPolicy ? (
                  <>
                    Accepted Version <strong>{summary.acceptedPolicyVersion}</strong> ·{' '}
                    {formatConsentTimestamp(summary.acceptedAt)}
                  </>
                ) : (
                  <>
                    Current Policy Version <strong>{summary.currentPolicyVersion}</strong> not yet acknowledged on this account.
                  </>
                )}
              </p>
            </div>
            {!summary.hasAcceptedCurrentPolicy && (
              <button
                type="button"
                disabled={saving}
                onClick={handleAcceptPolicy}
                className="px-4 py-2 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
              >
                Accept Current Policies
              </button>
            )}
          </div>

          {/* Optional Marketing Communications Toggle */}
          <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5DEC9] flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5 text-xs max-w-lg">
              <p className="font-semibold text-[#141914]">
                Promotional Updates &amp; Offers (Optional)
              </p>
              <p className="text-[#4A5248] leading-relaxed">
                {summary.marketingOptIn
                  ? `Opted in${summary.marketingUpdatedAt ? ` (${formatConsentTimestamp(summary.marketingUpdatedAt)})` : ''}. You may withdraw consent at any time without affecting order notifications.`
                  : 'Currently opted out. You will only receive essential transactional order, delivery, and security communications.'}
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={handleToggleMarketing}
              className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap ${
                summary.marketingOptIn
                  ? 'border border-[#9E2A2B]/40 bg-white text-[#9E2A2B] hover:bg-[#FDF2F2]'
                  : 'bg-[#173F32] hover:bg-[#102B24] text-white'
              }`}
            >
              {saving
                ? 'Updating...'
                : summary.marketingOptIn
                ? 'Withdraw Marketing Consent'
                : 'Opt In to Promotional Updates'}
            </button>
          </div>

          {/* Append-only Consent History */}
          {summary.history.length > 0 && (
            <div className="pt-1">
              <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#6B4C1A] mb-2">
                Recent Consent Activity ({summary.history.length})
              </p>
              <ul className="divide-y divide-[#EFEAE0] border border-[#EFEAE0] rounded-lg text-xs bg-white">
                {summary.history.slice(0, 5).map((item) => (
                  <li key={item.id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-[#141914] capitalize">
                        {item.category.replace(/_/g, ' ')}
                      </span>
                      <span className="text-[#5C665F]">
                        {' '}· {item.status === 'granted' ? 'Granted' : 'Withdrawn'} · v{item.policyVersion}
                      </span>
                    </div>
                    <span className="text-[11px] text-[#5C665F]">
                      {formatConsentTimestamp(item.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : (
        <p className="text-xs text-[#5C665F]">
          Consent preferences are available whenever the account service is connected.
        </p>
      )}
    </div>
  );
}
