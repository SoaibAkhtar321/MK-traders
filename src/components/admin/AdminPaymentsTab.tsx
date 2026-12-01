'use client';

import { useEffect, useState } from 'react';
import { Check, Copy, CreditCard, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import { useStore } from '../../context/StoreContext';
import { patchAdminGatewaySettings } from '../../services/paymentGateway';
import { PaymentGatewayPublicConfig, PaymentMethodId } from '../../types/store';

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

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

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

  return (
    <div className="space-y-6">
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
                  : 'Online Gateway Pending'}
              </span>
            </div>
            <p className="text-xs text-[#2E352D] mt-1 max-w-2xl leading-relaxed">
              Backend routes for order creation (<code>/api/payments/create-order</code>), cryptographic signature verification (<code>/api/payments/verify</code>), and signed webhooks are ready. Until live Razorpay, Stripe, or Cashfree keys are configured in Cloudflare secrets, online payments show as setup pending and unpaid orders are never marked paid.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="h-9 px-3.5 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Checking...' : 'Re-Check Server Keys'}</span>
        </button>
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
                  {p.webhookConfigured ? 'Configured' : 'Optional (Set for async updates)'}
                </strong>
              </p>
            </div>

            <div className="space-y-1.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#173F32]">
                Required Server Secrets (.env)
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
