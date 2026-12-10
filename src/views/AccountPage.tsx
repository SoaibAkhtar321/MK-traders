'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  Heart,
  KeyRound,
  Loader2,
  LogOut,
  Mail,
  MapPin,
  Package,
  Phone,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  User,
} from 'lucide-react';
import { ProductCard } from '../components/ProductCard';
import { PrivacyPreferencesCard } from '../components/PrivacyPreferencesCard';
import { PushNotificationsCard } from '../components/PushNotificationsCard';
import { SeoHead } from '../components/SeoHead';
import { INDIAN_STATES } from '../config/business';
import { formatAttributesSnapshotEntries } from '../config/categoryAttributes';
import { formatLockedOrderTotal } from '../config/currency';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { storeTrackingHandoff } from '../lib/handoff';
import { useSearchParamUpdater } from '../lib/navigation';
import { authService, customerApi } from '../services/authService';
import { fetchOrderStatusFromServer } from '../services/paymentGateway';
import type { DemoOrderRecord } from '../types/store';

type AccountTab = 'profile' | 'orders' | 'addresses' | 'wishlist';

function formatStatusLabel(value?: string): string {
  if (!value) return 'Pending';
  return value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function AccountPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const setSearchParams = useSearchParamUpdater();
  const { isConfigured, isLoading: authLoading, isAuthenticated, profile, accessToken, refreshAuth, signOut } =
    useAuth();
  const {
    products,
    savedAddresses,
    addSavedAddress,
    removeSavedAddress,
    setDefaultAddress,
    orderHistory,
    updateOrderFulfillment,
    likedProductIds,
    formatPrice,
    showToast,
  } = useStore();

  const initialTab = (searchParams?.get('tab') as AccountTab) || 'profile';
  const orderParamForRedirect = searchParams?.get('order')?.trim() || '';
  const [activeTab, setActiveTab] = useState<AccountTab>(
    ['profile', 'orders', 'addresses', 'wishlist'].includes(initialTab) ? initialTab : 'profile',
  );
  const accountRedirectTarget = `/account?tab=${encodeURIComponent(activeTab)}${
    orderParamForRedirect ? `&order=${encodeURIComponent(orderParamForRedirect)}` : ''
  }`;
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  // Authenticated profile edit state
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editCompany, setEditCompany] = useState('');
  const [editGstin, setEditGstin] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );

  // Authenticated server orders + expandable detail
  const [accountOrders, setAccountOrders] = useState<DemoOrderRecord[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState('');
  const [expandedOrderNumber, setExpandedOrderNumber] = useState<string | null>(null);
  const [trackQuery, setTrackQuery] = useState('');

  // Secure Guest Order Claiming state (requires orderNumber + private accessCode)
  const [showClaimForm, setShowClaimForm] = useState(false);
  const [claimOrderNumber, setClaimOrderNumber] = useState('');
  const [claimAccessCode, setClaimAccessCode] = useState('');
  const [claimLoading, setClaimLoading] = useState(false);
  const [claimFeedback, setClaimFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );

  // Address form state
  const [showAddrForm, setShowAddrForm] = useState(false);
  const [addrLabel, setAddrLabel] = useState('Home');
  const [addrName, setAddrName] = useState('');
  const [addrPhone, setAddrPhone] = useState('');
  const [addrHouse, setAddrHouse] = useState('');
  const [addrStreet, setAddrStreet] = useState('');
  const [addrLandmark, setAddrLandmark] = useState('');
  const [addrCity, setAddrCity] = useState('');
  const [addrState, setAddrState] = useState('Maharashtra');
  const [addrPin, setAddrPin] = useState('');
  const [addrError, setAddrError] = useState('');

  useEffect(() => {
    const tabParam = searchParams?.get('tab') as AccountTab | null;
    if (tabParam && ['profile', 'orders', 'addresses', 'wishlist'].includes(tabParam)) {
      setActiveTab(tabParam);
    }
    const orderParam = searchParams?.get('order')?.trim();
    if (orderParam) {
      setExpandedOrderNumber(orderParam);
    }
  }, [searchParams]);

  useEffect(() => {
    if (profile) {
      setEditName(profile.fullName || '');
      setEditPhone(profile.phone || '');
      setEditCompany(profile.companyName || '');
      setEditGstin(profile.gstin || '');
      setAddrName((prev) => prev || profile.fullName || '');
      setAddrPhone((prev) => prev || profile.phone || '');
    }
  }, [profile]);

  const loadAuthenticatedOrders = useCallback(async () => {
    if (!isAuthenticated || !accessToken) {
      setAccountOrders([]);
      return;
    }
    setOrdersLoading(true);
    setOrdersError('');
    const res = await customerApi.getOrders(accessToken);
    setOrdersLoading(false);
    if (!res.ok) {
      setOrdersError(res.error || 'Unable to load your account orders right now.');
      return;
    }
    setAccountOrders(res.data || []);
  }, [isAuthenticated, accessToken]);

  useEffect(() => {
    if (isAuthenticated && accessToken) {
      loadAuthenticatedOrders();
    } else {
      setAccountOrders([]);
    }
  }, [isAuthenticated, accessToken, loadAuthenticatedOrders]);

  // Refresh guest device order statuses when viewing Orders tab as a guest
  useEffect(() => {
    if (isAuthenticated || activeTab !== 'orders' || orderHistory.length === 0) return;
    let active = true;
    Promise.all(
      orderHistory.slice(0, 10).map(async (order) => {
        if (!order.guestAccessToken) return;
        const status = await fetchOrderStatusFromServer(order.orderNumber, order.guestAccessToken);
        if (active && status) {
          updateOrderFulfillment(order.orderNumber, {
            fulfillmentStatus: status.fulfillmentStatus,
            paymentStatus: status.paymentStatus,
            courierName: status.courierName || undefined,
            trackingNumber: status.trackingNumber || undefined,
          });
        }
      }),
    );
    return () => {
      active = false;
    };
  }, [activeTab, isAuthenticated]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchTab = (tab: AccountTab) => {
    setActiveTab(tab);
    const next = new URLSearchParams(searchParams?.toString() || '');
    next.set('tab', tab);
    setSearchParams(next);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setProfileFeedback(null);

    const trimmedName = editName.trim();
    const trimmedPhone = editPhone.trim();
    if (trimmedName.length < 2) {
      setProfileFeedback({ type: 'error', text: 'Full name must be at least 2 characters.' });
      return;
    }
    if (trimmedPhone) {
      const digits = trimmedPhone.replace(/\D/g, '');
      if (digits.length < 7 || digits.length > 15) {
        setProfileFeedback({
          type: 'error',
          text: 'Enter a valid mobile number (7–15 digits) or leave blank.',
        });
        return;
      }
    }

    setProfileSaving(true);
    const result = await authService.updateUserProfile(
      profile.id,
      {
        fullName: trimmedName,
        phone: trimmedPhone,
        companyName: editCompany.trim(),
        gstin: editGstin.trim().toUpperCase(),
      },
      accessToken,
    );
    setProfileSaving(false);

    if (!result.ok) {
      setProfileFeedback({ type: 'error', text: result.error || 'Could not update profile.' });
      return;
    }

    await refreshAuth();
    setIsEditingProfile(false);
    setProfileFeedback({ type: 'success', text: 'Your profile details have been updated.' });
    showToast('Profile updated.');
  };

  const handleClaimGuestOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setClaimFeedback(null);

    if (!claimOrderNumber.trim() || !claimAccessCode.trim()) {
      setClaimFeedback({
        type: 'error',
        text: 'Enter both your Order Reference and Private Access Code to verify ownership.',
      });
      return;
    }

    setClaimLoading(true);
    const res = await customerApi.claimGuestOrder(accessToken, claimOrderNumber, claimAccessCode);
    setClaimLoading(false);

    if (!res.ok) {
      setClaimFeedback({
        type: 'error',
        text: res.error || 'Could not verify and link this guest order.',
      });
      return;
    }

    setClaimOrderNumber('');
    setClaimAccessCode('');
    setClaimFeedback({
      type: 'success',
      text: 'Guest order verified and linked to your account.',
    });
    showToast('Guest order linked to your account.');
    await loadAuthenticatedOrders();
  };

  const handleSaveAddress = (e: React.FormEvent) => {
    e.preventDefault();
    setAddrError('');
    const pinDigits = addrPin.trim();
    const phoneDigits = addrPhone.replace(/\D/g, '');

    if (addrName.trim().length < 2) {
      setAddrError('Enter the recipient full name.');
      return;
    }
    if (phoneDigits.length < 7 || phoneDigits.length > 15) {
      setAddrError('Enter a valid recipient mobile number.');
      return;
    }
    if (!addrHouse.trim() || !addrCity.trim()) {
      setAddrError('House/building address and city are required.');
      return;
    }
    if (!/^[1-9][0-9]{5}$/.test(pinDigits)) {
      setAddrError('Enter a valid 6-digit Indian PIN code.');
      return;
    }

    addSavedAddress({
      label: addrLabel.trim() || 'Home',
      fullName: addrName.trim(),
      phone: addrPhone.trim(),
      addressLine1: addrHouse.trim(),
      addressLine2: addrStreet.trim() || undefined,
      landmark: addrLandmark.trim() || undefined,
      city: addrCity.trim(),
      state: addrState,
      postalCode: pinDigits,
      countryCode: 'IN',
      countryName: 'India',
      isDefault: savedAddresses.length === 0,
    });
    setAddrHouse('');
    setAddrStreet('');
    setAddrLandmark('');
    setAddrCity('');
    setAddrPin('');
    setShowAddrForm(false);
  };

  const savedProducts = products.filter((p) => likedProductIds.includes(p.id));
  const displayedOrders = isAuthenticated ? accountOrders : orderHistory;
  const filteredOrders = trackQuery.trim()
    ? displayedOrders.filter((o) =>
        o.orderNumber.toLowerCase().includes(trackQuery.trim().toLowerCase()),
      )
    : displayedOrders;

  const isAdminRole = profile?.role === 'admin' || profile?.role === 'super_admin';

  return (
    <>
      <SeoHead
        title="My Account, Orders & Saved Addresses | MK Traders"
        description="Manage your MK Traders customer account, view your order history, link verified guest orders, and save delivery addresses."
        path="/account"
        noIndex
      />

      {/* Dark Evergreen Header */}
      <section className="bg-[#102B24] text-[#F6F1E7] border-b border-[#C4A46A]/25">
        <div className="mk-container py-6 sm:py-10 lg:py-12">
          <nav aria-label="Breadcrumb" className="text-xs text-[#EAF1EC] mb-2 sm:mb-3 flex items-center gap-2">
            <Link href="/" className="hover:text-[#F0D89B]">Home</Link>
            <span aria-hidden="true">/</span>
            <span className="text-[#F6F1E7]">Account</span>
          </nav>

          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 sm:gap-4">
            <div>
              <p className="eyebrow-label text-[#F0D89B] mb-1">
                {isAuthenticated && profile
                  ? isAdminRole
                    ? `Administrator Account · ${profile.role.replace('_', ' ').toUpperCase()}`
                    : 'Verified Customer Account'
                  : 'Customer Account & Guest Orders'}
              </p>
              <h1 className="font-serif text-2xl sm:text-4xl font-semibold text-white">
                {isAuthenticated && profile
                  ? `Welcome, ${profile.fullName}`
                  : 'My Account & Order Tracking'}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
              {!isAuthenticated ? (
                <>
                  <Link
                    href={`/login?redirect=${encodeURIComponent(accountRedirectTarget)}`}
                    className="px-4 py-2 rounded-lg bg-[#C4A46A] text-[#102B24] text-xs font-bold hover:bg-[#D5B77E] transition-colors"
                  >
                    Sign In
                  </Link>
                  <Link
                    href={`/signup?redirect=${encodeURIComponent(accountRedirectTarget)}`}
                    className="px-4 py-2 rounded-lg border border-[#C4A46A]/60 text-[#F6F1E7] text-xs font-semibold hover:bg-[#173F32] transition-colors"
                  >
                    Create Account
                  </Link>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowLogoutConfirm(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#C4A46A]/45 text-xs font-semibold text-[#F6F1E7] hover:bg-[#173F32] transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5 text-[#F0D89B]" />
                  <span>Sign Out</span>
                </button>
              )}
            </div>
          </div>

          {showLogoutConfirm && isAuthenticated && (
            <div className="mt-4 p-4 rounded-lg bg-[#173F32] border border-[#C4A46A]/40 flex flex-wrap items-center justify-between gap-3 text-xs text-[#F6F1E7]">
              <span>Are you sure you want to sign out of your MK Traders account?</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowLogoutConfirm(false)}
                  className="px-3 py-1.5 rounded border border-[#F6F1E7]/30 hover:bg-white/10 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await signOut();
                    setShowLogoutConfirm(false);
                    showToast('Signed out of your MK Traders account.');
                  }}
                  className="px-3 py-1.5 rounded bg-[#C4A46A] text-[#102B24] font-bold hover:bg-[#D5B77E] cursor-pointer"
                >
                  Confirm Sign Out
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Main Content */}
      <section className="py-8 sm:py-12 pb-24 md:pb-16 bg-[#F6F1E7]">
        {isAuthenticated && profile && isAdminRole ? (
          <div className="mk-container">
            <div className="max-w-2xl mx-auto bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-8 space-y-6">
              <div className="flex items-center gap-3">
                <ShieldCheck className="w-6 h-6 text-[#173F32]" />
                <h2 className="font-serif text-xl font-semibold text-[#141914]">Admin Profile</h2>
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                {[
                  ['Full Name', profile.fullName],
                  ['Email Address', profile.email],
                  ['Account Role', profile.role === 'super_admin' ? 'Super Admin' : 'Admin'],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg bg-[#F8F6F1] border border-[#EFEAE0] p-3">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[#4A5248]">{label}</dt>
                    <dd className="mt-1 font-semibold text-[#141914] break-all">{value}</dd>
                  </div>
                ))}
              </dl>
              <Link
                href="/admin/dashboard"
                className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Settings className="w-4 h-4" />
                Open Admin Panel
              </Link>
            </div>
          </div>
        ) : (
        <div className="mk-container grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          {/* Left Navigation Tabs */}
          <aside className="lg:col-span-3 bg-white border border-[#DED6C6] rounded-xl p-2 space-y-1">
            {(
              [
                { id: 'profile', label: 'Profile & Security', icon: User },
                { id: 'orders', label: `My Orders (${displayedOrders.length})`, icon: Package },
                { id: 'addresses', label: `Saved Addresses (${savedAddresses.length})`, icon: MapPin },
                { id: 'wishlist', label: `Wishlist (${savedProducts.length})`, icon: Heart },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => switchTab(item.id)}
                  className={`w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg text-xs font-semibold text-left transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#173F32] text-white'
                      : 'text-[#141914] hover:bg-[#FAF7F1] hover:text-[#173F32]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}

            <div className="pt-2 mt-2 border-t border-[#EFEAE0] space-y-1">
              <Link
                href="/track-order"
                className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg text-xs font-semibold text-[#173F32] hover:bg-[#FAF7F1] transition-colors"
              >
                <KeyRound className="w-4 h-4 shrink-0" />
                <span>Track a Guest Order</span>
              </Link>
            </div>
          </aside>

          {/* Right Tab Panel */}
          <div className="lg:col-span-9">
            {/* TAB 1: PROFILE */}
            {activeTab === 'profile' && (
              <div className="bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-8 space-y-6">
                <div className="pb-4 border-b border-[#DED6C6] flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h2 className="font-serif text-2xl font-semibold text-[#141914]">
                      {isAuthenticated && profile ? 'Customer Profile' : 'Sign In to Your Account'}
                    </h2>
                    <p className="text-xs text-[#2E352D] mt-1">
                      {isAuthenticated
                        ? 'Your account details are synced securely via Supabase Authentication.'
                        : 'Sign in or create an account to view orders across devices, save addresses, and link guest purchases.'}
                    </p>
                  </div>
                  {isAuthenticated && profile && !isEditingProfile && (
                    <button
                      type="button"
                      onClick={() => {
                        setProfileFeedback(null);
                        setIsEditingProfile(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#173F32] text-[#173F32] text-xs font-semibold hover:bg-[#F4F8F5] cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit Profile</span>
                    </button>
                  )}
                </div>

                {authLoading ? (
                  <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#2E352D]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#173F32]" />
                    <span>Checking account session...</span>
                  </div>
                ) : isAuthenticated && profile ? (
                  <div className="space-y-5">
                    {profileFeedback && (
                      <div
                        className={`p-3.5 rounded-lg text-xs flex items-start gap-2 ${
                          profileFeedback.type === 'success'
                            ? 'bg-[#EFF7F1] border border-[#BFE0C9] text-[#173F32]'
                            : 'bg-[#FDF2F2] border border-[#F2C6C6] text-[#9E2A2B]'
                        }`}
                      >
                        {profileFeedback.type === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        )}
                        <span>{profileFeedback.text}</span>
                      </div>
                    )}

                    {isEditingProfile ? (
                      <form onSubmit={handleSaveProfile} noValidate className="space-y-4 max-w-xl">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor="prof-name" className="block text-xs font-semibold text-[#141914] mb-1">
                              Full Name *
                            </label>
                            <input
                              id="prof-name"
                              type="text"
                              required
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="w-full h-10 px-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:border-[#173F32] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label htmlFor="prof-phone" className="block text-xs font-semibold text-[#141914] mb-1">
                              Mobile Number
                            </label>
                            <input
                              id="prof-phone"
                              type="tel"
                              value={editPhone}
                              onChange={(e) => setEditPhone(e.target.value)}
                              placeholder="+91 98765 43210"
                              className="w-full h-10 px-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:border-[#173F32] focus:outline-none"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor="prof-company" className="block text-xs font-semibold text-[#141914] mb-1">
                              Business / Company Name (Optional)
                            </label>
                            <input
                              id="prof-company"
                              type="text"
                              value={editCompany}
                              onChange={(e) => setEditCompany(e.target.value)}
                              placeholder="For B2B / wholesale billing"
                              className="w-full h-10 px-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] focus:border-[#173F32] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label htmlFor="prof-gst" className="block text-xs font-semibold text-[#141914] mb-1">
                              GSTIN (Optional)
                            </label>
                            <input
                              id="prof-gst"
                              type="text"
                              value={editGstin}
                              onChange={(e) => setEditGstin(e.target.value)}
                              placeholder="27ABCDE1234F1Z5"
                              className="w-full h-10 px-3 rounded-lg border border-[#D4CBB8] text-sm text-[#141914] uppercase focus:border-[#173F32] focus:outline-none"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5 pt-1">
                          <button
                            type="submit"
                            disabled={profileSaving}
                            className="px-5 py-2.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] disabled:opacity-60 cursor-pointer"
                          >
                            {profileSaving ? 'Saving Changes...' : 'Save Changes'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setIsEditingProfile(false);
                              setProfileFeedback(null);
                            }}
                            className="px-4 py-2.5 rounded-lg border border-[#D4CBB8] text-[#141914] text-xs font-semibold hover:bg-[#FAF7F1] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 sm:p-5 rounded-xl bg-[#FAF8F3] border border-[#E5DEC9] text-sm">
                        <div>
                          <span className="block text-[11px] uppercase tracking-[0.12em] text-[#6B4C1A] font-semibold">
                            Full Name
                          </span>
                          <span className="font-semibold text-[#141914]">{profile.fullName}</span>
                        </div>
                        <div className="min-w-0">
                          <span className="block text-[11px] uppercase tracking-[0.12em] text-[#6B4C1A] font-semibold">
                            Email Address
                          </span>
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="text-[#141914] inline-flex items-center gap-1 min-w-0 break-all">
                              <Mail className="w-3.5 h-3.5 text-[#173F32] shrink-0" />
                              <span className="break-all">{profile.email}</span>
                            </span>
                            <span
                              className={`text-[10.5px] font-bold px-2 py-0.5 rounded shrink-0 ${
                                profile.emailVerified
                                  ? 'bg-[#EFF7F1] text-[#173F32] border border-[#C6E2CE]'
                                  : 'bg-[#FAF4E8] text-[#7A591C] border border-[#E6D4AA]'
                              }`}
                            >
                              {profile.emailVerified ? 'Verified' : 'Verification Pending'}
                            </span>
                          </div>
                        </div>
                        <div>
                          <span className="block text-[11px] uppercase tracking-[0.12em] text-[#6B4C1A] font-semibold">
                            Mobile Number
                          </span>
                          <span className="text-[#141914] inline-flex items-center gap-1">
                            <Phone className="w-3.5 h-3.5 text-[#173F32]" />
                            {profile.phone || 'Not added yet'}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[11px] uppercase tracking-[0.12em] text-[#6B4C1A] font-semibold">
                            Company / Business
                          </span>
                          <span className="text-[#141914]">
                            {profile.companyName || 'Personal / Retail Account'}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[11px] uppercase tracking-[0.12em] text-[#6B4C1A] font-semibold">
                            Account Role
                          </span>
                          <span className="text-[#141914] capitalize">
                            {profile.role.replace('_', ' ')}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[11px] uppercase tracking-[0.12em] text-[#6B4C1A] font-semibold">
                            Sign-In Method
                          </span>
                          <span className="text-[#141914] capitalize">
                            {profile.provider || 'Email & Password'}
                          </span>
                        </div>
                      </div>
                    )}

                    <PushNotificationsCard
                      id="customer-push-notifications"
                      roleScope="customer"
                      accessToken={accessToken}
                    />

                    <PrivacyPreferencesCard accessToken={accessToken} />

                    <div className="flex flex-wrap gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => switchTab('orders')}
                        className="px-5 py-2.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] cursor-pointer"
                      >
                        View My Orders ({accountOrders.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => switchTab('addresses')}
                        className="px-5 py-2.5 rounded-lg border border-[#DED6C6] text-[#141914] text-xs font-semibold hover:border-[#173F32] cursor-pointer"
                      >
                        Manage Saved Addresses
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-5">
                    {!isConfigured && (
                      <div className="p-4 rounded-xl bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] leading-relaxed">
                        <strong className="font-semibold block mb-1">
                          Supabase Authentication Configuration Pending
                        </strong>
                        Customer sign-in, registration, and Google OAuth connect live as soon as{' '}
                        <code className="font-mono bg-white px-1 py-0.5 rounded">NEXT_PUBLIC_SUPABASE_URL</code> and{' '}
                        <code className="font-mono bg-white px-1 py-0.5 rounded">NEXT_PUBLIC_SUPABASE_ANON_KEY</code>{' '}
                        are configured. Guest checkout and guest order tracking remain fully operational without login.
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="p-5 rounded-xl bg-[#FAF8F3] border border-[#E5DEC9] space-y-3">
                        <h3 className="font-serif text-lg font-semibold text-[#141914]">
                          Have an MK Traders Account?
                        </h3>
                        <p className="text-xs text-[#2E352D] leading-relaxed">
                          Sign in with your email and password or Google account to view your orders, merge your cart, and access saved addresses.
                        </p>
                        <div className="flex flex-wrap gap-2.5 pt-1">
                          <Link
                            href={`/login?redirect=${encodeURIComponent(accountRedirectTarget)}`}
                            className="px-5 py-2.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24]"
                          >
                            Sign In
                          </Link>
                          <Link
                            href={`/signup?redirect=${encodeURIComponent(accountRedirectTarget)}`}
                            className="px-5 py-2.5 rounded-lg border border-[#173F32] text-[#173F32] text-xs font-semibold hover:bg-white"
                          >
                            Create Account
                          </Link>
                        </div>
                      </div>

                      <div className="p-5 rounded-xl bg-[#F4F8F5] border border-[#C6E2CE] space-y-3">
                        <h3 className="font-serif text-lg font-semibold text-[#141914]">
                          Ordered as a Guest?
                        </h3>
                        <p className="text-xs text-[#2E4A3B] leading-relaxed">
                          No account is required to buy or track your parcel. Use your Order Reference and Private Access Code anytime.
                        </p>
                        <div className="flex flex-wrap gap-2.5 pt-1">
                          <Link
                            href="/track-order"
                            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24]"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>Track Guest Order</span>
                          </Link>
                          <Link
                            href="/shop"
                            className="px-4 py-2.5 rounded-lg border border-[#173F32]/40 text-[#173F32] text-xs font-semibold hover:bg-white"
                          >
                            Continue Shopping
                          </Link>
                        </div>
                      </div>
                    </div>

                    <p className="text-xs text-[#4A5248] flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-[#173F32] shrink-0" />
                      <span>
                        Customer account records are isolated per authenticated user. Guest orders are never auto-exposed by email or phone number alone.
                      </span>
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: ORDERS & GUEST ORDER CLAIMING */}
            {activeTab === 'orders' && (
              <div className="bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-8 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#DED6C6]">
                  <div>
                    <h2 className="font-serif text-2xl font-semibold text-[#141914]">
                      {isAuthenticated ? 'My Account Orders' : 'Recent Guest Orders on This Device'}
                    </h2>
                    <p className="text-xs text-[#2E352D] mt-1">
                      {isAuthenticated
                        ? 'Showing orders placed with or securely claimed to your authenticated account.'
                        : 'Guest orders placed in this browser are listed below. Sign in to sync orders across devices.'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-full sm:w-56">
                      <Search className="w-3.5 h-3.5 text-[#2E352D] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={trackQuery}
                        onChange={(e) => setTrackQuery(e.target.value)}
                        placeholder="Search order # (e.g. MKT-...)"
                        className="w-full h-9 pl-8 pr-3 rounded-lg bg-[#FAF7F1] border border-[#DED6C6] text-xs focus:bg-white focus:border-[#173F32] focus:outline-none"
                      />
                    </div>
                    {isAuthenticated && (
                      <button
                        type="button"
                        onClick={() => {
                          setClaimFeedback(null);
                          setShowClaimForm((prev) => !prev);
                        }}
                        className="h-9 px-3.5 rounded-lg border border-[#173F32] text-[#173F32] text-xs font-semibold hover:bg-[#F4F8F5] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>Link Guest Order</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Secure Guest Order Claim Form (Authenticated Customers Only) */}
                {isAuthenticated && showClaimForm && (
                  <form
                    onSubmit={handleClaimGuestOrder}
                    className="p-4 sm:p-5 rounded-xl bg-[#F4F8F5] border border-[#C6E2CE] space-y-3.5"
                  >
                    <div>
                      <h3 className="text-sm font-bold text-[#141914] flex items-center gap-1.5">
                        <KeyRound className="w-4 h-4 text-[#173F32]" />
                        <span>Verify &amp; Link a Previous Guest Order</span>
                      </h3>
                      <p className="text-xs text-[#2E4A3B] mt-0.5">
                        For your privacy, guest orders are linked only after verifying both your Order Reference and Private Access Code from your order confirmation.
                      </p>
                    </div>

                    {claimFeedback && (
                      <div
                        className={`p-3 rounded-lg text-xs flex items-start gap-2 ${
                          claimFeedback.type === 'success'
                            ? 'bg-white border border-[#9FD0AE] text-[#173F32]'
                            : 'bg-[#FDF2F2] border border-[#F2C6C6] text-[#9E2A2B]'
                        }`}
                      >
                        {claimFeedback.type === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        )}
                        <span>{claimFeedback.text}</span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="claim-num" className="block text-xs font-semibold text-[#141914] mb-1">
                          Order Reference *
                        </label>
                        <input
                          id="claim-num"
                          type="text"
                          required
                          value={claimOrderNumber}
                          onChange={(e) => setClaimOrderNumber(e.target.value)}
                          placeholder="e.g. MKT-2026-A1B2C3"
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#C6E2CE] text-xs font-mono focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label htmlFor="claim-code" className="block text-xs font-semibold text-[#141914] mb-1">
                          Private Access Code *
                        </label>
                        <input
                          id="claim-code"
                          type="text"
                          required
                          value={claimAccessCode}
                          onChange={(e) => setClaimAccessCode(e.target.value)}
                          placeholder="Paste your private access code"
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#C6E2CE] text-xs font-mono focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={claimLoading}
                        className="px-4 py-2 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] disabled:opacity-60 cursor-pointer"
                      >
                        {claimLoading ? 'Verifying Ownership...' : 'Verify & Link Order'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowClaimForm(false)}
                        className="px-3.5 py-2 rounded-lg border border-[#C6E2CE] bg-white text-[#141914] text-xs font-semibold hover:bg-[#FAF7F1] cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                  </form>
                )}

                {ordersError && (
                  <div className="p-3.5 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B] flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{ordersError}</span>
                  </div>
                )}

                {ordersLoading ? (
                  <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#2E352D]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#173F32]" />
                    <span>Loading your orders...</span>
                  </div>
                ) : filteredOrders.length === 0 ? (
                  <div className="py-10 text-center space-y-3">
                    <Package className="w-9 h-9 text-[#C4A46A] mx-auto" strokeWidth={1.4} />
                    <p className="font-serif text-xl font-semibold text-[#141914]">
                      {trackQuery.trim() ? 'No matching order reference found' : 'No orders found yet'}
                    </p>
                    <p className="text-xs text-[#2E352D] max-w-md mx-auto">
                      {isAuthenticated
                        ? 'Orders you place while signed in appear here automatically. You can also link a previous guest order using your Private Access Code.'
                        : 'Place an order via Guest Checkout or track an existing order using your Order Reference and Private Access Code.'}
                    </p>
                    <div className="flex flex-wrap justify-center gap-2.5 pt-2">
                      <Link
                        href="/shop"
                        className="px-5 py-2.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24]"
                      >
                        Explore Products
                      </Link>
                      <Link
                        href="/track-order"
                        className="px-5 py-2.5 rounded-lg border border-[#173F32] text-[#173F32] text-xs font-semibold hover:bg-[#F4F8F5]"
                      >
                        Track an Order
                      </Link>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {filteredOrders.map((order) => {
                      const isExpanded = expandedOrderNumber === order.orderNumber;
                      return (
                        <div
                          key={order.orderNumber}
                          className="border border-[#DED6C6] rounded-xl bg-[#FAF8F3] p-4 sm:p-5 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#DED6C6]">
                            <div>
                              <p className="text-xs font-bold text-[#173F32] tabular-nums">
                                Order #{order.orderNumber}
                              </p>
                              <p className="text-[11.5px] text-[#2E352D]">
                                Placed on {new Date(order.createdAt).toLocaleDateString('en-IN')} ·{' '}
                                {order.paymentLabel}
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#173F32] text-[#F0D89B] text-[11px] font-bold rounded">
                                <CheckCircle2 className="w-3 h-3" />
                                <span>{formatStatusLabel(order.fulfillmentStatus)}</span>
                              </span>
                              <span className="px-2 py-1 bg-white border border-[#D3C9B6] text-[#141914] text-[11px] font-semibold rounded">
                                Payment: {formatStatusLabel(order.paymentStatus)}
                              </span>
                            </div>
                          </div>

                          {(order.courierName || order.trackingNumber) && (
                            <div className="px-3 py-2 bg-white border border-[#D8D0C0] rounded-lg text-xs text-[#141914] flex flex-wrap items-center justify-between gap-2">
                              <span>
                                <strong>Dispatch Tracking:</strong>{' '}
                                {order.courierName || 'Courier'} —{' '}
                                <span className="font-mono font-semibold tabular-nums">
                                  {order.trackingNumber || 'Assigned'}
                                </span>
                              </span>
                            </div>
                          )}

                          <ul className="space-y-1.5 text-xs">
                            {order.items.map((item) => {
                              const attrSummary = formatAttributesSnapshotEntries(
                                item.attributesSnapshot,
                              );
                              return (
                                <li key={`${item.productId}-${item.variantId}`} className="flex justify-between gap-3">
                                  <span className="text-[#141914]">
                                    <strong>{item.quantity} ×</strong> {item.productName} ({item.variantLabel}
                                    {item.selectedSize ? `, ${item.selectedSize}` : ''}
                                    {item.selectedColor ? `, ${item.selectedColor}` : ''})
                                    {attrSummary.length > 0 && (
                                      <span className="block text-[11px] text-[#4A5248] mt-0.5">
                                        {attrSummary.map((a) => `${a.label}: ${a.displayValue}`).join(' · ')}
                                      </span>
                                    )}
                                  </span>
                                  <span className="font-semibold tabular-nums text-[#141914] shrink-0">
                                    {formatPrice(item.unitPriceINR * item.quantity)}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>

                          {isExpanded && (
                            <div className="pt-3 border-t border-[#E5DEC9] grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs bg-white p-3.5 rounded-lg border">
                              <div className="space-y-1">
                                <p className="font-bold text-[#141914]">Delivery Address</p>
                                <p className="text-[#2E352D]">{order.customer.fullName}</p>
                                <p className="text-[#2E352D]">
                                  {order.customer.houseBuilding || order.customer.addressLine1}
                                  {order.customer.streetArea ? `, ${order.customer.streetArea}` : ''}
                                </p>
                                <p className="text-[#2E352D]">
                                  {order.customer.city}, {order.customer.state} — {order.customer.postalCode}
                                </p>
                                <p className="text-[#2E352D]">{order.customer.phone}</p>
                              </div>
                              <div className="space-y-1">
                                <p className="font-bold text-[#141914]">Price Breakdown</p>
                                <div className="flex justify-between text-[#2E352D]">
                                  <span>Subtotal</span>
                                  <span className="tabular-nums">{formatPrice(order.subtotalINR)}</span>
                                </div>
                                {order.discountINR > 0 && (
                                  <div className="flex justify-between text-[#173F32]">
                                    <span>Discount</span>
                                    <span className="tabular-nums">-{formatPrice(order.discountINR)}</span>
                                  </div>
                                )}
                                <div className="flex justify-between text-[#2E352D]">
                                  <span>Shipping</span>
                                  <span className="tabular-nums">
                                    {order.shippingINR === null
                                      ? order.customer.countryCode === 'IN'
                                        ? 'Confirmed on dispatch'
                                        : 'Quoted Separately'
                                      : order.shippingINR === 0
                                      ? 'Free'
                                      : formatPrice(order.shippingINR)}
                                  </span>
                                </div>
                                {order.taxINR > 0 && (
                                  <div className="flex justify-between text-[#2E352D]">
                                    <span>GST</span>
                                    <span className="tabular-nums">{formatPrice(order.taxINR)}</span>
                                  </div>
                                )}
                                <div className="flex justify-between font-bold text-[#141914] pt-1 border-t border-[#EFEAE0]">
                                  <span>Total ({order.providerCurrency || order.currency || 'INR'})</span>
                                  <span className="tabular-nums">{formatLockedOrderTotal(order)}</span>
                                </div>
                              </div>
                            </div>
                          )}

                          <div className="pt-2.5 border-t border-[#DED6C6] flex flex-wrap items-center justify-between gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedOrderNumber(isExpanded ? null : order.orderNumber)
                              }
                              className="inline-flex items-center gap-1 font-semibold text-[#173F32] hover:underline cursor-pointer"
                            >
                              {isExpanded ? (
                                <>
                                  <ChevronUp className="w-3.5 h-3.5" />
                                  <span>Hide Order Details</span>
                                </>
                              ) : (
                                <>
                                  <ChevronDown className="w-3.5 h-3.5" />
                                  <span>View Order Details</span>
                                </>
                              )}
                            </button>

                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => {
                                  storeTrackingHandoff({
                                    orderNumber: order.orderNumber,
                                    guestAccessToken: order.guestAccessToken || '',
                                  });
                                  router.push('/track-order');
                                }}
                                className="text-xs font-semibold text-[#173F32] hover:underline cursor-pointer"
                              >
                                Track Status
                              </button>
                              <span className="font-bold text-sm text-[#173F32] tabular-nums">
                                Total: {formatLockedOrderTotal(order)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: SAVED ADDRESSES */}
            {activeTab === 'addresses' && (
              <div className="bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-8 space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#DED6C6]">
                  <div>
                    <h2 className="font-serif text-2xl font-semibold text-[#141914]">
                      Saved Delivery Addresses
                    </h2>
                    <p className="text-xs text-[#2E352D] mt-1">
                      {isAuthenticated
                        ? 'Addresses saved here are tied to your MK Traders account for quick checkout.'
                        : 'Saved locally on this device for faster guest checkout. Sign in to sync across devices.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAddrError('');
                      setShowAddrForm((prev) => !prev);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{showAddrForm ? 'Cancel' : 'Add Address'}</span>
                  </button>
                </div>

                {showAddrForm && (
                  <form
                    onSubmit={handleSaveAddress}
                    noValidate
                    className="p-4 sm:p-5 rounded-xl bg-[#FAF8F3] border border-[#DED6C6] space-y-3.5"
                  >
                    {addrError && (
                      <div className="p-3 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B] flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{addrError}</span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[#141914] mb-1">
                          Address Label
                        </label>
                        <input
                          type="text"
                          value={addrLabel}
                          onChange={(e) => setAddrLabel(e.target.value)}
                          placeholder="Home / Shop / Warehouse"
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#DED6C6] text-xs focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#141914] mb-1">
                          Recipient Name *
                        </label>
                        <input
                          type="text"
                          required
                          value={addrName}
                          onChange={(e) => setAddrName(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#DED6C6] text-xs focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#141914] mb-1">
                          Mobile Number *
                        </label>
                        <input
                          type="tel"
                          required
                          value={addrPhone}
                          onChange={(e) => setAddrPhone(e.target.value)}
                          placeholder="+91 98765 43210"
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#DED6C6] text-xs focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[#141914] mb-1">
                          House / Flat / Building *
                        </label>
                        <input
                          type="text"
                          required
                          value={addrHouse}
                          onChange={(e) => setAddrHouse(e.target.value)}
                          placeholder="Flat 402, Trade Centre"
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#DED6C6] text-xs focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#141914] mb-1">
                          Street / Area / Locality
                        </label>
                        <input
                          type="text"
                          value={addrStreet}
                          onChange={(e) => setAddrStreet(e.target.value)}
                          placeholder="MG Road, Andheri West"
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#DED6C6] text-xs focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#141914] mb-1">
                          Landmark (Optional)
                        </label>
                        <input
                          type="text"
                          value={addrLandmark}
                          onChange={(e) => setAddrLandmark(e.target.value)}
                          placeholder="Near Market Square"
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#DED6C6] text-xs focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[#141914] mb-1">
                          City *
                        </label>
                        <input
                          type="text"
                          required
                          value={addrCity}
                          onChange={(e) => setAddrCity(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#DED6C6] text-xs focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#141914] mb-1">
                          State *
                        </label>
                        <select
                          value={addrState}
                          onChange={(e) => setAddrState(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#DED6C6] text-xs focus:border-[#173F32] focus:outline-none"
                        >
                          {INDIAN_STATES.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#141914] mb-1">
                          PIN Code *
                        </label>
                        <input
                          type="text"
                          required
                          value={addrPin}
                          onChange={(e) => setAddrPin(e.target.value)}
                          placeholder="400001"
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#DED6C6] text-xs focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      className="px-5 py-2.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] cursor-pointer"
                    >
                      Save Address
                    </button>
                  </form>
                )}

                {savedAddresses.length === 0 ? (
                  <p className="text-sm text-[#2E352D] py-6 text-center">
                    No saved addresses yet. Add a home, shop, or warehouse address above.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {savedAddresses.map((addr) => (
                      <div
                        key={addr.id}
                        className={`p-4 rounded-xl border ${
                          addr.isDefault ? 'border-[#173F32] bg-[#FAF8F3]' : 'border-[#DED6C6] bg-white'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <span className="text-xs font-bold uppercase tracking-[0.1em] text-[#6B4C1A]">
                            {addr.label} {addr.isDefault ? '· Default' : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeSavedAddress(addr.id)}
                            aria-label={`Remove ${addr.label} address`}
                            className="text-[#2E352D] hover:text-red-700 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <p className="text-sm font-semibold text-[#141914]">{addr.fullName}</p>
                        <p className="text-xs text-[#2E352D] mt-0.5 leading-relaxed">
                          {addr.addressLine1}
                          {addr.addressLine2 ? `, ${addr.addressLine2}` : ''}
                          {addr.landmark ? ` (Near ${addr.landmark})` : ''}, {addr.city},{' '}
                          {addr.state} {addr.postalCode}
                        </p>
                        {addr.phone && (
                          <p className="text-xs text-[#2E352D] mt-1">Phone: {addr.phone}</p>
                        )}
                        {!addr.isDefault && (
                          <button
                            type="button"
                            onClick={() => setDefaultAddress(addr.id)}
                            className="mt-3 text-xs font-semibold text-[#173F32] hover:underline cursor-pointer"
                          >
                            Set as Default
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TAB 4: WISHLIST */}
            {activeTab === 'wishlist' && (
              <div className="bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-8 space-y-6">
                <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#DED6C6]">
                  <div>
                    <h2 className="font-serif text-2xl font-semibold text-[#141914]">
                      Saved Wishlist ({savedProducts.length})
                    </h2>
                    <p className="text-xs text-[#2E352D] mt-1">
                      Products you saved across MK Traders categories.
                    </p>
                  </div>
                  <Link href="/shop" className="text-xs font-semibold text-[#173F32] hover:underline">
                    Browse All Products
                  </Link>
                </div>

                {savedProducts.length === 0 ? (
                  <div className="py-10 text-center space-y-3">
                    <Heart className="w-9 h-9 text-[#C4A46A] mx-auto" strokeWidth={1.4} />
                    <p className="font-serif text-xl font-semibold text-[#141914]">
                      No saved items yet
                    </p>
                    <p className="text-xs text-[#2E352D]">
                      Tap the heart icon on any product to save it for quick access later.
                    </p>
                    <Link
                      href="/shop"
                      className="inline-block mt-2 px-5 py-2.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24]"
                    >
                      Explore Marketplace
                    </Link>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-4">
                    {savedProducts.map((product) => (
                      <ProductCard key={product.id} product={product} />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        )}
      </section>
    </>
  );
}
