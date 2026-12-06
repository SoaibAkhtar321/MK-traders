'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BellOff,
  CheckCircle2,
  Loader2,
  Smartphone,
  Trash2,
} from 'lucide-react';
import {
  DEFAULT_ADMIN_PUSH_PREFERENCES,
  DEFAULT_CUSTOMER_PUSH_PREFERENCES,
  detectWebPushSupport,
  disableAllPushDevices,
  disablePushOnCurrentDevice,
  enablePushForCurrentDevice,
  fetchPublicPushConfig,
  fetchPushPreferences,
  fetchServerPushSubscriptions,
  getCurrentBrowserPushSubscription,
  getPendingPushRelinquishment,
  removePushSubscriptionById,
  retryPendingPushRelinquishment,
  syncRenewedPushSubscription,
  updatePushPreferences,
  type AdminPushPreferences,
  type BrowserPushSupportState,
  type CustomerPushPreferences,
  type PendingPushRelinquishment,
  type PushPreferencesMap,
  type PushRoleScope,
  type ServerPushSubscriptionSummary,
} from '../services/pushNotifications';

import { useOptionalAuth } from '../context/AuthContext';

interface PushNotificationsCardProps {
  roleScope: PushRoleScope;
  accessToken: string | null;
  userId?: string | null;
  id?: string;
}

export function PushNotificationsCard({
  roleScope,
  accessToken,
  userId,
  id,
}: PushNotificationsCardProps) {
  const optionalAuth = useOptionalAuth();
  const effectiveUserId =
    userId ?? optionalAuth?.profile?.id ?? optionalAuth?.session?.user?.id ?? null;
  const [support, setSupport] = useState<BrowserPushSupportState>(() => ({
    supported: true,
    secureContext: true,
    permission: 'default',
    requiresIosHomeScreen: false,
  }));
  const [serverEnabled, setServerEnabled] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(false);
  const [mutating, setMutating] = useState<boolean>(false);
  const [localEndpoint, setLocalEndpoint] = useState<string | null>(null);
  const [subscriptions, setSubscriptions] = useState<ServerPushSubscriptionSummary[]>([]);
  const [preferences, setPreferences] = useState<PushPreferencesMap>(() =>
    roleScope === 'admin'
      ? { ...DEFAULT_ADMIN_PUSH_PREFERENCES }
      : { ...DEFAULT_CUSTOMER_PUSH_PREFERENCES },
  );
  const [savingPrefs, setSavingPrefs] = useState<boolean>(false);
  const [retryingCleanup, setRetryingCleanup] = useState<boolean>(false);
  const [pendingCleanup, setPendingCleanup] = useState<PendingPushRelinquishment | null>(() =>
    getPendingPushRelinquishment(),
  );
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );

  const loadState = useCallback(async () => {
    const browserState = detectWebPushSupport();
    setSupport(browserState);
    setPendingCleanup(getPendingPushRelinquishment());

    const [pubConfig, localSub] = await Promise.all([
      fetchPublicPushConfig(),
      getCurrentBrowserPushSubscription(),
    ]);
    setLocalEndpoint(localSub?.endpoint || null);
    setServerEnabled(pubConfig.enabled);

    if (!accessToken) {
      setSubscriptions([]);
      setPreferences(
        roleScope === 'admin'
          ? { ...DEFAULT_ADMIN_PUSH_PREFERENCES }
          : { ...DEFAULT_CUSTOMER_PUSH_PREFERENCES },
      );
      return;
    }

    setLoading(true);
    const [serverRes, prefRes] = await Promise.all([
      fetchServerPushSubscriptions(accessToken, roleScope),
      fetchPushPreferences(accessToken, roleScope),
    ]);
    setLoading(false);

    if (prefRes.ok) {
      setPreferences(prefRes.preferences);
    }

    if (serverRes.ok) {
      setServerEnabled(serverRes.enabled);
      setSubscriptions(serverRes.subscriptions);
    } else if (serverRes.error) {
      setFeedback({ type: 'error', text: serverRes.error });
    }
  }, [accessToken, roleScope]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  useEffect(() => {
    if (!accessToken || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data as
        | {
            type?: string;
            oldEndpoint?: string | null;
            subscription?: { endpoint: string; keys: { p256dh: string; auth: string } };
          }
        | undefined;
      if (data?.type !== 'MK_PUSH_SUBSCRIPTION_CHANGED' || !data.subscription) return;
      void syncRenewedPushSubscription({
        accessToken,
        roleScope,
        oldEndpoint: data.oldEndpoint,
        subscription: data.subscription,
      }).then((res) => {
        if (res.ok) void loadState();
      });
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, [accessToken, roleScope, loadState]);

  const handleTogglePreference = async (key: string) => {
    if (!accessToken || savingPrefs) return;
    const prev = preferences;
    const next = {
      ...preferences,
      [key]: !(preferences as unknown as Record<string, boolean>)[key],
    } as PushPreferencesMap;
    setPreferences(next);
    setSavingPrefs(true);
    setFeedback(null);
    const res = await updatePushPreferences(accessToken, roleScope, next);
    setSavingPrefs(false);
    if (!res.ok) {
      setPreferences(prev);
      setFeedback({ type: 'error', text: res.error || 'Could not update notification preferences.' });
      return;
    }
    if (res.preferences) {
      setPreferences(res.preferences);
    }
    setFeedback({ type: 'success', text: 'Notification preferences saved.' });
  };

  const isCurrentDeviceRegistered = Boolean(
    localEndpoint && subscriptions.some((s) => s.endpoint === localEndpoint && s.isActive),
  );

  const handleEnable = async () => {
    if (!accessToken) return;
    setFeedback(null);
    setMutating(true);
    const res = await enablePushForCurrentDevice({
      accessToken,
      roleScope,
      userId: effectiveUserId,
    });
    setMutating(false);

    setSupport(detectWebPushSupport());
    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error });
      return;
    }

    setLocalEndpoint(res.endpoint);
    setFeedback({
      type: 'success',
      text:
        roleScope === 'admin'
          ? 'Admin alert notifications are now enabled on this device.'
          : 'Order update notifications are now enabled on this device.',
    });
    await loadState();
  };

  const handleDisableThisDevice = async () => {
    if (!accessToken) return;
    setFeedback(null);
    setMutating(true);
    const res = await disablePushOnCurrentDevice({
      accessToken,
      roleScope,
      fallbackEndpoint: localEndpoint,
    });
    setMutating(false);

    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error || 'Could not disable notifications.' });
      return;
    }
    if (res.localUnsubscribed) {
      setLocalEndpoint(null);
    }
    setFeedback({ type: 'success', text: 'Push notifications disabled for this browser.' });
    await loadState();
  };

  const handleRemoveDevice = async (sub: ServerPushSubscriptionSummary) => {
    if (!accessToken) return;
    setFeedback(null);
    setMutating(true);
    const res = await removePushSubscriptionById({
      accessToken,
      roleScope,
      subscriptionId: sub.id,
      endpointToUnsubscribeLocally: sub.endpoint,
    });
    setMutating(false);

    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error || 'Could not remove device.' });
      return;
    }
    if (res.localUnsubscribed && localEndpoint && localEndpoint === sub.endpoint) {
      setLocalEndpoint(null);
    }
    setFeedback({ type: 'success', text: `Removed "${sub.deviceLabel}" from notifications.` });
    await loadState();
  };

  const handleDisableAll = async () => {
    if (!accessToken) return;
    setFeedback(null);
    setMutating(true);
    const res = await disableAllPushDevices({ accessToken, roleScope });
    setMutating(false);

    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error || 'Could not disable all devices.' });
      return;
    }
    if (res.localUnsubscribed) {
      setLocalEndpoint(null);
    }
    setFeedback({ type: 'success', text: 'Push notifications disabled across all devices.' });
    await loadState();
  };

  const handleRetryPushCleanup = async () => {
    if (!accessToken || retryingCleanup) return;
    setFeedback(null);
    setRetryingCleanup(true);
    try {
      let ok = false;
      let errText: string | undefined;
      if (optionalAuth?.retryPushCleanup) {
        ok = await optionalAuth.retryPushCleanup();
        if (!ok) {
          errText =
            getPendingPushRelinquishment()?.lastError ||
            'Could not complete server cleanup for the previous account. Please try again.';
        }
      } else {
        const res = await retryPendingPushRelinquishment({ accessToken });
        ok = res.ok;
        errText = res.error;
      }
      setPendingCleanup(getPendingPushRelinquishment());
      if (ok) {
        setFeedback({
          type: 'success',
          text: 'Previous account push notification cleanup completed on the server.',
        });
        await loadState();
      } else {
        setFeedback({
          type: 'error',
          text:
            errText ||
            'Could not complete server cleanup for the previous account. Please try again.',
        });
      }
    } finally {
      setRetryingCleanup(false);
    }
  };

  const cleanupAlertMessage =
    optionalAuth?.pushCleanupError ||
    (pendingCleanup
      ? pendingCleanup.lastError ||
        'Previous account push notification cleanup did not complete on the server. Retry cleanup to ensure the prior account is detached from this browser.'
      : null);

  const heading =
    roleScope === 'admin'
      ? 'Admin Browser Push Alerts'
      : 'Order & Delivery Browser Notifications';
  const description =
    roleScope === 'admin'
      ? 'Receive real-time browser notifications when new orders arrive, customers upload bank-transfer proofs, or payment failures and disputes require attention.'
      : 'Opt in on any signed-in browser to receive instant updates when your order is confirmed, packed, shipped, delivered, cancelled, or refunded.';

  return (
    <div
      id={id}
      className="rounded-xl border border-[#DED6C6] bg-[#FAF8F3] p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 max-w-2xl">
          <div className="flex flex-wrap items-center gap-2">
            <Bell className="w-4 h-4 text-[#173F32]" />
            <h3 className="font-serif text-lg font-semibold text-[#141914]">{heading}</h3>
            {isCurrentDeviceRegistered ? (
              <span className="px-2 py-0.5 rounded bg-[#EFF7F1] border border-[#C6E2CE] text-[#173F32] text-[10.5px] font-bold">
                Enabled on This Device
              </span>
            ) : (
              <span className="px-2 py-0.5 rounded bg-white border border-[#DED6C6] text-[#2E352D] text-[10.5px] font-semibold">
                {support.permission === 'denied' ? 'Blocked in Browser' : 'Off on This Device'}
              </span>
            )}
          </div>
          <p className="text-xs text-[#2E352D] leading-relaxed">{description}</p>
        </div>

        {accessToken && serverEnabled && support.supported && support.permission !== 'denied' && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isCurrentDeviceRegistered ? (
              <button
                type="button"
                onClick={handleDisableThisDevice}
                disabled={mutating}
                className="h-9 px-3.5 rounded-lg border border-[#D4CBB8] bg-white hover:border-[#8F2420] hover:text-[#8F2420] text-[#141914] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {mutating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <BellOff className="w-3.5 h-3.5" />
                )}
                <span>Disable on This Device</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleEnable}
                disabled={mutating}
                className="h-9 px-4 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {mutating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Bell className="w-3.5 h-3.5 text-[#F0D89B]" />
                )}
                <span>Enable Push Notifications</span>
              </button>
            )}
          </div>
        )}
      </div>

      {!support.supported && support.reason && (
        <div className="p-3 rounded-lg bg-white border border-[#DED6C6] text-xs text-[#2E352D] flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-[#8B6829] shrink-0 mt-0.5" />
          <span>{support.reason}</span>
        </div>
      )}

      {support.supported && support.permission === 'denied' && (
        <div className="p-3 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#8F2420] flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            {support.isEmbeddedIframe
              ? 'Browser notifications cannot be requested inside an embedded preview frame. Open MK Traders in a standalone browser tab to enable notifications.'
              : 'Notifications are currently blocked for this site in your browser settings. To turn them on, open the site permissions icon in your browser address bar, set Notifications to "Allow", and reload this page.'}
          </span>
        </div>
      )}

      {support.supported && !serverEnabled && (
        <div className="p-3 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            Browser push delivery is awaiting server VAPID key configuration. Email notifications continue working normally.
          </span>
        </div>
      )}

      {cleanupAlertMessage && (
        <div
          role="alert"
          data-testid="push-cleanup-alert"
          className="p-3 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B] flex flex-wrap items-start justify-between gap-2.5"
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-semibold">Previous account notification cleanup incomplete</p>
              <p className="text-[#7F1D1D]">{cleanupAlertMessage}</p>
            </div>
          </div>
          {accessToken && (
            <button
              type="button"
              onClick={() => void handleRetryPushCleanup()}
              disabled={retryingCleanup}
              className="h-8 px-3 rounded-lg border border-[#D89A9A] bg-white hover:bg-[#FFF5F5] text-[#8F2420] text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 shrink-0"
            >
              {retryingCleanup && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{retryingCleanup ? 'Retrying...' : 'Retry Cleanup'}</span>
            </button>
          )}
        </div>
      )}

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`p-3 rounded-lg text-xs flex items-start gap-2 ${
            feedback.type === 'success'
              ? 'bg-[#EFF7F1] border border-[#C6E2CE] text-[#173F32]'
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

      {accessToken && (
        <div className="space-y-2.5 pt-1">
          <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#6B4C1A]">
            Notification Preferences
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(roleScope === 'admin'
              ? [
                  {
                    key: 'newOrders',
                    label: 'New Customer Orders',
                    hint: 'Alerts when new retail or export orders are placed',
                    checked: (preferences as AdminPushPreferences).newOrders,
                  },
                  {
                    key: 'enquiriesAndQuotes',
                    label: 'Bulk, Export & Quote Enquiries',
                    hint: 'Alerts for wholesale, international, and quotation requests',
                    checked: (preferences as AdminPushPreferences).enquiriesAndQuotes,
                  },
                  {
                    key: 'paymentsAndDisputes',
                    label: 'Payments, Proofs & Disputes',
                    hint: 'Bank proofs, manual verifications, failures, disputes & refunds',
                    checked: (preferences as AdminPushPreferences).paymentsAndDisputes,
                  },
                  {
                    key: 'inventoryAlerts',
                    label: 'Low-Stock Inventory Alerts',
                    hint: 'Alerts when product stock crosses its low-stock threshold',
                    checked: (preferences as AdminPushPreferences).inventoryAlerts,
                  },
                ]
              : [
                  {
                    key: 'orderUpdates',
                    label: 'Order Status Updates',
                    hint: 'Order placement, acceptance, preparation & cancellations',
                    checked: (preferences as CustomerPushPreferences).orderUpdates,
                  },
                  {
                    key: 'paymentAlerts',
                    label: 'Payments & Refunds',
                    hint: 'Verified payment confirmations, payment issues & refund updates',
                    checked: (preferences as CustomerPushPreferences).paymentAlerts,
                  },
                  {
                    key: 'shippingUpdates',
                    label: 'Shipping & Delivery Updates',
                    hint: 'Dispatched, out-for-delivery & delivered milestones',
                    checked: (preferences as CustomerPushPreferences).shippingUpdates,
                  },
                ]
            ).map((item) => (
              <label
                key={item.key}
                className="flex items-start gap-2.5 px-3 py-2.5 rounded-lg bg-white border border-[#E5DEC9] text-xs cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={Boolean(item.checked)}
                  disabled={savingPrefs}
                  onChange={() => void handleTogglePreference(item.key)}
                  className="mt-0.5 h-3.5 w-3.5 accent-[#173F32] cursor-pointer"
                />
                <span className="min-w-0">
                  <span className="block font-semibold text-[#141914]">{item.label}</span>
                  <span className="block text-[11px] text-[#4A5248] mt-0.5">{item.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
      )}

      {accessToken && (
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#6B4C1A]">
              Registered Devices ({subscriptions.length})
            </p>
            {subscriptions.length > 0 && (
              <button
                type="button"
                onClick={handleDisableAll}
                disabled={mutating}
                className="text-[11.5px] font-semibold text-[#8F2420] hover:underline cursor-pointer disabled:opacity-60"
              >
                Disable All Devices
              </button>
            )}
          </div>

          {loading ? (
            <div className="py-3 flex items-center gap-2 text-xs text-[#2E352D]">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#173F32]" />
              <span>Checking registered devices...</span>
            </div>
          ) : subscriptions.length === 0 ? (
            <p className="text-xs text-[#4A5248] bg-white border border-[#E5DEC9] rounded-lg px-3.5 py-2.5">
              No devices are currently subscribed to push notifications for this account.
            </p>
          ) : (
            <ul className="space-y-2">
              {subscriptions.map((sub) => {
                const isThisBrowser = Boolean(localEndpoint && sub.endpoint === localEndpoint);
                return (
                  <li
                    key={sub.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg bg-white border border-[#E5DEC9] text-xs"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Smartphone className="w-4 h-4 text-[#173F32] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-[#141914] truncate">
                            {sub.deviceLabel}
                          </span>
                          {isThisBrowser && (
                            <span className="px-1.5 py-0.5 rounded bg-[#EFF7F1] border border-[#C6E2CE] text-[#173F32] text-[10px] font-bold">
                              This Browser
                            </span>
                          )}
                          {!sub.isActive && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FDF2F2] border border-[#F2C6C6] text-[#9E2A2B] text-[10px] font-bold">
                              Inactive
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-[#4A5248] mt-0.5">
                          Added {new Date(sub.createdAt).toLocaleDateString('en-IN')}
                          {sub.lastSuccessAt
                            ? ` · Last delivered ${new Date(sub.lastSuccessAt).toLocaleDateString('en-IN')}`
                            : ''}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleRemoveDevice(sub)}
                      disabled={mutating}
                      aria-label={`Remove ${sub.deviceLabel}`}
                      className="px-2.5 py-1.5 rounded-lg border border-[#E2D9C8] text-[#8F2420] hover:bg-[#FDF2F2] text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
