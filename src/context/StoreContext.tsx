'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_BUSINESS_SETTINGS,
  REGIONS,
  formatMoney,
  getRegionByCurrency,
} from '../config/business';
import { ASSETS, CATEGORIES } from '../data/categories';
import { PRODUCTS } from '../data/products';
import { sanitizeSavedProductCatalog } from '../lib/catalogCleanup';
import { isRemovedSampleProduct } from '../data/removedSampleProducts';
import {
  buildCartItemFromProduct,
  extractBaseVariantId,
  mergeGuestCartItems,
  recalculateCartLine,
  reconcileCartWithCatalog,
  type ReconciledCartItem,
} from '../lib/cartUtils';
import { customerApi } from '../services/authService';
import {
  addCustomerWishlistItem,
  fetchCustomerWishlist,
  removeCustomerWishlistItem,
} from '../services/paymentGateway';
import { enquiryService, paymentSandboxService } from '../services/storeServices';
import { useAuth } from './AuthContext';
import {
  BusinessSettings,
  CartItem,
  CategorySlug,
  CheckoutDraft,
  CurrencyCode,
  DemoAccount,
  DemoOrderRecord,
  EnquiryStatus,
  FulfillmentStatus,
  ManagedCategory,
  PaymentStatus,
  Product,
  ProductVariant,
  PromoBanner,
  RegionOption,
  SavedAddressRecord,
  TradeEnquiryRecord,
} from '../types/store';

export interface QuoteModalState {
  isOpen: boolean;
  productName?: string;
  categorySlug?: CategorySlug;
  defaultType?: 'wholesale' | 'international';
}

export interface AddToCartOptions {
  size?: string;
  color?: string;
}

interface StoreContextValue {
  /** Storefront-visible published products */
  products: Product[];
  /** Complete catalog including draft & archived items for Admin */
  allProducts: Product[];
  catalogLoading: boolean;
  catalogError: string | null;
  catalogSource: 'supabase' | 'dev-seed' | 'local';
  hasHydrated: boolean;
  refreshCatalog: () => Promise<void>;
  managedCategories: ManagedCategory[];
  promoBanners: PromoBanner[];
  businessSettings: BusinessSettings;
  cartItems: CartItem[];
  reconciledCartItems: ReconciledCartItem[];
  hasUnavailableCartItems: boolean;
  hasCartPriceChanges: boolean;
  hasCartStockAdjustments: boolean;
  directCheckoutItem: CartItem | null;
  cartCount: number;
  likedProductIds: string[];
  likedCount: number;
  recentlyViewedIds: string[];
  recordRecentlyViewed: (productId: string) => void;
  subtotalINR: number;
  volumeSavingsINR: number;
  promoCode: string | null;
  promoLabel: string | null;
  discountINR: number;
  region: RegionOption;
  deliveryPincode: string;
  account: DemoAccount | null;
  savedAddresses: SavedAddressRecord[];
  orderHistory: DemoOrderRecord[];
  enquiries: TradeEnquiryRecord[];
  isCartDrawerOpen: boolean;
  quoteModal: QuoteModalState;
  checkoutDraft: CheckoutDraft | null;
  lastOrder: DemoOrderRecord | null;
  toastMessage: string | null;
  addToCart: (
    product: Product,
    variant: ProductVariant,
    quantity?: number,
    openDrawer?: boolean,
    options?: AddToCartOptions,
  ) => void;
  changeCartItemVariant: (
    oldVariantId: string,
    product: Product,
    nextVariant: ProductVariant,
    options?: AddToCartOptions,
  ) => void;
  updateCartItemOptions: (
    oldVariantId: string,
    product: Product,
    options: AddToCartOptions,
  ) => void;
  removeUnavailableItems: () => void;
  syncCartWithCatalog: () => void;
  mergeGuestCartWithAccount: (accountItems: CartItem[]) => CartItem[];
  startBuyNowCheckout: (
    product: Product,
    variant: ProductVariant,
    quantity: number,
    options?: AddToCartOptions,
  ) => boolean;
  clearDirectCheckout: () => void;
  updateQuantity: (variantId: string, quantity: number) => void;
  removeItem: (variantId: string) => void;
  clearCart: () => void;
  isProductLiked: (productId: string) => boolean;
  toggleLikeProduct: (product: Product) => void;
  applyPromoCode: (code: string) => { ok: boolean; message: string };
  removePromoCode: () => void;
  setRegionByCurrency: (currency: CurrencyCode) => void;
  setDeliveryPincode: (pincode: string) => void;
  signInDemo: (profile: Omit<DemoAccount, 'signedInAt'>) => void;
  signOutDemo: () => void;
  addSavedAddress: (addr: Omit<SavedAddressRecord, 'id'>) => void;
  removeSavedAddress: (id: string) => void;
  setDefaultAddress: (id: string) => void;
  addProduct: (product: Product) => void;
  updateProduct: (product: Product) => void;
  deleteProduct: (productId: string) => void;
  resetCatalogToDefaults: () => void;
  updateManagedCategory: (category: ManagedCategory) => void;
  reorderManagedCategory: (slug: CategorySlug, direction: 'up' | 'down') => void;
  resetCategoriesToDefaults: () => void;
  addPromoBanner: (banner: Omit<PromoBanner, 'id' | 'sortOrder'>) => void;
  updatePromoBanner: (banner: PromoBanner) => void;
  deletePromoBanner: (id: string) => void;
  reorderPromoBanner: (id: string, direction: 'up' | 'down') => void;
  resetBannersToDefaults: () => void;
  updateBusinessSettings: (next: BusinessSettings) => void;
  resetBusinessSettings: () => void;
  formatPrice: (amountINR: number) => string;
  openCartDrawer: () => void;
  closeCartDrawer: () => void;
  openQuoteModal: (opts?: {
    productName?: string;
    categorySlug?: CategorySlug;
    defaultType?: 'wholesale' | 'international';
  }) => void;
  closeQuoteModal: () => void;
  setCheckoutDraft: (draft: CheckoutDraft) => void;
  setLastOrder: (order: DemoOrderRecord) => void;
  updateOrderFulfillment: (
    orderNumber: string,
    patch: {
      fulfillmentStatus?: FulfillmentStatus;
      paymentStatus?: PaymentStatus;
      courierName?: string;
      trackingNumber?: string;
      fulfillmentNotes?: string;
      refundedINR?: number;
      returnRestockProcessed?: boolean;
      returnCondition?: string;
    },
  ) => void;
  mergeOrdersFromServer: (serverOrders: DemoOrderRecord[]) => void;
  mergeEnquiriesFromServer: (serverEnquiries: TradeEnquiryRecord[]) => void;
  updateEnquiryStatus: (
    referenceId: string,
    patch: { status?: EnquiryStatus; adminNotes?: string },
  ) => void;
  showToast: (message: string) => void;
}

const StoreContext = createContext<StoreContextValue | undefined>(undefined);

const CATALOG_KEY = 'mk_traders_catalog_v1';
const CATEGORIES_KEY = 'mk_traders_categories_v1';
const BANNERS_KEY = 'mk_traders_banners_v1';
const BUSINESS_SETTINGS_KEY = 'mk_traders_business_settings_v2';
const CART_KEY = 'mk_traders_cart_v2';
const DIRECT_BUY_KEY = 'mk_traders_direct_buy_v1';
const LIKES_KEY = 'mk_traders_likes_v1';
const REGION_KEY = 'mk_traders_currency_v1';
const PROMO_KEY = 'mk_traders_promo_v1';
const DRAFT_KEY = 'mk_traders_checkout_draft_v1';
const ORDER_KEY = 'mk_traders_last_order_v1';
const PINCODE_KEY = 'mk_traders_delivery_pincode_v1';
const ACCOUNT_KEY = 'mk_traders_demo_account_v1';
const ADDRESSES_KEY = 'mk_traders_saved_addresses_v1';
const RECENTLY_VIEWED_KEY = 'mk_traders_recently_viewed_v1';

const DEFAULT_MANAGED_CATEGORIES: ManagedCategory[] = CATEGORIES.map((c, idx) => ({
  ...c,
  isActive: true,
  sortOrder: idx,
}));

const DEFAULT_PROMO_BANNERS: PromoBanner[] = [
  {
    id: 'banner-rice',
    title: 'Aged Basmati & Everyday Rice Packs',
    subtitle: 'Retail kitchen packs & 25 kg–50 kg bulk sacks with automatic multi-unit volume savings.',
    ctaText: 'Shop Rice & Grains',
    ctaLink: '/category/rice',
    imageSrc: ASSETS.bannerRiceWide,
    imageAlt: 'Indian Basmati rice grains harvest banner',
    isActive: true,
    sortOrder: 0,
  },
  {
    id: 'banner-marketplace',
    title: 'Six Curated Indian Categories, One Marketplace',
    subtitle: 'Rice, Natural Honey, Spices, Handloom Clothing, Copper & Brass Utensils, and Gate Hardware.',
    ctaText: 'Explore All Products',
    ctaLink: '/products',
    imageSrc: ASSETS.bannerEssentialsWide,
    imageAlt: 'MK Traders multi-category essentials showcase',
    isActive: true,
    sortOrder: 1,
  },
  {
    id: 'banner-brass',
    title: 'Handcrafted Copper & Solid Brass Utensils',
    subtitle: 'Pure hammered copper drinkware and heavy-gauge brass diningware for homes & gifting.',
    ctaText: 'Shop Copper & Brass',
    ctaLink: '/category/copper-brass',
    imageSrc: ASSETS.bannerBrassWide,
    imageAlt: 'Handcrafted Indian brass and copper utensils',
    isActive: true,
    sortOrder: 2,
  },
];

// Cart line building & reconciliation delegated to src/lib/cartUtils.ts

function getDefaultProducts(): Product[] {
  return PRODUCTS.map((p) => ({ ...p, status: p.status || 'published' }));
}

function loadSavedProducts(): Product[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = localStorage.getItem(CATALOG_KEY);
    if (!saved) return null;
    return sanitizeSavedProductCatalog(JSON.parse(saved));
  } catch {
    return null;
  }
}

function loadSavedCategories(): ManagedCategory[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = localStorage.getItem(CATEGORIES_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function loadSavedBanners(): PromoBanner[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = localStorage.getItem(BANNERS_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function loadSavedBusinessSettings(): BusinessSettings | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = localStorage.getItem(BUSINESS_SETTINGS_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    return {
      ...DEFAULT_BUSINESS_SETTINGS,
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
    };
  } catch {
    return null;
  }
}

export function StoreProvider({
  children,
  initialProducts,
  initialBusinessSettings,
}: {
  children: React.ReactNode;
  initialProducts?: Product[];
  initialBusinessSettings?: BusinessSettings;
}) {
  // Deterministic initial state on SSR and first client render prevents React hydration mismatches
  const [hasHydrated, setHasHydrated] = useState(false);
  const [allProducts, setProducts] = useState<Product[]>(() =>
    initialProducts !== undefined ? initialProducts : getDefaultProducts(),
  );
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogSource, setCatalogSource] = useState<'supabase' | 'dev-seed' | 'local'>(
    initialProducts !== undefined ? 'supabase' : 'dev-seed',
  );
  const [managedCategories, setManagedCategories] = useState<ManagedCategory[]>(
    DEFAULT_MANAGED_CATEGORIES,
  );
  const [promoBanners, setPromoBanners] = useState<PromoBanner[]>(DEFAULT_PROMO_BANNERS);
  const [businessSettings, setBusinessSettings] = useState<BusinessSettings>(() => ({
    ...DEFAULT_BUSINESS_SETTINGS,
    ...(initialBusinessSettings || {}),
  }));

  const products = useMemo(
    () => allProducts.filter((p) => (p.status || 'published') === 'published'),
    [allProducts],
  );

  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [directCheckoutItem, setDirectCheckoutItem] = useState<CartItem | null>(null);
  const [currency, setCurrency] = useState<CurrencyCode>('INR');
  const [promoCode, setPromoCode] = useState<string | null>(null);
  const [deliveryPincode, setDeliveryPincodeState] = useState<string>('');
  const [account, setAccount] = useState<DemoAccount | null>(null);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddressRecord[]>([]);
  const [orderHistory, setOrderHistory] = useState<DemoOrderRecord[]>([]);
  const [enquiries, setEnquiries] = useState<TradeEnquiryRecord[]>([]);
  const [checkoutDraft, setCheckoutDraftState] = useState<CheckoutDraft | null>(null);
  const [lastOrder, setLastOrderState] = useState<DemoOrderRecord | null>(null);
  const [likedProductIds, setLikedProductIds] = useState<string[]>([]);
  const [recentlyViewedIds, setRecentlyViewedIds] = useState<string[]>([]);

  // Only the most recent refresh may publish a catalogue response.
  const catalogRefreshGeneration = useRef(0);
  const catalogRefreshAbort = useRef<AbortController | null>(null);
  const refreshCatalog = useCallback(async () => {
    const generation = ++catalogRefreshGeneration.current;
    catalogRefreshAbort.current?.abort();
    const controller = new AbortController();
    catalogRefreshAbort.current = controller;
    setCatalogLoading(true);
    setCatalogError(null);
    const collected = new Map<string, Product>();
    const visitedCursors = new Set<string>();
    let cursor: string | null = null;
    let completed = false;
    let loadedSource: 'supabase' | 'dev-seed' = 'dev-seed';

    try {
      for (let page = 0; page < 1000; page += 1) {
        if (controller.signal.aborted || generation !== catalogRefreshGeneration.current) return;
        const query = new URLSearchParams({ limit: '100' });
        if (cursor) query.set('cursor', cursor);
        let response: Response | null = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            response = await fetch(`/api/products?${query.toString()}`, {
              cache: 'no-store', signal: controller.signal,
            });
            if (response.ok || (response.status < 500 && response.status !== 429)) break;
          } catch (error) {
            if (controller.signal.aborted) return;
            if (attempt === 2) throw error;
          }
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
        }
        if (!response) throw new Error('Catalogue request was not completed.');
        const data = await response.json().catch(() => null) as {
          products?: Product[];
          source?: string;
          pagination?: { hasMore?: boolean; nextCursor?: string | null };
          error?: string;
        } | null;
        if (!response.ok || !Array.isArray(data?.products)) {
          throw new Error(data?.error || 'Unable to load live catalogue.');
        }
        for (const product of data.products) {
          if (product && typeof product.id === 'string' && !isRemovedSampleProduct(product)) {
            collected.set(product.id, {
              ...product,
              status: product.status || 'published',
              enableBuyNow: product.enableBuyNow ?? true,
              enableBulkEnquiry: product.enableBulkEnquiry ?? true,
            });
          }
        }
        if (controller.signal.aborted || generation !== catalogRefreshGeneration.current) return;
        // Keep the previous authoritative catalogue visible until all pages succeed.
        // Intermediate partial pages would temporarily mark valid cart items unavailable.
        loadedSource = data.source === 'supabase' ? 'supabase' : 'dev-seed';
        const next = data.pagination?.nextCursor;
        if (!data.pagination?.hasMore) { completed = true; break; }
        if (typeof next !== 'string' || !next || visitedCursors.has(next)) {
          throw new Error('Catalogue pagination stopped making progress.');
        }
        visitedCursors.add(next);
        cursor = next;
      }
      if (!completed) throw new Error('Catalogue exceeds the safe pagination limit.');
      if (!controller.signal.aborted && generation === catalogRefreshGeneration.current) {
        setCatalogSource(loadedSource);
        setProducts(Array.from(collected.values()));
      }
    } catch (error) {
      if (!controller.signal.aborted && generation === catalogRefreshGeneration.current) {
        setCatalogError(error instanceof Error ? error.message : 'Network error while refreshing catalogue.');
      }
    } finally {
      if (generation === catalogRefreshGeneration.current) {
        setCatalogLoading(false);
        catalogRefreshAbort.current = null;
      }
    }
  }, []);

  // Hydrate persisted client-only storage safely on mount (preserves guest cart & checkout session)
  useEffect(() => {
    try {
      if (initialProducts === undefined) {
        const savedProds = loadSavedProducts();
        if (savedProds) {
          setProducts(savedProds);
          setCatalogSource('local');
        }
      }

      const savedCats = loadSavedCategories();
      if (savedCats) setManagedCategories(savedCats);

      const savedBanners = loadSavedBanners();
      if (savedBanners) setPromoBanners(savedBanners);

      const savedSettings = loadSavedBusinessSettings();
      if (
        savedSettings &&
        (!initialBusinessSettings?.updatedAt ||
          (savedSettings.updatedAt && savedSettings.updatedAt > initialBusinessSettings.updatedAt))
      ) {
        setBusinessSettings({
          ...DEFAULT_BUSINESS_SETTINGS,
          ...savedSettings,
        });
      }

      const savedCart = localStorage.getItem(CART_KEY);
      if (savedCart) {
        const parsed: CartItem[] = JSON.parse(savedCart);
        if (Array.isArray(parsed)) {
          setCartItems(
            parsed.map((item) => ({
              ...item,
              sellingUnit: item.sellingUnit || item.variantLabel,
              baseUnitPriceINR: item.baseUnitPriceINR ?? item.unitPriceINR,
              volumeDiscountPercent: item.volumeDiscountPercent ?? 0,
              minOrderQty: item.minOrderQty ?? 1,
            })),
          );
        }
      }

      const savedDirect = sessionStorage.getItem(DIRECT_BUY_KEY);
      if (savedDirect) setDirectCheckoutItem(JSON.parse(savedDirect));

      const savedRegion = localStorage.getItem(REGION_KEY) as CurrencyCode | null;
      if (savedRegion && REGIONS.some((r) => r.currency === savedRegion)) {
        setCurrency(savedRegion);
      }

      localStorage.removeItem(PROMO_KEY);
      setPromoCode(null);

      const savedPincode = localStorage.getItem(PINCODE_KEY);
      if (savedPincode) setDeliveryPincodeState(savedPincode);

      const savedAccount = localStorage.getItem(ACCOUNT_KEY);
      if (savedAccount) setAccount(JSON.parse(savedAccount));

      const savedAddr = localStorage.getItem(ADDRESSES_KEY);
      if (savedAddr) {
        const parsedAddr = JSON.parse(savedAddr);
        if (Array.isArray(parsedAddr)) setSavedAddresses(parsedAddr);
      }

      setOrderHistory(paymentSandboxService.getDemoOrders());
      setEnquiries(enquiryService.getEnquiries());

      const savedDraft = sessionStorage.getItem(DRAFT_KEY);
      if (savedDraft) setCheckoutDraftState(JSON.parse(savedDraft));

      const savedOrder = sessionStorage.getItem(ORDER_KEY);
      if (savedOrder) setLastOrderState(JSON.parse(savedOrder));

      const savedLikes = localStorage.getItem(LIKES_KEY);
      if (savedLikes) {
        const parsedLikes = JSON.parse(savedLikes);
        if (Array.isArray(parsedLikes)) {
          setLikedProductIds(parsedLikes.filter((id): id is string => typeof id === 'string'));
        }
      }

      const savedRecent = localStorage.getItem(RECENTLY_VIEWED_KEY);
      if (savedRecent) {
        const parsedRecent = JSON.parse(savedRecent);
        if (Array.isArray(parsedRecent)) {
          setRecentlyViewedIds(
            parsedRecent.filter((id): id is string => typeof id === 'string').slice(0, 8),
          );
        }
      }
    } catch {
      // Gracefully ignore malformed storage entries
    } finally {
      setHasHydrated(true);
    }
  }, [initialProducts]);

  // Fetch authoritative live catalog from /api/products on client mount
  useEffect(() => {
    if (!hasHydrated) return;
    void refreshCatalog();
    return () => {
      catalogRefreshGeneration.current += 1;
      catalogRefreshAbort.current?.abort();
    };
  }, [hasHydrated, refreshCatalog]);

  const { isAuthenticated, accessToken, profile } = useAuth();
  const mergedForUserRef = useRef<string | null>(null);
  const cartItemsRef = useRef<CartItem[]>(cartItems);
  cartItemsRef.current = cartItems;
  const likedProductIdsRef = useRef<string[]>(likedProductIds);
  likedProductIdsRef.current = likedProductIds;

  const [isCartDrawerOpen, setIsCartDrawerOpen] = useState(false);
  const [quoteModal, setQuoteModal] = useState<QuoteModalState>({ isOpen: false });
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Automatic Guest-to-Account Cart Merge & Address Sync on Sign-In (runs only after client hydration)
  useEffect(() => {
    if (!hasHydrated) return;
    if (!isAuthenticated || !accessToken || !profile?.id) {
      mergedForUserRef.current = null;
      return;
    }
    if (mergedForUserRef.current === profile.id) return;
    mergedForUserRef.current = profile.id;

    let cancelled = false;

    async function syncOnLogin() {
      if (!accessToken) return;

      // 1. Merge guest cart with saved account cart without duplicating product-variant items
      const remoteRefs = await customerApi.getCart(accessToken);
      if (!cancelled && Array.isArray(remoteRefs)) {
        const accountCartItems: CartItem[] = [];
        for (const ref of remoteRefs) {
          const prod = allProducts.find((p) => p.id === ref.productId);
          if (!prod) continue;
          const baseVarId = extractBaseVariantId(ref.variantId);
          const variant = prod.variants.find((v) => v.id === baseVarId) || prod.variants[0];
          if (!variant) continue;
          accountCartItems.push(
            buildCartItemFromProduct(prod, variant, ref.quantity, {
              size: ref.selectedSize,
              color: ref.selectedColor,
            }),
          );
        }

        const currentGuestItems = cartItemsRef.current;
        const merged = mergeGuestCartItems(accountCartItems, currentGuestItems, allProducts);
        setCartItems(merged);
        if (merged.length > 0 || remoteRefs.length > 0) {
          await customerApi.saveCart(accessToken, merged);
        }
      }

      // 2. Load account-scoped saved addresses
      const addrRes = await customerApi.getAddresses(accessToken);
      if (!cancelled && addrRes.ok && Array.isArray(addrRes.data)) {
        setSavedAddresses(addrRes.data);
      }

      // 3. Merge guest wishlist with persisted account wishlist
      const remoteWishlist = await fetchCustomerWishlist(accessToken);
      if (!cancelled && Array.isArray(remoteWishlist)) {
        const guestLikes = likedProductIdsRef.current;
        const mergedLikes = Array.from(new Set([...remoteWishlist, ...guestLikes]));
        setLikedProductIds(mergedLikes);
        for (const id of guestLikes) {
          if (!remoteWishlist.includes(id)) {
            addCustomerWishlistItem(accessToken, id).catch(() => {});
          }
        }
      }
    }

    syncOnLogin();
    return () => {
      cancelled = true;
    };
  }, [hasHydrated, isAuthenticated, accessToken, profile?.id, allProducts]);

  // Persist cart changes back to authenticated customer account (debounced)
  useEffect(() => {
    if (!hasHydrated) return;
    if (!isAuthenticated || !accessToken || !profile?.id) return;
    if (mergedForUserRef.current !== profile.id) return;
    const timer = setTimeout(() => {
      customerApi.saveCart(accessToken, cartItems).catch(() => {});
    }, 500);
    return () => clearTimeout(timer);
  }, [hasHydrated, cartItems, isAuthenticated, accessToken, profile?.id]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      localStorage.setItem(CATALOG_KEY, JSON.stringify(allProducts));
    } catch {
      // Ignore storage quota issues when storing large custom images
    }
  }, [hasHydrated, allProducts]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      localStorage.setItem(CATEGORIES_KEY, JSON.stringify(managedCategories));
    } catch {
      // ignore
    }
  }, [hasHydrated, managedCategories]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      localStorage.setItem(BANNERS_KEY, JSON.stringify(promoBanners));
    } catch {
      // ignore
    }
  }, [hasHydrated, promoBanners]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      localStorage.setItem(BUSINESS_SETTINGS_KEY, JSON.stringify(businessSettings));
    } catch {
      // ignore
    }
  }, [hasHydrated, businessSettings]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cartItems));
    } catch {
      // ignore
    }
  }, [hasHydrated, cartItems]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      if (directCheckoutItem) {
        sessionStorage.setItem(DIRECT_BUY_KEY, JSON.stringify(directCheckoutItem));
      } else {
        sessionStorage.removeItem(DIRECT_BUY_KEY);
      }
    } catch {
      // ignore
    }
  }, [hasHydrated, directCheckoutItem]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      localStorage.setItem(LIKES_KEY, JSON.stringify(likedProductIds));
    } catch {
      // ignore
    }
  }, [hasHydrated, likedProductIds]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      localStorage.setItem(RECENTLY_VIEWED_KEY, JSON.stringify(recentlyViewedIds));
    } catch {
      // ignore
    }
  }, [hasHydrated, recentlyViewedIds]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      localStorage.setItem(REGION_KEY, currency);
    } catch {
      // ignore
    }
  }, [hasHydrated, currency]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      if (promoCode) {
        localStorage.setItem(PROMO_KEY, promoCode);
      } else {
        localStorage.removeItem(PROMO_KEY);
      }
    } catch {
      // ignore
    }
  }, [hasHydrated, promoCode]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      if (deliveryPincode) {
        localStorage.setItem(PINCODE_KEY, deliveryPincode);
      } else {
        localStorage.removeItem(PINCODE_KEY);
      }
    } catch {
      // ignore
    }
  }, [hasHydrated, deliveryPincode]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      if (account) {
        localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
      } else {
        localStorage.removeItem(ACCOUNT_KEY);
      }
    } catch {
      // ignore
    }
  }, [hasHydrated, account]);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      localStorage.setItem(ADDRESSES_KEY, JSON.stringify(savedAddresses));
    } catch {
      // ignore
    }
  }, [hasHydrated, savedAddresses]);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => setToastMessage(null), 2800);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  const region = useMemo(() => getRegionByCurrency(currency), [currency]);

  const reconciledCartItems = useMemo(
    () => reconcileCartWithCatalog(cartItems, allProducts),
    [cartItems, allProducts],
  );

  const hasUnavailableCartItems = useMemo(
    () => reconciledCartItems.some((r) => r.isUnavailable),
    [reconciledCartItems],
  );

  const hasCartPriceChanges = useMemo(
    () => reconciledCartItems.some((r) => r.priceChanged),
    [reconciledCartItems],
  );

  const hasCartStockAdjustments = useMemo(
    () => reconciledCartItems.some((r) => r.stockAdjusted),
    [reconciledCartItems],
  );

  const cartCount = useMemo(
    () =>
      reconciledCartItems.reduce(
        (sum, r) => sum + (r.isUnavailable ? 0 : r.item.quantity),
        0,
      ),
    [reconciledCartItems],
  );

  const subtotalINR = useMemo(
    () =>
      reconciledCartItems.reduce(
        (sum, r) => sum + (r.isUnavailable ? 0 : r.item.unitPriceINR * r.item.quantity),
        0,
      ),
    [reconciledCartItems],
  );

  const volumeSavingsINR = 0;
  const promoInfo = undefined as { percentOff: number; label: string } | undefined;
  const discountINR = 0;

  const addToCart = useCallback(
    (
      product: Product,
      variant: ProductVariant,
      quantity?: number,
      openDrawer = true,
      options?: AddToCartOptions,
    ) => {
      if (
        (product.status || 'published') !== 'published' ||
        product.availability === 'out_of_stock' ||
        variant.inStock === false
      ) {
        showToast(`"${product.name} (${variant.label})" is currently out of stock.`);
        return;
      }

      const maxStock =
        typeof product.stockQuantity === 'number' && product.stockQuantity > 0
          ? product.stockQuantity
          : 500;
      const nextItem = buildCartItemFromProduct(product, variant, quantity, options);

      setCartItems((prev) => {
        const existingIndex = prev.findIndex(
          (i) => i.productId === nextItem.productId && i.variantId === nextItem.variantId,
        );
        if (existingIndex > -1) {
          const updated = [...prev];
          const existing = updated[existingIndex];
          updated[existingIndex] = recalculateCartLine(
            {
              ...existing,
              baseUnitPriceINR: variant.priceINR,
              volumeDiscounts: variant.volumeDiscounts,
              minOrderQty: variant.minOrderQty || 1,
            },
            existing.quantity + nextItem.quantity,
            maxStock,
          );
          return updated;
        }
        return [...prev, nextItem];
      });
      if (openDrawer) {
        setIsCartDrawerOpen(true);
      } else {
        const meta = [variant.label, nextItem.selectedSize, nextItem.selectedColor]
          .filter(Boolean)
          .join(' · ');
        showToast(`Added ${nextItem.quantity} × ${product.name} (${meta}) to cart`);
      }
    },
    [showToast],
  );

  const changeCartItemVariant = useCallback(
    (
      oldVariantId: string,
      product: Product,
      nextVariant: ProductVariant,
      options?: AddToCartOptions,
    ) => {
      if (nextVariant.inStock === false) {
        showToast(`${nextVariant.label} is currently out of stock.`);
        return;
      }
      const maxStock =
        typeof product.stockQuantity === 'number' && product.stockQuantity > 0
          ? product.stockQuantity
          : 500;

      setCartItems((prev) => {
        const existingIndex = prev.findIndex(
          (i) => i.productId === product.id && i.variantId === oldVariantId,
        );
        if (existingIndex === -1) return prev;
        const oldItem = prev[existingIndex];
        const replaced = buildCartItemFromProduct(product, nextVariant, oldItem.quantity, {
          size: options?.size ?? oldItem.selectedSize,
          color: options?.color ?? oldItem.selectedColor,
        });

        const duplicateIndex = prev.findIndex(
          (i, idx) =>
            idx !== existingIndex &&
            i.productId === replaced.productId &&
            i.variantId === replaced.variantId,
        );
        if (duplicateIndex > -1) {
          const updated = prev.filter((_, idx) => idx !== existingIndex);
          const mergedIdx = duplicateIndex > existingIndex ? duplicateIndex - 1 : duplicateIndex;
          updated[mergedIdx] = recalculateCartLine(
            updated[mergedIdx],
            updated[mergedIdx].quantity + replaced.quantity,
            maxStock,
          );
          return updated;
        }

        const next = [...prev];
        next[existingIndex] = replaced;
        return next;
      });
      showToast(`Updated option to ${nextVariant.label}`);
    },
    [showToast],
  );

  const updateCartItemOptions = useCallback(
    (oldVariantId: string, product: Product, options: AddToCartOptions) => {
      const baseId = extractBaseVariantId(oldVariantId);
      const activeVariant =
        product.variants.find((v) => v.id === baseId) || product.variants[0];
      if (!activeVariant) return;
      changeCartItemVariant(oldVariantId, product, activeVariant, options);
    },
    [changeCartItemVariant],
  );

  const removeUnavailableItems = useCallback(() => {
    const unavailableIds = new Set(
      reconciledCartItems.filter((r) => r.isUnavailable).map((r) => `${r.item.productId}::${r.item.variantId}`),
    );
    if (unavailableIds.size === 0) return;
    setCartItems((prev) =>
      prev.filter((item) => !unavailableIds.has(`${item.productId}::${item.variantId}`)),
    );
    showToast('Removed unavailable items from your cart.');
  }, [reconciledCartItems, showToast]);

  const syncCartWithCatalog = useCallback(() => {
    setCartItems((prev) => reconcileCartWithCatalog(prev, allProducts).map((r) => r.item));
  }, [allProducts]);

  const mergeGuestCartWithAccount = useCallback(
    (accountItems: CartItem[]) => {
      const merged = mergeGuestCartItems(accountItems, cartItems, allProducts);
      setCartItems(merged);
      return merged;
    },
    [cartItems, allProducts],
  );

  const startBuyNowCheckout = useCallback(
    (
      product: Product,
      variant: ProductVariant,
      quantity: number,
      options?: AddToCartOptions,
    ): boolean => {
      if (
        (product.status || 'published') !== 'published' ||
        product.availability === 'out_of_stock' ||
        variant.inStock === false
      ) {
        showToast(`"${product.name} (${variant.label})" is currently out of stock.`);
        return false;
      }
      const directItem = buildCartItemFromProduct(product, variant, quantity, options);
      setDirectCheckoutItem(directItem);
      setIsCartDrawerOpen(false);
      return true;
    },
    [showToast],
  );

  const clearDirectCheckout = useCallback(() => {
    setDirectCheckoutItem(null);
  }, []);

  const updateQuantity = useCallback(
    (variantId: string, quantity: number) => {
      setCartItems((prev) => {
        const target = prev.find((i) => i.variantId === variantId);
        if (!target) return prev;
        if (quantity <= 0) {
          return prev.filter((item) => item.variantId !== variantId);
        }
        const catalogProduct = allProducts.find((p) => p.id === target.productId);
        const maxStock =
          typeof catalogProduct?.stockQuantity === 'number' && catalogProduct.stockQuantity > 0
            ? catalogProduct.stockQuantity
            : 500;
        const clampedQty = Math.max(target.minOrderQty || 1, quantity);
        return prev.map((item) =>
          item.variantId === variantId ? recalculateCartLine(item, clampedQty, maxStock) : item,
        );
      });
    },
    [allProducts],
  );

  const removeItem = useCallback((variantId: string) => {
    setCartItems((prev) => prev.filter((item) => item.variantId !== variantId));
  }, []);

  const clearCart = useCallback(() => {
    setCartItems([]);
    setPromoCode(null);
  }, []);

  const applyPromoCode = useCallback((_rawCode: string) => {
    setPromoCode(null);
    return { ok: false, message: 'Promotional codes are not currently supported.' };
  }, []);

  const removePromoCode = useCallback(() => {
    setPromoCode(null);
  }, []);

  const setRegionByCurrency = useCallback((code: CurrencyCode) => {
    setCurrency(code);
  }, []);

  const setDeliveryPincode = useCallback(
    (pincode: string) => {
      const cleaned = pincode.trim().slice(0, 12);
      setDeliveryPincodeState(cleaned);
      if (cleaned) {
        showToast(`Delivery location updated to ${cleaned}`);
      }
    },
    [showToast],
  );

  const signInDemo = useCallback(
    (profile: Omit<DemoAccount, 'signedInAt'>) => {
      setAccount({
        ...profile,
        signedInAt: new Date().toISOString(),
      });
      showToast(`Signed in as ${profile.fullName} (Demo Account)`);
    },
    [showToast],
  );

  const signOutDemo = useCallback(() => {
    setAccount(null);
    showToast('Signed out of demo account.');
  }, [showToast]);

  const addSavedAddress = useCallback(
    (addr: Omit<SavedAddressRecord, 'id'>) => {
      if (isAuthenticated && accessToken) {
        customerApi.createAddress(accessToken, addr).then((res) => {
          if (res.ok && res.data) {
            const created = res.data;
            setSavedAddresses((prev) => {
              const next = created.isDefault
                ? prev.map((a) => ({ ...a, isDefault: false }))
                : [...prev];
              return [created, ...next.filter((a) => a.id !== created.id)].slice(0, 12);
            });
            showToast(`Saved delivery address (${created.label}).`);
          } else if (res.error) {
            showToast(res.error);
          }
        });
        return;
      }

      const newRecord: SavedAddressRecord = {
        ...addr,
        id: `addr-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      };
      setSavedAddresses((prev) => {
        const shouldBeDefault = addr.isDefault || prev.length === 0;
        const next = shouldBeDefault
          ? prev.map((a) => ({ ...a, isDefault: false }))
          : [...prev];
        return [{ ...newRecord, isDefault: shouldBeDefault }, ...next].slice(0, 8);
      });
      showToast(`Saved delivery address (${addr.label}).`);
    },
    [isAuthenticated, accessToken, showToast],
  );

  const removeSavedAddress = useCallback(
    (id: string) => {
      if (isAuthenticated && accessToken) {
        customerApi.deleteAddress(accessToken, id).catch(() => {});
      }
      setSavedAddresses((prev) => {
        const filtered = prev.filter((a) => a.id !== id);
        if (filtered.length > 0 && !filtered.some((a) => a.isDefault)) {
          filtered[0] = { ...filtered[0], isDefault: true };
        }
        return filtered;
      });
    },
    [isAuthenticated, accessToken],
  );

  const setDefaultAddress = useCallback(
    (id: string) => {
      if (isAuthenticated && accessToken) {
        customerApi.updateAddress(accessToken, id, { isDefault: true }).catch(() => {});
      }
      setSavedAddresses((prev) => prev.map((a) => ({ ...a, isDefault: a.id === id })));
    },
    [isAuthenticated, accessToken],
  );

  // Admin Catalog CRUD
  const addProduct = useCallback(
    (product: Product) => {
      setProducts((prev) => [product, ...prev]);
      showToast(`Added "${product.name}" to storefront catalog.`);
    },
    [showToast],
  );

  const updateProduct = useCallback(
    (product: Product) => {
      setProducts((prev) => prev.map((p) => (p.id === product.id ? product : p)));
      showToast(`Updated "${product.name}" on storefront.`);
    },
    [showToast],
  );

  const deleteProduct = useCallback(
    (productId: string) => {
      setProducts((prev) => prev.filter((p) => p.id !== productId));
      setLikedProductIds((prev) => prev.filter((id) => id !== productId));
      showToast('Product removed from catalog.');
    },
    [showToast],
  );

  const resetCatalogToDefaults = useCallback(() => {
    // Never wipe genuine admin-created catalogue records.
    setProducts((current) => current.filter((p) => !isRemovedSampleProduct(p)));
    try {
      const saved = localStorage.getItem(CATALOG_KEY);
      if (saved !== null) {
        const safe = sanitizeSavedProductCatalog(JSON.parse(saved));
        if (safe) localStorage.setItem(CATALOG_KEY, JSON.stringify(safe));
      }
    } catch {
      // Ignore malformed catalogue storage; preserve unrelated customer data.
    }
    showToast('Old sample listings removed; genuine products preserved.');
  }, [showToast]);

  const updateManagedCategory = useCallback(
    (category: ManagedCategory) => {
      setManagedCategories((prev) =>
        prev.map((c) => (c.slug === category.slug ? category : c)),
      );
      showToast(`Updated category "${category.name}".`);
    },
    [showToast],
  );

  const reorderManagedCategory = useCallback((slug: CategorySlug, direction: 'up' | 'down') => {
    setManagedCategories((prev) => {
      const sorted = [...prev].sort((a, b) => a.sortOrder - b.sortOrder);
      const idx = sorted.findIndex((c) => c.slug === slug);
      if (idx === -1) return prev;
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= sorted.length) return prev;
      const temp = sorted[idx];
      sorted[idx] = sorted[swapIdx];
      sorted[swapIdx] = temp;
      return sorted.map((c, i) => ({ ...c, sortOrder: i }));
    });
  }, []);

  const resetCategoriesToDefaults = useCallback(() => {
    setManagedCategories(DEFAULT_MANAGED_CATEGORIES);
    try {
      localStorage.removeItem(CATEGORIES_KEY);
    } catch {
      // ignore
    }
    showToast('Categories reset to defaults.');
  }, [showToast]);

  const addPromoBanner = useCallback(
    (banner: Omit<PromoBanner, 'id' | 'sortOrder'>) => {
      setPromoBanners((prev) => [
        ...prev,
        {
          ...banner,
          id: `banner-${Date.now()}`,
          sortOrder: prev.length,
        },
      ]);
      showToast(`Added promotional banner "${banner.title}".`);
    },
    [showToast],
  );

  const updatePromoBanner = useCallback(
    (banner: PromoBanner) => {
      setPromoBanners((prev) => prev.map((b) => (b.id === banner.id ? banner : b)));
      showToast(`Updated banner "${banner.title}".`);
    },
    [showToast],
  );

  const deletePromoBanner = useCallback(
    (id: string) => {
      setPromoBanners((prev) =>
        prev.filter((b) => b.id !== id).map((b, i) => ({ ...b, sortOrder: i })),
      );
      showToast('Removed promotional banner.');
    },
    [showToast],
  );

  const reorderPromoBanner = useCallback((id: string, direction: 'up' | 'down') => {
    setPromoBanners((prev) => {
      const sorted = [...prev].sort((a, b) => a.sortOrder - b.sortOrder);
      const idx = sorted.findIndex((b) => b.id === id);
      if (idx === -1) return prev;
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= sorted.length) return prev;
      const temp = sorted[idx];
      sorted[idx] = sorted[swapIdx];
      sorted[swapIdx] = temp;
      return sorted.map((b, i) => ({ ...b, sortOrder: i }));
    });
  }, []);

  const resetBannersToDefaults = useCallback(() => {
    setPromoBanners(DEFAULT_PROMO_BANNERS);
    try {
      localStorage.removeItem(BANNERS_KEY);
    } catch {
      // ignore
    }
    showToast('Promotional banners reset to defaults.');
  }, [showToast]);

  const updateBusinessSettings = useCallback(
    (next: BusinessSettings) => {
      setBusinessSettings({
        ...DEFAULT_BUSINESS_SETTINGS,
        ...next,
        updatedAt: new Date().toISOString(),
      });
      showToast('Business contact settings updated across the storefront.');
    },
    [showToast],
  );

  const resetBusinessSettings = useCallback(() => {
    setBusinessSettings(DEFAULT_BUSINESS_SETTINGS);
    try {
      localStorage.removeItem(BUSINESS_SETTINGS_KEY);
    } catch {
      // ignore
    }
    showToast('Business settings reset to defaults.');
  }, [showToast]);

  const formatPrice = useCallback((amountINR: number) => formatMoney(amountINR, region), [region]);

  const openQuoteModal = useCallback(
    (opts?: {
      productName?: string;
      categorySlug?: CategorySlug;
      defaultType?: 'wholesale' | 'international';
    }) => {
      setQuoteModal({
        isOpen: true,
        productName: opts?.productName,
        categorySlug: opts?.categorySlug,
        defaultType: opts?.defaultType || 'wholesale',
      });
    },
    [],
  );

  const closeQuoteModal = useCallback(() => {
    setQuoteModal((prev) => ({ ...prev, isOpen: false }));
  }, []);

  const setCheckoutDraft = useCallback((draft: CheckoutDraft) => {
    setCheckoutDraftState(draft);
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      // ignore
    }
  }, []);

  const setLastOrder = useCallback((order: DemoOrderRecord) => {
    const normalized: DemoOrderRecord = {
      ...order,
      fulfillmentStatus: order.fulfillmentStatus || 'pending',
      paymentStatus:
        order.paymentStatus || (order.status === 'confirmed_live' ? 'paid' : 'pending'),
    };
    setLastOrderState(normalized);
    setOrderHistory((prev) => {
      const next = [normalized, ...prev.filter((o) => o.orderNumber !== normalized.orderNumber)].slice(0, 100);
      paymentSandboxService.persistAllOrders(next);
      return next;
    });
    try {
      sessionStorage.setItem(ORDER_KEY, JSON.stringify(normalized));
    } catch {
      // ignore
    }
  }, []);

  const updateOrderFulfillment = useCallback(
    (
      orderNumber: string,
      patch: {
        fulfillmentStatus?: FulfillmentStatus;
        paymentStatus?: PaymentStatus;
        courierName?: string;
        trackingNumber?: string;
        fulfillmentNotes?: string;
        refundedINR?: number;
        returnRestockProcessed?: boolean;
        returnCondition?: string;
      },
    ) => {
      const updatedAt = new Date().toISOString();
      setOrderHistory((prev) => {
        const next = prev.map((o) =>
          o.orderNumber === orderNumber ? { ...o, ...patch, updatedAt } : o,
        );
        paymentSandboxService.persistAllOrders(next);
        return next;
      });
      setLastOrderState((prev) => {
        if (!prev || prev.orderNumber !== orderNumber) return prev;
        const updated = { ...prev, ...patch, updatedAt };
        try {
          sessionStorage.setItem(ORDER_KEY, JSON.stringify(updated));
        } catch {
          // ignore
        }
        return updated;
      });
    },
    [],
  );

  const mergeOrdersFromServer = useCallback((serverOrders: DemoOrderRecord[]) => {
    if (!Array.isArray(serverOrders)) return;
    setOrderHistory((prev) => {
      const byNum = new Map<string, DemoOrderRecord>();
      for (const local of prev) {
        byNum.set(local.orderNumber, local);
      }
      for (const remote of serverOrders) {
        if (remote?.orderNumber) {
          byNum.set(remote.orderNumber, { ...byNum.get(remote.orderNumber), ...remote });
        }
      }
      const merged = Array.from(byNum.values())
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 100);
      paymentSandboxService.persistAllOrders(merged);
      return merged;
    });
  }, []);

  const mergeEnquiriesFromServer = useCallback((serverEnquiries: TradeEnquiryRecord[]) => {
    if (!Array.isArray(serverEnquiries)) return;
    setEnquiries((prev) => {
      const byRef = new Map<string, TradeEnquiryRecord>();
      for (const local of prev) {
        byRef.set(local.referenceId, local);
      }
      for (const remote of serverEnquiries) {
        if (remote?.referenceId) {
          byRef.set(remote.referenceId, { ...byRef.get(remote.referenceId), ...remote });
        }
      }
      const merged = Array.from(byRef.values())
        .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime())
        .slice(0, 50);
      enquiryService.persistEnquiries(merged);
      return merged;
    });
  }, []);

  const updateEnquiryStatus = useCallback(
    (referenceId: string, patch: { status?: EnquiryStatus; adminNotes?: string }) => {
      const next = enquiryService.updateEnquiryLocal(referenceId, patch);
      setEnquiries(next);
    },
    [],
  );

  const isProductLiked = useCallback(
    (productId: string) => likedProductIds.includes(productId),
    [likedProductIds],
  );

  const toggleLikeProduct = useCallback(
    (product: Product) => {
      const exists = likedProductIdsRef.current.includes(product.id);
      setLikedProductIds((prev) =>
        exists ? prev.filter((id) => id !== product.id) : Array.from(new Set([product.id, ...prev])),
      );
      showToast(
        exists
          ? `Removed ${product.name} from wishlist.`
          : `Saved ${product.name} to wishlist.`,
      );
      if (isAuthenticated && accessToken) {
        if (exists) {
          removeCustomerWishlistItem(accessToken, product.id).catch(() => {});
        } else {
          addCustomerWishlistItem(accessToken, product.id).catch(() => {});
        }
      }
    },
    [showToast, isAuthenticated, accessToken],
  );

  const recordRecentlyViewed = useCallback((productId: string) => {
    if (!productId) return;
    setRecentlyViewedIds((prev) => [productId, ...prev.filter((id) => id !== productId)].slice(0, 8));
  }, []);

  const value = useMemo<StoreContextValue>(
    () => ({
      products,
      allProducts,
      catalogLoading,
      catalogError,
      catalogSource,
      hasHydrated,
      refreshCatalog,
      managedCategories,
      promoBanners,
      businessSettings,
      cartItems,
      reconciledCartItems,
      hasUnavailableCartItems,
      hasCartPriceChanges,
      hasCartStockAdjustments,
      directCheckoutItem,
      cartCount,
      likedProductIds,
      likedCount: likedProductIds.length,
      recentlyViewedIds,
      recordRecentlyViewed,
      subtotalINR,
      volumeSavingsINR,
      promoCode,
      promoLabel: promoInfo ? promoInfo.label : null,
      discountINR,
      region,
      deliveryPincode,
      account,
      savedAddresses,
      orderHistory,
      enquiries,
      isCartDrawerOpen,
      quoteModal,
      checkoutDraft,
      lastOrder,
      toastMessage,
      addToCart,
      changeCartItemVariant,
      updateCartItemOptions,
      removeUnavailableItems,
      syncCartWithCatalog,
      mergeGuestCartWithAccount,
      startBuyNowCheckout,
      clearDirectCheckout,
      updateQuantity,
      removeItem,
      clearCart,
      isProductLiked,
      toggleLikeProduct,
      applyPromoCode,
      removePromoCode,
      setRegionByCurrency,
      setDeliveryPincode,
      signInDemo,
      signOutDemo,
      addSavedAddress,
      removeSavedAddress,
      setDefaultAddress,
      addProduct,
      updateProduct,
      deleteProduct,
      resetCatalogToDefaults,
      updateManagedCategory,
      reorderManagedCategory,
      resetCategoriesToDefaults,
      addPromoBanner,
      updatePromoBanner,
      deletePromoBanner,
      reorderPromoBanner,
      resetBannersToDefaults,
      updateBusinessSettings,
      resetBusinessSettings,
      formatPrice,
      openCartDrawer: () => setIsCartDrawerOpen(true),
      closeCartDrawer: () => setIsCartDrawerOpen(false),
      openQuoteModal,
      closeQuoteModal,
      setCheckoutDraft,
      setLastOrder,
      updateOrderFulfillment,
      mergeOrdersFromServer,
      mergeEnquiriesFromServer,
      updateEnquiryStatus,
      showToast,
    }),
    [
      products,
      allProducts,
      catalogLoading,
      catalogError,
      catalogSource,
      hasHydrated,
      refreshCatalog,
      managedCategories,
      promoBanners,
      businessSettings,
      cartItems,
      reconciledCartItems,
      hasUnavailableCartItems,
      hasCartPriceChanges,
      hasCartStockAdjustments,
      directCheckoutItem,
      cartCount,
      likedProductIds,
      recentlyViewedIds,
      recordRecentlyViewed,
      subtotalINR,
      volumeSavingsINR,
      promoCode,
      promoInfo,
      discountINR,
      region,
      deliveryPincode,
      account,
      savedAddresses,
      orderHistory,
      enquiries,
      isCartDrawerOpen,
      quoteModal,
      checkoutDraft,
      lastOrder,
      toastMessage,
      addToCart,
      changeCartItemVariant,
      updateCartItemOptions,
      removeUnavailableItems,
      syncCartWithCatalog,
      mergeGuestCartWithAccount,
      startBuyNowCheckout,
      clearDirectCheckout,
      updateQuantity,
      removeItem,
      clearCart,
      isProductLiked,
      toggleLikeProduct,
      applyPromoCode,
      removePromoCode,
      setRegionByCurrency,
      setDeliveryPincode,
      signInDemo,
      signOutDemo,
      addSavedAddress,
      removeSavedAddress,
      setDefaultAddress,
      addProduct,
      updateProduct,
      deleteProduct,
      resetCatalogToDefaults,
      updateManagedCategory,
      reorderManagedCategory,
      resetCategoriesToDefaults,
      addPromoBanner,
      updatePromoBanner,
      deletePromoBanner,
      reorderPromoBanner,
      resetBannersToDefaults,
      updateBusinessSettings,
      resetBusinessSettings,
      formatPrice,
      openQuoteModal,
      closeQuoteModal,
      setCheckoutDraft,
      setLastOrder,
      updateOrderFulfillment,
      mergeOrdersFromServer,
      mergeEnquiriesFromServer,
      updateEnquiryStatus,
      showToast,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) {
    throw new Error('useStore must be used inside StoreProvider');
  }
  return ctx;
}
