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
import { formatCurrencyMinorUnits, normalizeCurrencyCode } from '../../config/currency';
import { useStore } from '../../context/StoreContext';
import {
  fetchAdminDisputes,
  fetchAdminHeldRefundReservations,
  fetchAdminPaymentChecklist,
  fetchAdminPaymentsLedger,
  fetchAdminUnresolvedWebhooks,
  patchAdminGatewaySettings,
  resolveAdminHeldRefundReservation,
  resolveAdminUnresolvedWebhook,
  retryAdminUnresolvedWebhook,
  triggerAdminPaymentReconcile,
} from '../../services/paymentGateway';
import {
  HeldRefundReservationRecord,
  HeldRefundResolutionAction,
  PaymentDisputeRecord,
  PaymentGatewayPublicConfig,
  PaymentLedgerRecord,
  PaymentMethodId,
  PaymentReconcileResult,
  PaymentSetupChecklist,
  ResolveHeldRefundReservationResponse,
  UnresolvedWebhookRecord,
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
  { id: 'paypal', label: 'PayPal (International Foreign Currencies)', desc: 'PayPal Orders v2 hosted checkout for international non-INR buyers' },
  { id: 'bank_transfer', label: 'Direct Bank Transfer (NEFT / RTGS / SWIFT)', desc: 'Manual UTR / SWIFT verification for bulk & export orders' },
];

function createHeldRefundIdempotencyKey(
  refundId: string,
  action: HeldRefundResolutionAction,
): string {
  let suffix = '';
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    suffix = crypto.randomUUID().slice(0, 12);
  } else if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(6);
    crypto.getRandomValues(buf);
    suffix = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    suffix = Date.now().toString(36);
  }
  return `hr-${refundId.slice(0, 8)}-${action === 'release' ? 'rel' : 'cnf'}-${suffix}`;
}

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
  const [ledgerRows, setLedgerRows] = useState<PaymentLedgerRecord[]>([]);
  const [disputeRows, setDisputeRows] = useState<PaymentDisputeRecord[]>([]);
  const [unresolvedWebhooks, setUnresolvedWebhooks] = useState<UnresolvedWebhookRecord[]>([]);
  const [webhookQueueFilter, setWebhookQueueFilter] = useState<
    'action_required' | 'resolved' | 'all'
  >('action_required');
  const [webhookNotesByKey, setWebhookNotesByKey] = useState<Record<string, string>>({});
  const [webhookBusyKey, setWebhookBusyKey] = useState<string | null>(null);
  const [heldRefunds, setHeldRefunds] = useState<HeldRefundReservationRecord[]>([]);
  const [heldRefundQueueFilter, setHeldRefundQueueFilter] = useState<'held' | 'resolved' | 'all'>('held');
  const [heldRefundLoadError, setHeldRefundLoadError] = useState<string | null>(null);
  const [heldRefundDbRequired, setHeldRefundDbRequired] = useState(false);
  const [heldRefundNotesById, setHeldRefundNotesById] = useState<Record<string, string>>({});
  const [heldRefundGatewayIdById, setHeldRefundGatewayIdById] = useState<Record<string, string>>({});
  const [heldRefundIdemKeys, setHeldRefundIdemKeys] = useState<Record<string, string>>({});
  const [heldRefundBusyId, setHeldRefundBusyId] = useState<string | null>(null);
  const [heldRefundFeedbackById, setHeldRefundFeedbackById] = useState<
    Record<string, ResolveHeldRefundReservationResponse>
  >({});
  const [lastHeldRefundResult, setLastHeldRefundResult] =
    useState<ResolveHeldRefundReservationResponse | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [lastReconcile, setLastReconcile] = useState<PaymentReconcileResult | null>(null);

  const loadChecklist = useCallback(async () => {
    const [chkRes, ledgerRes, disputesRes, webhooksRes, heldRes] = await Promise.all([
      fetchAdminPaymentChecklist(adminToken),
      fetchAdminPaymentsLedger(adminToken, { limit: 20 }),
      fetchAdminDisputes(adminToken, { limit: 20 }),
      fetchAdminUnresolvedWebhooks(adminToken, { queue: webhookQueueFilter, limit: 25 }),
      fetchAdminHeldRefundReservations(adminToken, { queue: heldRefundQueueFilter, limit: 25 }),
    ]);
    if (chkRes) setChecklist(chkRes);
    if (ledgerRes) setLedgerRows(ledgerRes.payments);
    if (disputesRes) setDisputeRows(disputesRes.disputes);
    if (webhooksRes) setUnresolvedWebhooks(webhooksRes.items);
    if (heldRes.ok) {
      setHeldRefunds(heldRes.items);
      setHeldRefundLoadError(null);
      setHeldRefundDbRequired(Boolean(heldRes.dbRequired));
    } else {
      setHeldRefundLoadError(heldRes.error);
    }
  }, [adminToken, webhookQueueFilter, heldRefundQueueFilter]);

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
    const res = await patchAdminGatewaySettings(adminToken, { enabledMethods: nextMethods });
    setSaving(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    onGatewayChange(res.config);
    showToast('Checkout payment methods updated.');
  };

  const handlePreferredProvider = async (
    preferredProvider: 'auto' | 'razorpay' | 'paypal' | 'stripe' | 'cashfree',
  ) => {
    setSaving(true);
    const res = await patchAdminGatewaySettings(adminToken, { preferredProvider });
    setSaving(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    onGatewayChange(res.config);
    showToast(`Preferred payment provider set to ${preferredProvider.toUpperCase()}.`);
  };

  const handleCopy = async (label: string, text: string) => {
    try {
      if (!navigator.clipboard?.writeText) {
        showToast('Clipboard access unavailable — please copy manually.');
        return;
      }
      await navigator.clipboard.writeText(text);
      setCopiedKey(label);
      showToast('Copied URL to clipboard.');
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      showToast('Could not copy automatically — please copy manually.');
    }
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
    const extraParts = [
      typeof res.result.reconciledRefundsCount === 'number'
        ? `${res.result.reconciledRefundsCount} refund(s) reconciled`
        : null,
      typeof res.result.resolvedWebhooksCount === 'number'
        ? `${res.result.resolvedWebhooksCount} webhook(s) replayed`
        : null,
    ].filter(Boolean);
    showToast(
      `Reconciled ${res.result.checkedCount} pending order(s): ${res.result.confirmedPaidCount} confirmed, ${res.result.markedAbandonedCount} closed, ${res.result.releasedReservationsCount} stock holds released${extraParts.length ? `, ${extraParts.join(', ')}` : ''}.`,
    );
  };

  const handleFullRefresh = async () => {
    await Promise.all([onRefresh(), loadChecklist()]);
  };

  const handleRetryWebhook = async (item: UnresolvedWebhookRecord) => {
    const key = `${item.provider}:${item.eventId}`;
    setWebhookBusyKey(key);
    const res = await retryAdminUnresolvedWebhook(adminToken, item.provider, item.eventId);
    setWebhookBusyKey(null);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    showToast(
      res.kind === 'processed'
        ? `Webhook ${item.eventId} replayed cleanly.`
        : `Webhook ${item.eventId} remains unresolved (${res.kind}).`,
    );
    await loadChecklist();
  };

  const handleResolveWebhook = async (
    item: UnresolvedWebhookRecord,
    action: 'mark_resolved' | 'dismiss',
  ) => {
    const key = `${item.provider}:${item.eventId}`;
    const notes = (webhookNotesByKey[key] || '').trim();
    setWebhookBusyKey(key);
    const res = await resolveAdminUnresolvedWebhook(adminToken, item.provider, item.eventId, {
      action,
      resolutionNotes: notes || undefined,
      orderNumber: item.orderNumber || undefined,
    });
    setWebhookBusyKey(null);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    showToast(
      action === 'dismiss'
        ? `Webhook ${item.eventId} dismissed and removed from retry queue.`
        : `Webhook ${item.eventId} marked manually resolved.`,
    );
    setWebhookNotesByKey((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    await loadChecklist();
  };

  const getOrCreateHeldRefundIdempotencyKey = (
    refundId: string,
    action: HeldRefundResolutionAction,
    gatewayRefundId: string,
  ): string => {
    const tupleKey = `${refundId}:${action}:${gatewayRefundId}`;
    const existing = heldRefundIdemKeys[tupleKey];
    if (existing) return existing;
    const created = createHeldRefundIdempotencyKey(refundId, action);
    setHeldRefundIdemKeys((prev) => ({ ...prev, [tupleKey]: created }));
    return created;
  };

  const handleResolveHeldRefund = async (
    item: HeldRefundReservationRecord,
    action: HeldRefundResolutionAction,
  ) => {
    const notes = (heldRefundNotesById[item.refundId] || '').trim();
    const gwId = (heldRefundGatewayIdById[item.refundId] || '').trim();

    if (!notes) {
      const errRes: ResolveHeldRefundReservationResponse = {
        ok: false,
        outcome: 'failed',
        code: 'NOTES_REQUIRED',
        message: 'Resolution notes are required before submitting.',
        idempotentReplay: false,
        refundId: item.refundId,
        orderNumber: item.orderNumber,
        refundStatus: item.status,
        action,
        gatewayRefundId: gwId || null,
        cumulativeRefundedSubunits: 0,
        cumulativeRefundedINR: 0,
        orderPaymentStatus: null,
        auditId: null,
      };
      setHeldRefundFeedbackById((prev) => ({ ...prev, [item.refundId]: errRes }));
      showToast(errRes.message);
      return;
    }

    if (action === 'confirm_processed' && !gwId) {
      const errRes: ResolveHeldRefundReservationResponse = {
        ok: false,
        outcome: 'failed',
        code: 'GATEWAY_REFUND_ID_REQUIRED',
        message: 'Enter the verified gateway refund ID to confirm this refund as processed.',
        idempotentReplay: false,
        refundId: item.refundId,
        orderNumber: item.orderNumber,
        refundStatus: item.status,
        action,
        gatewayRefundId: null,
        cumulativeRefundedSubunits: 0,
        cumulativeRefundedINR: 0,
        orderPaymentStatus: null,
        auditId: null,
      };
      setHeldRefundFeedbackById((prev) => ({ ...prev, [item.refundId]: errRes }));
      showToast(errRes.message);
      return;
    }

    const effectiveGwId = action === 'confirm_processed' ? gwId : '';
    const idempotencyKey = getOrCreateHeldRefundIdempotencyKey(
      item.refundId,
      action,
      effectiveGwId,
    );

    setHeldRefundBusyId(item.refundId);
    const res = await resolveAdminHeldRefundReservation(adminToken, item.refundId, {
      action,
      notes,
      gatewayRefundId: effectiveGwId || undefined,
      idempotencyKey,
    });
    setHeldRefundBusyId(null);
    setHeldRefundFeedbackById((prev) => ({ ...prev, [item.refundId]: res }));
    setLastHeldRefundResult(res);
    showToast(res.message);

    if (res.ok) {
      setHeldRefundNotesById((prev) => {
        const next = { ...prev };
        delete next[item.refundId];
        return next;
      });
      setHeldRefundGatewayIdById((prev) => {
        const next = { ...prev };
        delete next[item.refundId];
        return next;
      });
      await loadChecklist();
    } else if (res.outcome === 'conflict') {
      // Refresh so any newly recorded rejected audit entry is visible immediately
      await loadChecklist();
    }
  };

  const paymentMode = gatewayConfig.paymentMode || (gatewayConfig.mode === 'live' ? 'live' : gatewayConfig.mode === 'test' ? 'test' : 'disabled');
  const paymentEnvironment =
    gatewayConfig.paymentEnvironment ||
    (gatewayConfig.mode === 'live' ? 'live' : gatewayConfig.mode === 'test' ? 'test' : 'disabled');
  const livePaymentsEnabled = Boolean(
    gatewayConfig.livePaymentsEnabled ?? gatewayConfig.mode === 'live',
  );
  const testCheckoutAllowed = Boolean(
    gatewayConfig.testCheckoutAllowed ?? gatewayConfig.mode === 'test',
  );

  const formatProviderEnvBadge = (
    envStatus: 'live' | 'test' | 'invalid' | 'unconfigured' | undefined,
    available: boolean,
  ) => {
    if (available && envStatus === 'live') {
      return { label: 'Live Connected', className: 'bg-[#173F32] text-white' };
    }
    if (available && envStatus === 'test') {
      return {
        label: 'Test Mode',
        className: 'bg-[#FAF2E1] text-[#7A4E0F] border border-[#D7B97F]',
      };
    }
    if (envStatus === 'invalid') {
      return {
        label: 'Invalid Keys',
        className: 'bg-[#FDF2F2] text-[#8F2420] border border-[#F2C6C6]',
      };
    }
    if (envStatus === 'live' || envStatus === 'test') {
      return {
        label: `${envStatus === 'live' ? 'Live' : 'Test'} Blocked`,
        className: 'bg-[#FDF2F2] text-[#8F2420] border border-[#F2C6C6]',
      };
    }
    return {
      label: 'Not Connected',
      className: 'bg-[#F4F0E7] text-[#141914] border border-[#D4CBB9]',
    };
  };

  const providerCards = [
    {
      id: 'razorpay' as const,
      name: 'Razorpay',
      region: 'India UPI, Cards, NetBanking & International Cards',
      configured: gatewayConfig.providers.razorpay.configured,
      environment: gatewayConfig.providers.razorpay.environment,
      configError: gatewayConfig.providers.razorpay.configError || null,
      webhookConfigured: gatewayConfig.providers.razorpay.webhookConfigured,
      publicInfo: gatewayConfig.providers.razorpay.keyId
        ? `Public Key: ${gatewayConfig.providers.razorpay.keyId} (${gatewayConfig.providers.razorpay.environment === 'live' ? 'Live' : 'Test'})`
        : gatewayConfig.providers.razorpay.environment === 'test'
        ? 'Test keys detected (blocked by active PAYMENT_MODE)'
        : gatewayConfig.providers.razorpay.environment === 'live'
        ? 'Live keys detected (blocked by active PAYMENT_MODE)'
        : 'Not connected yet',
      envVars: ['PAYMENT_MODE', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'],
      webhookUrl: `${origin}${gatewayConfig.webhookPaths.razorpay}`,
    },
    {
      id: 'paypal' as const,
      name: 'PayPal',
      region: 'International Foreign Currency Checkout (Non-INR)',
      configured: Boolean(gatewayConfig.providers.paypal?.configured),
      environment: gatewayConfig.providers.paypal?.environment,
      configError: gatewayConfig.providers.paypal?.configError || null,
      webhookConfigured: Boolean(gatewayConfig.providers.paypal?.webhookConfigured),
      publicInfo: gatewayConfig.providers.paypal?.clientId
        ? `Client ID: ${gatewayConfig.providers.paypal.clientId.slice(0, 14)}... (${gatewayConfig.providers.paypal.env})`
        : 'Not connected yet',
      envVars: ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_WEBHOOK_ID', 'PAYPAL_ENV'],
      webhookUrl: `${origin}${gatewayConfig.webhookPaths.paypal || '/api/payments/webhook/paypal'}`,
    },
    {
      id: 'stripe' as const,
      name: 'Stripe',
      region: 'Global Multi-Currency Cards & International Buyers',
      configured: gatewayConfig.providers.stripe.configured,
      environment: gatewayConfig.providers.stripe.environment,
      configError: gatewayConfig.providers.stripe.configError || null,
      webhookConfigured: gatewayConfig.providers.stripe.webhookConfigured,
      publicInfo: gatewayConfig.providers.stripe.publishableKey
        ? `Publishable Key: ${gatewayConfig.providers.stripe.publishableKey.slice(0, 14)}... (${gatewayConfig.providers.stripe.environment === 'live' ? 'Live' : 'Test'})`
        : 'Not connected yet',
      envVars: ['STRIPE_PUBLISHABLE_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
      webhookUrl: `${origin}${gatewayConfig.webhookPaths.stripe}`,
    },
    {
      id: 'cashfree' as const,
      name: 'Cashfree Payments',
      region: 'India UPI, Cards & Corporate NetBanking',
      configured: gatewayConfig.providers.cashfree.configured,
      environment: gatewayConfig.providers.cashfree.environment,
      configError: gatewayConfig.providers.cashfree.configError || null,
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
        { group: 'Core Platform', label: `PAYMENT_MODE Valid (${checklist.paymentMode || paymentMode})`, ok: checklist.checks.paymentModeValid !== false },
        { group: 'Media Storage', label: 'R2 Public Base URL & Bucket Activated', ok: Boolean(checklist.checks.r2Activated) },
        { group: 'Razorpay', label: 'RAZORPAY_KEY_ID', ok: checklist.checks.razorpayKeyId },
        { group: 'Razorpay', label: 'RAZORPAY_KEY_SECRET', ok: checklist.checks.razorpayKeySecret },
        { group: 'Razorpay', label: 'Valid Razorpay Key Prefix', ok: Boolean(checklist.checks.razorpayValidKeyPrefix) },
        { group: 'Razorpay', label: 'Live Razorpay Credentials', ok: Boolean(checklist.checks.razorpayLiveCredentials) },
        { group: 'Razorpay', label: 'RAZORPAY_WEBHOOK_SECRET', ok: checklist.checks.razorpayWebhookSecret },
        { group: 'Razorpay', label: 'RAZORPAY_INTERNATIONAL_ENABLED', ok: Boolean(checklist.checks.razorpayInternationalEnabled) },
        { group: 'PayPal', label: 'PAYPAL_CLIENT_ID', ok: Boolean(checklist.checks.paypalClientId) },
        { group: 'PayPal', label: 'PAYPAL_CLIENT_SECRET', ok: Boolean(checklist.checks.paypalClientSecret) },
        { group: 'PayPal', label: 'PAYPAL_WEBHOOK_ID', ok: Boolean(checklist.checks.paypalWebhookId) },
        { group: 'PayPal', label: 'PAYPAL_ENV=live', ok: Boolean(checklist.checks.paypalLiveMode) },
        { group: 'Stripe', label: 'STRIPE_PUBLISHABLE_KEY', ok: checklist.checks.stripePublishableKey },
        { group: 'Stripe', label: 'STRIPE_SECRET_KEY', ok: checklist.checks.stripeSecretKey },
        { group: 'Stripe', label: 'Matching Stripe Key Pair', ok: Boolean(checklist.checks.stripeValidKeyPair) },
        { group: 'Stripe', label: 'STRIPE_WEBHOOK_SECRET', ok: checklist.checks.stripeWebhookSecret },
        { group: 'Stripe', label: 'STRIPE_INDIA_ELIGIBLE', ok: Boolean(checklist.checks.stripeIndiaEligible) },
        { group: 'Cashfree', label: 'CASHFREE_CLIENT_ID', ok: checklist.checks.cashfreeClientId },
        { group: 'Cashfree', label: 'CASHFREE_CLIENT_SECRET', ok: checklist.checks.cashfreeClientSecret },
        { group: 'Cashfree', label: 'CASHFREE_WEBHOOK_SECRET', ok: checklist.checks.cashfreeWebhookSecret },
        { group: 'Cashfree', label: 'CASHFREE_ENV=production', ok: checklist.checks.cashfreeProductionMode },
      ]
    : [];

  return (
    <div className="space-y-6">
      {/* Honest Non-Live / Misconfigured Banner */}
      {!livePaymentsEnabled && (
        <div
          className={`rounded-xl border px-4 py-3.5 flex items-start gap-3 text-xs ${
            paymentEnvironment === 'misconfigured'
              ? 'border-[#E6A5A3] bg-[#FDF2F2] text-[#7D1E1B]'
              : 'border-[#C4A46A] bg-[#FAF2E1] text-[#4E3611]'
          }`}
        >
          <AlertTriangle
            className={`w-4 h-4 shrink-0 mt-0.5 ${
              paymentEnvironment === 'misconfigured' ? 'text-[#8F2420]' : 'text-[#8A5A12]'
            }`}
          />
          <div>
            <p className="font-bold text-[#141914]">
              {paymentEnvironment === 'misconfigured'
                ? `Payment Configuration Mismatch (PAYMENT_MODE=${paymentMode})`
                : testCheckoutAllowed
                ? `Test Checkout Mode Active (${gatewayConfig.activeProvider.toUpperCase()} Test Credentials)`
                : 'Online Payments Disabled — Real Customer Payments Not Active'}
            </p>
            <p className="mt-0.5 leading-relaxed">
              {gatewayConfig.configError
                ? gatewayConfig.configError
                : testCheckoutAllowed
                ? 'Test gateway credentials are active in this non-production environment. Real customer payments are not enabled until PAYMENT_MODE=live is configured with verified live credentials.'
                : 'No live payment gateway is active. Shoppers can still place Cash on Delivery and Bank Transfer orders while online checkout remains disabled.'}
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
                  livePaymentsEnabled
                    ? 'bg-[#173F32] text-white'
                    : paymentEnvironment === 'misconfigured'
                    ? 'bg-[#FDF2F2] text-[#8F2420] border border-[#E6A5A3]'
                    : testCheckoutAllowed
                    ? 'bg-[#FAF2E1] text-[#7A4E0F] border border-[#D7B97F]'
                    : 'bg-[#EFE8D8] text-[#141914] border border-[#CFC4AE]'
                }`}
              >
                {livePaymentsEnabled
                  ? `Live: ${gatewayConfig.activeProvider}`
                  : paymentEnvironment === 'misconfigured'
                  ? 'Misconfigured'
                  : testCheckoutAllowed
                  ? `Test Mode: ${gatewayConfig.activeProvider}`
                  : 'Disabled'}
              </span>
              <span className="px-2 py-0.5 rounded bg-[#F8F6F1] border border-[#D4CBB9] text-[10.5px] font-bold uppercase text-[#2E352D]">
                PAYMENT_MODE: {paymentMode}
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
              Cloudflare Cron runs every 15 minutes to check stuck pending online orders (&gt;15 min old) against Razorpay/PayPal/Stripe/Cashfree, confirm captured payments, reconcile unknown/pending refunds, replay delayed unresolved webhooks, mark abandoned sessions (&gt;60 min), and release expired stock holds.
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
                {(typeof lastReconcile.reconciledRefundsCount === 'number' ||
                  typeof lastReconcile.resolvedWebhooksCount === 'number') && (
                  <p className="text-[#2E352D]">
                    Refunds Reconciled:{' '}
                    <strong>{lastReconcile.reconciledRefundsCount ?? 0}</strong> · Webhooks
                    Resolved: <strong>{lastReconcile.resolvedWebhooksCount ?? 0}</strong>
                  </p>
                )}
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
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {providerCards.map((p) => {
          const badge = formatProviderEnvBadge(p.environment, p.configured);
          return (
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
                className={`px-2 py-0.5 rounded text-[10.5px] font-bold uppercase shrink-0 ${badge.className}`}
              >
                {badge.label}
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
              {p.configError && (
                <p className="text-[#8F2420] font-medium pt-1">{p.configError}</p>
              )}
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
          );
        })}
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
            {(['auto', 'razorpay', 'paypal', 'stripe', 'cashfree'] as const).map((prov) => {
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

      {/* Gateway Payment Ledger & Disputes Monitor */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#EFEAE0] flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#141914]">Recent Payment Ledger</h3>
              <p className="text-[11px] text-[#2E352D]">
                Gateway attempts, currency minor units, refunds, and reconciliation status
              </p>
            </div>
            <span className="text-[11px] font-bold text-[#173F32]">
              {ledgerRows.length} recent
            </span>
          </div>
          {ledgerRows.length === 0 ? (
            <div className="p-6 text-xs text-[#2E352D] text-center">
              No payment ledger entries recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#FAF8F4] border-b border-[#EFEAE0] text-[#141914]">
                  <tr>
                    <th className="py-2 px-3 font-bold">Order</th>
                    <th className="py-2 px-3 font-bold">Provider</th>
                    <th className="py-2 px-3 font-bold text-right">Amount</th>
                    <th className="py-2 px-3 font-bold">Status</th>
                    <th className="py-2 px-3 font-bold">Refund</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFEAE0]">
                  {ledgerRows.map((row) => {
                    const curr = normalizeCurrencyCode(row.providerCurrency || row.currency, 'INR');
                    return (
                      <tr key={row.id} className="hover:bg-[#FAF8F4]/70">
                        <td className="py-2 px-3 font-mono font-semibold text-[#173F32]">
                          {row.orderNumber}
                        </td>
                        <td className="py-2 px-3 uppercase font-semibold text-[#141914]">
                          {row.provider}
                        </td>
                        <td className="py-2 px-3 text-right font-bold tabular-nums text-[#141914]">
                          {formatCurrencyMinorUnits(row.amountSubunits, curr)}
                        </td>
                        <td className="py-2 px-3 uppercase text-[11px] font-semibold">
                          {row.status}
                        </td>
                        <td className="py-2 px-3 text-[11px] text-[#2E352D]">
                          {row.refundedAmountSubunits > 0
                            ? `${formatCurrencyMinorUnits(row.refundedAmountSubunits, curr)} (${row.refundStatus})`
                            : row.refundStatus}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#EFEAE0] flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#141914]">Chargebacks &amp; Disputes</h3>
              <p className="text-[11px] text-[#2E352D]">
                Gateway disputes synchronized from provider webhooks
              </p>
            </div>
            <span className="text-[11px] font-bold text-[#8F2420]">
              {disputeRows.length} total
            </span>
          </div>
          {disputeRows.length === 0 ? (
            <div className="p-6 text-xs text-[#2E352D] text-center">
              No payment disputes recorded.
            </div>
          ) : (
            <div className="divide-y divide-[#EFEAE0]">
              {disputeRows.map((d) => {
                const curr = normalizeCurrencyCode(d.currency, 'INR');
                return (
                  <div key={d.id} className="p-3.5 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-[#141914]">
                        {d.orderNumber || d.providerDisputeId}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-red-50 border border-red-200 text-red-900 text-[10.5px] font-bold uppercase">
                        {d.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <p className="text-[#2E352D] tabular-nums">
                      {d.provider.toUpperCase()} · {formatCurrencyMinorUnits(d.amountSubunits, curr)}
                      {d.reasonCode ? ` · ${d.reasonCode}` : ''}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Held Refund Reservations Review & Resolution Queue */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#EFEAE0] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#141914]">Held Refund Reservations</h3>
            <p className="text-[11px] text-[#2E352D] mt-0.5">
              Refund reservations held for manual review after gateway refund-ID collisions. Held amounts stay reserved until explicitly released or confirmed processed with a verified gateway refund ID.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'held', label: 'Held for Review' },
                { id: 'resolved', label: 'Resolved' },
                { id: 'all', label: 'All' },
              ] as const
            ).map((tab) => {
              const active = heldRefundQueueFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setHeldRefundQueueFilter(tab.id)}
                  className={`h-8 px-3 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#173F32] text-white'
                      : 'bg-[#F8F6F1] border border-[#D4CBB9] text-[#141914] hover:border-[#173F32]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {heldRefundLoadError && (
          <div
            role="alert"
            className="mx-5 my-4 p-3 rounded-lg bg-[#FDF5F5] border border-[#EBCBCB] text-xs text-[#8F2420] flex flex-wrap items-center justify-between gap-2"
          >
            <span>{heldRefundLoadError}</span>
            <button
              type="button"
              onClick={() => void loadChecklist()}
              className="h-7 px-2.5 rounded border border-[#8F2420] text-[11px] font-bold hover:bg-[#8F2420] hover:text-white cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {heldRefundDbRequired && !heldRefundLoadError && (
          <div className="mx-5 my-4 p-3 rounded-lg bg-[#FAF2E1] border border-[#C4A46A] text-xs text-[#4E3611]">
            Authoritative Supabase database connection is not configured in this environment. Held refund resolution requires PostgreSQL.
          </div>
        )}

        {lastHeldRefundResult && (
          <div
            role="status"
            data-testid="held-refund-last-result"
            className={`mx-5 mt-4 p-3 rounded-lg text-xs border flex flex-wrap items-center justify-between gap-2 ${
              lastHeldRefundResult.outcome === 'resolved' ||
              lastHeldRefundResult.outcome === 'already_resolved'
                ? 'bg-[#EDF3EF] border-[#173F32]/30 text-[#173F32]'
                : lastHeldRefundResult.outcome === 'conflict'
                  ? 'bg-[#FAF2E1] border-[#C4A46A] text-[#4E3611]'
                  : 'bg-[#FDF5F5] border-[#EBCBCB] text-[#8F2420]'
            }`}
          >
            <span>
              <strong className="uppercase mr-1.5">
                {lastHeldRefundResult.outcome === 'already_resolved'
                  ? 'Already Resolved'
                  : lastHeldRefundResult.outcome === 'resolved'
                    ? 'Resolved'
                    : lastHeldRefundResult.outcome === 'conflict'
                      ? `Conflict (${lastHeldRefundResult.code})`
                      : `Failed (${lastHeldRefundResult.code})`}
                :
              </strong>
              {lastHeldRefundResult.message}
              {lastHeldRefundResult.orderNumber ? ` (${lastHeldRefundResult.orderNumber})` : ''}
            </span>
            <button
              type="button"
              onClick={() => setLastHeldRefundResult(null)}
              className="text-[11px] font-bold underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {!heldRefundLoadError && heldRefunds.length === 0 ? (
          <div className="p-6 text-xs text-[#2E352D] text-center">
            No {heldRefundQueueFilter === 'resolved' ? 'resolved' : heldRefundQueueFilter === 'all' ? '' : 'held '}refund reservations in this queue.
          </div>
        ) : (
          <div className="divide-y divide-[#EFEAE0]">
            {heldRefunds.map((item) => {
              const curr = normalizeCurrencyCode(item.refundCurrency, 'INR');
              const isBusy = heldRefundBusyId === item.refundId;
              const isHeld = item.heldForReview && item.status === 'unknown';
              const feedback = heldRefundFeedbackById[item.refundId];

              return (
                <div key={item.refundId} className="p-4 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-[#F4F0E7] border border-[#D4CBB9] text-[10.5px] font-bold uppercase text-[#141914]">
                          {item.provider}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-[#EDF3EF] border border-[#173F32]/25 text-[10.5px] font-mono font-bold text-[#173F32]">
                          {item.orderNumber}
                        </span>
                        <span className="font-mono text-[11px] text-[#2E352D] break-all">
                          {item.refundId}
                        </span>
                        <span className="font-bold text-[#141914] tabular-nums">
                          {formatCurrencyMinorUnits(item.refundAmountSubunits, curr)}
                          {curr !== 'INR' ? ` (₹${item.amountINR.toFixed(2)})` : ''}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#2E352D]">
                        <span>
                          Status:{' '}
                          <strong className="uppercase text-[#141914]">{item.status}</strong>
                        </span>
                        {isHeld && (
                          <span className="px-2 py-0.5 rounded bg-[#FAF2E1] border border-[#C4A46A] text-[#4E3611] font-bold uppercase text-[10px]">
                            HELD FOR REVIEW
                          </span>
                        )}
                        {item.conflictCode && (
                          <span className="px-2 py-0.5 rounded bg-[#FDF5F5] border border-[#EBCBCB] text-[#8F2420] font-bold uppercase text-[10px]">
                            {item.conflictCode}
                          </span>
                        )}
                        {item.gatewayRefundId && (
                          <span className="font-mono text-[#141914]">
                            Gateway ID: <strong>{item.gatewayRefundId}</strong>
                          </span>
                        )}
                        {item.claimedGatewayRefundId && !item.gatewayRefundId && (
                          <span className="font-mono text-[#2E352D]">
                            Claimed ID: <strong>{item.claimedGatewayRefundId}</strong>
                          </span>
                        )}
                        {item.owningOrderNumber && (
                          <span>
                            Owning order:{' '}
                            <strong className="font-mono text-[#141914]">
                              {item.owningOrderNumber}
                            </strong>
                          </span>
                        )}
                      </div>

                      {item.errorMessage && (
                        <p className="text-[11.5px] text-[#8F2420] bg-[#FDF5F5] border border-[#EBCBCB] rounded px-2.5 py-1.5 break-words">
                          {item.errorMessage}
                        </p>
                      )}
                    </div>
                  </div>

                  {feedback && (
                    <div
                      role="status"
                      className={`rounded px-3 py-2 text-[11.5px] border ${
                        feedback.outcome === 'resolved' || feedback.outcome === 'already_resolved'
                          ? 'bg-[#EDF3EF] border-[#173F32]/30 text-[#173F32]'
                          : feedback.outcome === 'conflict'
                            ? 'bg-[#FAF2E1] border-[#C4A46A] text-[#4E3611]'
                            : 'bg-[#FDF5F5] border-[#EBCBCB] text-[#8F2420]'
                      }`}
                    >
                      <strong className="uppercase mr-1.5">
                        {feedback.outcome === 'already_resolved'
                          ? 'Already Resolved'
                          : feedback.outcome === 'resolved'
                            ? 'Resolved'
                            : feedback.outcome === 'conflict'
                              ? `Conflict (${feedback.code})`
                              : `Failed (${feedback.code})`}
                        :
                      </strong>
                      {feedback.message}
                    </div>
                  )}

                  {isHeld && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        aria-label={`Resolution notes for ${item.orderNumber}`}
                        placeholder="Required resolution notes (e.g. verified in Razorpay dashboard)..."
                        value={heldRefundNotesById[item.refundId] || ''}
                        onChange={(e) =>
                          setHeldRefundNotesById((prev) => ({
                            ...prev,
                            [item.refundId]: e.target.value,
                          }))
                        }
                        className="w-full sm:w-auto sm:flex-1 sm:min-w-[220px] h-8 px-2.5 rounded-md bg-[#FAF8F4] border border-[#D4CBB9] text-[11.5px] text-[#141914]"
                      />
                      <input
                        type="text"
                        aria-label={`Gateway refund ID for ${item.orderNumber}`}
                        placeholder="Verified gateway refund ID (for Confirm Processed)"
                        value={heldRefundGatewayIdById[item.refundId] || ''}
                        onChange={(e) =>
                          setHeldRefundGatewayIdById((prev) => ({
                            ...prev,
                            [item.refundId]: e.target.value,
                          }))
                        }
                        className="w-full sm:w-[240px] h-8 px-2.5 rounded-md bg-[#FAF8F4] border border-[#D4CBB9] text-[11.5px] font-mono text-[#141914]"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleResolveHeldRefund(item, 'release')}
                        className="h-8 px-3 rounded-md border border-[#C9BFA9] bg-[#F8F6F1] hover:border-[#8F2420] hover:text-[#8F2420] text-[#141914] text-[11px] font-bold cursor-pointer disabled:opacity-50"
                      >
                        Release Hold
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleResolveHeldRefund(item, 'confirm_processed')}
                        className="h-8 px-3 rounded-md bg-[#173F32] hover:bg-[#102B24] text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                      >
                        Confirm Processed
                      </button>
                    </div>
                  )}

                  {(item.auditHistory.length > 0 || item.resolution) && (
                    <div className="pt-1.5 border-t border-[#F4F0E7] space-y-1.5">
                      <p className="text-[10.5px] font-bold uppercase tracking-wide text-[#2E352D]">
                        Resolution History
                      </p>
                      {item.auditHistory.length > 0 ? (
                        <div className="space-y-1">
                          {item.auditHistory.map((ev) => (
                            <div
                              key={ev.id}
                              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#2E352D] bg-[#FAF8F4] border border-[#EFEAE0] rounded px-2.5 py-1.5"
                            >
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  ev.outcome === 'resolved'
                                    ? 'bg-[#EDF3EF] text-[#173F32]'
                                    : 'bg-[#FDF5F5] text-[#8F2420]'
                                }`}
                              >
                                {ev.outcome} · {ev.outcomeCode}
                              </span>
                              <span className="font-bold text-[#141914] uppercase">
                                {ev.action}
                              </span>
                              <span>by {ev.actorRole}</span>
                              {ev.gatewayRefundId && (
                                <span className="font-mono text-[#141914]">
                                  ID: {ev.gatewayRefundId}
                                </span>
                              )}
                              <span className="text-[#141914]">— {ev.notes}</span>
                              {ev.createdAt && (
                                <span className="ml-auto text-[10px] text-[#5C665B]">
                                  {new Date(ev.createdAt).toLocaleString()}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : item.resolution ? (
                        <div className="text-[11px] text-[#2E352D] bg-[#FAF8F4] border border-[#EFEAE0] rounded px-2.5 py-1.5">
                          <strong className="uppercase text-[#173F32]">
                            {item.resolution.action}
                          </strong>
                          {item.resolution.notes ? ` — ${item.resolution.notes}` : ''}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Quarantined & Unresolved Webhook Review Queue */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#EFEAE0] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#141914]">
              Quarantined &amp; Unresolved Webhook Review Queue
            </h3>
            <p className="text-[11px] text-[#2E352D] mt-0.5">
              Malicious, malformed, cross-order refund conflict, currency mismatch, or review-flagged webhook events isolated from automatic cron replay until verified by an administrator.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'action_required', label: 'Action Required' },
                { id: 'resolved', label: 'Resolved' },
                { id: 'all', label: 'All' },
              ] as const
            ).map((tab) => {
              const active = webhookQueueFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setWebhookQueueFilter(tab.id)}
                  className={`h-8 px-3 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#173F32] text-white'
                      : 'bg-[#F8F6F1] border border-[#D4CBB9] text-[#141914] hover:border-[#173F32]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {unresolvedWebhooks.length === 0 ? (
          <div className="p-6 text-xs text-[#2E352D] text-center">
            No {webhookQueueFilter === 'resolved' ? 'resolved' : webhookQueueFilter === 'all' ? '' : 'unresolved or quarantined '}webhook events in this queue.
          </div>
        ) : (
          <div className="divide-y divide-[#EFEAE0]">
            {unresolvedWebhooks.map((item) => {
              const rowKey = `${item.provider}:${item.eventId}`;
              const isBusy = webhookBusyKey === rowKey;
              const isResolved = Boolean(item.resolvedAt || item.status === 'processed');
              return (
                <div key={rowKey} className="p-4 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-[#F4F0E7] border border-[#D4CBB9] text-[10.5px] font-bold uppercase text-[#141914]">
                          {item.provider}
                        </span>
                        <span className="font-mono font-bold text-[#141914] break-all">
                          {item.eventId}
                        </span>
                        {item.eventType && (
                          <span className="text-[11px] text-[#2E352D] font-mono">
                            ({item.eventType})
                          </span>
                        )}
                        {item.orderNumber && (
                          <span className="px-2 py-0.5 rounded bg-[#EDF3EF] border border-[#173F32]/25 text-[10.5px] font-mono font-bold text-[#173F32]">
                            {item.orderNumber}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#2E352D]">
                        <span>
                          Status: <strong className="uppercase text-[#141914]">{item.status}</strong>
                        </span>
                        <span>·</span>
                        <span>
                          Attempts: <strong className="text-[#141914]">{item.attemptCount}</strong>
                        </span>
                        {item.reviewRequired && (
                          <>
                            <span>·</span>
                            <span className="px-2 py-0.5 rounded bg-[#FAF2E1] border border-[#C4A46A] text-[#4E3611] font-bold uppercase text-[10px]">
                              {item.quarantineReason || 'REVIEW_REQUIRED'}
                            </span>
                          </>
                        )}
                        {item.resolvedAction && (
                          <>
                            <span>·</span>
                            <span className="px-2 py-0.5 rounded bg-[#EDF3EF] border border-[#173F32]/30 text-[#173F32] font-bold uppercase text-[10px]">
                              {item.resolvedAction}
                            </span>
                          </>
                        )}
                      </div>
                      {item.lastError && (
                        <p className="text-[11.5px] text-[#8F2420] bg-[#FDF5F5] border border-[#EBCBCB] rounded px-2.5 py-1.5 break-words">
                          {item.lastError}
                        </p>
                      )}
                      {item.resolutionNotes && (
                        <p className="text-[11px] text-[#2E352D]">
                          <strong>Resolution note:</strong> {item.resolutionNotes}
                        </p>
                      )}
                    </div>
                  </div>

                  {!isResolved && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        placeholder="Optional resolution notes (e.g. verified in Razorpay dashboard)..."
                        value={webhookNotesByKey[rowKey] || ''}
                        onChange={(e) =>
                          setWebhookNotesByKey((prev) => ({ ...prev, [rowKey]: e.target.value }))
                        }
                        className="w-full sm:w-auto sm:flex-1 sm:min-w-[220px] h-8 px-2.5 rounded-md bg-[#FAF8F4] border border-[#D4CBB9] text-[11.5px] text-[#141914]"
                      />
                      <button
                        type="button"
                        disabled={isBusy || !item.hasPayload}
                        onClick={() => handleRetryWebhook(item)}
                        className="h-8 px-3 rounded-md border border-[#173F32] text-[#173F32] hover:bg-[#EDF3EF] text-[11px] font-bold cursor-pointer disabled:opacity-50"
                      >
                        Retry Replay
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleResolveWebhook(item, 'mark_resolved')}
                        className="h-8 px-3 rounded-md bg-[#173F32] hover:bg-[#102B24] text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                      >
                        Mark Resolved
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleResolveWebhook(item, 'dismiss')}
                        className="h-8 px-3 rounded-md border border-[#C9BFA9] bg-[#F8F6F1] hover:border-[#8F2420] hover:text-[#8F2420] text-[#141914] text-[11px] font-bold cursor-pointer disabled:opacity-50"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
