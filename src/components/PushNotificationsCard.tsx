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
  detectWebPushSupport,
  disableAllPushDevices,
  disablePushOnCurrentDevice,
  enablePushForCurrentDevice,
  fetchPublicPushConfig,
  fetchServerPushSubscriptions,
  getCurrentBrowserPushSubscription,
  removePushSubscriptionById,
  type BrowserPushSupportState,
  type PushRoleScope,
  type ServerPushSubscriptionSummary,
} from '../services/pushNotifications';

interface PushNotificationsCardProps {
  roleScope: PushRoleScope;
  accessToken: string | null;
  id?: string;
}

export function PushNotificationsCard({
  roleScope,
  accessToken,
  id,
}: PushNotificationsCardProps) {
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
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );

  const loadState = useCallback(async () => {
    const browserState = detectWebPushSupport();
    setSupport(browserState);

    const [pubConfig, localSub] = await Promise.all([
      fetchPublicPushConfig(),
      getCurrentBrowserPushSubscription(),
    ]);
    setLocalEndpoint(localSub?.endpoint || null);
    setServerEnabled(pubConfig.enabled);

    if (!accessToken) {
      setSubscriptions([]);
      return;
    }

    setLoading(true);
    const serverRes = await fetchServerPushSubscriptions(accessToken, roleScope);
    setLoading(false);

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

  const isCurrentDeviceRegistered = Boolean(
    localEndpoint && subscriptions.some((s) => s.endpoint === localEndpoint && s.isActive),
  );

  const handleEnable = async () => {
    if (!accessToken) return;
    setFeedback(null);
    setMutating(true);
    const res = await enablePushForCurrentDevice({ accessToken, roleScope });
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
    setLocalEndpoint(null);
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
    if (localEndpoint && localEndpoint === sub.endpoint) {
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
    setLocalEndpoint(null);
    setFeedback({ type: 'success', text: 'Push notifications disabled across all devices.' });
    await loadState();
  };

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
            Notifications are currently blocked for this site in your browser settings. To turn them on, open the site permissions icon in your browser address bar, set Notifications to &ldquo;Allow&rdquo;, and reload this page.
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
