'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Bell,
  Check,
  Copy,
  CreditCard,
  Download,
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
import {
  BUSINESS_CONFIG,
  buildTelHref,
  buildWhatsAppEnquiryUrl,
} from '../config/business';
import {
  CATEGORY_ATTRIBUTE_SCHEMAS,
  type CategoryAttributeValue,
  formatCategoryAttributeEntries,
  getUnitOptionsForCategory,
  sanitizeCategoryAttributes,
} from '../config/categoryAttributes';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { ASSETS } from '../data/categories';
import { extractR2ObjectKey } from '../lib/mediaUrl';
import {
  authService,
  type TotpEnrollmentData,
  type TotpFactorSummary,
} from '../services/authService';
import { disablePushOnCurrentDevice } from '../services/pushNotifications';
import {
  type AdminActorSummary,
  DEFAULT_PAYMENT_CONFIG,
  bulkImportProductsCsv,
  bulkUpdateAdminProductStatus,
  deleteAdminProduct,
  deleteImageFromR2,
  downloadAdminCsvExport,
  duplicateAdminProduct,
  fetchAdminAuthStatus,
  fetchAdminEnquiries,
  fetchAdminOrders,
  fetchPaymentGatewayConfig,
  fetchR2UploadStatus,
  logoutAdminSession,
  patchAdminSettings,
  saveAdminProduct,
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
        isPrimary: true,
        sortOrder: 0,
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
    canonicalUrl: '',
    ogImage: '',
    faqEntries: [],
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
  const [adminEmailInput, setAdminEmailInput] = useState('');
  const [adminPasswordInput, setAdminPasswordInput] = useState('');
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

  // Product list filters & preview modal
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmResetCatalog, setConfirmResetCatalog] = useState(false);
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [bulkProductBusy, setBulkProductBusy] = useState(false);
  const [exportingProducts, setExportingProducts] = useState(false);
  const [duplicatingProductId, setDuplicatingProductId] = useState<string | null>(null);
  const [productImportOpen, setProductImportOpen] = useState(false);
  const [productCsvText, setProductCsvText] = useState(
    'name,category,subcategory,price_inr,variant_label,sku,stock_quantity,status\nOrganic Wildflower Honey,honey,Raw Honey,490,500 g Glass Jar,MKH-WF-500,60,draft',
  );
  const [productImportBusy, setProductImportBusy] = useState(false);
  const [productImportPreview, setProductImportPreview] = useState<{
    totalRows: number;
    validCount: number;
    errorCount: number;
    errors: Array<{ row: number; message: string }>;
    preview: Array<{
      id: string;
      slug: string;
      name: string;
      category: string;
      status: string;
      availability: string;
      priceINR: number;
      stockQuantity: number | null;
    }>;
  } | null>(null);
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
  const [savingProduct, setSavingProduct] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const sessionUploadedR2KeysRef = useRef<Set<string>>(new Set());

  // Business & Storefront settings form state
  const [settingsForm, setSettingsForm] = useState<BusinessSettings>(businessSettings);
  const [announcementsText, setAnnouncementsText] = useState(
    (businessSettings.announcementMessages || []).join('\n'),
  );
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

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
        setServerSupabaseEnabled(Boolean(res.supabaseAuthEnabled));
        setMfaEnforced(Boolean(res.mfaEnforced));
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
    const loginRes = await authService.loginAdminWithEmail(email, password);
    if (!loginRes.ok || !loginRes.data) {
      setAuthSubmitting(false);
      if (loginRes.status === 403 && loginRes.code === 'ADMIN_ACCESS_REQUIRED') {
        setUnauthorizedCustomerEmail(email);
      }
      setAuthError(loginRes.error || 'Could not sign in with that administrator account.');
      return;
    }

    if (loginRes.data.mfaRequired) {
      await loadTotpFactorsForChallenge();
      setAuthSubmitting(false);
      setAdminPasswordInput('');
      return;
    }

    const verified = await verifyAdminSession(loginRes.data.accessToken);
    setAuthSubmitting(false);
    if (!verified.ok) {
      if (verified.code === 'MFA_REQUIRED') {
        await loadTotpFactorsForChallenge();
        setAdminPasswordInput('');
        return;
      }
      if (verified.status === 403) {
        setUnauthorizedCustomerEmail(email);
      }
      setAuthError(verified.error);
      return;
    }

    setUnauthorizedCustomerEmail(null);
    setMfaChallengeActive(false);
    setAdminToken(loginRes.data.accessToken);
    setAdminActor(verified.actor);
    setAdminPasswordInput('');
    if (section === 'login') router.push('/admin/dashboard');
    showToast(`Signed in as ${verified.actor.role === 'super_admin' ? 'Super Admin' : 'Admin'}.`);
  };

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

  const ensureSinglePrimaryImage = (images: ProductGalleryImage[]): ProductGalleryImage[] => {
    if (images.length === 0) return [];
    const firstPrimaryIdx = images.findIndex((img) => Boolean(img.isPrimary));
    const primaryIdx = firstPrimaryIdx >= 0 ? firstPrimaryIdx : 0;
    return images.map((img, idx) => ({
      ...img,
      sortOrder: idx,
      isPrimary: idx === primaryIdx,
    }));
  };

  const openCreateEditor = () => {
    sessionUploadedR2KeysRef.current.clear();
    const blank = createBlankProduct();
    setDraft({ ...blank, images: ensureSinglePrimaryImage(blank.images) });
    setHighlightsText(blank.highlights.join('\n'));
    setSizesText('');
    setColorsText('');
    setFormError(null);
    setActiveTab('products');
    setEditingMode('create');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openEditEditor = (product: Product) => {
    sessionUploadedR2KeysRef.current.clear();
    const cloned: Product = JSON.parse(JSON.stringify(product));
    setDraft({
      ...cloned,
      images: ensureSinglePrimaryImage(cloned.images || []),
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
    sessionUploadedR2KeysRef.current.clear();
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
      categoryAttributes: sanitizeCategoryAttributes(slug, prev.categoryAttributes),
    }));
  };

  const handleCategoryAttributeChange = (
    key: string,
    value: CategoryAttributeValue | undefined,
  ) => {
    setDraft((prev) => {
      const next = { ...(prev.categoryAttributes || {}) };
      if (
        value === undefined ||
        value === '' ||
        (Array.isArray(value) && value.length === 0)
      ) {
        delete next[key];
      } else {
        next[key] = value;
      }
      return {
        ...prev,
        categoryAttributes: Object.keys(next).length > 0 ? next : undefined,
      };
    });
  };

  const handleToggleMultiselectAttribute = (key: string, option: string) => {
    setDraft((prev) => {
      const current = prev.categoryAttributes?.[key];
      const existing = Array.isArray(current) ? current : [];
      const nextList = existing.includes(option)
        ? existing.filter((item) => item !== option)
        : [...existing, option];
      const next = { ...(prev.categoryAttributes || {}) };
      if (nextList.length > 0) {
        next[key] = nextList;
      } else {
        delete next[key];
      }
      return {
        ...prev,
        categoryAttributes: Object.keys(next).length > 0 ? next : undefined,
      };
    });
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
        let objectKey: string | undefined;
        let contentType: string | undefined;
        let sizeBytes: number | undefined;
        if (adminToken) {
          const r2Res = await uploadImageToR2(adminToken, file, {
            folder: 'products',
            slug: draft.slug || draft.name || 'product',
            productId: draft.id,
          });
          if (r2Res?.url) {
            imageUrl = r2Res.url;
            objectKey = r2Res.objectKey;
            contentType = r2Res.contentType;
            sizeBytes = r2Res.sizeBytes;
            if (r2Res.objectKey) {
              sessionUploadedR2KeysRef.current.add(r2Res.objectKey);
            }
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
          isPrimary: false,
          ...(objectKey ? { objectKey } : {}),
          ...(contentType ? { contentType } : {}),
          ...(sizeBytes ? { sizeBytes } : {}),
        });
      }
      setDraft((prev) => ({
        ...prev,
        images: ensureSinglePrimaryImage([...prev.images, ...nextImages]),
      }));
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
      images: ensureSinglePrimaryImage([
        ...prev.images,
        {
          src: asset.src,
          alt: draft.name ? `${draft.name} — ${asset.label}` : asset.label,
          caption: asset.label,
          isPrimary: false,
        },
      ]),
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
      images: ensureSinglePrimaryImage([
        ...prev.images,
        {
          src: trimmed,
          alt: draft.name || 'Product image',
          caption: 'Custom image',
          isPrimary: false,
        },
      ]),
    }));
    setCustomImageUrl('');
  };

  const handleSetPrimaryImage = (idx: number) => {
    setDraft((prev) => ({
      ...prev,
      images: prev.images.map((img, i) => ({
        ...img,
        sortOrder: i,
        isPrimary: i === idx,
      })),
    }));
  };

  const handleMoveImage = (idx: number, direction: -1 | 1) => {
    setDraft((prev) => {
      const target = idx + direction;
      if (target < 0 || target >= prev.images.length) return prev;
      const next = [...prev.images];
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...prev, images: ensureSinglePrimaryImage(next) };
    });
  };

  const handleRemoveImage = (idx: number) => {
    if (draft.images.length <= 1) return;
    const removed = draft.images[idx];
    setDraft((prev) => {
      if (prev.images.length <= 1) return prev;
      const filtered = prev.images.filter((_, i) => i !== idx);
      return { ...prev, images: ensureSinglePrimaryImage(filtered) };
    });
    if (removed && adminToken) {
      const r2Key = removed.objectKey || extractR2ObjectKey(removed.src);
      // Unsaved R2 uploads from this session can be deleted immediately;
      // previously-persisted R2 objects are cleaned up atomically on Save so Cancel never breaks saved products.
      if (r2Key && sessionUploadedR2KeysRef.current.has(r2Key)) {
        sessionUploadedR2KeysRef.current.delete(r2Key);
        deleteImageFromR2(adminToken, r2Key).then((deleted) => {
          if (deleted) {
            showToast('Removed unsaved image from Cloudflare R2 storage.');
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
    const defaultUnit = getUnitOptionsForCategory(draft.category)[0] || 'pack';
    const nextRow: ProductVariant = {
      id: `var-${Date.now()}-${Math.floor(Math.random() * 100)}`,
      label: defaultUnit,
      sellingUnit: defaultUnit,
      weightOrSize: defaultUnit,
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

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProduct) return;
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
    const orderedImages = ensureSinglePrimaryImage(draft.images);
    const cleanedCategoryAttributes = sanitizeCategoryAttributes(
      draft.category,
      draft.categoryAttributes,
    );

    const finalProduct: Product = {
      ...draft,
      name: trimmedName,
      slug: finalSlug,
      images: orderedImages,
      categoryAttributes:
        Object.keys(cleanedCategoryAttributes).length > 0 ? cleanedCategoryAttributes : undefined,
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
      canonicalUrl: (draft.canonicalUrl || '').trim() || undefined,
      ogImage: (draft.ogImage || '').trim() || undefined,
      faqEntries: (draft.faqEntries || [])
        .map((f) => ({ question: f.question.trim(), answer: f.answer.trim() }))
        .filter((f) => f.question && f.answer),
    };

    let persistedProduct: Product = finalProduct;
    if (adminToken) {
      setSavingProduct(true);
      const apiMode = editingMode === 'edit' ? 'edit' : 'create';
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

    sessionUploadedR2KeysRef.current.clear();
    if (editingMode === 'create') {
      addProduct(persistedProduct);
    } else {
      updateProduct(persistedProduct);
    }
    setEditingMode('none');
    showToast(
      editingMode === 'create'
        ? `Created "${persistedProduct.name}".`
        : `Saved "${persistedProduct.name}".`,
    );
  };

  const handleAddProductFaq = () => {
    setDraft((prev) => ({
      ...prev,
      faqEntries: [...(prev.faqEntries || []), { question: '', answer: '' }],
    }));
  };

  const handleUpdateProductFaq = (
    idx: number,
    field: 'question' | 'answer',
    value: string,
  ) => {
    setDraft((prev) => {
      const next = [...(prev.faqEntries || [])];
      next[idx] = { ...next[idx], [field]: value };
      return { ...prev, faqEntries: next };
    });
  };

  const handleRemoveProductFaq = (idx: number) => {
    setDraft((prev) => ({
      ...prev,
      faqEntries: (prev.faqEntries || []).filter((_, i) => i !== idx),
    }));
  };

  const handleDuplicateProduct = async (product: Product) => {
    if (!adminToken) return;
    setDuplicatingProductId(product.id);
    const res = await duplicateAdminProduct(adminToken, product.id);
    setDuplicatingProductId(null);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    await refreshCatalog();
    showToast(`Duplicated "${product.name}" as a draft copy.`);
  };

  const handleBulkProductStatus = async (status: 'draft' | 'published' | 'archived') => {
    if (!adminToken || selectedProductIds.length === 0) return;
    setBulkProductBusy(true);
    const res = await bulkUpdateAdminProductStatus(adminToken, selectedProductIds, status);
    setBulkProductBusy(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    const idSet = new Set(selectedProductIds);
    for (const p of products) {
      if (idSet.has(p.id)) {
        updateProduct({ ...p, status });
      }
    }
    setSelectedProductIds([]);
    showToast(`Updated ${res.updatedCount} product(s) to "${status}".`);
  };

  const handleExportProductsCsv = async () => {
    if (!adminToken) return;
    setExportingProducts(true);
    const res = await downloadAdminCsvExport(adminToken, 'products');
    setExportingProducts(false);
    if (res.ok) {
      showToast(`Downloaded ${res.filename}.`);
    } else {
      showToast(res.error);
    }
  };

  const handleProductCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setProductCsvText(reader.result);
        setProductImportPreview(null);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleProductCsvDryRun = async () => {
    if (!adminToken || !productCsvText.trim()) return;
    setProductImportBusy(true);
    const res = await bulkImportProductsCsv(adminToken, productCsvText, true);
    setProductImportBusy(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    setProductImportPreview({
      totalRows: res.totalRows ?? 0,
      validCount: res.validCount ?? 0,
      errorCount: res.errorCount ?? 0,
      errors: res.errors || [],
      preview: res.preview || [],
    });
  };

  const handleProductCsvCommit = async () => {
    if (!adminToken) return;
    setProductImportBusy(true);
    const res = await bulkImportProductsCsv(adminToken, productCsvText, false);
    setProductImportBusy(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    await refreshCatalog();
    showToast(`Imported ${res.importedCount ?? 0} product(s) from CSV.`);
    setProductImportOpen(false);
    setProductImportPreview(null);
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
                Admin privileges are verified exclusively by the backend server from the database role table (<code className="font-mono text-[11px]">public.user_roles</code>) and cannot be enabled from customer registration.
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
                  Sign Out &amp; Switch Account
                </button>
              </div>
              <div className="pt-3 border-t border-[#EFEAE0] flex items-center justify-between text-xs">
                <Link href="/" className="font-semibold text-[#173F32] hover:underline">
                  ← Return to Storefront
                </Link>
                <span className="text-[#4A5248] inline-flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#173F32]" />
                  <span>Supabase RBAC</span>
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
              <span>MK Traders Admin Control Center</span>
            </div>
            <h1 className="font-serif text-2xl font-semibold text-white">
              {authStatusLoading || verifyingSupabaseAdmin
                ? 'Verifying Admin Session...'
                : mfaChallengeActive
                ? 'Two-Factor Verification'
                : 'Administrator Sign In'}
            </h1>
            <p className="text-xs text-[#E8F0EA] mt-1 leading-relaxed">
              {authStatusLoading || verifyingSupabaseAdmin
                ? 'Checking role authorization with the backend security service.'
                : mfaChallengeActive
                ? 'Enter the 6-digit TOTP code from your authenticator app to elevate this administrator session to AAL2.'
                : 'Sign in with a verified Supabase account assigned admin or super_admin in public.user_roles.'}
            </p>
          </div>

          <div className="p-6 space-y-4">
            {!authStatusLoading && !canUseSupabaseAdminLogin && (
              <div
                role="alert"
                className="p-3.5 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] leading-relaxed"
              >
                <strong className="font-semibold block mb-0.5">
                  Supabase Auth Required for Admin Access
                </strong>
                Configure <code className="font-mono text-[11px]">SUPABASE_URL</code>,{' '}
                <code className="font-mono text-[11px]">SUPABASE_ANON_KEY</code>,{' '}
                <code className="font-mono text-[11px]">SUPABASE_SERVICE_ROLE_KEY</code>, and assign
                your first administrator via{' '}
                <code className="font-mono text-[11px]">bootstrap_first_super_admin(email)</code>.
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
                      Production admin access requires two-factor authentication (AAL2). Set up an
                      authenticator app (Google Authenticator, 1Password, or Authy) below to
                      activate your administrator session.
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
                    }}
                    className="w-full h-10 rounded-lg border border-[#CFC6B4] text-xs font-bold text-[#141914] hover:border-[#173F32] cursor-pointer"
                  >
                    Sign Out &amp; Use Another Account
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleSupabaseAdminLogin} className="space-y-4">
                <div>
                  <label htmlFor="admin-email" className="block text-xs font-bold text-[#141914] mb-1.5">
                    Administrator Email
                  </label>
                  <input
                    id="admin-email"
                    type="email"
                    autoComplete="username"
                    disabled={authSubmitting || verifyingSupabaseAdmin || !canUseSupabaseAdminLogin}
                    value={adminEmailInput}
                    onChange={(e) => setAdminEmailInput(e.target.value)}
                    placeholder="admin@company.com"
                    className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-sm text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none disabled:opacity-60"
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
                    disabled={authSubmitting || verifyingSupabaseAdmin || !canUseSupabaseAdminLogin}
                    value={adminPasswordInput}
                    onChange={(e) => setAdminPasswordInput(e.target.value)}
                    placeholder="Enter account password..."
                    className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-sm text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none disabled:opacity-60"
                  />
                </div>
                <button
                  type="submit"
                  disabled={authSubmitting || verifyingSupabaseAdmin || !canUseSupabaseAdminLogin}
                  className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold transition-colors cursor-pointer disabled:opacity-60"
                >
                  {authSubmitting ? 'Verifying Role...' : 'Sign In as Administrator'}
                </button>
              </form>
            )}

            <div className="pt-2 border-t border-[#EFEAE0] flex items-center justify-between text-xs">
              <Link href="/" className="font-semibold text-[#173F32] hover:underline">
                ← Return to Storefront
              </Link>
              <span className="text-[#2E352D] inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-[#173F32]" />
                <span>{mfaEnforced ? 'RBAC + MFA (AAL2)' : 'Server RBAC Verified'}</span>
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
                      {draft.images.map((img, idx) => {
                        const isPrimary = Boolean(img.isPrimary) || (!draft.images.some((i) => i.isPrimary) && idx === 0);
                        return (
                        <div
                          key={`${img.src.slice(0, 32)}-${idx}`}
                          className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center gap-3 ${
                            isPrimary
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
                            {(img.objectKey || extractR2ObjectKey(img.src)) && (
                              <span className="px-2 py-0.5 rounded bg-[#EDF3EF] border border-[#173F32]/20 text-[#173F32] text-[10px] font-bold">
                                R2
                              </span>
                            )}
                            {isPrimary ? (
                              <span className="px-2.5 py-1 rounded-md bg-[#173F32] text-white text-[11px] font-bold inline-flex items-center gap-1">
                                <Star className="w-3 h-3 text-[#F0D89B]" fill="currentColor" />
                                <span>Primary</span>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleSetPrimaryImage(idx)}
                                className="h-8 px-2.5 rounded-md border border-[#173F32] bg-white text-[#173F32] hover:bg-[#EDF3EF] text-[11px] font-bold cursor-pointer"
                              >
                                Set as primary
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
                        );
                      })}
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

                    <datalist id={`adm-units-${draft.category}`}>
                      {getUnitOptionsForCategory(draft.category).map((unitOpt) => (
                        <option key={unitOpt} value={unitOpt} />
                      ))}
                    </datalist>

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
                                  sellingUnit: v.sellingUnit?.trim() ? v.sellingUnit : e.target.value,
                                })
                              }
                              className="w-full h-9 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                            />
                          </div>
                          <div className="lg:col-span-2">
                            <label className="block text-[11px] font-bold text-[#141914] mb-1">
                              Selling Unit *
                            </label>
                            <input
                              type="text"
                              list={`adm-units-${draft.category}`}
                              value={v.sellingUnit}
                              onChange={(e) =>
                                handleUpdateVariant(idx, { sellingUnit: e.target.value })
                              }
                              placeholder={getUnitOptionsForCategory(draft.category)[0] || 'pack'}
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
                          <div className="lg:col-span-1">
                            <label className="block text-[11px] font-bold text-[#141914] mb-1">
                              MRP (₹)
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
                              className="w-full h-9 px-2 rounded-lg bg-white border border-[#CFC6B4] text-xs tabular-nums text-[#141914]"
                            />
                          </div>
                          <div className="lg:col-span-1">
                            <label className="block text-[11px] font-bold text-[#141914] mb-1">
                              SKU
                            </label>
                            <input
                              type="text"
                              value={v.sku}
                              onChange={(e) => handleUpdateVariant(idx, { sku: e.target.value })}
                              className="w-full h-9 px-2 rounded-lg bg-white border border-[#CFC6B4] text-xs font-mono text-[#141914]"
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

                    {/* Category-Specific Structured Attributes */}
                    {CATEGORY_ATTRIBUTE_SCHEMAS[draft.category] && (
                      <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#E6E0D4] space-y-3">
                        <div>
                          <h4 className="text-xs font-bold text-[#173F32] uppercase tracking-wider">
                            {CATEGORY_ATTRIBUTE_SCHEMAS[draft.category].title}
                          </h4>
                          <p className="text-[11px] text-[#454D43] mt-0.5">
                            {CATEGORY_ATTRIBUTE_SCHEMAS[draft.category].description} Valid units:{' '}
                            {getUnitOptionsForCategory(draft.category).join(', ')}.
                          </p>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {CATEGORY_ATTRIBUTE_SCHEMAS[draft.category].fields.map((field) => {
                            const currentVal = draft.categoryAttributes?.[field.key];
                            const fieldId = `adm-attr-${draft.category}-${field.key}`;

                            if (field.type === 'boolean') {
                              return (
                                <label
                                  key={field.key}
                                  htmlFor={fieldId}
                                  className="sm:col-span-2 inline-flex items-center gap-2.5 p-2.5 rounded-lg bg-white border border-[#DFD7C8] text-xs font-semibold text-[#141914] cursor-pointer"
                                >
                                  <input
                                    id={fieldId}
                                    type="checkbox"
                                    checked={Boolean(currentVal)}
                                    onChange={(e) =>
                                      handleCategoryAttributeChange(
                                        field.key,
                                        e.target.checked ? true : undefined,
                                      )
                                    }
                                    className="accent-[#173F32] w-4 h-4"
                                  />
                                  <span>{field.label}</span>
                                </label>
                              );
                            }

                            if (field.type === 'multiselect' && field.options) {
                              const selectedArr = Array.isArray(currentVal) ? currentVal : [];
                              return (
                                <div key={field.key} className="sm:col-span-2 space-y-1.5">
                                  <span className="block text-xs font-bold text-[#141914]">
                                    {field.label}
                                  </span>
                                  <div className="flex flex-wrap gap-1.5">
                                    {field.options.map((opt) => {
                                      const active = selectedArr.includes(opt);
                                      return (
                                        <button
                                          key={opt}
                                          type="button"
                                          onClick={() =>
                                            handleToggleMultiselectAttribute(field.key, opt)
                                          }
                                          className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold cursor-pointer transition-colors ${
                                            active
                                              ? 'bg-[#173F32] border-[#173F32] text-white'
                                              : 'bg-white border-[#CFC6B4] text-[#141914] hover:border-[#173F32]'
                                          }`}
                                        >
                                          {opt}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            }

                            if (field.type === 'select' && field.options) {
                              return (
                                <div key={field.key}>
                                  <label
                                    htmlFor={fieldId}
                                    className="block text-xs font-bold text-[#141914] mb-1"
                                  >
                                    {field.label}
                                  </label>
                                  <select
                                    id={fieldId}
                                    value={typeof currentVal === 'string' ? currentVal : ''}
                                    onChange={(e) =>
                                      handleCategoryAttributeChange(
                                        field.key,
                                        e.target.value || undefined,
                                      )
                                    }
                                    className="w-full h-9 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914] cursor-pointer"
                                  >
                                    <option value="">Select {field.label}...</option>
                                    {field.options.map((opt) => (
                                      <option key={opt} value={opt}>
                                        {opt}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              );
                            }

                            return (
                              <div key={field.key}>
                                <label
                                  htmlFor={fieldId}
                                  className="block text-xs font-bold text-[#141914] mb-1"
                                >
                                  {field.label}
                                </label>
                                <input
                                  id={fieldId}
                                  type={field.type === 'number' ? 'number' : 'text'}
                                  value={
                                    typeof currentVal === 'string' || typeof currentVal === 'number'
                                      ? String(currentVal)
                                      : ''
                                  }
                                  onChange={(e) =>
                                    handleCategoryAttributeChange(
                                      field.key,
                                      field.type === 'number'
                                        ? e.target.value
                                          ? Number(e.target.value)
                                          : undefined
                                        : e.target.value,
                                    )
                                  }
                                  placeholder={field.placeholder || ''}
                                  className="w-full h-9 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                                />
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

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

                  {/* SECTION 5: SEO Metadata, Search Snippet Preview & Product FAQs */}
                  <div className="space-y-4">
                    <h3 className="text-sm font-bold text-[#173F32] uppercase tracking-wider border-b border-[#EFEAE0] pb-2">
                      5. SEO Metadata, Search Preview &amp; Product FAQs
                    </h3>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs font-bold text-[#141914]">
                            SEO Meta Title
                          </label>
                          <span className="text-[11px] text-[#454D43] tabular-nums">
                            {draft.seoTitle.length}/60
                          </span>
                        </div>
                        <input
                          type="text"
                          value={draft.seoTitle}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, seoTitle: e.target.value }))
                          }
                          placeholder={`${draft.name || 'Product Name'} | MK Traders`}
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-[#141914] mb-1">
                          Canonical URL (Optional override)
                        </label>
                        <input
                          type="url"
                          value={draft.canonicalUrl || ''}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, canonicalUrl: e.target.value }))
                          }
                          placeholder={`${(process.env.NEXT_PUBLIC_SITE_URL || 'https://mktraders.in').replace(/\/+$/, '')}/product/${draft.slug}`}
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                        />
                      </div>

                      <div className="md:col-span-2">
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs font-bold text-[#141914]">
                            SEO Meta Description
                          </label>
                          <span className="text-[11px] text-[#454D43] tabular-nums">
                            {draft.seoDescription.length}/160
                          </span>
                        </div>
                        <textarea
                          rows={2}
                          value={draft.seoDescription}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, seoDescription: e.target.value }))
                          }
                          placeholder="Concise, keyword-rich description for search engines..."
                          className="w-full p-2.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                        />
                      </div>

                      <div className="md:col-span-2">
                        <label className="block text-xs font-bold text-[#141914] mb-1">
                          OpenGraph Image URL (Optional — defaults to primary product photo)
                        </label>
                        <input
                          type="text"
                          value={draft.ogImage || ''}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, ogImage: e.target.value }))
                          }
                          placeholder="https://... or /images/..."
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                        />
                      </div>
                    </div>

                    {/* Live Google Search Snippet Preview */}
                    <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E6E0D4] space-y-1">
                      <p className="text-[10.5px] font-bold uppercase tracking-wider text-[#454D43]">
                        Live Search Snippet Preview
                      </p>
                      <p className="text-[11.5px] text-[#173F32] truncate">
                        {draft.canonicalUrl?.trim() ||
                          `${(process.env.NEXT_PUBLIC_SITE_URL || 'https://mktraders.in').replace(/\/+$/, '')}/product/${draft.slug || 'product-slug'}`}
                      </p>
                      <p className="text-sm font-semibold text-[#1a0dab] line-clamp-1">
                        {draft.seoTitle.trim() || `${draft.name || 'Product Name'} | MK Traders`}
                      </p>
                      <p className="text-xs text-[#2E352D] line-clamp-2">
                        {draft.seoDescription.trim() ||
                          draft.shortSubtitle.trim() ||
                          `Buy ${draft.name || 'this product'} online or request bulk wholesale pricing from MK Traders.`}
                      </p>
                    </div>

                    {/* Product FAQ Entries */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[#141914]">
                          Product FAQ Entries ({(draft.faqEntries || []).length})
                        </span>
                        <button
                          type="button"
                          onClick={handleAddProductFaq}
                          className="text-xs font-bold text-[#173F32] hover:underline cursor-pointer"
                        >
                          + Add FAQ Entry
                        </button>
                      </div>
                      {(draft.faqEntries || []).map((faq, idx) => (
                        <div
                          key={idx}
                          className="p-3 rounded-lg bg-[#FAF8F4] border border-[#E6E0D4] space-y-2"
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={faq.question}
                              onChange={(e) =>
                                handleUpdateProductFaq(idx, 'question', e.target.value)
                              }
                              placeholder="Question (e.g., Is bulk export packaging available?)"
                              className="flex-1 h-9 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs font-semibold text-[#141914]"
                            />
                            <button
                              type="button"
                              onClick={() => handleRemoveProductFaq(idx)}
                              className="w-9 h-9 rounded-lg border border-red-300 bg-white text-red-700 flex items-center justify-center cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <textarea
                            rows={2}
                            value={faq.answer}
                            onChange={(e) =>
                              handleUpdateProductFaq(idx, 'answer', e.target.value)
                            }
                            placeholder="Accurate, helpful answer..."
                            className="w-full p-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                          />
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
                      disabled={savingProduct}
                      className="h-10 px-6 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                    >
                      <Save className="w-4 h-4 text-[#F0D89B]" />
                      <span>
                        {savingProduct
                          ? 'Saving...'
                          : editingMode === 'create'
                          ? 'Publish Product'
                          : 'Save Changes'}
                      </span>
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
                    <button
                      type="button"
                      onClick={() => {
                        setProductImportPreview(null);
                        setProductImportOpen(true);
                      }}
                      className="h-10 px-3 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-xs font-bold text-[#173F32] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Bulk CSV Import</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleExportProductsCsv}
                      disabled={exportingProducts}
                      className="h-10 px-3 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Download className="w-3.5 h-3.5 text-[#173F32]" />
                      <span>{exportingProducts ? 'Exporting...' : 'Export CSV'}</span>
                    </button>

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

                {/* Product Selection & Bulk Status Toolbar */}
                {filteredProducts.length > 0 && (
                  <div className="bg-white rounded-xl border border-[#DFD7C8] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <label className="inline-flex items-center gap-2 font-bold text-[#141914] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={
                          filteredProducts.length > 0 &&
                          filteredProducts.every((p) => selectedProductIds.includes(p.id))
                        }
                        onChange={() => {
                          const allSel = filteredProducts.every((p) =>
                            selectedProductIds.includes(p.id),
                          );
                          if (allSel) {
                            const visible = new Set(filteredProducts.map((p) => p.id));
                            setSelectedProductIds((prev) => prev.filter((id) => !visible.has(id)));
                          } else {
                            setSelectedProductIds(
                              Array.from(
                                new Set([
                                  ...selectedProductIds,
                                  ...filteredProducts.map((p) => p.id),
                                ]),
                              ),
                            );
                          }
                        }}
                        className="accent-[#173F32] w-4 h-4"
                      />
                      <span>
                        {selectedProductIds.length > 0
                          ? `${selectedProductIds.length} product(s) selected`
                          : `Select all visible (${filteredProducts.length})`}
                      </span>
                    </label>

                    {selectedProductIds.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={bulkProductBusy}
                          onClick={() => handleBulkProductStatus('published')}
                          className="h-8 px-2.5 rounded-md bg-[#173F32] hover:bg-[#102B24] text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          Publish Selected
                        </button>
                        <button
                          type="button"
                          disabled={bulkProductBusy}
                          onClick={() => handleBulkProductStatus('draft')}
                          className="h-8 px-2.5 rounded-md border border-[#CFC6B4] bg-[#FAF8F4] hover:border-[#173F32] text-[#141914] text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          Set Draft
                        </button>
                        <button
                          type="button"
                          disabled={bulkProductBusy}
                          onClick={() => handleBulkProductStatus('archived')}
                          className="h-8 px-2.5 rounded-md border border-red-300 bg-red-50 text-red-900 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          Archive Selected
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedProductIds([])}
                          className="h-8 px-2 rounded-md text-[#2E352D] hover:text-[#141914] text-[11px] font-bold cursor-pointer"
                        >
                          Clear
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
                  <div className="divide-y divide-[#EFEAE0]">
                    {filteredProducts.map((product) => {
                      const firstVar = product.variants[0];
                      const isRowSelected = selectedProductIds.includes(product.id);
                      return (
                        <div
                          key={product.id}
                          className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#FAF8F4]/70 ${
                            isRowSelected ? 'bg-[#EDF3EF]/40' : ''
                          }`}
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <input
                              type="checkbox"
                              aria-label={`Select ${product.name}`}
                              checked={isRowSelected}
                              onChange={() =>
                                setSelectedProductIds((prev) =>
                                  prev.includes(product.id)
                                    ? prev.filter((id) => id !== product.id)
                                    : [...prev, product.id],
                                )
                              }
                              className="accent-[#173F32] w-4 h-4 shrink-0 cursor-pointer"
                            />
                            <div className="w-16 h-16 rounded-lg overflow-hidden bg-[#F3EFE6] border border-[#DDD4C4] shrink-0">
                              <ResilientImage
                                src={
                                  (product.images.find((i) => i.isPrimary) || product.images[0])
                                    ?.src || ''
                                }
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
                              disabled={duplicatingProductId === product.id}
                              onClick={() => handleDuplicateProduct(product)}
                              className="h-9 px-3 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-[#141914] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <Copy className="w-3.5 h-3.5 text-[#173F32]" />
                              <span>
                                {duplicatingProductId === product.id ? 'Copying...' : 'Duplicate'}
                              </span>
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

                {/* Bulk Product CSV Import Modal */}
                {productImportOpen && (
                  <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-2xl border border-[#DFD7C8] max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
                      <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex items-center justify-between">
                        <div>
                          <h3 className="text-sm font-bold text-[#141914]">
                            Bulk Product CSV Import
                          </h3>
                          <p className="text-[11px] text-[#2E352D]">
                            Columns: <code className="font-mono">name</code>,{' '}
                            <code className="font-mono">category</code>,{' '}
                            <code className="font-mono">subcategory</code>,{' '}
                            <code className="font-mono">price_inr</code>,{' '}
                            <code className="font-mono">variant_label</code>,{' '}
                            <code className="font-mono">sku</code>,{' '}
                            <code className="font-mono">stock_quantity</code>,{' '}
                            <code className="font-mono">status</code>.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setProductImportOpen(false)}
                          className="w-8 h-8 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="p-5 space-y-4 overflow-y-auto text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-[#141914]">
                            Upload CSV file or paste product rows
                          </span>
                          <label className="h-8 px-3 rounded-lg border border-[#173F32] text-[#173F32] font-bold inline-flex items-center gap-1.5 cursor-pointer hover:bg-[#EDF3EF]">
                            <Upload className="w-3.5 h-3.5" />
                            <span>Choose .csv file</span>
                            <input
                              type="file"
                              accept=".csv,text/csv"
                              onChange={handleProductCsvFile}
                              className="sr-only"
                            />
                          </label>
                        </div>

                        <textarea
                          rows={6}
                          value={productCsvText}
                          onChange={(e) => {
                            setProductCsvText(e.target.value);
                            setProductImportPreview(null);
                          }}
                          className="w-full p-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] font-mono text-[11.5px] text-[#141914]"
                        />

                        {productImportPreview && (
                          <div className="space-y-3">
                            <div className="flex flex-wrap items-center gap-3 p-3 rounded-lg bg-[#FAF8F4] border border-[#DFD7C8]">
                              <span className="font-bold text-[#141914]">
                                Rows: {productImportPreview.totalRows}
                              </span>
                              <span className="px-2 py-0.5 rounded bg-[#EDF3EF] text-[#173F32] font-bold">
                                Valid: {productImportPreview.validCount}
                              </span>
                              {productImportPreview.errorCount > 0 && (
                                <span className="px-2 py-0.5 rounded bg-red-100 text-red-900 font-bold">
                                  Errors: {productImportPreview.errorCount}
                                </span>
                              )}
                            </div>

                            {productImportPreview.errors.length > 0 && (
                              <div className="p-3 rounded-lg bg-red-50 border border-red-200 space-y-1">
                                <p className="font-bold text-red-900">Validation Issues:</p>
                                {productImportPreview.errors.slice(0, 10).map((err, i) => (
                                  <p key={i} className="text-red-800">
                                    Row {err.row}: {err.message}
                                  </p>
                                ))}
                              </div>
                            )}

                            {productImportPreview.preview.length > 0 && (
                              <div className="border border-[#DFD7C8] rounded-lg overflow-x-auto max-h-56">
                                <table className="w-full text-left border-collapse text-[11.5px]">
                                  <thead className="bg-[#FAF8F4] border-b border-[#DFD7C8]">
                                    <tr>
                                      <th className="py-2 px-3 font-bold">Product</th>
                                      <th className="py-2 px-2 font-bold">Category</th>
                                      <th className="py-2 px-2 font-bold">Status</th>
                                      <th className="py-2 px-3 font-bold text-right">Price</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[#EFEAE0]">
                                    {productImportPreview.preview.map((row) => (
                                      <tr key={row.id}>
                                        <td className="py-1.5 px-3 font-semibold text-[#141914]">
                                          {row.name}
                                        </td>
                                        <td className="py-1.5 px-2 text-[#2E352D]">
                                          {row.category}
                                        </td>
                                        <td className="py-1.5 px-2 uppercase text-[10.5px] font-bold text-[#173F32]">
                                          {row.status}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-bold tabular-nums">
                                          {formatPrice(row.priceINR)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="px-5 py-3.5 bg-[#FAF8F4] border-t border-[#DFD7C8] flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setProductImportOpen(false)}
                          className="h-9 px-4 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] cursor-pointer"
                        >
                          Close
                        </button>
                        <button
                          type="button"
                          disabled={productImportBusy}
                          onClick={handleProductCsvDryRun}
                          className="h-9 px-4 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold cursor-pointer disabled:opacity-60"
                        >
                          {productImportBusy ? 'Validating...' : 'Validate CSV (Preview)'}
                        </button>
                        {productImportPreview && productImportPreview.validCount > 0 && (
                          <button
                            type="button"
                            disabled={productImportBusy}
                            onClick={handleProductCsvCommit}
                            className="h-9 px-5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                          >
                            Import {productImportPreview.validCount} Product(s)
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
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
