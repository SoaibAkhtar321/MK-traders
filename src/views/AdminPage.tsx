'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  BarChart3,
  Bell,
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  FolderKanban,
  Image as ImageIcon,
  Inbox,
  Layers,
  LayoutDashboard,
  Lock,
  LogOut,
  MessageCircle,
  Package,
  Phone,
  Plus,
  RotateCcw,
  Save,
  Settings,
  Shield,
  ShieldCheck,
  ShoppingBag,
  Star,
  Users,
  X,
} from 'lucide-react';
import { PushNotificationsCard } from '../components/PushNotificationsCard';
import { ResilientImage } from '../components/ResilientImage';
import { SeoHead } from '../components/SeoHead';
import { AdminAnalyticsTab } from '../components/admin/AdminAnalyticsTab';
import { AdminBannersTab } from '../components/admin/AdminBannersTab';
import { AdminCategoriesTab } from '../components/admin/AdminCategoriesTab';
import { AdminCustomersTab } from '../components/admin/AdminCustomersTab';
import { AdminEnquiriesTab } from '../components/admin/AdminEnquiriesTab';
import { AdminInventoryTab } from '../components/admin/AdminInventoryTab';
import { AdminOrdersTab } from '../components/admin/AdminOrdersTab';
import { AdminPaymentsTab } from '../components/admin/AdminPaymentsTab';
import { AdminReviewsTab } from '../components/admin/AdminReviewsTab';
import { AdminUsersRolesTab } from '../components/admin/AdminUsersRolesTab';
import { SimpleProductForm } from '../components/admin/SimpleProductForm';
import { SimpleProductList } from '../components/admin/SimpleProductList';
import {
  BUSINESS_CONFIG,
  buildTelHref,
  buildWhatsAppEnquiryUrl,
} from '../config/business';
import { formatCategoryAttributeEntries } from '../config/categoryAttributes';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { ASSETS } from '../data/categories';
import {
  authService,
  type TotpEnrollmentData,
  type TotpFactorSummary,
} from '../services/authService';
import { disablePushOnCurrentDevice } from '../services/pushNotifications';
import {
  type AdminActorSummary,
  DEFAULT_PAYMENT_CONFIG,
  deleteAdminProduct,
  fetchAdminAuthStatus,
  fetchAdminEnquiries,
  fetchAdminOrders,
  fetchPaymentGatewayConfig,
  fetchR2UploadStatus,
  logoutAdminSession,
  patchAdminSettings,
  saveAdminProduct,
  verifyAdminSession,
} from '../services/paymentGateway';
import {
  BusinessSettings,
  PaymentGatewayPublicConfig,
  Product,
} from '../types/store';

type AdminTab =
  | 'dashboard'
  | 'analytics'
  | 'products'
  | 'categories'
  | 'orders'
  | 'inventory'
  | 'customers'
  | 'enquiries'
  | 'reviews'
  | 'banners'
  | 'payments'
  | 'settings'
  | 'users';

const VALID_ADMIN_TABS: AdminTab[] = [
  'dashboard',
  'analytics',
  'products',
  'categories',
  'orders',
  'inventory',
  'customers',
  'enquiries',
  'reviews',
  'banners',
  'payments',
  'settings',
  'users',
];

function resolveAdminTab(section?: string): AdminTab {
  if (!section || section === 'login' || section === 'overview') return 'dashboard';
  return (VALID_ADMIN_TABS as string[]).includes(section) ? (section as AdminTab) : 'dashboard';
}

const ASSET_LIBRARY: { label: string; src: string }[] = [
  { label: 'Basmati Rice Bulk Sack', src: ASSETS.riceBulk },
  { label: 'Premium Rice Display', src: ASSETS.rice },
  { label: 'Traditional Sona Masoori Bowls', src: ASSETS.riceTraditional },
  { label: 'Golden Honey Drip Jar', src: ASSETS.honeyDrip },
  { label: 'Natural Honey Collection', src: ASSETS.honey },
  { label: 'Himalayan Comb Honey Jar', src: ASSETS.honeyHimalayan },
  { label: 'Spices on Terracotta', src: ASSETS.spicesTerracotta },
  { label: 'Indian Spices Assortment', src: ASSETS.spices },
  { label: 'Kashmiri Chilli & Cardamom', src: ASSETS.spicesKashmiri },
  { label: 'Handloom Cotton Kurtas', src: ASSETS.clothingKurtas },
  { label: 'Ethnic Clothing Set', src: ASSETS.clothingSet },
  { label: 'Hammered Copper Utensils', src: ASSETS.copperUtensils },
  { label: 'Solid Brass Utensils', src: ASSETS.brass },
  { label: 'Dark Moody Brassware', src: ASSETS.brassMoody },
  { label: 'Brass Tope & Serving Bowls', src: ASSETS.brassTope },
  { label: 'Gate Hardware & Kundi', src: ASSETS.gateHardware },
  { label: 'Metal Angles & Hinges', src: ASSETS.hardwareFittings },
  { label: 'Export Packaging Cartons', src: ASSETS.packaging },
];

function createBlankProduct(): Product {
  const uid = Date.now();
  return {
    id: `custom-${uid}`,
    slug: `new-product-${uid}`,
    name: "",
    category: "rice",
    categoryName: "Rice & Grains",
    subcategory: "Basmati Rice",
    shortSubtitle: "",
    description: "",
    highlights: ["Quality-checked by MK Traders before dispatch"],
    availability: "in_stock",
    status: "published",
    stockStatusLabel: "In Stock — Ready to Dispatch",
    stockQuantity: undefined,
    lowStockThreshold: 10,
    enableBuyNow: true,
    enableBulkEnquiry: true,
    bestseller: false,
    isNewArrival: true,
    packagingSummary: "kg",
    images: [],
    variants: [
      {
        id: `var-${uid}-1`,
        label: "kg",
        sellingUnit: "kg",
        weightOrSize: "kg",
        priceINR: 0,
        compareAtPriceINR: undefined,
        sku: `MK-${String(uid).slice(-5)}-1`,
        inStock: true,
        minOrderQty: 1,
      },
    ],
    sizes: [],
    colors: [],
    specifications: [
      { label: "Brand", value: "MK Traders" },
      { label: "Origin", value: "India" },
    ],
    packagingInfo: {
      retail: "Sealed retail packaging suitable for home & courier dispatch.",
      wholesaleExport: "Reinforced bulk sacks or 5-ply master cartons on request.",
      shelfLifeOrCare: "Store in a cool, dry place away from direct moisture.",
    },
    shippingInfo: {
      domestic: "Pan-India parcel and surface transport dispatch available.",
      international: "Export shipments quoted on confirmed destination and order volume.",
    },
    seoTitle: "",
    seoDescription: "",
    canonicalUrl: "",
    ogImage: "",
    faqEntries: [],
  };
}

export function AdminPage({ section: propSection }: { section?: string } = {}) {
  const params = useParams<{ section?: string | string[] }>();
  const rawSection = propSection ?? params?.section;
  const section = Array.isArray(rawSection) ? rawSection[0] : rawSection;
  const router = useRouter();

  const {
    allProducts: products,
    managedCategories,
    promoBanners,
    businessSettings,
    orderHistory,
    enquiries,
    addProduct,
    updateProduct,
    deleteProduct,
    updateBusinessSettings,
    resetBusinessSettings,
    mergeOrdersFromServer,
    mergeEnquiriesFromServer,
    refreshCatalog,
    formatPrice,
    showToast,
  } = useStore();

  const {
    isConfigured: isSupabaseAuthConfigured,
    isLoading: supabaseAuthLoading,
    isAuthenticated: isSupabaseSignedIn,
    profile: supabaseProfile,
    accessToken: supabaseAccessToken,
    signOut: signOutSupabase,
  } = useAuth();

  // Admin auth state (Supabase JWT verified server-side against public.user_roles + AAL2 MFA)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminActor, setAdminActor] = useState<AdminActorSummary | null>(null);
  const [authStatusLoading, setAuthStatusLoading] = useState(true);
  const [verifyingSupabaseAdmin, setVerifyingSupabaseAdmin] = useState(false);
  const [serverSupabaseEnabled, setServerSupabaseEnabled] = useState(false);
  const [mfaEnforced, setMfaEnforced] = useState(false);
  const [mfaChallengeActive, setMfaChallengeActive] = useState(false);
  const [mfaFactors, setMfaFactors] = useState<TotpFactorSummary[]>([]);
  const [selectedMfaFactorId, setSelectedMfaFactorId] = useState('');
  const [mfaCodeInput, setMfaCodeInput] = useState('');
  const [mfaEnrollment, setMfaEnrollment] = useState<TotpEnrollmentData | null>(null);
  const [mfaEnrollBusy, setMfaEnrollBusy] = useState(false);
  const [mfaCopiedSecret, setMfaCopiedSecret] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionExpiredReason, setSessionExpiredReason] = useState<string | null>(null);
  const [unauthorizedCustomerEmail, setUnauthorizedCustomerEmail] = useState<string | null>(null);

  // Admin panel navigation & live server data (synced to /admin/:section)
  const activeTab = resolveAdminTab(section);
  const setActiveTab = useCallback(
    (tab: AdminTab) => {
      router.push(`/admin/${tab}`);
    },
    [router],
  );
  const [gatewayConfig, setGatewayConfig] = useState<PaymentGatewayPublicConfig>(
    DEFAULT_PAYMENT_CONFIG,
  );
  const [r2Status, setR2Status] = useState<{
    r2BindingConfigured: boolean;
    publicBaseUrlConfigured: boolean;
  } | null>(null);
  const [syncingData, setSyncingData] = useState(false);

  // Product preview modal & editor state
  const [previewProduct, setPreviewProduct] = useState<Product | null>(null);
  const [previewImageIdx, setPreviewImageIdx] = useState(0);
  const [previewIsUnsavedDraft, setPreviewIsUnsavedDraft] = useState(false);

  const [editingMode, setEditingMode] = useState<'none' | 'create' | 'edit'>('none');
  const [draft, setDraft] = useState<Product>(createBlankProduct);
  const [savingProduct, setSavingProduct] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Business & Storefront settings form state
  const [settingsForm, setSettingsForm] = useState<BusinessSettings>(businessSettings);
  const [announcementsText, setAnnouncementsText] = useState(
    (businessSettings.announcementMessages || []).join('\n'),
  );
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const requestedAdminPath =
    section && section !== 'login' ? `/admin/${section}` : '/admin/dashboard';

  const handleSessionExpired = useCallback(
    (reason = 'Your admin session expired or was revoked. Please sign in again.') => {
      setAdminToken(null);
      setAdminActor(null);
      setEditingMode('none');
      setSessionExpiredReason(reason);
      router.replace(`/login?redirect=${encodeURIComponent(requestedAdminPath)}`);
      showToast('Admin session expired. Please sign in again.');
    },
    [router, requestedAdminPath, showToast],
  );

  // Check server admin auth status on load
  useEffect(() => {
    let active = true;
    fetchAdminAuthStatus()
      .then((res) => {
        if (!active) return;
        setServerSupabaseEnabled(Boolean(res.supabaseAuthEnabled));
        setMfaEnforced(Boolean(res.mfaEnforced));
      })
      .catch(() => {
        if (!active) return;
        setAuthError('Unable to reach the admin sign-in service right now. Please try again in a moment.');
      })
      .finally(() => {
        if (active) setAuthStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const loadTotpFactorsForChallenge = useCallback(async () => {
    const res = await authService.listVerifiedTotpFactors();
    if (res.ok && res.data && res.data.length > 0) {
      setMfaFactors(res.data);
      setSelectedMfaFactorId(res.data[0].id);
    } else {
      setMfaFactors([]);
      setSelectedMfaFactorId('');
    }
    setMfaChallengeActive(true);
  }, []);

  // Verify any active Supabase session strictly with the backend Worker (never trust client role)
  useEffect(() => {
    if (adminToken || supabaseAuthLoading) return;
    if (!isSupabaseSignedIn || !supabaseAccessToken) {
      setUnauthorizedCustomerEmail(null);
      setMfaChallengeActive(false);
      return;
    }

    let active = true;
    setVerifyingSupabaseAdmin(true);
    verifyAdminSession(supabaseAccessToken)
      .then(async (res) => {
        if (!active) return;
        if (res.ok) {
          setUnauthorizedCustomerEmail(null);
          setMfaChallengeActive(false);
          setSessionExpiredReason(null);
          setAdminToken(supabaseAccessToken);
          setAdminActor(res.actor);
        } else if (res.code === 'MFA_REQUIRED') {
          setUnauthorizedCustomerEmail(null);
          await loadTotpFactorsForChallenge();
        } else if (res.status === 403) {
          setUnauthorizedCustomerEmail(supabaseProfile?.email || 'Signed-in Customer Account');
        } else if (res.status === 401) {
          setSessionExpiredReason(res.error);
        } else {
          setAuthError(res.error);
        }
      })
      .finally(() => {
        if (active) setVerifyingSupabaseAdmin(false);
      });

    return () => {
      active = false;
    };
  }, [
    adminToken,
    supabaseAuthLoading,
    isSupabaseSignedIn,
    supabaseAccessToken,
    supabaseProfile?.email,
    loadTotpFactorsForChallenge,
  ]);

  // Unified login redirect: unauthenticated visitors to /admin (or /admin/login) are routed to /login
  useEffect(() => {
    if (adminToken) {
      if (section === 'login') {
        router.replace('/admin/dashboard');
      }
      return;
    }
    if (
      supabaseAuthLoading ||
      verifyingSupabaseAdmin ||
      mfaChallengeActive ||
      unauthorizedCustomerEmail
    ) {
      return;
    }
    if (!isSupabaseSignedIn) {
      router.replace(`/login?redirect=${encodeURIComponent(requestedAdminPath)}`);
    }
  }, [
    adminToken,
    section,
    supabaseAuthLoading,
    verifyingSupabaseAdmin,
    mfaChallengeActive,
    unauthorizedCustomerEmail,
    isSupabaseSignedIn,
    requestedAdminPath,
    router,
  ]);

  // Keep adminToken synchronized when Supabase silently refreshes the session JWT (~every 55-60 mins)
  useEffect(() => {
    if (!adminToken || !supabaseAccessToken || supabaseAccessToken === adminToken) return;
    let active = true;
    verifyAdminSession(supabaseAccessToken).then((res) => {
      if (!active) return;
      if (res.ok) {
        setAdminToken(supabaseAccessToken);
        setAdminActor(res.actor);
      }
    });
    return () => {
      active = false;
    };
  }, [adminToken, supabaseAccessToken]);

  const syncServerDashboardData = useCallback(
    async (token: string) => {
      setSyncingData(true);
      try {
        const verified = await verifyAdminSession(token);
        if (!verified.ok) {
          if (verified.status === 401 || verified.status === 403) {
            handleSessionExpired(verified.error);
            return;
          }
        } else {
          setAdminActor(verified.actor);
        }

        const [orders, serverEnquiries, gw, r2] = await Promise.all([
          fetchAdminOrders(token),
          fetchAdminEnquiries(token),
          fetchPaymentGatewayConfig(),
          fetchR2UploadStatus(token),
        ]);
        if (orders) mergeOrdersFromServer(orders);
        if (serverEnquiries) mergeEnquiriesFromServer(serverEnquiries);
        setGatewayConfig(gw);
        setR2Status(r2);
      } finally {
        setSyncingData(false);
      }
    },
    [mergeOrdersFromServer, mergeEnquiriesFromServer, handleSessionExpired],
  );

  useEffect(() => {
    if (adminToken) {
      syncServerDashboardData(adminToken);
    }
  }, [adminToken, syncServerDashboardData]);

  // Automatic client-side timer check for signed token expiration
  useEffect(() => {
    if (!adminToken || !adminActor?.expiresAt) return;
    const msRemaining = adminActor.expiresAt - Date.now();
    if (msRemaining <= 0) {
      handleSessionExpired('Your admin session expired. Please sign in again.');
      return;
    }
    const timer = window.setTimeout(() => {
      handleSessionExpired('Your admin session expired. Please sign in again.');
    }, Math.min(msRemaining, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [adminToken, adminActor?.expiresAt, handleSessionExpired]);

  const handleStartMfaEnrollment = async () => {
    setAuthError(null);
    setMfaEnrollBusy(true);
    const res = await authService.enrollTotpFactor('MK Traders Admin');
    setMfaEnrollBusy(false);
    if (!res.ok || !res.data) {
      setAuthError(res.error || 'Could not start authenticator app setup.');
      return;
    }
    setMfaEnrollment(res.data);
    setMfaCodeInput('');
  };

  const handleVerifyMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    const code = mfaCodeInput.replace(/\s+/g, '');
    const targetFactorId = mfaEnrollment ? mfaEnrollment.factorId : selectedMfaFactorId;
    if (!targetFactorId) {
      setAuthError(
        'Click "Set Up Authenticator App" below to enroll a TOTP factor on this administrator account.',
      );
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setAuthError('Enter the 6-digit verification code from your authenticator app.');
      return;
    }

    setAuthSubmitting(true);
    const mfaRes = mfaEnrollment
      ? await authService.verifyTotpEnrollment(targetFactorId, code)
      : await authService.verifyTotpCode(targetFactorId, code);
    if (!mfaRes.ok || !mfaRes.data) {
      setAuthSubmitting(false);
      setAuthError(mfaRes.error || 'Invalid authenticator code.');
      return;
    }

    const verified = await verifyAdminSession(mfaRes.data.accessToken);
    setAuthSubmitting(false);
    if (!verified.ok) {
      setAuthError(verified.error);
      return;
    }

    setMfaChallengeActive(false);
    setMfaEnrollment(null);
    setMfaCodeInput('');
    setUnauthorizedCustomerEmail(null);
    setAdminToken(mfaRes.data.accessToken);
    setAdminActor(verified.actor);
    if (section === 'login') router.push('/admin/dashboard');
    showToast(
      mfaEnrollment
        ? 'Authenticator enrolled & verified. Signed in to Admin Panel.'
        : 'MFA verified. Signed in to Admin Panel.',
    );
  };

  const handleSignOut = async () => {
    const tokenToRevoke = adminToken;
    setAdminToken(null);
    setAdminActor(null);
    setMfaChallengeActive(false);
    setMfaCodeInput('');
    setEditingMode('none');
    setSessionExpiredReason(null);
    if (tokenToRevoke) {
      await disablePushOnCurrentDevice({
        accessToken: tokenToRevoke,
        roleScope: 'admin',
      }).catch(() => {});
      await logoutAdminSession(tokenToRevoke);
    }
    await signOutSupabase();
    router.replace('/');
    showToast('Signed out of Admin Panel.');
  };


  const kpis = useMemo(() => {
    const inStock = products.filter((p) => p.availability === 'in_stock').length;
    const outOfStock = products.filter((p) => p.availability === 'out_of_stock').length;
    const totalRevenueINR = orderHistory
      .filter((o) => o.fulfillmentStatus !== 'cancelled')
      .reduce((sum, o) => sum + (o.totalINR || 0), 0);
    const pendingOrders = orderHistory.filter((o) =>
      ['pending', 'confirmed', 'packed'].includes(o.fulfillmentStatus || 'pending'),
    ).length;
    const fulfilledOrders = orderHistory.filter((o) =>
      ['shipped', 'delivered'].includes(o.fulfillmentStatus || ''),
    ).length;
    const openEnquiries = enquiries.filter((e) => (e.status || 'new') === 'new').length;
    return {
      totalProducts: products.length,
      inStock,
      outOfStock,
      totalOrders: orderHistory.length,
      pendingOrders,
      fulfilledOrders,
      totalRevenueINR,
      openEnquiries,
    };
  }, [products, orderHistory, enquiries]);

  const openCreateEditor = () => {
    setDraft(createBlankProduct());
    setFormError(null);
    setActiveTab("products");
    setEditingMode("create");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openEditEditor = (product: Product) => {
    const cloned: Product = JSON.parse(JSON.stringify(product));
    setDraft({
      ...cloned,
      enableBuyNow: cloned.enableBuyNow ?? true,
      enableBulkEnquiry: cloned.enableBulkEnquiry ?? true,
    });
    setFormError(null);
    setActiveTab("products");
    setEditingMode("edit");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const closeEditor = () => {
    setEditingMode("none");
    setFormError(null);
  };

  const orderedCategories = useMemo(
    () => [...managedCategories].sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  const openPreviewModal = (product: Product, isUnsavedDraft = false) => {
    setPreviewProduct(product);
    setPreviewImageIdx(0);
    setPreviewIsUnsavedDraft(isUnsavedDraft);
  };

  const handleSaveSimpleProduct = async (
    finalProduct: Product,
    targetStatus: "draft" | "published",
  ) => {
    if (savingProduct) return;
    setFormError(null);

    let persistedProduct: Product = finalProduct;
    if (adminToken) {
      setSavingProduct(true);
      const apiMode = editingMode === "edit" ? "edit" : "create";
      const res = await saveAdminProduct(
        adminToken,
        finalProduct as unknown as Record<string, unknown>,
        apiMode,
      );
      setSavingProduct(false);
      if (!res.ok) {
        if (res.status === 401) {
          handleSessionExpired(res.error);
        } else {
          setFormError(res.error);
          showToast(res.error);
        }
        return;
      }
      if (res.product) {
        persistedProduct = res.product as unknown as Product;
      }
    }

    if (editingMode === "create") {
      addProduct(persistedProduct);
    } else {
      updateProduct(persistedProduct);
    }
    void refreshCatalog();
    setEditingMode("none");
    showToast(
      targetStatus === "draft"
        ? `Saved "${persistedProduct.name}" as a draft.`
        : editingMode === "create"
        ? `Published "${persistedProduct.name}" to your store.`
        : `Saved and published "${persistedProduct.name}".`,
    );
  };

  const handleDeleteSimpleProduct = async (product: Product) => {
    if (adminToken) {
      const res = await deleteAdminProduct(adminToken, product.id);
      if (!res.ok) {
        if (res.status === 401) {
          handleSessionExpired(res.error);
        } else {
          showToast(res.error);
        }
        return;
      }
    }
    deleteProduct(product.id);
    void refreshCatalog();
    showToast(`Deleted "${product.name}".`);
  };

  const handleSaveBusinessSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsError(null);
    const parsedAnnouncements = announcementsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    const nextSettings: BusinessSettings = {
      ...settingsForm,
      brandName: settingsForm.brandName.trim() || 'MK Traders',
      phoneNumber: settingsForm.phoneNumber.trim() || businessSettings.phoneNumber,
      whatsappNumber: settingsForm.whatsappNumber.trim() || settingsForm.phoneNumber.trim(),
      address: settingsForm.address.trim(),
      businessHours: settingsForm.businessHours.trim(),
      showroomLabel:
        (settingsForm.showroomLabel || '').trim() || BUSINESS_CONFIG.showroom.label,
      showroomLatitude:
        typeof settingsForm.showroomLatitude === 'number' &&
        Number.isFinite(settingsForm.showroomLatitude) &&
        settingsForm.showroomLatitude >= -90 &&
        settingsForm.showroomLatitude <= 90
          ? settingsForm.showroomLatitude
          : BUSINESS_CONFIG.showroom.latitude,
      showroomLongitude:
        typeof settingsForm.showroomLongitude === 'number' &&
        Number.isFinite(settingsForm.showroomLongitude) &&
        settingsForm.showroomLongitude >= -180 &&
        settingsForm.showroomLongitude <= 180
          ? settingsForm.showroomLongitude
          : BUSINESS_CONFIG.showroom.longitude,
      bulkEnquiryHeading:
        settingsForm.bulkEnquiryHeading.trim() || 'Interested in Bulk Buying?',
      bulkEnquiryDescription:
        settingsForm.bulkEnquiryDescription.trim() ||
        'Looking to purchase in larger quantities? Contact our team to discuss bulk pricing, product availability, packaging and customised order requirements.',
      announcementMessages:
        parsedAnnouncements.length > 0 ? parsedAnnouncements : businessSettings.announcementMessages,
      freeShippingThresholdINR: Math.max(0, Number(settingsForm.freeShippingThresholdINR ?? 2500)),
      standardShippingINR: Math.max(0, Number(settingsForm.standardShippingINR ?? 150)),
      expressShippingINR: Math.max(0, Number(settingsForm.expressShippingINR ?? 320)),
      gstPercent: Math.min(28, Math.max(0, Number(settingsForm.gstPercent ?? 5))),
    };

    if (adminToken) {
      setSettingsSaving(true);
      const res = await patchAdminSettings(
        adminToken,
        nextSettings as unknown as Record<string, unknown>,
      );
      setSettingsSaving(false);
      if (!res.ok) {
        if (res.status === 401) {
          handleSessionExpired(res.error);
          return;
        }
        setSettingsError(res.error || 'Could not save store settings.');
        showToast(res.error || 'Could not save store settings.');
        return;
      }
    }

    updateBusinessSettings(nextSettings);
    setSettingsSaved(true);
    showToast('Store settings saved.');
    setTimeout(() => setSettingsSaved(false), 2200);
  };

  // =========================================================================
  // ADMIN AUTHENTICATION GATE (Server-Verified RBAC & Bearer Token in Memory)
  // =========================================================================
  if (!adminToken) {
    // Explicit Unauthorized Access view when a signed-in customer visits /admin
    if (unauthorizedCustomerEmail) {
      return (
        <div className="bg-[#F8F6F1] min-h-[82vh] flex items-center justify-center px-4 py-14">
          <SeoHead
            title="Unauthorized — Admin Access Required | MK Traders"
            description="Administrator privileges are required to access the MK Traders Control Center."
            path="/admin"
            noIndex
          />
          <div className="w-full max-w-md bg-white border border-red-200 rounded-2xl shadow-sm overflow-hidden">
            <div className="bg-[#7A1E1E] text-white px-6 py-6 border-b border-red-300/30">
              <div className="inline-flex items-center gap-2 text-red-100 text-xs font-bold uppercase tracking-wider mb-1.5">
                <Shield className="w-4 h-4" />
                <span>Access Restricted</span>
              </div>
              <h1 className="font-serif text-2xl font-semibold text-white">
                Administrator Access Required
              </h1>
              <p className="text-xs text-red-100/95 mt-1 leading-relaxed">
                You are currently signed in as <strong className="text-white">{unauthorizedCustomerEmail}</strong>. You need an authorized administrator account to view this page.
              </p>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-xs text-[#2E352D] leading-relaxed">
                This area is reserved for authorized MK Traders store administrators. If you manage this store, sign out and sign in with your administrator account.
              </p>
              <div className="flex flex-col gap-2.5">
                <Link
                  href="/account"
                  className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold inline-flex items-center justify-center transition-colors"
                >
                  Go to My Customer Account
                </Link>
                <button
                  type="button"
                  onClick={async () => {
                    await signOutSupabase();
                    setUnauthorizedCustomerEmail(null);
                    setAuthError(null);
                    router.replace(`/login?redirect=${encodeURIComponent(requestedAdminPath)}`);
                  }}
                  className="w-full h-10 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-[#141914] text-xs font-bold cursor-pointer"
                >
                  Sign Out &amp; Switch Account
                </button>
              </div>
              <div className="pt-3 border-t border-[#EFEAE0] flex items-center justify-between text-xs">
                <Link href="/" className="font-semibold text-[#173F32] hover:underline">
                  ← Return to Storefront
                </Link>
                <span className="text-[#4A5248] inline-flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#173F32]" />
                  <span>Protected Area</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      );
    }

    const canUseSupabaseAdminLogin = isSupabaseAuthConfigured && serverSupabaseEnabled;

    return (
      <div className="bg-[#F8F6F1] min-h-[82vh] flex items-center justify-center px-4 py-14">
        <SeoHead
          title="Admin Sign In | MK Traders"
          description="Secure sign-in for MK Traders store management, order fulfillment, products, and payment gateway controls."
          path="/admin"
          noIndex
        />

        <div className="w-full max-w-md bg-white border border-[#DED6C6] rounded-2xl shadow-sm overflow-hidden">
          <div className="bg-[#102B24] text-white px-6 py-6 border-b border-[#C4A46A]/35">
            <div className="inline-flex items-center gap-2 text-[#F0D89B] text-xs font-bold uppercase tracking-wider mb-1.5">
              <Lock className="w-4 h-4" />
              <span>MK Traders Store Admin</span>
            </div>
            <h1 className="font-serif text-2xl font-semibold text-white">
              {authStatusLoading || verifyingSupabaseAdmin
                ? 'Checking Admin Access...'
                : mfaChallengeActive
                ? 'Two-Factor Verification'
                : 'Administrator Sign In'}
            </h1>
            <p className="text-xs text-[#E8F0EA] mt-1 leading-relaxed">
              {authStatusLoading || verifyingSupabaseAdmin
                ? 'Please wait while we verify your administrator account.'
                : mfaChallengeActive
                ? 'Enter the 6-digit code from your authenticator app to continue.'
                : 'You need an authorized administrator account to access the store management panel.'}
            </p>
          </div>

          <div className="p-6 space-y-4">
            {!authStatusLoading && !canUseSupabaseAdminLogin && (
              <div
                role="alert"
                className="p-3.5 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] leading-relaxed"
              >
                <strong className="font-semibold block mb-0.5">
                  Admin Sign-In Temporarily Unavailable
                </strong>
                Administrator access is currently being set up for this store. Only authorized store
                administrators can sign in once setup is complete.
              </div>
            )}

            {sessionExpiredReason && (
              <div
                role="status"
                className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs font-semibold text-amber-950"
              >
                {sessionExpiredReason}
              </div>
            )}

            {authError && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-red-50 border border-red-300 text-xs font-semibold text-red-900"
              >
                {authError}
              </div>
            )}

            {mfaChallengeActive ? (
              <form onSubmit={handleVerifyMfaSubmit} className="space-y-4">
                {mfaFactors.length > 1 && (
                  <div>
                    <label
                      htmlFor="admin-mfa-factor"
                      className="block text-xs font-bold text-[#141914] mb-1.5"
                    >
                      Authenticator Device
                    </label>
                    <select
                      id="admin-mfa-factor"
                      value={selectedMfaFactorId}
                      onChange={(e) => setSelectedMfaFactorId(e.target.value)}
                      className="w-full h-11 px-3 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-sm text-[#141914]"
                    >
                      {mfaFactors.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.friendlyName || 'TOTP Authenticator'}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {mfaFactors.length === 0 && !mfaEnrollment ? (
                  <div className="space-y-3">
                    <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 leading-relaxed">
                      Admin access requires two-factor verification. Set up an authenticator app
                      (such as Google Authenticator, 1Password, or Authy) below to continue.
                    </div>
                    <button
                      type="button"
                      disabled={mfaEnrollBusy}
                      onClick={handleStartMfaEnrollment}
                      className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold transition-colors cursor-pointer disabled:opacity-60"
                    >
                      {mfaEnrollBusy
                        ? 'Preparing Authenticator QR Code...'
                        : 'Set Up Authenticator App (TOTP)'}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    {mfaEnrollment && (
                      <div className="p-4 rounded-xl bg-[#F8F6F1] border border-[#DED6C6] space-y-3">
                        <p className="text-xs font-bold text-[#141914]">
                          1. Scan this QR code in your authenticator app
                        </p>
                        <div className="flex justify-center bg-white p-3 rounded-lg border border-[#DED6C6]">
                          <img
                            src={mfaEnrollment.qrCode}
                            alt="TOTP Authenticator QR Code"
                            className="w-44 h-44 object-contain"
                          />
                        </div>
                        <div className="space-y-1">
                          <p className="text-[11px] font-semibold text-[#4A5248]">
                            Or enter this manual setup key:
                          </p>
                          <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white border border-[#DED6C6]">
                            <code className="text-[11px] font-mono text-[#141914] break-all">
                              {mfaEnrollment.secret}
                            </code>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  if (!navigator.clipboard?.writeText) {
                                    showToast('Clipboard access unavailable — copy the setup key manually.');
                                    return;
                                  }
                                  await navigator.clipboard.writeText(mfaEnrollment.secret);
                                  setMfaCopiedSecret(true);
                                  showToast('Authenticator setup key copied.');
                                  setTimeout(() => setMfaCopiedSecret(false), 2000);
                                } catch {
                                  showToast('Could not copy automatically — please copy the setup key manually.');
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#173F32]/30 text-[11px] font-semibold text-[#173F32] hover:bg-[#E7F0EA] shrink-0 cursor-pointer"
                            >
                              {mfaCopiedSecret ? (
                                <Check className="w-3 h-3" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              <span>{mfaCopiedSecret ? 'Copied' : 'Copy'}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    <div>
                      <label
                        htmlFor="admin-mfa-code"
                        className="block text-xs font-bold text-[#141914] mb-1.5"
                      >
                        {mfaEnrollment
                          ? '2. Enter the 6-Digit Code to Confirm Enrollment'
                          : '6-Digit Authenticator Code'}
                      </label>
                      <input
                        id="admin-mfa-code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        disabled={authSubmitting}
                        value={mfaCodeInput}
                        onChange={(e) => setMfaCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="123456"
                        className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-sm tracking-[0.25em] font-mono text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-2">
                  {(mfaFactors.length > 0 || mfaEnrollment) && (
                    <button
                      type="submit"
                      disabled={authSubmitting}
                      className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold transition-colors cursor-pointer disabled:opacity-60"
                    >
                      {authSubmitting
                        ? 'Verifying Code...'
                        : mfaEnrollment
                        ? 'Confirm Authenticator & Open Admin Panel'
                        : 'Verify & Open Admin Panel'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      await signOutSupabase();
                      setMfaChallengeActive(false);
                      setMfaEnrollment(null);
                      setMfaCodeInput('');
                      setAuthError(null);
                      router.replace(`/login?redirect=${encodeURIComponent(requestedAdminPath)}`);
                    }}
                    className="w-full h-10 rounded-lg border border-[#CFC6B4] text-xs font-bold text-[#141914] hover:border-[#173F32] cursor-pointer"
                  >
                    Sign Out &amp; Use Another Account
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <p className="text-xs text-[#2E352D] leading-relaxed">
                  {authStatusLoading || supabaseAuthLoading || verifyingSupabaseAdmin
                    ? 'Verifying your MK Traders session securely...'
                    : 'Please sign in through the MK Traders account sign-in page to continue to the Admin Panel.'}
                </p>
                {!authStatusLoading && !supabaseAuthLoading && !verifyingSupabaseAdmin && (
                  <button
                    type="button"
                    onClick={async () => {
                      // The login page bounces signed-in users straight back here,
                      // so end the stale session first.
                      if (isSupabaseSignedIn) await signOutSupabase();
                      setSessionExpiredReason(null);
                      setAuthError(null);
                      router.replace(`/login?redirect=${encodeURIComponent(requestedAdminPath)}`);
                    }}
                    className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    Continue to Sign In
                  </button>
                )}
              </div>
            )}

            <div className="pt-2 border-t border-[#EFEAE0] flex items-center justify-between text-xs">
              <Link href="/" className="font-semibold text-[#173F32] hover:underline">
                ← Return to Storefront
              </Link>
              <span className="text-[#2E352D] inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-[#173F32]" />
                <span>{mfaEnforced ? 'Two-Factor Protected' : 'Authorized Staff Only'}</span>
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const selectedCategoryInfo = managedCategories.find((c) => c.slug === draft.category);
  const previewTelHref = buildTelHref(settingsForm.phoneNumber);
  const previewWhatsappHref = buildWhatsAppEnquiryUrl(
    settingsForm.whatsappNumber || settingsForm.phoneNumber,
    'Royal 1121 Steam Basmati Rice',
    {
      variantLabel: '25 kg Sack',
      productUrl: (process.env.NEXT_PUBLIC_SITE_URL || 'https://mktraders.in')
        .trim()
        .replace(/\/+$/, ''),
    },
  );

  const navItems: {
    id: AdminTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
  }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
    { id: 'products', label: 'Products', icon: Package, badge: products.length },
    { id: 'categories', label: 'Categories', icon: FolderKanban, badge: managedCategories.length },
    { id: 'orders', label: 'Orders', icon: ShoppingBag, badge: kpis.pendingOrders || orderHistory.length },
    { id: 'inventory', label: 'Inventory', icon: Layers },
    { id: 'customers', label: 'Customers', icon: Users },
    { id: 'enquiries', label: 'Bulk Enquiries', icon: Inbox, badge: kpis.openEnquiries || enquiries.length },
    { id: 'reviews', label: 'Reviews', icon: Star },
    { id: 'banners', label: 'Banners', icon: ImageIcon, badge: promoBanners.length },
    { id: 'payments', label: 'Payments', icon: CreditCard },
    { id: 'settings', label: 'Settings', icon: Settings },
    { id: 'users', label: 'Roles & Audit', icon: Shield },
  ];

  return (
    <div className="bg-[#F8F6F1] min-h-screen pb-24 md:pb-16">
      <SeoHead
        title="Admin Control Center — Products, Orders & Payments | MK Traders"
        description="Complete MK Traders admin dashboard for products, inventory, order fulfillment, bulk enquiries, payment gateway readiness, and store settings."
        path="/admin"
        noIndex
      />

      {/* Admin Header Band */}
      <section className="bg-[#102B24] text-white border-b border-[#C4A46A]/35">
        <div className="mk-container py-6 sm:py-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#F0D89B]">
                  MK Traders Store Management
                </p>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#173F32] border border-[#C4A46A]/45 text-[10.5px] font-bold text-[#F0D89B] max-w-full min-w-0">
                  <ShieldCheck className="w-3 h-3 shrink-0" />
                  <span className="break-all">
                    {adminActor?.role === 'admin' ? 'Admin' : 'Super Admin'}
                    {adminActor?.email ? ` · ${adminActor.email}` : ''}
                  </span>
                </span>
              </div>
              <h1 className="font-serif text-2xl sm:text-3xl font-semibold text-white">
                Admin Control Center
              </h1>
              <p className="text-xs sm:text-sm text-[#E8F0EA] mt-1">
                Manage catalog products, fulfill customer orders, respond to bulk enquiries, and control payment gateways.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={openCreateEditor}
                className="h-9 px-4 rounded-lg bg-[#C4A46A] hover:bg-[#D5B77E] text-[#102B24] text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Upload New Product</span>
              </button>

              <Link
                href="/admin/settings#admin-push-notifications"
                className="h-9 px-3.5 rounded-lg border border-[#C4A46A]/55 text-white hover:bg-[#173F32] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Bell className="w-3.5 h-3.5 text-[#F0D89B]" />
                <span>Push Alerts</span>
              </Link>

              <Link
                href="/shop"
                className="h-9 px-3.5 rounded-lg border border-[#C4A46A]/55 text-white hover:bg-[#173F32] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[#F0D89B]" />
                <span>Live Store</span>
              </Link>

              <button
                type="button"
                onClick={handleSignOut}
                className="h-9 px-3 rounded-lg bg-[#173F32] hover:bg-[#1F5040] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5 text-[#F0D89B]" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>

          {/* 6-Tab Navigation */}
          <div className="flex flex-wrap items-center gap-2 mt-5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id === 'settings') {
                      setSettingsForm(businessSettings);
                      setAnnouncementsText((businessSettings.announcementMessages || []).join('\n'));
                    }
                    setActiveTab(item.id);
                    if (item.id !== 'products') setEditingMode('none');
                  }}
                  className={`h-10 px-3.5 rounded-lg text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer ${
                    active
                      ? 'bg-white text-[#102B24]'
                      : 'bg-[#173F32] text-white hover:bg-[#1F5241]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                  {typeof item.badge === 'number' && (
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold tabular-nums ${
                        active ? 'bg-[#173F32] text-white' : 'bg-[#102B24] text-[#F0D89B]'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <div className="mk-container py-6 sm:py-8">
        {/* ======================== TAB 1: DASHBOARD ======================== */}
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5">
                <p className="text-xs font-bold text-[#2E352D]">Total Order Value</p>
                <p className="text-2xl font-bold text-[#173F32] tabular-nums mt-1">
                  {formatPrice(kpis.totalRevenueINR)}
                </p>
                <p className="text-[11.5px] text-[#2E352D] mt-1">
                  Across {kpis.totalOrders} total {kpis.totalOrders === 1 ? 'order' : 'orders'}
                </p>
              </div>

              <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5">
                <p className="text-xs font-bold text-[#2E352D]">Orders Awaiting Fulfillment</p>
                <p className="text-2xl font-bold text-[#141914] tabular-nums mt-1">
                  {kpis.pendingOrders}
                </p>
                <p className="text-[11.5px] text-[#173F32] font-semibold mt-1">
                  {kpis.fulfilledOrders} shipped / delivered
                </p>
              </div>

              <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5">
                <p className="text-xs font-bold text-[#2E352D]">Active Catalog Products</p>
                <p className="text-2xl font-bold text-[#141914] tabular-nums mt-1">
                  {kpis.totalProducts}
                </p>
                <p className="text-[11.5px] text-[#2E352D] mt-1">
                  {kpis.inStock} in stock · {kpis.outOfStock} out of stock
                </p>
              </div>

              <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5">
                <p className="text-xs font-bold text-[#2E352D]">Payment Gateway Mode</p>
                <p className="text-xl font-bold text-[#173F32] uppercase mt-1">
                  {gatewayConfig.livePaymentsEnabled
                    ? `Live · ${gatewayConfig.activeProvider}`
                    : gatewayConfig.testCheckoutAllowed
                    ? `Test · ${gatewayConfig.activeProvider}`
                    : gatewayConfig.paymentEnvironment === 'misconfigured'
                    ? 'Misconfigured'
                    : 'Disabled'}
                </p>
                <p className="text-[11.5px] text-[#2E352D] mt-1">
                  {kpis.openEnquiries} new bulk {kpis.openEnquiries === 1 ? 'enquiry' : 'enquiries'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Recent Orders Snapshot */}
              <div className="lg:col-span-8 bg-white rounded-xl border border-[#DFD7C8] p-5 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#EFEAE0]">
                  <h2 className="text-base font-bold text-[#141914]">Recent Orders</h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('orders')}
                    className="text-xs font-bold text-[#173F32] hover:underline cursor-pointer"
                  >
                    Open Orders &amp; Fulfillment →
                  </button>
                </div>

                {orderHistory.length === 0 ? (
                  <p className="text-xs text-[#2E352D] py-6 text-center">
                    No orders placed yet. Complete a test checkout or live purchase to manage fulfillment here.
                  </p>
                ) : (
                  <div className="divide-y divide-[#EFEAE0]">
                    {orderHistory.slice(0, 6).map((order) => (
                      <div
                        key={order.orderNumber}
                        className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div>
                          <p className="font-bold text-[#141914] tabular-nums">
                            #{order.orderNumber} · {order.customer.fullName}
                          </p>
                          <p className="text-[#2E352D]">
                            {order.customer.city}, {order.customer.countryName} ·{' '}
                            {new Date(order.createdAt).toLocaleDateString()}
                          </p>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="px-2 py-0.5 rounded bg-[#EFE8D8] text-[#141914] font-bold capitalize">
                            {order.fulfillmentStatus || 'pending'}
                          </span>
                          <span className="font-bold text-[#173F32] tabular-nums">
                            {formatPrice(order.totalINR)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Quick Admin Actions */}
              <div className="lg:col-span-4 bg-white rounded-xl border border-[#DFD7C8] p-5 space-y-3">
                <h2 className="text-base font-bold text-[#141914] pb-3 border-b border-[#EFEAE0]">
                  Quick Controls
                </h2>
                <button
                  type="button"
                  onClick={openCreateEditor}
                  className="w-full h-10 px-4 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold flex items-center justify-between cursor-pointer"
                >
                  <span>Upload &amp; Publish Product</span>
                  <Plus className="w-4 h-4 text-[#F0D89B]" />
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('orders')}
                  className="w-full h-10 px-4 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold flex items-center justify-between cursor-pointer"
                >
                  <span>Fulfill &amp; Dispatch Orders</span>
                  <ShoppingBag className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('payments')}
                  className="w-full h-10 px-4 rounded-lg border border-[#CFC6B4] bg-[#FAF8F4] hover:border-[#173F32] text-[#141914] text-xs font-bold flex items-center justify-between cursor-pointer"
                >
                  <span>Payment Gateway Setup</span>
                  <CreditCard className="w-4 h-4 text-[#173F32]" />
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('analytics')}
                  className="w-full h-10 px-4 rounded-lg border border-[#173F32] bg-[#EDF3EF] hover:bg-[#DFECE4] text-[#173F32] text-xs font-bold flex items-center justify-between cursor-pointer"
                >
                  <span>Revenue &amp; Sales Analytics</span>
                  <BarChart3 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsForm(businessSettings);
                    setAnnouncementsText((businessSettings.announcementMessages || []).join('\n'));
                    setActiveTab('settings');
                  }}
                  className="w-full h-10 px-4 rounded-lg border border-[#CFC6B4] bg-[#FAF8F4] hover:border-[#173F32] text-[#141914] text-xs font-bold flex items-center justify-between cursor-pointer"
                >
                  <span>Edit Shipping, GST &amp; Contacts</span>
                  <Settings className="w-4 h-4 text-[#173F32]" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ======================== TAB: ANALYTICS ======================== */}
        {activeTab === 'analytics' && (
          <AdminAnalyticsTab
            adminToken={adminToken}
            onJumpToInventory={() => setActiveTab('inventory')}
          />
        )}

        {/* ======================== TAB 2: PRODUCTS ======================== */}
        {activeTab === "products" && (
          <div className="space-y-6">
            {editingMode !== "none" ? (
              <SimpleProductForm
                key={`${editingMode}-${draft.id}`}
                mode={editingMode}
                initialProduct={draft}
                categories={orderedCategories}
                existingProducts={products}
                brandName={businessSettings.brandName || "MK Traders"}
                adminToken={adminToken}
                r2Status={r2Status}
                photoLibrary={ASSET_LIBRARY}
                saving={savingProduct}
                serverError={formError}
                onSave={handleSaveSimpleProduct}
                onCancel={closeEditor}
                onPreview={(preview) => openPreviewModal(preview, true)}
                onNotify={showToast}
              />
            ) : (
              <SimpleProductList
                products={products}
                categories={orderedCategories}
                formatPrice={formatPrice}
                onAddProduct={openCreateEditor}
                onEditProduct={openEditEditor}
                onDeleteProduct={handleDeleteSimpleProduct}
              />
            )}
          </div>
        )}

        {/* ======================== TAB: CATEGORIES ======================== */}
        {activeTab === 'categories' && <AdminCategoriesTab adminToken={adminToken} />}

        {/* ======================== TAB: ORDERS & FULFILLMENT ======================== */}
        {activeTab === 'orders' && (
          <AdminOrdersTab
            adminToken={adminToken}
            onRefresh={() => syncServerDashboardData(adminToken)}
            refreshing={syncingData}
          />
        )}

        {/* ======================== TAB: INVENTORY ======================== */}
        {activeTab === 'inventory' && <AdminInventoryTab adminToken={adminToken} />}

        {/* ======================== TAB: CUSTOMERS ======================== */}
        {activeTab === 'customers' && <AdminCustomersTab adminToken={adminToken} />}

        {/* ======================== TAB: BULK ENQUIRIES ======================== */}
        {activeTab === 'enquiries' && (
          <AdminEnquiriesTab
            adminToken={adminToken}
            onRefresh={() => syncServerDashboardData(adminToken)}
            refreshing={syncingData}
          />
        )}

        {/* ======================== TAB: REVIEWS MODERATION ======================== */}
        {activeTab === 'reviews' && <AdminReviewsTab adminToken={adminToken} />}

        {/* ======================== TAB: BANNERS ======================== */}
        {activeTab === 'banners' && <AdminBannersTab adminToken={adminToken} />}

        {/* ======================== TAB: PAYMENT GATEWAY ======================== */}
        {activeTab === 'payments' && (
          <AdminPaymentsTab
            adminToken={adminToken}
            gatewayConfig={gatewayConfig}
            onGatewayChange={setGatewayConfig}
            onRefresh={() => syncServerDashboardData(adminToken)}
            refreshing={syncingData}
          />
        )}

        {/* ======================== TAB: ROLES & AUDIT LOGS ======================== */}
        {activeTab === 'users' && (
          <AdminUsersRolesTab
            adminToken={adminToken}
            actorRole={adminActor?.role || 'super_admin'}
            onSessionExpired={() => handleSessionExpired()}
          />
        )}

        {/* ======================== TAB 6: STORE & CONTACT SETTINGS ======================== */}
        {activeTab === 'settings' && (
          <form onSubmit={handleSaveBusinessSettings} className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-8 bg-white rounded-2xl border border-[#DFD7C8] p-5 sm:p-6 space-y-6">
                <div className="pb-3 border-b border-[#EFEAE0]">
                  <h2 className="text-lg font-bold text-[#141914]">
                    Business Contact, Shipping &amp; Storefront Settings
                  </h2>
                  <p className="text-xs text-[#2E352D] mt-0.5">
                    Updates apply immediately to the announcement bar, checkout shipping rates, GST calculation, footer, and product Bulk Enquiry buttons.
                  </p>
                </div>

                {/* Official Contact Details */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-[#141914] mb-1">
                      Brand / Store Name
                    </label>
                    <input
                      type="text"
                      value={settingsForm.brandName}
                      onChange={(e) =>
                        setSettingsForm((prev) => ({ ...prev, brandName: e.target.value }))
                      }
                      className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#141914] mb-1">
                      Official Phone Number (Call Now)
                    </label>
                    <input
                      type="tel"
                      value={settingsForm.phoneNumber}
                      onChange={(e) =>
                        setSettingsForm((prev) => ({ ...prev, phoneNumber: e.target.value }))
                      }
                      className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#141914] mb-1">
                      WhatsApp Business Number
                    </label>
                    <input
                      type="tel"
                      value={settingsForm.whatsappNumber}
                      onChange={(e) =>
                        setSettingsForm((prev) => ({ ...prev, whatsappNumber: e.target.value }))
                      }
                      className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#141914] mb-1">
                      Sales Email
                    </label>
                    <input
                      type="email"
                      value={settingsForm.salesEmail}
                      onChange={(e) =>
                        setSettingsForm((prev) => ({ ...prev, salesEmail: e.target.value }))
                      }
                      className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#141914] mb-1">
                      Export / Bulk Desk Email
                    </label>
                    <input
                      type="email"
                      value={settingsForm.exportEmail}
                      onChange={(e) =>
                        setSettingsForm((prev) => ({ ...prev, exportEmail: e.target.value }))
                      }
                      className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#141914] mb-1">
                      Business Hours
                    </label>
                    <input
                      type="text"
                      value={settingsForm.businessHours}
                      onChange={(e) =>
                        setSettingsForm((prev) => ({ ...prev, businessHours: e.target.value }))
                      }
                      className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-[#141914] mb-1">
                    Business Address
                  </label>
                  <input
                    type="text"
                    value={settingsForm.address}
                    onChange={(e) =>
                      setSettingsForm((prev) => ({ ...prev, address: e.target.value }))
                    }
                    className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                  />
                </div>

                {/* Showroom Location Coordinates & Label */}
                <div className="pt-4 border-t border-[#EFEAE0] space-y-3">
                  <h3 className="text-sm font-bold text-[#173F32] uppercase tracking-wider">
                    Showroom Location &amp; Google Maps Pin
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-[#141914] mb-1">
                        Showroom Label
                      </label>
                      <input
                        type="text"
                        value={settingsForm.showroomLabel ?? BUSINESS_CONFIG.showroom.label}
                        onChange={(e) =>
                          setSettingsForm((prev) => ({
                            ...prev,
                            showroomLabel: e.target.value,
                          }))
                        }
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#141914] mb-1">
                        Latitude
                      </label>
                      <input
                        type="number"
                        step="0.0000001"
                        min={-90}
                        max={90}
                        value={settingsForm.showroomLatitude ?? BUSINESS_CONFIG.showroom.latitude}
                        onChange={(e) =>
                          setSettingsForm((prev) => ({
                            ...prev,
                            showroomLatitude: Number(e.target.value),
                          }))
                        }
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm tabular-nums text-[#141914]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#141914] mb-1">
                        Longitude
                      </label>
                      <input
                        type="number"
                        step="0.0000001"
                        min={-180}
                        max={180}
                        value={settingsForm.showroomLongitude ?? BUSINESS_CONFIG.showroom.longitude}
                        onChange={(e) =>
                          setSettingsForm((prev) => ({
                            ...prev,
                            showroomLongitude: Number(e.target.value),
                          }))
                        }
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm tabular-nums text-[#141914]"
                      />
                    </div>
                  </div>
                </div>

                {/* GST Controls */}
                <div className="pt-4 border-t border-[#EFEAE0] space-y-3">
                  <h3 className="text-sm font-bold text-[#173F32] uppercase tracking-wider">
                    Tax Estimate Settings
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-[#141914] mb-1">
                        GST Estimate (%)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={28}
                        value={settingsForm.gstPercent ?? 5}
                        onChange={(e) =>
                          setSettingsForm((prev) => ({
                            ...prev,
                            gstPercent: Number(e.target.value),
                          }))
                        }
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm tabular-nums text-[#141914]"
                      />
                    </div>
                  </div>
                </div>

                {/* Top Announcement Strip Editor */}
                <div className="pt-4 border-t border-[#EFEAE0] space-y-2">
                  <label className="block text-xs font-bold text-[#141914]">
                    Top Announcement Strip Messages (One message per line)
                  </label>
                  <textarea
                    rows={4}
                    value={announcementsText}
                    onChange={(e) => setAnnouncementsText(e.target.value)}
                    className="w-full p-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                  />
                </div>

                {/* Bulk Enquiry Copy */}
                <div className="pt-4 border-t border-[#EFEAE0] space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-[#141914] mb-1">
                      Product Page Bulk Section Heading
                    </label>
                    <input
                      type="text"
                      value={settingsForm.bulkEnquiryHeading}
                      onChange={(e) =>
                        setSettingsForm((prev) => ({
                          ...prev,
                          bulkEnquiryHeading: e.target.value,
                        }))
                      }
                      className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#141914] mb-1">
                      Product Page Bulk Section Description
                    </label>
                    <textarea
                      rows={2}
                      value={settingsForm.bulkEnquiryDescription}
                      onChange={(e) =>
                        setSettingsForm((prev) => ({
                          ...prev,
                          bulkEnquiryDescription: e.target.value,
                        }))
                      }
                      className="w-full p-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                    />
                  </div>
                </div>

                {/* Social Links */}
                <div className="pt-4 border-t border-[#EFEAE0] space-y-3">
                  <h3 className="text-sm font-bold text-[#173F32] uppercase tracking-wider">
                    Official Social Channels (Optional)
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-[#141914] mb-1">
                        Instagram URL
                      </label>
                      <input
                        type="url"
                        value={settingsForm.socialLinks?.instagram || ''}
                        onChange={(e) =>
                          setSettingsForm((prev) => ({
                            ...prev,
                            socialLinks: {
                              ...prev.socialLinks,
                              instagram: e.target.value,
                            },
                          }))
                        }
                        placeholder="https://instagram.com/..."
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#141914] mb-1">
                        Facebook URL
                      </label>
                      <input
                        type="url"
                        value={settingsForm.socialLinks?.facebook || ''}
                        onChange={(e) =>
                          setSettingsForm((prev) => ({
                            ...prev,
                            socialLinks: {
                              ...prev.socialLinks,
                              facebook: e.target.value,
                            },
                          }))
                        }
                        placeholder="https://facebook.com/..."
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#141914] mb-1">
                        YouTube URL
                      </label>
                      <input
                        type="url"
                        value={settingsForm.socialLinks?.youtube || ''}
                        onChange={(e) =>
                          setSettingsForm((prev) => ({
                            ...prev,
                            socialLinks: {
                              ...prev.socialLinks,
                              youtube: e.target.value,
                            },
                          }))
                        }
                        placeholder="https://youtube.com/..."
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                      />
                    </div>
                  </div>
                </div>

                <div className="pt-3 border-t border-[#EFEAE0] flex flex-wrap items-center justify-between gap-3">
                  {settingsError && (
                    <p role="alert" className="text-xs font-semibold text-[#8F2420] w-full">
                      {settingsError}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      resetBusinessSettings();
                      setSettingsForm(businessSettings);
                      setSettingsError(null);
                    }}
                    className="h-10 px-4 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset Defaults</span>
                  </button>

                  <button
                    type="submit"
                    disabled={settingsSaving}
                    className="h-10 px-6 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {settingsSaving ? (
                      <span>Saving Settings...</span>
                    ) : settingsSaved ? (
                      <>
                        <Check className="w-4 h-4 text-[#F0D89B]" />
                        <span>Settings Saved</span>
                      </>
                    ) : (
                      <>
                        <Save className="w-4 h-4 text-[#F0D89B]" />
                        <span>Save Store Settings</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Live Bulk Contact Card Preview */}
              <aside className="lg:col-span-4 bg-white rounded-2xl border border-[#DFD7C8] p-5 space-y-4">
                <p className="text-xs font-bold uppercase tracking-wider text-[#173F32]">
                  Live Product Page Bulk Card Preview
                </p>
                <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#E2DACB] space-y-3">
                  <h3 className="text-base font-bold text-[#141914]">
                    {settingsForm.bulkEnquiryHeading}
                  </h3>
                  <p className="text-xs text-[#2E352D] leading-relaxed">
                    {settingsForm.bulkEnquiryDescription}
                  </p>
                  <div className="flex flex-col gap-2 pt-1">
                    <a
                      href={previewWhatsappHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-10 px-4 rounded-lg bg-[#1F7A4D] hover:bg-[#17613D] text-white text-xs font-bold inline-flex items-center justify-center gap-2"
                    >
                      <MessageCircle className="w-4 h-4" />
                      <span>Chat on WhatsApp</span>
                    </a>
                    <a
                      href={previewTelHref}
                      className="h-10 px-4 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold inline-flex items-center justify-center gap-2"
                    >
                      <Phone className="w-4 h-4" />
                      <span>Call {settingsForm.phoneNumber}</span>
                    </a>
                  </div>
                </div>
              </aside>
            </div>
          </form>
        )}

        {activeTab === 'settings' && (
          <div className="mt-6 bg-white rounded-2xl border border-[#DFD7C8] p-5 sm:p-6">
            <PushNotificationsCard
              id="admin-push-notifications"
              roleScope="admin"
              accessToken={adminToken}
            />
          </div>
        )}
      </div>

      {/* Product Preview Modal (Supports Multi-Image Gallery & Unsaved Draft Preview) */}
      {previewProduct && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${previewProduct.name}`}
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          onClick={() => setPreviewProduct(null)}
        >
          <div
            className="bg-white rounded-2xl border border-[#DFD7C8] max-w-2xl w-full max-h-[88vh] overflow-y-auto shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#173F32]">
                  {previewIsUnsavedDraft ? 'Unsaved Draft Preview' : 'Storefront Product Preview'} · Status:{' '}
                  {(previewProduct.status || 'published').toUpperCase()}
                </p>
                <h3 className="text-base font-bold text-[#141914]">{previewProduct.name}</h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewProduct(null)}
                aria-label="Close preview"
                className="w-8 h-8 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div className="space-y-2.5">
                <div className="relative aspect-square rounded-xl overflow-hidden bg-[#F3EFE6] border border-[#DFD7C8]">
                  <ResilientImage
                    src={
                      previewProduct.images[previewImageIdx]?.src ||
                      previewProduct.images[0]?.src ||
                      ''
                    }
                    alt={
                      previewProduct.images[previewImageIdx]?.alt || previewProduct.name
                    }
                    className="w-full h-full object-cover"
                  />
                  {previewProduct.images.length > 1 && (
                    <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-white/90 text-[#141914] text-[11px] font-bold tabular-nums">
                      {Math.min(previewImageIdx + 1, previewProduct.images.length)} /{' '}
                      {previewProduct.images.length}
                    </span>
                  )}
                </div>
                {previewProduct.images.length > 1 && (
                  <div className="flex items-center gap-2 overflow-x-auto pb-1">
                    {previewProduct.images.map((img, idx) => (
                      <button
                        key={`prev-thumb-${idx}`}
                        type="button"
                        onClick={() => setPreviewImageIdx(idx)}
                        className={`w-12 h-12 rounded-lg overflow-hidden border-2 shrink-0 bg-[#F3EFE6] cursor-pointer ${
                          idx === previewImageIdx
                            ? 'border-[#173F32]'
                            : 'border-transparent opacity-70 hover:opacity-100'
                        }`}
                      >
                        <ResilientImage
                          src={img.src}
                          alt={img.alt}
                          className="w-full h-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[#173F32] font-bold">{previewProduct.categoryName}</span>
                  {previewProduct.subcategory && (
                    <span className="text-[#2E352D]">· {previewProduct.subcategory}</span>
                  )}
                </div>
                <p className="text-[#2E352D] leading-relaxed">{previewProduct.description}</p>
                {previewProduct.sizes && previewProduct.sizes.length > 0 && (
                  <p className="text-[#141914]">
                    <strong>Sizes:</strong> {previewProduct.sizes.join(', ')}
                  </p>
                )}
                {previewProduct.colors && previewProduct.colors.length > 0 && (
                  <p className="text-[#141914]">
                    <strong>Colours:</strong> {previewProduct.colors.map((c) => c.name).join(', ')}
                  </p>
                )}
                {formatCategoryAttributeEntries(
                  previewProduct.category,
                  previewProduct.categoryAttributes,
                ).length > 0 && (
                  <div className="space-y-1 pt-2 border-t border-[#EFEAE0]">
                    <p className="font-bold text-[#141914]">Category Attributes:</p>
                    <div className="grid grid-cols-1 gap-1">
                      {formatCategoryAttributeEntries(
                        previewProduct.category,
                        previewProduct.categoryAttributes,
                      ).map((attr) => (
                        <p key={attr.key} className="text-[#2E352D]">
                          <strong className="text-[#141914]">{attr.label}:</strong>{' '}
                          {attr.displayValue}
                        </p>
                      ))}
                    </div>
                  </div>
                )}
                <div className="space-y-1.5 pt-2 border-t border-[#EFEAE0]">
                  <p className="font-bold text-[#141914]">Pack Variants ({previewProduct.variants.length}):</p>
                  {previewProduct.variants.map((v) => (
                    <div
                      key={v.id}
                      className="flex items-center justify-between gap-2 py-1 border-b border-[#F3EFE6]"
                    >
                      <span className="text-[#141914] font-medium">
                        {v.label} ({v.sku}) · MOQ {v.minOrderQty}
                        {!v.inStock ? ' · Out of stock' : ''}
                      </span>
                      <span className="font-bold text-[#173F32] tabular-nums shrink-0">
                        {formatPrice(v.priceINR)}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="pt-2 flex flex-wrap gap-2">
                  {previewIsUnsavedDraft ? (
                    <button
                      type="button"
                      onClick={() => setPreviewProduct(null)}
                      className="h-9 px-4 rounded-lg bg-[#173F32] text-white font-bold cursor-pointer"
                    >
                      Return to Editor
                    </button>
                  ) : (
                    <>
                      <Link
                        href={`/product/${previewProduct.slug}`}
                        className="h-9 px-4 rounded-lg bg-[#173F32] text-white font-bold inline-flex items-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Open Live Page</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => {
                          const target = previewProduct;
                          setPreviewProduct(null);
                          openEditEditor(target);
                        }}
                        className="h-9 px-4 rounded-lg border border-[#173F32] text-[#173F32] font-bold cursor-pointer"
                      >
                        Edit Product
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
