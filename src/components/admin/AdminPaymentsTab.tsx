'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Lock,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useStore } from '../../context/StoreContext';
import {
  fetchAdminPaymentChecklist,
  patchAdminGatewaySettings,
  triggerAdminPaymentReconcile,
} from '../../services/paymentGateway';
import {
  PaymentGatewayPublicConfig,
  PaymentMethodId,
  PaymentReconcileResult,
  PaymentSetupChecklist,
} from '../../types/store';

interface AdminPaymentsTabProps {
  adminToken: string;
  gatewayConfig: PaymentGatewayPublicConfig;
  onGatewayChange: (next: PaymentGatewayPublicConfig) => void;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
}

const METHOD_LABELS: { id: PaymentMethodId; label: string; desc: string }[] = [
  { id: 'cod', label: 'Cash on Delivery (India)', desc: 'Pay in cash or UPI upon delivery for eligible domestic orders' },
  { id: 'upi', label: 'UPI (GPay / PhonePe / Paytm / BHIM)', desc: 'Instant Indian UPI collect & QR payments (requires live gateway)' },
  { id: 'card', label: 'Domestic Debit / Credit Cards', desc: 'Visa, Mastercard, and RuPay domestic cards (requires live gateway)' },
  { id: 'netbanking', label: 'Indian Net Banking', desc: 'Retail and corporate bank portals (requires live gateway)' },
  { id: 'international_card', label: 'International Multi-Currency Cards', desc: 'Global Visa / Mastercard / Amex checkout (requires live gateway)' },
  { id: 'bank_transfer', label: 'Direct Bank Transfer (NEFT / RTGS / SWIFT)', desc: 'Manual UTR verification for bulk & export orders' },
];

export function AdminPaymentsTab({
  adminToken,
  gatewayConfig,
  onGatewayChange,
  onRefresh,
  refreshing,
}: AdminPaymentsTabProps) {
  const { showToast } = useStore();
  const [saving, setSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [origin, setOrigin] = useState('');
  const [checklist, setChecklist] = useState<PaymentSetupChecklist | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [lastReconcile, setLastReconcile] = useState<PaymentReconcileResult | null>(null);

  const loadChecklist = useCallback(async () => {
    const res = await fetchAdminPaymentChecklist(adminToken);
    if (res) setChecklist(res);
  }, [adminToken]);

  useEffect(() => {
    setOrigin(window.location.origin);
    void loadChecklist();
  }, [loadChecklist]);

  const handleToggleMethod = async (methodId: PaymentMethodId) => {
    const nextMethods = {
      ...gatewayConfig.enabledMethods,
      [methodId]: !gatewayConfig.enabledMethods[methodId],
    };
    setSaving(true);
    const updated = await patchAdminGatewaySettings(adminToken, { enabledMethods: nextMethods });
    setSaving(false);
    if (updated) {
      onGatewayChange(updated);
      showToast('Checkout payment methods updated.');
    }
  };

  const handlePreferredProvider = async (
    preferredProvider: 'auto' | 'razorpay' | 'stripe' | 'cashfree',
  ) => {
    setSaving(true);
    const updated = await patchAdminGatewaySettings(adminToken, { preferredProvider });
    setSaving(false);
    if (updated) {
      onGatewayChange(updated);
      showToast(`Preferred payment provider set to ${preferredProvider.toUpperCase()}.`);
    }
  };

  const handleCopy = (label: string, text: string) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedKey(label);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleRunReconcile = async () => {
    setReconciling(true);
    const res = await triggerAdminPaymentReconcile(adminToken);
    setReconciling(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    setLastReconcile(res.result);
    showToast(
      `Reconciled ${res.result.checkedCount} pending order(s): ${res.result.confirmedPaidCount} confirmed, ${res.result.markedAbandonedCount} closed, ${res.result.releasedReservationsCount} stock holds released.`,
    );
  };

  const handleFullRefresh = async () => {
    await Promise.all([onRefresh(), loadChecklist()]);
  };

  const providerCards = [
    {
      id: 'razorpay' as const,
      name: 'Razorpay',
      region: 'India UPI, Cards, NetBanking & International Cards',
      configured: gatewayConfig.providers.razorpay.configured,
      webhookConfigured: gatewayConfig.providers.razorpay.webhookConfigured,
      publicInfo: gatewayConfig.providers.razorpay.keyId
        ? `Public Key: ${gatewayConfig.providers.razorpay.keyId}`
        : 'Not connected yet',
      envVars: ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'],
      webhookUrl: `${origin}${gatewayConfig.webhookPaths.razorpay}`,
    },
    {
      id: 'stripe' as const,
      name: 'Stripe',
      region: 'Global Multi-Currency Cards & International Buyers',
      configured: gatewayConfig.providers.stripe.configured,
      webhookConfigured: gatewayConfig.providers.stripe.webhookConfigured,
      publicInfo: gatewayConfig.providers.stripe.publishableKey
        ? `Publishable Key: ${gatewayConfig.providers.stripe.publishableKey.slice(0, 14)}...`
        : 'Not connected yet',
      envVars: ['STRIPE_PUBLISHABLE_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
      webhookUrl: `${origin}${gatewayConfig.webhookPaths.stripe}`,
    },
    {
      id: 'cashfree' as const,
      name: 'Cashfree Payments',
      region: 'India UPI, Cards & Corporate NetBanking',
      configured: gatewayConfig.providers.cashfree.configured,
      webhookConfigured: gatewayConfig.providers.cashfree.webhookConfigured,
      publicInfo: gatewayConfig.providers.cashfree.configured
        ? `Environment: ${gatewayConfig.providers.cashfree.env}`
        : 'Not connected yet',
      envVars: [
        'CASHFREE_CLIENT_ID',
        'CASHFREE_CLIENT_SECRET',
        'CASHFREE_WEBHOOK_SECRET',
        'CASHFREE_ENV',
      ],
      webhookUrl: `${origin}${gatewayConfig.webhookPaths.cashfree}`,
    },
  ];

  const checklistItems = checklist
    ? [
        { group: 'Core Platform', label: 'Supabase Database & Auth', ok: checklist.checks.supabaseConfigured },
        { group: 'Core Platform', label: 'SESSION_SECRET (>= 32 chars)', ok: checklist.checks.sessionSecretConfigured },
        { group: 'Core Platform', label: 'Cloudflare Turnstile Secret', ok: checklist.checks.turnstileConfigured },
        { group: 'Core Platform', label: 'Resend Transactional Email', ok: checklist.checks.emailConfigured },
        { group: 'Core Platform', label: '15-min Cron Reconcile Trigger', ok: checklist.checks.cronReconcileConfigured },
        { group: 'Razorpay', label: 'RAZORPAY_KEY_ID', ok: checklist.checks.razorpayKeyId },
        { group: 'Razorpay', label: 'RAZORPAY_KEY_SECRET', ok: checklist.checks.razorpayKeySecret },
        { group: 'Razorpay', label: 'RAZORPAY_WEBHOOK_SECRET', ok: checklist.checks.razorpayWebhookSecret },
        { group: 'Stripe', label: 'STRIPE_PUBLISHABLE_KEY', ok: checklist.checks.stripePublishableKey },
        { group: 'Stripe', label: 'STRIPE_SECRET_KEY', ok: checklist.checks.stripeSecretKey },
        { group: 'Stripe', label: 'STRIPE_WEBHOOK_SECRET', ok: checklist.checks.stripeWebhookSecret },
        { group: 'Cashfree', label: 'CASHFREE_CLIENT_ID', ok: checklist.checks.cashfreeClientId },
        { group: 'Cashfree', label: 'CASHFREE_CLIENT_SECRET', ok: checklist.checks.cashfreeClientSecret },
        { group: 'Cashfree', label: 'CASHFREE_WEBHOOK_SECRET', ok: checklist.checks.cashfreeWebhookSecret },
        { group: 'Cashfree', label: 'CASHFREE_ENV=production', ok: checklist.checks.cashfreeProductionMode },
      ]
    : [];

  return (
    <div className="space-y-6">
      {/* Test-Mode / Sandbox Banner when live keys are not active */}
      {gatewayConfig.mode !== 'live' && (
        <div className="rounded-xl border border-[#C4A46A] bg-[#FAF2E1] px-4 py-3.5 flex items-start gap-3 text-xs text-[#4E3611]">
          <AlertTriangle className="w-4 h-4 text-[#8A5A12] shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-[#141914]">
              Test / Setup Mode Active — Live Online Payment Keys Not Configured
            </p>
            <p className="mt-0.5 leading-relaxed">
              No live Razorpay, Stripe, or Cashfree secret pair is active on the server. Shoppers can still place Cash on Delivery and Bank Transfer orders, while online UPI/Card orders cannot be marked paid until live gateway credentials and webhooks are configured.
            </p>
          </div>
        </div>
      )}

      {/* Status Banner */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-6 h-6 text-[#173F32] shrink-0 mt-0.5" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-[#141914]">
                Payment Gateway Integration Status
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded text-[11px] font-bold uppercase ${
                  gatewayConfig.mode === 'live'
                    ? 'bg-[#173F32] text-white'
                    : 'bg-[#EFE8D8] text-[#141914] border border-[#CFC4AE]'
                }`}
              >
                {gatewayConfig.mode === 'live'
                  ? `Live: ${gatewayConfig.activeProvider}`
                  : 'Test / Setup Mode'}
              </span>
            </div>
            <p className="text-xs text-[#2E352D] mt-1 max-w-2xl leading-relaxed">
              Orders are never marked paid from client callbacks alone. Every online payment requires cryptographic server verification or a signed, idempotent provider webhook, backed by a 15-minute Cloudflare Cron reconciliation job.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleFullRefresh}
          disabled={refreshing}
          className="h-9 px-3.5 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Checking...' : 'Re-Check Server Keys'}</span>
        </button>
      </div>

      {/* Payments Setup Checklist (Booleans Only — Never Exposes Secret Values) & Reconcile Job */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 bg-white rounded-xl border border-[#DFD7C8] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#EFEAE0]">
            <div>
              <h3 className="text-sm font-bold text-[#141914]">
                Server Secrets &amp; Webhooks Setup Checklist
              </h3>
              <p className="text-[11.5px] text-[#2E352D]">
                Boolean readiness status read directly from Worker environment bindings (secret values are never exposed).
              </p>
            </div>
            {checklist && (
              <span className="px-2 py-0.5 rounded bg-[#F8F6F1] border border-[#D4CBB9] text-[11px] font-bold uppercase text-[#141914]">
                Env: {checklist.environment}
              </span>
            )}
          </div>

          {checklistItems.length === 0 ? (
            <p className="text-xs text-[#2E352D]">Loading setup checklist...</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
              {checklistItems.map((item) => (
                <div
                  key={item.label}
                  className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 ${
                    item.ok
                      ? 'bg-[#EDF3EF]/65 border-[#173F32]/25'
                      : 'bg-[#FAF8F4] border-[#E6E0D4]'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#454D43]">
                      {item.group}
                    </p>
                    <p className="font-semibold text-[#141914] truncate">{item.label}</p>
                  </div>
                  {item.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-[#173F32] shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-[#8F2420]/70 shrink-0" />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Reconciliation Job Control */}
        <div className="lg:col-span-4 bg-white rounded-xl border border-[#DFD7C8] p-5 flex flex-col justify-between gap-4">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 pb-2 border-b border-[#EFEAE0]">
              <Clock className="w-4 h-4 text-[#173F32]" />
              <h3 className="text-sm font-bold text-[#141914]">Pending Payment Reconciler</h3>
            </div>
            <p className="text-xs text-[#2E352D] leading-relaxed">
              Cloudflare Cron runs every 15 minutes to check stuck pending online orders (&gt;15 min old) against Razorpay/Stripe/Cashfree, confirm captured payments, mark failed/abandoned sessions (&gt;60 min), and release expired stock holds.
            </p>

            {lastReconcile && (
              <div className="p-3 rounded-lg bg-[#FAF8F4] border border-[#E6E0D4] text-[11.5px] space-y-1 tabular-nums">
                <p className="font-bold text-[#141914]">
                  Last Run: {new Date(lastReconcile.ranAt).toLocaleTimeString()}
                </p>
                <p className="text-[#2E352D]">
                  Checked: <strong>{lastReconcile.checkedCount}</strong> · Confirmed Paid:{' '}
                  <strong className="text-[#173F32]">{lastReconcile.confirmedPaidCount}</strong>
                </p>
                <p className="text-[#2E352D]">
                  Failed/Abandoned: <strong>{lastReconcile.markedAbandonedCount}</strong> · Holds
                  Released: <strong>{lastReconcile.releasedReservationsCount}</strong>
                </p>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={reconciling}
            onClick={handleRunReconcile}
            className="w-full h-10 px-4 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#F0D89B] ${reconciling ? 'animate-spin' : ''}`} />
            <span>{reconciling ? 'Reconciling Pending Orders...' : 'Run Reconciliation Now'}</span>
          </button>
        </div>
      </div>

      {/* Supported Providers Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {providerCards.map((p) => (
          <div
            key={p.id}
            className={`bg-white rounded-xl border p-5 space-y-4 ${
              gatewayConfig.activeProvider === p.id
                ? 'border-[#173F32] ring-1 ring-[#173F32]/20'
                : 'border-[#DFD7C8]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#141914]">{p.name}</h3>
                <p className="text-xs text-[#2E352D] mt-0.5">{p.region}</p>
              </div>
              <span
                className={`px-2 py-0.5 rounded text-[10.5px] font-bold uppercase shrink-0 ${
                  p.configured
                    ? 'bg-[#173F32] text-white'
                    : 'bg-[#F4F0E7] text-[#141914] border border-[#D4CBB9]'
                }`}
              >
                {p.configured ? 'Connected' : 'Ready for Keys'}
              </span>
            </div>

            <div className="text-xs space-y-1 bg-[#FAF8F4] border border-[#EAE2D3] rounded-lg p-3">
              <p className="font-semibold text-[#141914]">{p.publicInfo}</p>
              <p className="text-[#2E352D]">
                Webhook Secret:{' '}
                <strong className="text-[#141914]">
                  {p.webhookConfigured ? 'Configured' : 'Not Configured'}
                </strong>
              </p>
            </div>

            <div className="space-y-1.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#173F32]">
                Required Server Secrets
              </p>
              <div className="flex flex-wrap gap-1.5">
                {p.envVars.map((envName) => (
                  <code
                    key={envName}
                    className="px-2 py-0.5 rounded bg-[#F4F0E7] border border-[#DDD4C4] text-[11px] font-mono font-semibold text-[#141914]"
                  >
                    {envName}
                  </code>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 pt-2 border-t border-[#EFEAE0]">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#173F32]">
                Webhook Endpoint URL
              </p>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  readOnly
                  value={p.webhookUrl}
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[#F8F6F1] border border-[#D4CBB9] text-[11px] font-mono text-[#141914]"
                />
                <button
                  type="button"
                  onClick={() => handleCopy(p.id, p.webhookUrl)}
                  className="h-8 px-2.5 rounded-md border border-[#173F32] text-[#173F32] hover:bg-[#EDF3EF] text-[11px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  {copiedKey === p.id ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedKey === p.id ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Preferred Provider & Enabled Checkout Methods */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-5 bg-white rounded-xl border border-[#DFD7C8] p-5 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-[#EFEAE0]">
            <CreditCard className="w-4 h-4 text-[#173F32]" />
            <h3 className="text-sm font-bold text-[#141914]">Preferred Live Provider</h3>
          </div>
          <p className="text-xs text-[#2E352D]">
            Choose which configured gateway takes priority when multiple provider keys are added to server environment variables.
          </p>
          <div className="grid grid-cols-2 gap-2">
            {(['auto', 'razorpay', 'stripe', 'cashfree'] as const).map((prov) => {
              const active = gatewayConfig.preferredProvider === prov;
              return (
                <button
                  key={prov}
                  type="button"
                  disabled={saving}
                  onClick={() => handlePreferredProvider(prov)}
                  className={`h-10 px-3 rounded-lg text-xs font-bold uppercase transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#173F32] text-white'
                      : 'bg-[#F8F6F1] border border-[#D4CBB9] text-[#141914] hover:border-[#173F32]'
                  }`}
                >
                  {prov === 'auto' ? 'Auto Detect' : prov}
                </button>
              );
            })}
          </div>

          <div className="p-3.5 rounded-lg bg-[#FAF8F4] border border-[#EAE2D3] text-xs text-[#2E352D] flex items-start gap-2">
            <Lock className="w-4 h-4 text-[#173F32] shrink-0 mt-0.5" />
            <span>
              Security best practice: API keys and webhook secrets are read strictly server-side from environment variables so they can never leak to shoppers.
            </span>
          </div>
        </div>

        <div className="lg:col-span-7 bg-white rounded-xl border border-[#DFD7C8] p-5 space-y-4">
          <div className="pb-3 border-b border-[#EFEAE0]">
            <h3 className="text-sm font-bold text-[#141914]">
              Enabled Payment Methods at Checkout
            </h3>
            <p className="text-xs text-[#2E352D] mt-0.5">
              Turn payment methods on or off live on the storefront payment page.
            </p>
          </div>

          <div className="divide-y divide-[#EFEAE0]">
            {METHOD_LABELS.map((m) => {
              const enabled = gatewayConfig.enabledMethods[m.id] !== false;
              return (
                <label
                  key={m.id}
                  className="py-3 flex items-center justify-between gap-4 cursor-pointer"
                >
                  <div>
                    <p className="text-xs font-bold text-[#141914]">{m.label}</p>
                    <p className="text-[11.5px] text-[#2E352D]">{m.desc}</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={enabled}
                    disabled={saving}
                    onChange={() => handleToggleMethod(m.id)}
                    className="w-4 h-4 accent-[#173F32] cursor-pointer shrink-0"
                  />
                </label>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
