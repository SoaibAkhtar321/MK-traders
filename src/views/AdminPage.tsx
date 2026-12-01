'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CreditCard,
  ExternalLink,
  Eye,
  FolderKanban,
  Image as ImageIcon,
  ImagePlus,
  Inbox,
  Layers,
  LayoutDashboard,
  Lock,
  LogOut,
  MessageCircle,
  Package,
  Pencil,
  Phone,
  Plus,
  RotateCcw,
  Save,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  ShoppingBag,
  Star,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { ResilientImage } from '../components/ResilientImage';
import { SeoHead } from '../components/SeoHead';
import { AdminBannersTab } from '../components/admin/AdminBannersTab';
import { AdminCategoriesTab } from '../components/admin/AdminCategoriesTab';
import { AdminCustomersTab } from '../components/admin/AdminCustomersTab';
import { AdminEnquiriesTab } from '../components/admin/AdminEnquiriesTab';
import { AdminInventoryTab } from '../components/admin/AdminInventoryTab';
import { AdminOrdersTab } from '../components/admin/AdminOrdersTab';
import { AdminPaymentsTab } from '../components/admin/AdminPaymentsTab';
import { AdminUsersRolesTab } from '../components/admin/AdminUsersRolesTab';
import { buildTelHref, buildWhatsAppEnquiryUrl } from '../config/business';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { ASSETS } from '../data/categories';
import { extractR2ObjectKey } from '../lib/mediaUrl';
import { authService } from '../services/authService';
import {
  type AdminActorSummary,
  DEFAULT_PAYMENT_CONFIG,
  deleteAdminProduct,
  deleteImageFromR2,
  fetchAdminAuthStatus,
  fetchAdminEnquiries,
  fetchAdminOrders,
  fetchPaymentGatewayConfig,
  fetchR2UploadStatus,
  loginAdminPasscode,
  logoutAdminSession,
  patchAdminSettings,
  saveAdminProduct,
  setupAdminPasscode,
  uploadImageToR2,
  verifyAdminSession,
} from '../services/paymentGateway';
import {
  BusinessSettings,
  CategorySlug,
  PaymentGatewayPublicConfig,
  Product,
  ProductGalleryImage,
  ProductVariant,
} from '../types/store';

type AdminTab =
  | 'dashboard'
  | 'products'
  | 'categories'
  | 'orders'
  | 'inventory'
  | 'customers'
  | 'enquiries'
  | 'banners'
  | 'payments'
  | 'settings'
  | 'users';

const VALID_ADMIN_TABS: AdminTab[] = [
  'dashboard',
  'products',
  'categories',
  'orders',
  'inventory',
  'customers',
  'enquiries',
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

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function isSafeImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.startsWith('/')) return true;
  if (/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

async function compressImageFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const maxSide = 720;
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          if (width >= height) {
            height = Math.round((height * maxSide) / width);
            width = maxSide;
          } else {
            width = Math.round((width * maxSide) / height);
            height = maxSide;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(reader.result as string);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.78));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

function createBlankProduct(): Product {
  const uid = Date.now();
  return {
    id: `custom-${uid}`,
    slug: `new-product-${uid}`,
    name: '',
    category: 'rice',
    categoryName: 'Rice & Grains',
    subcategory: 'Basmati Rice',
    shortSubtitle: '',
    description: '',
    highlights: ['Quality-checked by MK Traders before dispatch'],
    availability: 'in_stock',
    status: 'published',
    stockStatusLabel: 'In Stock — Ready to Dispatch',
    stockQuantity: undefined,
    lowStockThreshold: 10,
    enableBuyNow: true,
    enableBulkEnquiry: true,
    bestseller: false,
    isNewArrival: true,
    packagingSummary: '1 kg Pack & Bulk Options',
    images: [
      {
        src: ASSETS.rice,
        alt: 'Product preview image',
        caption: 'Primary product view',
      },
    ],
    variants: [
      {
        id: `var-${uid}-1`,
        label: '1 kg Pack',
        sellingUnit: '1 kg Pack',
        weightOrSize: '1 kg',
        priceINR: 240,
        compareAtPriceINR: undefined,
        sku: `MK-${String(uid).slice(-5)}-1`,
        inStock: true,
        minOrderQty: 1,
      },
    ],
    sizes: [],
    colors: [],
    specifications: [
      { label: 'Brand', value: 'MK Traders' },
      { label: 'Origin', value: 'India' },
    ],
    packagingInfo: {
      retail: 'Sealed retail packaging suitable for home & courier dispatch.',
      wholesaleExport: 'Reinforced bulk sacks or 5-ply master cartons on request.',
      shelfLifeOrCare: 'Store in a cool, dry place away from direct moisture.',
    },
    shippingInfo: {
      domestic: 'Pan-India parcel and surface transport dispatch available.',
      international: 'Export shipments quoted on confirmed destination and order volume.',
    },
    seoTitle: '',
    seoDescription: '',
  };
}

function buildCategoryVariantPreset(category: CategorySlug): {
  variants: ProductVariant[];
  sizes?: string[];
} {
  const uid = String(Date.now()).slice(-5);
  if (category === 'rice') {
    return {
      variants: [
        { id: `v-${uid}-1`, label: '1 kg Pack', sellingUnit: '1 kg Pack', weightOrSize: '1 kg', priceINR: 165, sku: `MKR-${uid}-1K`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-2`, label: '5 kg Bag', sellingUnit: '5 kg Bag', weightOrSize: '5 kg', priceINR: 780, sku: `MKR-${uid}-5K`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-3`, label: '25 kg Sack', sellingUnit: '25 kg Sack', weightOrSize: '25 kg', priceINR: 3450, sku: `MKR-${uid}-25K`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-4`, label: '50 kg Sack', sellingUnit: '50 kg Sack', weightOrSize: '50 kg', priceINR: 6600, sku: `MKR-${uid}-50K`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-5`, label: 'Quintal (100 kg)', sellingUnit: 'Quintal (100 kg)', weightOrSize: '100 kg', priceINR: 12800, sku: `MKR-${uid}-1Q`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-6`, label: '1 Tonne (1000 kg)', sellingUnit: 'Metric Tonne', weightOrSize: '1000 kg', priceINR: 122000, sku: `MKR-${uid}-1T`, inStock: true, minOrderQty: 1 },
      ],
    };
  }
  if (category === 'honey') {
    return {
      variants: [
        { id: `v-${uid}-1`, label: '500 g Jar', sellingUnit: '500 g Jar', weightOrSize: '500 g', priceINR: 380, sku: `MKH-${uid}-500G`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-2`, label: '1 kg Jar', sellingUnit: '1 kg Jar', weightOrSize: '1 kg', priceINR: 720, sku: `MKH-${uid}-1K`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-3`, label: '5 kg Container', sellingUnit: '5 kg Container', weightOrSize: '5 kg', priceINR: 3250, sku: `MKH-${uid}-5K`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-4`, label: '25 kg Bulk Pail', sellingUnit: '25 kg Pail', weightOrSize: '25 kg', priceINR: 14800, sku: `MKH-${uid}-25K`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-5`, label: '50 kg Export Drum', sellingUnit: '50 kg Drum', weightOrSize: '50 kg', priceINR: 28500, sku: `MKH-${uid}-50K`, inStock: true, minOrderQty: 1 },
      ],
    };
  }
  if (category === 'spices-masala') {
    return {
      variants: [
        { id: `v-${uid}-1`, label: '1 kg Pouch', sellingUnit: '1 kg Pouch', weightOrSize: '1 kg', priceINR: 340, sku: `MKS-${uid}-1K`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-2`, label: '5 kg Trade Bag', sellingUnit: '5 kg Bag', weightOrSize: '5 kg', priceINR: 1580, sku: `MKS-${uid}-5K`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-3`, label: '10 kg Bulk Bag', sellingUnit: '10 kg Bag', weightOrSize: '10 kg', priceINR: 3050, sku: `MKS-${uid}-10K`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-4`, label: '25 kg Master Sack', sellingUnit: '25 kg Sack', weightOrSize: '25 kg', priceINR: 7200, sku: `MKS-${uid}-25K`, inStock: true, minOrderQty: 1 },
      ],
    };
  }
  if (category === 'clothing') {
    return {
      variants: [
        { id: `v-${uid}-1`, label: 'Single Piece', sellingUnit: 'Piece', weightOrSize: '1 Garment', priceINR: 899, sku: `MKC-${uid}-1P`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-2`, label: 'Boutique Pack (6 pcs)', sellingUnit: '6-Piece Pack', weightOrSize: 'Assorted 6 pcs', priceINR: 4800, sku: `MKC-${uid}-6P`, inStock: true, minOrderQty: 1 },
      ],
      sizes: ['S', 'M', 'L', 'XL', 'XXL'],
    };
  }
  if (category === 'gate-hardware') {
    return {
      variants: [
        { id: `v-${uid}-1`, label: '6-inch Heavy Duty (Single)', sellingUnit: 'Piece', weightOrSize: '6 inch', priceINR: 240, sku: `MKG-${uid}-6IN`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-2`, label: '8-inch Heavy Duty (Single)', sellingUnit: 'Piece', weightOrSize: '8 inch', priceINR: 340, sku: `MKG-${uid}-8IN`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-3`, label: '10-inch Contractor Pack (6 pcs)', sellingUnit: 'Pack of 6', weightOrSize: '10 inch · 6 pcs', priceINR: 1890, sku: `MKG-${uid}-10P6`, inStock: true, minOrderQty: 1 },
        { id: `v-${uid}-4`, label: 'Hardware Master Box (24 pcs)', sellingUnit: 'Box of 24', weightOrSize: 'Assorted 24 pcs', priceINR: 6900, sku: `MKG-${uid}-24B`, inStock: true, minOrderQty: 1 },
      ],
    };
  }
  return {
    variants: [
      { id: `v-${uid}-1`, label: 'Single Piece', sellingUnit: 'Piece', weightOrSize: '1 Piece', priceINR: 450, sku: `MKM-${uid}-1P`, inStock: true, minOrderQty: 1 },
      { id: `v-${uid}-2`, label: 'Set of 4', sellingUnit: 'Set of 4', weightOrSize: '4 Pieces', priceINR: 1680, sku: `MKM-${uid}-4S`, inStock: true, minOrderQty: 1 },
      { id: `v-${uid}-3`, label: 'Wholesale Dozen (12 pcs)', sellingUnit: 'Dozen (12 pcs)', weightOrSize: '12 Pieces', priceINR: 4750, sku: `MKM-${uid}-12D`, inStock: true, minOrderQty: 1 },
      { id: `v-${uid}-4`, label: 'Master Carton (24 pcs)', sellingUnit: 'Master Carton', weightOrSize: '24 Pieces', priceINR: 9100, sku: `MKM-${uid}-24C`, inStock: true, minOrderQty: 1 },
    ],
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
    resetCatalogToDefaults,
    updateBusinessSettings,
    resetBusinessSettings,
    mergeOrdersFromServer,
    mergeEnquiriesFromServer,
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

  // Admin auth state (Bearer token stored strictly in React memory — never localStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminActor, setAdminActor] = useState<AdminActorSummary | null>(null);
  const [authStatusLoading, setAuthStatusLoading] = useState(true);
  const [verifyingSupabaseAdmin, setVerifyingSupabaseAdmin] = useState(false);
  const [authConfigured, setAuthConfigured] = useState(true);
  const [authEnvManaged, setAuthEnvManaged] = useState(false);
  const [loginMethod, setLoginMethod] = useState<'passcode' | 'supabase'>('passcode');
  const [adminEmailInput, setAdminEmailInput] = useState('');
  const [adminPasswordInput, setAdminPasswordInput] = useState('');
  const [passcodeInput, setPasscodeInput] = useState('');
  const [confirmPasscodeInput, setConfirmPasscodeInput] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionExpiredReason, setSessionExpiredReason] = useState<string | null>(null);
  const [unauthorizedCustomerEmail, setUnauthorizedCustomerEmail] = useState<string | null>(null);
  const [showPasscodeOverride, setShowPasscodeOverride] = useState(false);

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

  // Product list filters & preview modal
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmResetCatalog, setConfirmResetCatalog] = useState(false);
  const [previewProduct, setPreviewProduct] = useState<Product | null>(null);
  const [previewImageIdx, setPreviewImageIdx] = useState(0);
  const [previewIsUnsavedDraft, setPreviewIsUnsavedDraft] = useState(false);

  // Product editor state
  const [editingMode, setEditingMode] = useState<'none' | 'create' | 'edit'>('none');
  const [draft, setDraft] = useState<Product>(createBlankProduct);
  const [highlightsText, setHighlightsText] = useState('');
  const [sizesText, setSizesText] = useState('');
  const [colorsText, setColorsText] = useState('');
  const [customImageUrl, setCustomImageUrl] = useState('');
  const [selectedAssetSrc, setSelectedAssetSrc] = useState(ASSET_LIBRARY[0].src);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Business & Storefront settings form state
  const [settingsForm, setSettingsForm] = useState<BusinessSettings>(businessSettings);
  const [announcementsText, setAnnouncementsText] = useState(
    (businessSettings.announcementMessages || []).join('\n'),
  );
  const [settingsSaved, setSettingsSaved] = useState(false);

  const handleSessionExpired = useCallback(
    (reason = 'Your admin session expired or was revoked. Please sign in again.') => {
      setAdminToken(null);
      setAdminActor(null);
      setEditingMode('none');
      setSessionExpiredReason(reason);
      router.push('/admin/login');
      showToast('Admin session expired. Please sign in again.');
    },
    [router, showToast],
  );

  // Check server admin auth status on load
  useEffect(() => {
    let active = true;
    fetchAdminAuthStatus()
      .then((res) => {
        if (!active) return;
        setAuthConfigured(res.configured);
        setAuthEnvManaged(res.envManaged);
        if (isSupabaseAuthConfigured && res.supabaseAuthEnabled) {
          setLoginMethod('supabase');
        }
      })
      .catch(() => {
        if (!active) return;
        setAuthError('Could not connect to the admin backend server.');
      })
      .finally(() => {
        if (active) setAuthStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isSupabaseAuthConfigured]);

  // Verify any active Supabase session strictly with the backend Worker (never trust client role)
  useEffect(() => {
    if (adminToken || supabaseAuthLoading) return;
    if (!isSupabaseSignedIn || !supabaseAccessToken) {
      setUnauthorizedCustomerEmail(null);
      return;
    }

    let active = true;
    setVerifyingSupabaseAdmin(true);
    verifyAdminSession(supabaseAccessToken)
      .then((res) => {
        if (!active) return;
        if (res.ok) {
          setUnauthorizedCustomerEmail(null);
          setSessionExpiredReason(null);
          setAdminToken(supabaseAccessToken);
          setAdminActor(res.actor);
        } else if (res.status === 403) {
          setUnauthorizedCustomerEmail(supabaseProfile?.email || 'Signed-in Customer Account');
        } else if (res.status === 401) {
          setSessionExpiredReason(res.error);
        }
      })
      .finally(() => {
        if (active) setVerifyingSupabaseAdmin(false);
      });

    return () => {
      active = false;
    };
  }, [adminToken, supabaseAuthLoading, isSupabaseSignedIn, supabaseAccessToken, supabaseProfile?.email]);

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

  const handleSupabaseAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSessionExpiredReason(null);

    const email = adminEmailInput.trim().toLowerCase();
    const password = adminPasswordInput;
    if (!email || !password) {
      setAuthError('Please enter both your administrator email and password.');
      return;
    }

    setAuthSubmitting(true);
    const loginRes = await authService.loginWithEmail(email, password);
    if (!loginRes.ok) {
      setAuthSubmitting(false);
      setAuthError(loginRes.error || 'Could not sign in with that administrator account.');
      return;
    }

    const { session: activeSession } = await authService.getSession();
    const accessToken = activeSession?.access_token;
    if (!accessToken) {
      setAuthSubmitting(false);
      setAuthError('No active session token returned.');
      return;
    }

    const verified = await verifyAdminSession(accessToken);
    setAuthSubmitting(false);
    if (!verified.ok) {
      if (verified.status === 403) {
        setUnauthorizedCustomerEmail(email);
        setShowPasscodeOverride(false);
      }
      setAuthError(verified.error);
      return;
    }

    setUnauthorizedCustomerEmail(null);
    setAdminToken(accessToken);
    setAdminActor(verified.actor);
    setAdminPasswordInput('');
    if (section === 'login') router.push('/admin/dashboard');
    showToast(`Signed in as ${verified.actor.role === 'super_admin' ? 'Super Admin' : 'Admin'}.`);
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSessionExpiredReason(null);
    const trimmed = passcodeInput.trim();
    if (!trimmed) {
      setAuthError('Please enter an admin password.');
      return;
    }

    if (!authConfigured) {
      if (trimmed.length < 6) {
        setAuthError('Admin password must be at least 6 characters.');
        return;
      }
      if (trimmed !== confirmPasscodeInput.trim()) {
        setAuthError('Passwords do not match.');
        return;
      }
      setAuthSubmitting(true);
      const res = await setupAdminPasscode(trimmed);
      setAuthSubmitting(false);
      if (!res.ok) {
        setAuthError(res.error);
        return;
      }
      setAuthConfigured(true);
      setAdminToken(res.token);
      setAdminActor({
        id: null,
        email: null,
        role: res.role,
        authMethod: 'admin_passcode',
        permissions: res.permissions,
        expiresAt: res.expiresAt ?? null,
      });
      setUnauthorizedCustomerEmail(null);
      setPasscodeInput('');
      setConfirmPasscodeInput('');
      if (section === 'login') router.push('/admin/dashboard');
      showToast('Admin password created. Welcome to MK Traders Control Center.');
      return;
    }

    setAuthSubmitting(true);
    const res = await loginAdminPasscode(trimmed);
    setAuthSubmitting(false);
    if (!res.ok) {
      setAuthError(res.error);
      return;
    }
    setAdminToken(res.token);
    setAdminActor({
      id: null,
      email: null,
      role: res.role,
      authMethod: 'admin_passcode',
      permissions: res.permissions,
      expiresAt: res.expiresAt ?? null,
    });
    setUnauthorizedCustomerEmail(null);
    setPasscodeInput('');
    if (section === 'login') router.push('/admin/dashboard');
    showToast('Signed in to MK Traders Admin Panel.');
  };

  const handleSignOut = async () => {
    const tokenToRevoke = adminToken;
    const wasSupabaseAdmin = adminActor?.authMethod === 'supabase_jwt';
    setAdminToken(null);
    setAdminActor(null);
    setEditingMode('none');
    setSessionExpiredReason(null);
    if (tokenToRevoke) {
      await logoutAdminSession(tokenToRevoke);
    }
    if (wasSupabaseAdmin) {
      await signOutSupabase();
    }
    router.push('/admin/login');
    showToast('Signed out of Admin Panel.');
  };

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.categoryName.toLowerCase().includes(q) ||
        (p.subcategory || '').toLowerCase().includes(q) ||
        p.variants.some((v) => v.sku.toLowerCase().includes(q))
      );
    });
  }, [products, searchQuery, categoryFilter]);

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
    const blank = createBlankProduct();
    setDraft(blank);
    setHighlightsText(blank.highlights.join('\n'));
    setSizesText('');
    setColorsText('');
    setFormError(null);
    setActiveTab('products');
    setEditingMode('create');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openEditEditor = (product: Product) => {
    const cloned: Product = JSON.parse(JSON.stringify(product));
    setDraft({
      ...cloned,
      enableBuyNow: cloned.enableBuyNow ?? true,
      enableBulkEnquiry: cloned.enableBulkEnquiry ?? true,
    });
    setHighlightsText((cloned.highlights || []).join('\n'));
    setSizesText((cloned.sizes || []).join(', '));
    setColorsText((cloned.colors || []).map((c) => c.name).join(', '));
    setFormError(null);
    setActiveTab('products');
    setEditingMode('edit');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const closeEditor = () => {
    setEditingMode('none');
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

  const handlePreviewDraft = () => {
    const parsedHighlights = highlightsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const parsedSizes = sizesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedColors = colorsText
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean)
      .map((name) => {
        const existing = draft.colors?.find((ec) => ec.name.toLowerCase() === name.toLowerCase());
        return existing || { name, hex: '#173F32' };
      });
    openPreviewModal(
      {
        ...draft,
        name: draft.name.trim() || 'Untitled Product Draft',
        description:
          draft.description.trim() ||
          'Product description will appear here once entered.',
        highlights: parsedHighlights.length > 0 ? parsedHighlights : draft.highlights,
        sizes: parsedSizes.length > 0 ? parsedSizes : undefined,
        colors: parsedColors.length > 0 ? parsedColors : undefined,
      },
      true,
    );
  };

  const handleCategoryChange = (slug: CategorySlug) => {
    const found = managedCategories.find((c) => c.slug === slug);
    setDraft((prev) => ({
      ...prev,
      category: slug,
      categoryName: found?.name || prev.categoryName,
      subcategory: found?.subcategories[0] || prev.subcategory,
    }));
  };

  const handleUploadDeviceImages = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploadingImages(true);
    try {
      const nextImages: ProductGalleryImage[] = [];
      let uploadedToR2Count = 0;
      for (const file of Array.from(files)) {
        let imageUrl: string | null = null;
        if (adminToken) {
          const r2Res = await uploadImageToR2(adminToken, file, {
            folder: 'products',
            slug: draft.slug || draft.name || 'product',
            productId: draft.id,
          });
          if (r2Res?.url) {
            imageUrl = r2Res.url;
            uploadedToR2Count += 1;
          }
        }
        if (!imageUrl) {
          imageUrl = await compressImageFileToDataUrl(file);
        }
        nextImages.push({
          src: imageUrl,
          alt: draft.name || file.name.replace(/\.[^.]+$/, ''),
          caption: file.name.replace(/\.[^.]+$/, ''),
        });
      }
      setDraft((prev) => ({ ...prev, images: [...prev.images, ...nextImages] }));
      const suffix = uploadedToR2Count > 0 ? ' (stored in Cloudflare R2)' : '';
      showToast(
        `Added ${nextImages.length} ${nextImages.length === 1 ? 'image' : 'images'} to gallery${suffix}.`,
      );
    } catch {
      setFormError('Could not process one of the selected image files. Please try JPG or PNG.');
    } finally {
      setUploadingImages(false);
      e.target.value = '';
    }
  };

  const handleAddAssetImage = () => {
    const asset = ASSET_LIBRARY.find((a) => a.src === selectedAssetSrc);
    if (!asset) return;
    setDraft((prev) => ({
      ...prev,
      images: [
        ...prev.images,
        {
          src: asset.src,
          alt: draft.name ? `${draft.name} — ${asset.label}` : asset.label,
          caption: asset.label,
        },
      ],
    }));
  };

  const handleAddUrlImage = () => {
    const trimmed = customImageUrl.trim();
    if (!trimmed) return;
    if (!isSafeImageUrl(trimmed)) {
      setFormError('Please enter a valid http:// or https:// image URL.');
      return;
    }
    setFormError(null);
    setDraft((prev) => ({
      ...prev,
      images: [
        ...prev.images,
        {
          src: trimmed,
          alt: draft.name || 'Product image',
          caption: 'Custom image',
        },
      ],
    }));
    setCustomImageUrl('');
  };

  const handleSetMainImage = (idx: number) => {
    if (idx === 0) return;
    setDraft((prev) => {
      const next = [...prev.images];
      const [picked] = next.splice(idx, 1);
      next.unshift(picked);
      return { ...prev, images: next };
    });
  };

  const handleMoveImage = (idx: number, direction: -1 | 1) => {
    setDraft((prev) => {
      const target = idx + direction;
      if (target < 0 || target >= prev.images.length) return prev;
      const next = [...prev.images];
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...prev, images: next };
    });
  };

  const handleRemoveImage = (idx: number) => {
    if (draft.images.length <= 1) return;
    const removed = draft.images[idx];
    setDraft((prev) => {
      if (prev.images.length <= 1) return prev;
      return { ...prev, images: prev.images.filter((_, i) => i !== idx) };
    });
    if (removed && adminToken) {
      const r2Key = extractR2ObjectKey(removed.src);
      if (r2Key) {
        deleteImageFromR2(adminToken, r2Key).then((deleted) => {
          if (deleted) {
            showToast('Removed image from product gallery and Cloudflare R2 storage.');
          }
        });
      }
    }
  };

  const handleUpdateImageField = (idx: number, field: 'alt' | 'caption', value: string) => {
    setDraft((prev) => ({
      ...prev,
      images: prev.images.map((img, i) => (i === idx ? { ...img, [field]: value } : img)),
    }));
  };

  const handleApplyVariantPreset = () => {
    const preset = buildCategoryVariantPreset(draft.category);
    setDraft((prev) => ({ ...prev, variants: preset.variants }));
    if (preset.sizes && preset.sizes.length > 0 && !sizesText.trim()) {
      setSizesText(preset.sizes.join(', '));
    }
    showToast(`Applied ${draft.categoryName} standard pack preset.`);
  };

  const handleAddVariantRow = () => {
    const uid = String(Date.now()).slice(-4);
    const nextRow: ProductVariant = {
      id: `var-${Date.now()}-${Math.floor(Math.random() * 100)}`,
      label: 'New Pack',
      sellingUnit: 'Pack',
      weightOrSize: '1 unit',
      priceINR: 500,
      sku: `MK-${uid}`,
      inStock: true,
      minOrderQty: 1,
    };
    setDraft((prev) => ({ ...prev, variants: [...prev.variants, nextRow] }));
  };

  const handleUpdateVariant = (idx: number, patch: Partial<ProductVariant>) => {
    setDraft((prev) => ({
      ...prev,
      variants: prev.variants.map((v, i) => (i === idx ? { ...v, ...patch } : v)),
    }));
  };

  const handleRemoveVariant = (idx: number) => {
    setDraft((prev) => {
      if (prev.variants.length <= 1) return prev;
      return { ...prev, variants: prev.variants.filter((_, i) => i !== idx) };
    });
  };

  const handleAddSpecRow = () => {
    setDraft((prev) => ({
      ...prev,
      specifications: [...prev.specifications, { label: '', value: '' }],
    }));
  };

  const handleUpdateSpec = (idx: number, field: 'label' | 'value', value: string) => {
    setDraft((prev) => ({
      ...prev,
      specifications: prev.specifications.map((s, i) =>
        i === idx ? { ...s, [field]: value } : s,
      ),
    }));
  };

  const handleRemoveSpec = (idx: number) => {
    setDraft((prev) => ({
      ...prev,
      specifications: prev.specifications.filter((_, i) => i !== idx),
    }));
  };

  const handleSaveProduct = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setFormError('Please enter a product name.');
      return;
    }
    if (draft.images.length === 0) {
      setFormError('Please keep at least one product image.');
      return;
    }
    if (draft.variants.length === 0) {
      setFormError('Please add at least one pack size or price option.');
      return;
    }
    const invalidVariant = draft.variants.find(
      (v) => !v.label.trim() || Number.isNaN(v.priceINR) || v.priceINR <= 0,
    );
    if (invalidVariant) {
      setFormError('Every variant must have a label and a valid selling price greater than 0.');
      return;
    }

    const baseSlug = slugify(draft.slug || trimmedName) || `product-${Date.now()}`;
    const duplicateSlug = products.some((p) => p.slug === baseSlug && p.id !== draft.id);
    const finalSlug = duplicateSlug ? `${baseSlug}-${String(Date.now()).slice(-4)}` : baseSlug;

    const parsedHighlights = highlightsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    const parsedSizes = sizesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const parsedColors = colorsText
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean)
      .map((name) => {
        const existing = draft.colors?.find((ec) => ec.name.toLowerCase() === name.toLowerCase());
        return existing || { name, hex: '#173F32' };
      });

    const cleanedSpecs = draft.specifications.filter((s) => s.label.trim() && s.value.trim());

    const finalProduct: Product = {
      ...draft,
      name: trimmedName,
      slug: finalSlug,
      shortSubtitle: draft.shortSubtitle.trim() || `${draft.categoryName} · Retail & Bulk Supply`,
      description:
        draft.description.trim() ||
        `${trimmedName} supplied by ${businessSettings.brandName} in retail and bulk options.`,
      highlights: parsedHighlights.length > 0 ? parsedHighlights : ['Supplied by MK Traders'],
      sizes: parsedSizes.length > 0 ? parsedSizes : undefined,
      colors: parsedColors.length > 0 ? parsedColors : undefined,
      specifications:
        cleanedSpecs.length > 0 ? cleanedSpecs : [{ label: 'Brand', value: 'MK Traders' }],
      packagingSummary:
        draft.variants.map((v) => v.label).slice(0, 3).join(', ') || draft.packagingSummary,
      seoTitle: draft.seoTitle.trim() || `${trimmedName} | MK Traders`,
      seoDescription:
        draft.seoDescription.trim() ||
        draft.shortSubtitle.trim() ||
        `Buy ${trimmedName} online or request bulk wholesale pricing from MK Traders.`,
    };

    if (adminToken) {
      const apiMode = editingMode === 'edit' ? 'edit' : 'create';
      void saveAdminProduct(
        adminToken,
        finalProduct as unknown as Record<string, unknown>,
        apiMode,
      ).then((res) => {
        if (!res.ok && res.status === 401) {
          handleSessionExpired(res.error);
        } else if (!res.ok && res.status === 403) {
          showToast(res.error);
        }
      });
    }

    if (editingMode === 'create') {
      addProduct(finalProduct);
    } else {
      updateProduct(finalProduct);
    }
    setEditingMode('none');
  };

  const handleSaveBusinessSettings = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedAnnouncements = announcementsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    const nextSettings: BusinessSettings = {
      ...settingsForm,
      brandName: settingsForm.brandName.trim() || 'MK Traders',
      phoneNumber: settingsForm.phoneNumber.trim() || businessSettings.phoneNumber,
      whatsappNumber: settingsForm.whatsappNumber.trim() || settingsForm.phoneNumber.trim(),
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

    updateBusinessSettings(nextSettings);
    if (adminToken) {
      void patchAdminSettings(
        adminToken,
        nextSettings as unknown as Record<string, unknown>,
      ).then((res) => {
        if (!res.ok && res.status === 401) {
          handleSessionExpired(res.error);
        }
      });
    }
    setSettingsSaved(true);
    setTimeout(() => setSettingsSaved(false), 2200);
  };

  // =========================================================================
  // ADMIN AUTHENTICATION GATE (Server-Verified RBAC & Bearer Token in Memory)
  // =========================================================================
  if (!adminToken) {
    // Explicit Unauthorized Access view when a signed-in customer visits /admin
    if (unauthorizedCustomerEmail && !showPasscodeOverride) {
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
                <span>Access Denied · 403 Forbidden</span>
              </div>
              <h1 className="font-serif text-2xl font-semibold text-white">
                Administrator Access Required
              </h1>
              <p className="text-xs text-red-100/95 mt-1 leading-relaxed">
                Signed in as <strong className="text-white">{unauthorizedCustomerEmail}</strong> (Customer role). Customer accounts do not grant access to store administration.
              </p>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-xs text-[#2E352D] leading-relaxed">
                Admin privileges are verified exclusively by the backend server from the database role table and cannot be enabled from customer registration.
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
                    showToast('Signed out of customer account.');
                  }}
                  className="w-full h-10 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-[#141914] text-xs font-bold cursor-pointer"
                >
                  Sign Out Customer Account
                </button>
              </div>
              <div className="pt-3 border-t border-[#EFEAE0] flex items-center justify-between text-xs">
                <Link href="/" className="font-semibold text-[#173F32] hover:underline">
                  ← Return to Storefront
                </Link>
                <button
                  type="button"
                  onClick={() => setShowPasscodeOverride(true)}
                  className="font-semibold text-[#2E352D] hover:text-[#173F32] hover:underline cursor-pointer"
                >
                  Admin Sign-In Form
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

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
              <span>MK Traders Admin Control Center</span>
            </div>
            <h1 className="font-serif text-2xl font-semibold text-white">
              {authStatusLoading || verifyingSupabaseAdmin
                ? 'Verifying Admin Session...'
                : loginMethod === 'supabase' && isSupabaseAuthConfigured
                ? 'Administrator Account Sign In'
                : authConfigured
                ? 'Admin Sign In'
                : 'First-Time Admin Setup'}
            </h1>
            <p className="text-xs text-[#E8F0EA] mt-1 leading-relaxed">
              {authStatusLoading || verifyingSupabaseAdmin
                ? 'Checking role authorization with the backend security service.'
                : loginMethod === 'supabase' && isSupabaseAuthConfigured
                ? 'Sign in with an administrator account assigned in public.user_roles. Standard customer accounts are blocked.'
                : authConfigured
                ? authEnvManaged
                  ? 'Enter the admin password configured in ADMIN_PASSCODE to manage products, orders, fulfillment, and payment gateways.'
                  : 'Enter your server admin password to manage products, orders, fulfillment, and payment gateways.'
                : 'No admin password is set yet. Create a secure password (6+ characters) to claim initial admin access for this workspace.'}
            </p>
          </div>

          <div className="p-6 space-y-4">
            {isSupabaseAuthConfigured && (
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#F3EFE6] border border-[#DFD7C8]">
                <button
                  type="button"
                  onClick={() => {
                    setLoginMethod('supabase');
                    setAuthError(null);
                  }}
                  className={`h-9 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                    loginMethod === 'supabase'
                      ? 'bg-[#173F32] text-white'
                      : 'text-[#141914] hover:bg-white'
                  }`}
                >
                  Admin Account
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLoginMethod('passcode');
                    setAuthError(null);
                  }}
                  className={`h-9 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                    loginMethod === 'passcode'
                      ? 'bg-[#173F32] text-white'
                      : 'text-[#141914] hover:bg-white'
                  }`}
                >
                  Server Passcode
                </button>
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

            {loginMethod === 'supabase' && isSupabaseAuthConfigured ? (
              <form onSubmit={handleSupabaseAdminLogin} className="space-y-4">
                <div>
                  <label htmlFor="admin-email" className="block text-xs font-bold text-[#141914] mb-1.5">
                    Administrator Email
                  </label>
                  <input
                    id="admin-email"
                    type="email"
                    autoComplete="username"
                    disabled={authSubmitting || verifyingSupabaseAdmin}
                    value={adminEmailInput}
                    onChange={(e) => setAdminEmailInput(e.target.value)}
                    placeholder="admin@mktraders.in"
                    className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-sm text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="admin-sb-password" className="block text-xs font-bold text-[#141914] mb-1.5">
                    Password
                  </label>
                  <input
                    id="admin-sb-password"
                    type="password"
                    autoComplete="current-password"
                    disabled={authSubmitting || verifyingSupabaseAdmin}
                    value={adminPasswordInput}
                    onChange={(e) => setAdminPasswordInput(e.target.value)}
                    placeholder="Enter account password..."
                    className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-sm text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={authSubmitting || verifyingSupabaseAdmin}
                  className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold transition-colors cursor-pointer disabled:opacity-60"
                >
                  {authSubmitting ? 'Verifying Role...' : 'Sign In as Administrator'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleAuthSubmit} className="space-y-4">
                <div>
                  <label htmlFor="admin-passcode" className="block text-xs font-bold text-[#141914] mb-1.5">
                    {authConfigured ? 'Admin Password' : 'Create Admin Password (min 6 characters)'}
                  </label>
                  <input
                    id="admin-passcode"
                    type="password"
                    autoComplete={authConfigured ? 'current-password' : 'new-password'}
                    disabled={authStatusLoading || authSubmitting}
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    placeholder="Enter password..."
                    className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-sm text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none"
                  />
                </div>

                {!authConfigured && !authStatusLoading && (
                  <div>
                    <label
                      htmlFor="admin-passcode-confirm"
                      className="block text-xs font-bold text-[#141914] mb-1.5"
                    >
                      Confirm Admin Password
                    </label>
                    <input
                      id="admin-passcode-confirm"
                      type="password"
                      autoComplete="new-password"
                      disabled={authSubmitting}
                      value={confirmPasscodeInput}
                      onChange={(e) => setConfirmPasscodeInput(e.target.value)}
                      placeholder="Re-enter password..."
                      className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-sm text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={authStatusLoading || authSubmitting}
                  className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold transition-colors cursor-pointer disabled:opacity-60"
                >
                  {authSubmitting
                    ? 'Verifying...'
                    : authConfigured
                    ? 'Unlock Admin Panel'
                    : 'Set Admin Password & Sign In'}
                </button>
              </form>
            )}

            <div className="pt-2 border-t border-[#EFEAE0] flex items-center justify-between text-xs">
              <Link href="/" className="font-semibold text-[#173F32] hover:underline">
                ← Return to Storefront
              </Link>
              <span className="text-[#2E352D] inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-[#173F32]" />
                <span>Server RBAC Verified</span>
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
    { id: 'products', label: 'Products', icon: Package, badge: products.length },
    { id: 'categories', label: 'Categories', icon: FolderKanban, badge: managedCategories.length },
    { id: 'orders', label: 'Orders', icon: ShoppingBag, badge: kpis.pendingOrders || orderHistory.length },
    { id: 'inventory', label: 'Inventory', icon: Layers },
    { id: 'customers', label: 'Customers', icon: Users },
    { id: 'enquiries', label: 'Bulk Enquiries', icon: Inbox, badge: kpis.openEnquiries || enquiries.length },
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
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#173F32] border border-[#C4A46A]/45 text-[10.5px] font-bold text-[#F0D89B]">
                  <ShieldCheck className="w-3 h-3" />
                  <span>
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
                  {gatewayConfig.mode === 'live' ? gatewayConfig.activeProvider : 'Sandbox'}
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

        {/* ======================== TAB 2: PRODUCTS ======================== */}
        {activeTab === 'products' && (
          <div className="space-y-6">
            {editingMode !== 'none' ? (
              <form
                onSubmit={handleSaveProduct}
                className="bg-white rounded-2xl border border-[#DFD7C8] overflow-hidden"
              >
                <div className="px-5 sm:px-6 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-[#141914]">
                      {editingMode === 'create' ? 'Upload New Product' : `Edit Product: ${draft.name}`}
                    </h2>
                    <p className="text-xs text-[#2E352D]">
                      Configure images, pack sizes, pricing, stock, Buy Now, and Bulk Enquiry options.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handlePreviewDraft}
                      className="h-9 px-3.5 rounded-lg border border-[#173F32] bg-white text-xs font-bold text-[#173F32] hover:bg-[#EDF3EF] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-4 h-4" />
                      <span>Preview Before Publishing</span>
                    </button>
                    <button
                      type="button"
                      onClick={closeEditor}
                      className="h-9 px-3 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] hover:border-[#173F32] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                      <span>Cancel</span>
                    </button>
                  </div>
                </div>

                {formError && (
                  <div className="mx-5 sm:mx-6 mt-5 p-3.5 rounded-xl bg-red-50 border border-red-300 text-xs font-semibold text-red-900">
                    {formError}
                  </div>
                )}

                <div className="p-5 sm:p-6 space-y-8">
                  {/* SECTION 1: Basic Info */}
                  <div className="space-y-4">
                    <h3 className="text-sm font-bold text-[#173F32] uppercase tracking-wider border-b border-[#EFEAE0] pb-2">
                      1. Basic Information &amp; Category
                    </h3>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="adm-name" className="block text-xs font-bold text-[#141914] mb-1">
                          Product Name *
                        </label>
                        <input
                          id="adm-name"
                          type="text"
                          value={draft.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraft((prev) => ({
                              ...prev,
                              name: val,
                              slug: editingMode === 'create' ? slugify(val) || prev.slug : prev.slug,
                            }));
                          }}
                          placeholder="e.g., Royal 1121 Steam Basmati Rice"
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label htmlFor="adm-slug" className="block text-xs font-bold text-[#141914] mb-1">
                          URL Slug
                        </label>
                        <input
                          id="adm-slug"
                          type="text"
                          value={draft.slug}
                          onChange={(e) => setDraft((prev) => ({ ...prev, slug: e.target.value }))}
                          placeholder="royal-1121-steam-basmati-rice"
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm font-mono text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label htmlFor="adm-cat" className="block text-xs font-bold text-[#141914] mb-1">
                          Category *
                        </label>
                        <select
                          id="adm-cat"
                          value={draft.category}
                          onChange={(e) => handleCategoryChange(e.target.value as CategorySlug)}
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none cursor-pointer"
                        >
                          {orderedCategories.map((cat) => (
                            <option key={cat.slug} value={cat.slug}>
                              {cat.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="adm-sub" className="block text-xs font-bold text-[#141914] mb-1">
                          Subcategory
                        </label>
                        <input
                          id="adm-sub"
                          type="text"
                          list="adm-subcategories"
                          value={draft.subcategory || ''}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, subcategory: e.target.value }))
                          }
                          placeholder="e.g., Basmati Rice"
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                        />
                        <datalist id="adm-subcategories">
                          {(selectedCategoryInfo?.subcategories || []).map((sub) => (
                            <option key={sub} value={sub} />
                          ))}
                        </datalist>
                      </div>
                    </div>

                    <div>
                      <label htmlFor="adm-subtitle" className="block text-xs font-bold text-[#141914] mb-1">
                        Short Subtitle
                      </label>
                      <input
                        id="adm-subtitle"
                        type="text"
                        value={draft.shortSubtitle}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, shortSubtitle: e.target.value }))
                        }
                        placeholder="Short one-line summary shown below the product title"
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label htmlFor="adm-desc" className="block text-xs font-bold text-[#141914] mb-1">
                        Full Product Description
                      </label>
                      <textarea
                        id="adm-desc"
                        rows={3}
                        value={draft.description}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, description: e.target.value }))
                        }
                        placeholder="Describe grade, material, usage, packaging, and bulk suitability..."
                        className="w-full p-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label htmlFor="adm-highlights" className="block text-xs font-bold text-[#141914] mb-1">
                        Key Highlights (One per line)
                      </label>
                      <textarea
                        id="adm-highlights"
                        rows={3}
                        value={highlightsText}
                        onChange={(e) => setHighlightsText(e.target.value)}
                        className="w-full p-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* SECTION 2: Multi-Image Manager */}
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFEAE0] pb-2">
                      <h3 className="text-sm font-bold text-[#173F32] uppercase tracking-wider">
                        2. Product Images (Upload, Reorder &amp; Set Main Image)
                      </h3>
                      <span
                        className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-md border ${
                          r2Status?.r2BindingConfigured
                            ? 'bg-[#EDF3EF] border-[#173F32]/25 text-[#173F32]'
                            : 'bg-[#FAF7F0] border-[#DFD5C0] text-[#5B451B]'
                        }`}
                      >
                        {r2Status?.r2BindingConfigured
                          ? r2Status.publicBaseUrlConfigured
                            ? 'Cloudflare R2 + CDN Connected'
                            : 'Cloudflare R2 Connected (/api/media/)'
                          : 'Device Upload: Local Fallback (Bind R2_BUCKET for Cloud)'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 p-4 rounded-xl bg-[#FAF8F4] border border-[#E6E0D4]">
                      <div className="space-y-1.5">
                        <span className="block text-xs font-bold text-[#141914]">
                          Upload from Device
                        </span>
                        <label className="h-10 px-3 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center justify-center gap-2 w-full cursor-pointer transition-colors">
                          <Upload className="w-4 h-4 text-[#F0D89B]" />
                          <span>{uploadingImages ? 'Processing...' : 'Upload Photo(s)'}</span>
                          <input
                            type="file"
                            accept="image/*"
                            multiple
                            onChange={handleUploadDeviceImages}
                            className="sr-only"
                          />
                        </label>
                      </div>

                      <div className="space-y-1.5">
                        <span className="block text-xs font-bold text-[#141914]">
                          MK Traders Photo Library
                        </span>
                        <div className="flex gap-1.5">
                          <select
                            value={selectedAssetSrc}
                            onChange={(e) => setSelectedAssetSrc(e.target.value)}
                            className="flex-1 min-w-0 h-10 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914] cursor-pointer"
                          >
                            {ASSET_LIBRARY.map((a) => (
                              <option key={a.src} value={a.src}>
                                {a.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={handleAddAssetImage}
                            className="h-10 px-3 rounded-lg border border-[#173F32] bg-white text-[#173F32] hover:bg-[#EDF3EF] text-xs font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                          >
                            <ImagePlus className="w-3.5 h-3.5" />
                            <span>Add</span>
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <span className="block text-xs font-bold text-[#141914]">
                          Add Image URL
                        </span>
                        <div className="flex gap-1.5">
                          <input
                            type="url"
                            value={customImageUrl}
                            onChange={(e) => setCustomImageUrl(e.target.value)}
                            placeholder="https://..."
                            className="flex-1 min-w-0 h-10 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                          />
                          <button
                            type="button"
                            onClick={handleAddUrlImage}
                            className="h-10 px-3 rounded-lg border border-[#173F32] bg-white text-[#173F32] hover:bg-[#EDF3EF] text-xs font-bold shrink-0 cursor-pointer"
                          >
                            Add
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      {draft.images.map((img, idx) => (
                        <div
                          key={`${img.src.slice(0, 32)}-${idx}`}
                          className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center gap-3 ${
                            idx === 0
                              ? 'border-[#173F32] bg-[#EDF3EF]/60'
                              : 'border-[#DFD7C8] bg-white'
                          }`}
                        >
                          <div className="w-20 h-20 rounded-lg overflow-hidden bg-[#F3EFE6] border border-[#D8D0C0] shrink-0">
                            <ResilientImage
                              src={img.src}
                              alt={img.alt}
                              className="w-full h-full object-cover"
                            />
                          </div>

                          <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
                            <div>
                              <label className="block text-[11px] font-bold text-[#2E352D] mb-0.5">
                                Caption
                              </label>
                              <input
                                type="text"
                                value={img.caption}
                                onChange={(e) =>
                                  handleUpdateImageField(idx, 'caption', e.target.value)
                                }
                                className="w-full h-8 px-2.5 rounded-md bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-bold text-[#2E352D] mb-0.5">
                                Alt Description
                              </label>
                              <input
                                type="text"
                                value={img.alt}
                                onChange={(e) => handleUpdateImageField(idx, 'alt', e.target.value)}
                                className="w-full h-8 px-2.5 rounded-md bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                              />
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {extractR2ObjectKey(img.src) && (
                              <span className="px-2 py-0.5 rounded bg-[#EDF3EF] border border-[#173F32]/20 text-[#173F32] text-[10px] font-bold">
                                R2
                              </span>
                            )}
                            {idx === 0 ? (
                              <span className="px-2.5 py-1 rounded-md bg-[#173F32] text-white text-[11px] font-bold inline-flex items-center gap-1">
                                <Star className="w-3 h-3 text-[#F0D89B]" fill="currentColor" />
                                <span>Main</span>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleSetMainImage(idx)}
                                className="h-8 px-2.5 rounded-md border border-[#173F32] bg-white text-[#173F32] hover:bg-[#EDF3EF] text-[11px] font-bold cursor-pointer"
                              >
                                Set Main
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleMoveImage(idx, -1)}
                              disabled={idx === 0}
                              aria-label="Move image up"
                              className="w-8 h-8 rounded-md border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] disabled:opacity-35 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveImage(idx, 1)}
                              disabled={idx === draft.images.length - 1}
                              aria-label="Move image down"
                              className="w-8 h-8 rounded-md border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] disabled:opacity-35 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveImage(idx)}
                              disabled={draft.images.length <= 1}
                              aria-label="Remove image"
                              className="w-8 h-8 rounded-md border border-red-300 bg-white text-red-700 hover:bg-red-50 flex items-center justify-center disabled:opacity-35 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* SECTION 3: Variants & Pricing */}
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFEAE0] pb-2">
                      <h3 className="text-sm font-bold text-[#173F32] uppercase tracking-wider">
                        3. Pack Sizes, Variants &amp; Pricing (INR)
                      </h3>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={handleApplyVariantPreset}
                          className="h-8 px-3 rounded-lg border border-[#173F32] bg-white text-[#173F32] hover:bg-[#EDF3EF] text-xs font-bold cursor-pointer"
                        >
                          Load {draft.categoryName} Pack Preset
                        </button>
                        <button
                          type="button"
                          onClick={handleAddVariantRow}
                          className="h-8 px-3 rounded-lg bg-[#173F32] text-white hover:bg-[#102B24] text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add Pack Option</span>
                        </button>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      {draft.variants.map((v, idx) => (
                        <div
                          key={v.id}
                          className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#DFD7C8] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-end"
                        >
                          <div className="lg:col-span-3">
                            <label className="block text-[11px] font-bold text-[#141914] mb-1">
                              Pack Label *
                            </label>
                            <input
                              type="text"
                              value={v.label}
                              onChange={(e) =>
                                handleUpdateVariant(idx, {
                                  label: e.target.value,
                                  sellingUnit: e.target.value,
                                })
                              }
                              className="w-full h-9 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                            />
                          </div>
                          <div className="lg:col-span-2">
                            <label className="block text-[11px] font-bold text-[#141914] mb-1">
                              Weight / Size
                            </label>
                            <input
                              type="text"
                              value={v.weightOrSize}
                              onChange={(e) =>
                                handleUpdateVariant(idx, { weightOrSize: e.target.value })
                              }
                              className="w-full h-9 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                            />
                          </div>
                          <div className="lg:col-span-2">
                            <label className="block text-[11px] font-bold text-[#141914] mb-1">
                              Price (₹) *
                            </label>
                            <input
                              type="number"
                              min={1}
                              value={v.priceINR}
                              onChange={(e) =>
                                handleUpdateVariant(idx, { priceINR: Number(e.target.value) })
                              }
                              className="w-full h-9 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs font-semibold tabular-nums text-[#141914]"
                            />
                          </div>
                          <div className="lg:col-span-2">
                            <label className="block text-[11px] font-bold text-[#141914] mb-1">
                              Compare MRP (₹)
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={v.compareAtPriceINR || ''}
                              onChange={(e) =>
                                handleUpdateVariant(idx, {
                                  compareAtPriceINR: e.target.value
                                    ? Number(e.target.value)
                                    : undefined,
                                })
                              }
                              className="w-full h-9 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs tabular-nums text-[#141914]"
                            />
                          </div>
                          <div className="lg:col-span-2">
                            <label className="block text-[11px] font-bold text-[#141914] mb-1">
                              SKU
                            </label>
                            <input
                              type="text"
                              value={v.sku}
                              onChange={(e) => handleUpdateVariant(idx, { sku: e.target.value })}
                              className="w-full h-9 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs font-mono text-[#141914]"
                            />
                          </div>
                          <div className="lg:col-span-1 flex justify-end">
                            <button
                              type="button"
                              onClick={() => handleRemoveVariant(idx)}
                              disabled={draft.variants.length <= 1}
                              aria-label="Remove variant"
                              className="w-9 h-9 rounded-lg border border-red-300 bg-white text-red-700 hover:bg-red-50 flex items-center justify-center disabled:opacity-35 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                          <div className="sm:col-span-2 lg:col-span-12 pt-2 border-t border-[#EAE2D3] flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-2">
                              <label className="text-[11px] font-bold text-[#141914]">
                                Min Order Qty (MOQ)
                              </label>
                              <input
                                type="number"
                                min={1}
                                value={v.minOrderQty || 1}
                                onChange={(e) =>
                                  handleUpdateVariant(idx, {
                                    minOrderQty: Math.max(1, Number(e.target.value) || 1),
                                  })
                                }
                                className="w-20 h-8 px-2 rounded-md bg-white border border-[#CFC6B4] text-xs font-semibold tabular-nums text-[#141914]"
                              />
                            </div>
                            <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#141914] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={v.inStock !== false}
                                onChange={(e) =>
                                  handleUpdateVariant(idx, { inStock: e.target.checked })
                                }
                                className="accent-[#173F32] w-4 h-4"
                              />
                              <span>Variant In Stock</span>
                            </label>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                      <div>
                        <label className="block text-xs font-bold text-[#141914] mb-1">
                          Apparel / Product Sizes (comma-separated, optional)
                        </label>
                        <input
                          type="text"
                          value={sizesText}
                          onChange={(e) => setSizesText(e.target.value)}
                          placeholder="e.g., S, M, L, XL, XXL"
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-[#141914] mb-1">
                          Colors / Finishes (comma-separated, optional)
                        </label>
                        <input
                          type="text"
                          value={colorsText}
                          onChange={(e) => setColorsText(e.target.value)}
                          placeholder="e.g., Forest Green, Antique Brass, Matte Black"
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                        />
                      </div>
                    </div>
                  </div>

                  {/* SECTION 4: Stock, Toggles & Specs */}
                  <div className="space-y-4">
                    <h3 className="text-sm font-bold text-[#173F32] uppercase tracking-wider border-b border-[#EFEAE0] pb-2">
                      4. Inventory, Buy Now &amp; Specifications
                    </h3>

                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                      <div>
                        <label className="block text-xs font-bold text-[#141914] mb-1">
                          Publishing Status
                        </label>
                        <select
                          value={draft.status || 'published'}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              status: e.target.value as Product['status'],
                            }))
                          }
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs font-semibold text-[#141914] cursor-pointer"
                        >
                          <option value="published">Published (Live on Store)</option>
                          <option value="draft">Draft (Hidden from Store)</option>
                          <option value="archived">Archived</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-[#141914] mb-1">
                          Stock Availability
                        </label>
                        <select
                          value={draft.availability}
                          onChange={(e) => {
                            const val = e.target.value as Product['availability'];
                            const defaultLabel =
                              val === 'in_stock'
                                ? 'In Stock — Ready to Dispatch'
                                : val === 'bulk_enquiry'
                                ? 'Bulk Order & Wholesale Enquiry'
                                : 'Currently Out of Stock';
                            setDraft((prev) => ({
                              ...prev,
                              availability: val,
                              stockStatusLabel: defaultLabel,
                            }));
                          }}
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs font-semibold text-[#141914] cursor-pointer"
                        >
                          <option value="in_stock">In Stock</option>
                          <option value="bulk_enquiry">Bulk Enquiry Only</option>
                          <option value="out_of_stock">Out of Stock</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-[#141914] mb-1">
                          Stock Quantity (Optional)
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={draft.stockQuantity ?? ''}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              stockQuantity: e.target.value ? Number(e.target.value) : undefined,
                            }))
                          }
                          placeholder="e.g., 150"
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs tabular-nums text-[#141914]"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-[#141914] mb-1">
                          Stock Label
                        </label>
                        <input
                          type="text"
                          value={draft.stockStatusLabel}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, stockStatusLabel: e.target.value }))
                          }
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-5 pt-1">
                      <label className="inline-flex items-center gap-2 text-xs font-bold text-[#141914] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.enableBuyNow !== false}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, enableBuyNow: e.target.checked }))
                          }
                          className="accent-[#173F32] w-4 h-4"
                        />
                        <span>Enable Buy Now Button</span>
                      </label>

                      <label className="inline-flex items-center gap-2 text-xs font-bold text-[#141914] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.enableBulkEnquiry !== false}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, enableBulkEnquiry: e.target.checked }))
                          }
                          className="accent-[#173F32] w-4 h-4"
                        />
                        <span>Show Bulk Enquiry Contact Card</span>
                      </label>

                      <label className="inline-flex items-center gap-2 text-xs font-bold text-[#141914] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.bestseller}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, bestseller: e.target.checked }))
                          }
                          className="accent-[#173F32] w-4 h-4"
                        />
                        <span>Featured Bestseller</span>
                      </label>
                    </div>

                    {/* Specifications */}
                    <div className="pt-2 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[#141914]">
                          Product Specifications
                        </span>
                        <button
                          type="button"
                          onClick={handleAddSpecRow}
                          className="text-xs font-bold text-[#173F32] hover:underline cursor-pointer"
                        >
                          + Add Row
                        </button>
                      </div>
                      {draft.specifications.map((spec, idx) => (
                        <div key={idx} className="flex gap-2 items-center">
                          <input
                            type="text"
                            value={spec.label}
                            onChange={(e) => handleUpdateSpec(idx, 'label', e.target.value)}
                            placeholder="Label (e.g., Grade)"
                            className="w-1/3 h-9 px-2.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                          />
                          <input
                            type="text"
                            value={spec.value}
                            onChange={(e) => handleUpdateSpec(idx, 'value', e.target.value)}
                            placeholder="Value (e.g., Export Grade A)"
                            className="flex-1 h-9 px-2.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                          />
                          <button
                            type="button"
                            onClick={() => handleRemoveSpec(idx)}
                            className="w-9 h-9 rounded-lg border border-red-300 text-red-700 flex items-center justify-center cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="px-5 sm:px-6 py-4 bg-[#FAF8F4] border-t border-[#DFD7C8] flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={handlePreviewDraft}
                    className="h-10 px-4 rounded-lg border border-[#173F32] bg-white text-xs font-bold text-[#173F32] hover:bg-[#EDF3EF] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Eye className="w-4 h-4" />
                    <span>Preview Before Publishing</span>
                  </button>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={closeEditor}
                      className="h-10 px-4 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="h-10 px-6 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                    >
                      <Save className="w-4 h-4 text-[#F0D89B]" />
                      <span>{editingMode === 'create' ? 'Publish Product' : 'Save Changes'}</span>
                    </button>
                  </div>
                </div>
              </form>
            ) : (
              /* ---------------- PRODUCT CATALOG LIST ---------------- */
              <div className="space-y-4">
                <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
                    <div className="relative flex-1 max-w-sm">
                      <Search className="w-4 h-4 text-[#2E352D] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search products, category, or SKU..."
                        className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none"
                      />
                    </div>

                    <select
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                      className="h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs font-semibold text-[#141914] cursor-pointer"
                    >
                      <option value="all">All Categories ({products.length})</option>
                      {orderedCategories.map((c) => (
                        <option key={c.slug} value={c.slug}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {confirmResetCatalog ? (
                      <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-300 px-2.5 py-1 rounded-lg">
                        <span className="text-[11px] font-bold text-red-900">Reset catalog?</span>
                        <button
                          type="button"
                          onClick={() => {
                            resetCatalogToDefaults();
                            setConfirmResetCatalog(false);
                          }}
                          className="px-2 py-0.5 rounded bg-red-700 text-white text-[11px] font-bold cursor-pointer"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmResetCatalog(false)}
                          className="px-2 py-0.5 rounded bg-white border border-red-300 text-red-900 text-[11px] font-bold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmResetCatalog(true)}
                        className="h-10 px-3 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Restore Defaults</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={openCreateEditor}
                      className="h-10 px-4 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-4 h-4 text-[#F0D89B]" />
                      <span>Upload Product</span>
                    </button>
                  </div>
                </div>

                <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
                  <div className="divide-y divide-[#EFEAE0]">
                    {filteredProducts.map((product) => {
                      const firstVar = product.variants[0];
                      return (
                        <div
                          key={product.id}
                          className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#FAF8F4]/70"
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <div className="w-16 h-16 rounded-lg overflow-hidden bg-[#F3EFE6] border border-[#DDD4C4] shrink-0">
                              <ResilientImage
                                src={product.images[0]?.src || ''}
                                alt={product.name}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <Link
                                  href={`/product/${product.slug}`}
                                  className="text-sm font-bold text-[#141914] hover:text-[#173F32] truncate"
                                >
                                  {product.name}
                                </Link>
                                <span
                                  className={`px-2 py-0.5 rounded text-[10.5px] font-bold ${
                                    product.availability === 'in_stock'
                                      ? 'bg-[#EDF3EF] text-[#173F32]'
                                      : product.availability === 'out_of_stock'
                                      ? 'bg-red-100 text-red-900'
                                      : 'bg-[#FAF2E1] text-[#6E4F1E]'
                                  }`}
                                >
                                  {product.availability === 'in_stock'
                                    ? 'In Stock'
                                    : product.availability === 'out_of_stock'
                                    ? 'Out of Stock'
                                    : 'Bulk Enquiry'}
                                </span>
                                {(product.status || 'published') !== 'published' && (
                                  <span className="px-2 py-0.5 rounded bg-[#EFE8D8] text-[#141914] text-[10.5px] font-bold uppercase">
                                    {product.status}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-[#2E352D] mt-0.5">
                                {product.categoryName} · {product.variants.length}{' '}
                                {product.variants.length === 1 ? 'pack' : 'packs'} ·{' '}
                                {product.images.length}{' '}
                                {product.images.length === 1 ? 'photo' : 'photos'}
                              </p>
                              {firstVar && (
                                <p className="text-xs font-bold text-[#173F32] tabular-nums mt-0.5">
                                  From {formatPrice(firstVar.priceINR)} ({firstVar.label})
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => openPreviewModal(product, false)}
                              className="h-9 px-3 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-[#141914] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Preview</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => openEditEditor(product)}
                              className="h-9 px-3 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>

                            {confirmDeleteId === product.id ? (
                              <div className="inline-flex items-center gap-1 bg-red-50 border border-red-300 px-2 py-1 rounded-lg">
                                <button
                                  type="button"
                                  onClick={() => {
                                    deleteProduct(product.id);
                                    if (adminToken) {
                                      void deleteAdminProduct(adminToken, product.id).then((res) => {
                                        if (!res.ok && res.status === 401) {
                                          handleSessionExpired(res.error);
                                        }
                                      });
                                    }
                                    setConfirmDeleteId(null);
                                  }}
                                  className="px-2 py-0.5 rounded bg-red-700 text-white text-[11px] font-bold cursor-pointer"
                                >
                                  Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-2 py-0.5 rounded bg-white text-[#141914] text-[11px] font-bold cursor-pointer"
                                >
                                  No
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(product.id)}
                                className="h-9 px-3 rounded-lg border border-red-300 bg-white hover:bg-red-50 text-red-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Delete</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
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
        {activeTab === 'customers' && <AdminCustomersTab />}

        {/* ======================== TAB: BULK ENQUIRIES ======================== */}
        {activeTab === 'enquiries' && (
          <AdminEnquiriesTab
            adminToken={adminToken}
            onRefresh={() => syncServerDashboardData(adminToken)}
            refreshing={syncingData}
          />
        )}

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

                {/* Domestic Shipping & GST Controls */}
                <div className="pt-4 border-t border-[#EFEAE0] space-y-3">
                  <h3 className="text-sm font-bold text-[#173F32] uppercase tracking-wider">
                    Domestic Shipping &amp; GST Rules
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-[#141914] mb-1">
                        Free Shipping Over (₹)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={settingsForm.freeShippingThresholdINR ?? 2500}
                        onChange={(e) =>
                          setSettingsForm((prev) => ({
                            ...prev,
                            freeShippingThresholdINR: Number(e.target.value),
                          }))
                        }
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm tabular-nums text-[#141914]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#141914] mb-1">
                        Standard Rate (₹)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={settingsForm.standardShippingINR ?? 150}
                        onChange={(e) =>
                          setSettingsForm((prev) => ({
                            ...prev,
                            standardShippingINR: Number(e.target.value),
                          }))
                        }
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm tabular-nums text-[#141914]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-[#141914] mb-1">
                        Express Rate (₹)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={settingsForm.expressShippingINR ?? 320}
                        onChange={(e) =>
                          setSettingsForm((prev) => ({
                            ...prev,
                            expressShippingINR: Number(e.target.value),
                          }))
                        }
                        className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm tabular-nums text-[#141914]"
                      />
                    </div>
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
                  <button
                    type="button"
                    onClick={() => {
                      resetBusinessSettings();
                      setSettingsForm(businessSettings);
                    }}
                    className="h-10 px-4 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset Defaults</span>
                  </button>

                  <button
                    type="submit"
                    className="h-10 px-6 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                  >
                    {settingsSaved ? (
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
                      <span>WhatsApp Enquiry</span>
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
