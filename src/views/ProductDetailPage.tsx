'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  Bell,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Heart,
  MapPin,
  MessageCircle,
  Minus,
  Plus,
  Share2,
  ShieldCheck,
  ShoppingCart,
  Star,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ProductBulkEnquiryCard } from '../components/ProductBulkEnquiryCard';
import { ProductCard } from '../components/ProductCard';
import { ResilientImage } from '../components/ResilientImage';
import { SeoHead } from '../components/SeoHead';
import { buildWhatsAppEnquiryUrl } from '../config/business';
import {
  formatCategoryAttributeEntries,
  getUnitOptionsForCategory,
} from '../config/categoryAttributes';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import {
  getEffectiveUnitPriceINR,
  getProductBySlug,
  getRelatedProducts,
} from '../data/products';
import { useSearchParamUpdater } from '../lib/navigation';
import {
  fetchProductReviews,
  subscribeBackInStock,
  submitVerifiedProductReview,
} from '../services/paymentGateway';
import type { ProductReviewRecord } from '../types/store';

type DetailTab = 'specifications' | 'packaging' | 'shipping';

function getVariantSelectorHeading(category: string): string {
  switch (category) {
    case 'rice':
      return 'Select Weight / Bag Size';
    case 'honey':
      return 'Select Jar / Bulk Container';
    case 'spices-masala':
      return 'Select Pack Weight / Bulk Bag';
    case 'clothing':
      return 'Select Pack / Wholesale Set';
    case 'copper-brass':
      return 'Select Piece / Set / Carton';
    case 'gate-hardware':
      return 'Select Dimension / Quantity Option';
    default:
      return 'Select Pack Size / Packaging Option';
  }
}

export function ProductDetailPage({ slug: propSlug }: { slug?: string } = {}) {
  const params = useParams<{ slug?: string | string[] }>();
  const rawSlug = propSlug ?? params?.slug;
  const slug = Array.isArray(rawSlug) ? rawSlug[0] : rawSlug;
  const searchParams = useSearchParams();
  const setSearchParams = useSearchParamUpdater();
  const router = useRouter();
  const buySectionRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const {
    products,
    businessSettings,
    addToCart,
    startBuyNowCheckout,
    openQuoteModal,
    formatPrice,
    region,
    deliveryPincode,
    setDeliveryPincode,
    isProductLiked,
    toggleLikeProduct,
    recentlyViewedIds,
    recordRecentlyViewed,
  } = useStore();
  const { isAuthenticated, accessToken, profile } = useAuth();

  const product = slug ? getProductBySlug(slug, products) : undefined;
  const requestedVariantId = searchParams?.get('variant');
  const isBuyFocus = searchParams?.get('buy') === '1';

  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [isZoomed, setIsZoomed] = useState(false);
  const [selectedVariantId, setSelectedVariantId] = useState<string>('');
  const [selectedSize, setSelectedSize] = useState<string>('');
  const [selectedColor, setSelectedColor] = useState<string>('');
  const [quantity, setQuantity] = useState(1);
  const [activeTab, setActiveTab] = useState<DetailTab>('specifications');
  const [addedFeedback, setAddedFeedback] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [pinInput, setPinInput] = useState(deliveryPincode);
  const [pinChecked, setPinChecked] = useState(Boolean(deliveryPincode));
  const [pinError, setPinError] = useState('');

  // Back-in-stock notification state
  const [restockEmail, setRestockEmail] = useState('');
  const [restockPhone, setRestockPhone] = useState('');
  const [restockSubmitting, setRestockSubmitting] = useState(false);
  const [restockMessage, setRestockMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Verified customer reviews state
  const [reviews, setReviews] = useState<ProductReviewRecord[]>([]);
  const [reviewCount, setReviewCount] = useState(0);
  const [averageRating, setAverageRating] = useState<number | null>(null);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [showReviewForm, setShowReviewForm] = useState(false);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewBody, setReviewBody] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewFeedback, setReviewFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Product FAQ accordion state
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  useEffect(() => {
    if (profile?.email && !restockEmail) {
      setRestockEmail(profile.email);
    }
  }, [profile?.email, restockEmail]);

  useEffect(() => {
    if (product) {
      const matchedVariant =
        (requestedVariantId && product.variants.find((v) => v.id === requestedVariantId)) ||
        product.variants[0];
      setActiveImageIdx(0);
      setIsLightboxOpen(false);
      setIsZoomed(false);
      setSelectedVariantId(matchedVariant.id);
      setSelectedSize(product.sizes?.[0] || '');
      setSelectedColor(product.colors?.[0]?.name || '');
      setQuantity(matchedVariant.minOrderQty || 1);
      setActiveTab('specifications');
      setRestockMessage(null);
      setReviewFeedback(null);
      setShowReviewForm(false);
      setOpenFaqIdx(0);
      recordRecentlyViewed(product.id);
    }
  }, [product?.id, requestedVariantId, recordRecentlyViewed]);

  useEffect(() => {
    if (!product?.id) return;
    let active = true;
    setReviewsLoading(true);
    fetchProductReviews(product.id)
      .then((res) => {
        if (!active) return;
        setReviews(res.reviews);
        setReviewCount(res.reviewCount);
        setAverageRating(res.averageRating);
      })
      .finally(() => {
        if (active) setReviewsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [product?.id]);

  useEffect(() => {
    if (isBuyFocus && buySectionRef.current && window.innerWidth < 1024) {
      const timer = setTimeout(() => {
        buySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 220);
      return () => clearTimeout(timer);
    }
  }, [isBuyFocus, product?.id]);

  useEffect(() => {
    setPinInput(deliveryPincode);
    if (deliveryPincode) setPinChecked(true);
  }, [deliveryPincode]);

  useEffect(() => {
    if (!isLightboxOpen || !product) return;
    const imageCount = product.images.length;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsLightboxOpen(false);
        setIsZoomed(false);
      } else if (e.key === 'ArrowRight' && imageCount > 1) {
        setActiveImageIdx((prev) => (prev + 1) % imageCount);
        setIsZoomed(false);
      } else if (e.key === 'ArrowLeft' && imageCount > 1) {
        setActiveImageIdx((prev) => (prev - 1 + imageCount) % imageCount);
        setIsZoomed(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLightboxOpen, product]);

  if (!product) {
    return (
      <section className="max-w-3xl mx-auto px-4 py-20 text-center">
        <SeoHead
          title="Product Not Found | MK Traders"
          description="This product listing could not be located. Browse our active marketplace catalog."
          path="/shop"
          noIndex
        />
        <h1 className="text-3xl font-bold text-[#1F241E] mb-3">Product Not Found</h1>
        <p className="text-sm text-[#262D25] mb-6">
          This product listing could not be located. Browse our active marketplace catalog below.
        </p>
        <Link
          href="/shop"
          className="inline-block px-6 py-3 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24]"
        >
          View All Products
        </Link>
      </section>
    );
  }

  const activeVariant =
    product.variants.find((v) => v.id === selectedVariantId) || product.variants[0];
  const rawImages = product.images.length > 0 ? product.images : [];
  const primaryGalleryImg = rawImages.find((img) => img.isPrimary);
  const images = primaryGalleryImg
    ? [primaryGalleryImg, ...rawImages.filter((img) => img !== primaryGalleryImg)]
    : rawImages;
  const activeImage = images[activeImageIdx] || images[0];
  const relatedProducts = getRelatedProducts(product, 4, products);
  const recentlyViewedProducts = recentlyViewedIds
    .filter((id) => id !== product.id)
    .map((id) => products.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p))
    .slice(0, 4);
  const productFaqs = Array.isArray(product.faqEntries)
    ? product.faqEntries.filter((f) => f.question?.trim() && f.answer?.trim())
    : [];
  const categoryAttributeEntries = formatCategoryAttributeEntries(
    product.category,
    product.categoryAttributes,
  );
  const categoryValidUnits = getUnitOptionsForCategory(product.category);

  const isOutOfStock = product.availability === 'out_of_stock' || !activeVariant.inStock;
  const canBuyNow = product.enableBuyNow !== false && !isOutOfStock;
  const showBulkEnquiry = product.enableBulkEnquiry !== false;

  const minQty = activeVariant.minOrderQty || 1;
  const maxQty =
    typeof product.stockQuantity === 'number' && product.stockQuantity > 0
      ? Math.max(minQty, Math.min(500, product.stockQuantity))
      : 500;

  const pricing = getEffectiveUnitPriceINR(activeVariant, quantity);
  const savingsINR = (activeVariant.priceINR - pricing.unitPriceINR) * quantity;

  const hasComparePrice =
    Boolean(activeVariant.compareAtPriceINR) &&
    (activeVariant.compareAtPriceINR as number) > pricing.unitPriceINR;

  const compareDiscountPct = hasComparePrice
    ? Math.round(
        (((activeVariant.compareAtPriceINR as number) - pricing.unitPriceINR) /
          (activeVariant.compareAtPriceINR as number)) *
          100,
      )
    : 0;

  const stockBadgeText =
    product.availability === 'out_of_stock'
      ? 'Out of Stock'
      : !activeVariant.inStock
      ? 'Selected Pack Out of Stock'
      : product.availability === 'bulk_enquiry'
      ? product.stockStatusLabel || 'Bulk Enquiry Ready'
      : typeof product.stockQuantity === 'number' && product.stockQuantity > 0
      ? `In Stock · ${product.stockQuantity} available`
      : product.stockStatusLabel || 'In Stock';

  const variantQuerySuffix = activeVariant.id
    ? `?variant=${encodeURIComponent(activeVariant.id)}`
    : '';

  const siteOrigin = (process.env.NEXT_PUBLIC_SITE_URL || 'https://mktraders.in')
    .trim()
    .replace(/\/+$/, '');
  const currentProductUrl = `${siteOrigin}/product/${product.slug}${variantQuerySuffix}`;

  const variantSummary = [
    activeVariant.label,
    selectedSize ? `Size ${selectedSize}` : '',
    selectedColor || '',
  ]
    .filter(Boolean)
    .join(', ');

  const whatsappHref = buildWhatsAppEnquiryUrl(businessSettings.whatsappNumber, product.name, {
    variantLabel: variantSummary,
    productUrl: currentProductUrl,
  });

  const handleSelectVariant = (variantId: string) => {
    const nextVariant = product.variants.find((v) => v.id === variantId);
    setSelectedVariantId(variantId);
    if (nextVariant) {
      setQuantity((q) => Math.max(nextVariant.minOrderQty || 1, q));
    }
    const nextParams = new URLSearchParams(searchParams?.toString() || '');
    nextParams.set('variant', variantId);
    setSearchParams(nextParams);
  };

  const handleBackNavigation = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
    } else {
      router.push(`/category/${product.category}`);
    }
  };

  const handleShareProduct = async () => {
    try {
      if (navigator.share) {
        await navigator.share({
          title: `${product.name} | ${businessSettings.brandName}`,
          text: `${product.name} (${variantSummary})`,
          url: currentProductUrl,
        });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(currentProductUrl);
        setShareCopied(true);
        setTimeout(() => setShareCopied(false), 1800);
      }
    } catch {
      // ignore user-cancelled share dialog
    }
  };

  const handleGalleryTouchStart = (e: React.TouchEvent) => {
    if (images.length <= 1 || isZoomed) return;
    const touch = e.touches[0];
    if (!touch) return;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleGalleryTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current || images.length <= 1 || isZoomed) return;
    const touch = e.changedTouches[0];
    if (!touch) {
      touchStartRef.current = null;
      return;
    }
    const dx = touch.clientX - touchStartRef.current.x;
    const dy = touch.clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      if (dx < 0) {
        handleNextImage();
      } else {
        handlePrevImage();
      }
    }
  };

  const handleAddToCart = () => {
    if (isOutOfStock) return;
    addToCart(product, activeVariant, quantity, true, {
      size: selectedSize || undefined,
      color: selectedColor || undefined,
    });
    setAddedFeedback(true);
    setTimeout(() => setAddedFeedback(false), 1800);
  };

  const handleDirectBuyNow = () => {
    if (!canBuyNow) return;
    const ok = startBuyNowCheckout(product, activeVariant, quantity, {
      size: selectedSize || undefined,
      color: selectedColor || undefined,
    });
    if (ok) {
      router.push('/checkout?mode=buy-now');
    }
  };

  const handleCheckPincode = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pinInput.trim();
    if (!cleaned || cleaned.length < 3) {
      setPinChecked(false);
      setPinError('Enter a valid PIN code or city (min 3 characters).');
      return;
    }
    setPinError('');
    setDeliveryPincode(cleaned);
    setPinChecked(true);
  };

  const handlePrevImage = () => {
    if (images.length <= 1) return;
    setActiveImageIdx((prev) => (prev - 1 + images.length) % images.length);
    setIsZoomed(false);
  };

  const handleNextImage = () => {
    if (images.length <= 1) return;
    setActiveImageIdx((prev) => (prev + 1) % images.length);
    setIsZoomed(false);
  };

  const handleRestockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = restockEmail.trim();
    if (!trimmedEmail) {
      setRestockMessage({ type: 'error', text: 'Please enter a valid email address.' });
      return;
    }
    setRestockSubmitting(true);
    setRestockMessage(null);
    const result = await subscribeBackInStock(product.id, {
      email: trimmedEmail,
      phone: restockPhone.trim() || undefined,
      variantId: activeVariant.id,
    });
    setRestockSubmitting(false);
    if (result.ok) {
      setRestockMessage({ type: 'success', text: result.message });
    } else {
      setRestockMessage({ type: 'error', text: result.error });
    }
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) {
      setReviewFeedback({ type: 'error', text: 'Please sign in to submit a verified buyer review.' });
      return;
    }
    if (reviewBody.trim().length < 10) {
      setReviewFeedback({
        type: 'error',
        text: 'Please share at least 10 characters about your product experience.',
      });
      return;
    }
    setReviewSubmitting(true);
    setReviewFeedback(null);
    const result = await submitVerifiedProductReview(accessToken, product.id, {
      rating: reviewRating,
      title: reviewTitle.trim(),
      body: reviewBody.trim(),
      reviewerName: profile?.fullName || undefined,
    });
    setReviewSubmitting(false);
    if (result.ok) {
      setReviewFeedback({ type: 'success', text: result.message });
      setReviewTitle('');
      setReviewBody('');
      setShowReviewForm(false);
    } else {
      setReviewFeedback({ type: 'error', text: result.error });
    }
  };

  const liked = isProductLiked(product.id);

  return (
    <div className="bg-[#F8F6F1] pb-28 md:pb-14 overflow-x-clip">
      <SeoHead
        title={product.seoTitle || `${product.name} | MK Traders`}
        description={product.seoDescription || product.shortSubtitle}
        path={`/product/${product.slug}`}
        breadcrumbs={[
          { name: 'Home', path: '/' },
          { name: 'Categories', path: '/categories' },
          { name: product.categoryName, path: `/category/${product.category}` },
          { name: product.name, path: `/product/${product.slug}` },
        ]}
        structuredData={{
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: product.name,
          description: product.description,
          sku: activeVariant.sku,
          brand: {
            '@type': 'Brand',
            name: businessSettings.brandName || 'MK Traders',
          },
          offers: {
            '@type': 'Offer',
            priceCurrency: 'INR',
            price: activeVariant.priceINR,
            availability: isOutOfStock
              ? 'https://schema.org/OutOfStock'
              : 'https://schema.org/InStock',
          },
        }}
      />

      {/* Back / Breadcrumb / Share Row */}
      <div className="mk-container pt-3.5 pb-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={handleBackNavigation}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-[#E2DCCE] text-xs font-semibold text-[#141914] hover:border-[#173F32] hover:text-[#173F32] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>

            <nav
              aria-label="Breadcrumb"
              className="text-xs text-[#2E352D] flex items-center gap-1.5 min-w-0 overflow-hidden"
            >
              <Link href="/" className="hover:text-[#173F32] shrink-0 hidden sm:inline">
                Home
              </Link>
              <span aria-hidden="true" className="hidden sm:inline">/</span>
              <Link
                href={`/category/${product.category}`}
                className="hover:text-[#173F32] truncate max-w-[130px] sm:max-w-none"
              >
                {product.categoryName}
              </Link>
              {product.subcategory && (
                <>
                  <span aria-hidden="true" className="hidden md:inline">/</span>
                  <Link
                    href={`/category/${product.category}?sub=${encodeURIComponent(product.subcategory)}`}
                    className="hover:text-[#173F32] hidden md:inline truncate"
                  >
                    {product.subcategory}
                  </Link>
                </>
              )}
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-[#141914] truncate">
                {product.name}
              </span>
            </nav>
          </div>

          <button
            type="button"
            onClick={handleShareProduct}
            className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white border border-[#E2DCCE] text-xs font-semibold text-[#141914] hover:border-[#173F32] hover:text-[#173F32] transition-colors cursor-pointer"
          >
            {shareCopied ? (
              <>
                <Check className="w-3.5 h-3.5 text-[#173F32]" />
                <span className="text-[#173F32]">Copied</span>
              </>
            ) : (
              <>
                <Share2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Share</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Main 2-Column Editorial Commerce Showcase */}
      <section className="pb-10">
        <div className="mk-container">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* LEFT: Sticky Multi-Image Gallery with Zoom + Desktop Direct CTAs */}
            <div className="lg:col-span-5 lg:sticky lg:top-28 bg-white rounded-xl sm:rounded-2xl border border-[#E6E0D4] p-3 sm:p-4 space-y-3 min-w-0">
              <div className="flex flex-col-reverse sm:flex-row gap-2.5 sm:gap-3">
                {/* Thumbnails */}
                {images.length > 1 && (
                  <div className="flex sm:flex-col gap-2 shrink-0 overflow-x-auto no-scrollbar">
                    {images.map((img, idx) => (
                      <button
                        key={`${img.src}-${idx}`}
                        type="button"
                        onClick={() => setActiveImageIdx(idx)}
                        aria-label={`View image ${idx + 1} of ${product.name}`}
                        className={`w-16 h-16 rounded-lg overflow-hidden border-2 transition-all cursor-pointer bg-[#F3EFE6] shrink-0 ${
                          idx === activeImageIdx
                            ? 'border-[#173F32] ring-1 ring-[#173F32]/20'
                            : 'border-transparent opacity-70 hover:opacity-100'
                        }`}
                      >
                        <ResilientImage
                          src={img.src}
                          alt={img.alt}
                          className={`w-full h-full object-cover ${img.cropClass || ''}`}
                        />
                      </button>
                    ))}
                  </div>
                )}

                {/* Main Image Canvas with Click-to-Zoom, Touch Swipe & Gallery Controls */}
                <div
                  onTouchStart={handleGalleryTouchStart}
                  onTouchEnd={handleGalleryTouchEnd}
                  className="relative flex-1 aspect-[4/3.6] rounded-xl overflow-hidden bg-[#F3EFE6] group touch-pan-y"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setIsLightboxOpen(true);
                      setIsZoomed(false);
                    }}
                    aria-label="Enlarge product image"
                    className="block w-full h-full cursor-zoom-in"
                  >
                    <ResilientImage
                      src={activeImage?.src || ''}
                      alt={activeImage?.alt || product.name}
                      fallbackLabel={product.name}
                      loading="eager"
                      className={`w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03] ${
                        activeImage?.cropClass || ''
                      }`}
                    />
                  </button>

                  {/* Zoom Trigger Button */}
                  <button
                    type="button"
                    onClick={() => {
                      setIsLightboxOpen(true);
                      setIsZoomed(false);
                    }}
                    className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#102B24]/85 text-[#F6F1E7] hover:bg-[#102B24] text-[11px] font-semibold backdrop-blur-xs transition-colors cursor-pointer"
                  >
                    <ZoomIn className="w-3.5 h-3.5 text-[#F0D89B]" />
                    <span>Zoom</span>
                  </button>

                  {/* Counter Badge */}
                  {images.length > 1 && (
                    <span className="absolute bottom-2.5 left-2.5 px-2 py-1 rounded-md bg-white/90 text-[#1F241E] text-[11px] font-semibold tabular-nums shadow-xs">
                      {activeImageIdx + 1} / {images.length}
                    </span>
                  )}

                  {/* Prev/Next Controls on Main Frame */}
                  {images.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={handlePrevImage}
                        aria-label="Previous image"
                        className="absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-white/90 hover:bg-white text-[#1F241E] flex items-center justify-center shadow-sm transition-colors cursor-pointer"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={handleNextImage}
                        aria-label="Next image"
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-white/90 hover:bg-white text-[#1F241E] flex items-center justify-center shadow-sm transition-colors cursor-pointer"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] text-[#262D25] pt-1 border-t border-[#F0EBE0]">
                <span className="truncate">{activeImage?.caption || product.name}</span>
                <span className="tabular-nums shrink-0 font-medium">SKU {activeVariant.sku}</span>
              </div>

              {/* Desktop Direct Primary CTAs below Gallery */}
              <div className="hidden lg:grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={isOutOfStock}
                  onClick={handleAddToCart}
                  className={`h-12 px-4 rounded-xl text-sm font-bold transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap ${
                    isOutOfStock
                      ? 'bg-[#EAE5DA] text-[#3B433A] cursor-not-allowed'
                      : addedFeedback
                      ? 'bg-[#C4A46A] text-[#102B24] cursor-pointer'
                      : 'border-2 border-[#173F32] bg-white text-[#173F32] hover:bg-[#EDF3EF] cursor-pointer'
                  }`}
                >
                  {addedFeedback ? <Check className="w-4 h-4" /> : <ShoppingCart className="w-4 h-4" />}
                  <span>
                    {isOutOfStock ? 'Out of Stock' : addedFeedback ? 'Added to Cart' : 'Add to Cart'}
                  </span>
                </button>

                {canBuyNow ? (
                  <button
                    type="button"
                    onClick={handleDirectBuyNow}
                    className="h-12 px-4 rounded-xl bg-[#173F32] text-white hover:bg-[#102B24] text-sm font-bold transition-colors inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    <Zap className="w-4 h-4 text-[#F0D89B]" />
                    <span>Buy Now</span>
                  </button>
                ) : (
                  <a
                    href={whatsappHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-12 px-4 rounded-xl bg-[#173F32] text-white hover:bg-[#102B24] text-sm font-bold transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    <MessageCircle className="w-4 h-4 text-[#F0D89B]" />
                    <span>Enquire Availability</span>
                  </a>
                )}
              </div>
            </div>

            {/* RIGHT: Stacked Info, Buying Controls, Dedicated Bulk Enquiry, Specifications */}
            <div className="lg:col-span-7 space-y-4">
              {/* Card 1: Product Title, Availability, Price & Overview */}
              <div className="bg-white rounded-2xl border border-[#E6E0D4] p-5 sm:p-6 space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#262D25] mb-1.5">
                      <Link
                        href={`/category/${product.category}`}
                        className="font-semibold text-[#6B4C1A] hover:underline"
                      >
                        {product.categoryName}
                      </Link>
                      {product.subcategory && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{product.subcategory}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span
                        className={`font-semibold ${
                          isOutOfStock ? 'text-[#B9382C]' : 'text-[#173F32]'
                        }`}
                      >
                        {stockBadgeText}
                      </span>
                    </div>

                    <h1 className="text-xl sm:text-2xl lg:text-[1.75rem] font-bold text-[#1F241E] leading-snug">
                      {product.name}
                    </h1>
                    {product.shortSubtitle && (
                      <p className="text-xs sm:text-sm text-[#262D25] mt-1">
                        {product.shortSubtitle}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleLikeProduct(product)}
                    aria-label={
                      liked
                        ? `Remove ${product.name} from wishlist`
                        : `Save ${product.name} to wishlist`
                    }
                    aria-pressed={liked}
                    className={`shrink-0 px-3 py-2 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      liked
                        ? 'bg-[#B9382C] border-[#B9382C] text-white'
                        : 'bg-[#F8F6F1] border-[#E2DCCE] text-[#1F241E] hover:border-[#B9382C] hover:text-[#B9382C]'
                    }`}
                  >
                    <Heart className="w-4 h-4" fill={liked ? 'currentColor' : 'none'} />
                    <span>{liked ? 'Saved' : 'Wishlist'}</span>
                  </button>
                </div>

                {/* Price Block */}
                <div className="py-3.5 border-y border-[#F0EBE0] space-y-1.5">
                  <div className="flex flex-wrap items-baseline gap-2.5">
                    <span className="text-2xl sm:text-3xl font-bold text-[#1F241E] tabular-nums">
                      {formatPrice(pricing.unitPriceINR)}
                    </span>
                    <span className="text-sm font-medium text-[#262D25]">
                      / {activeVariant.sellingUnit}
                    </span>
                    {hasComparePrice && activeVariant.compareAtPriceINR && (
                      <>
                        <span className="text-sm text-[#3B433A] line-through tabular-nums">
                          {formatPrice(activeVariant.compareAtPriceINR)}
                        </span>
                        <span className="text-sm font-bold text-[#173F32] tabular-nums">
                          {compareDiscountPct}% off
                        </span>
                      </>
                    )}
                    {pricing.discountPercent > 0 && (
                      <span className="text-xs font-bold text-[#173F32]">
                        · {pricing.discountPercent}% bulk tier applied
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#262D25]">
                    <span>
                      Final Total ({quantity} × {activeVariant.label}):{' '}
                      <strong className="text-[#173F32] text-sm tabular-nums">
                        {formatPrice(pricing.lineTotalINR)}
                      </strong>
                      {savingsINR > 0 && (
                        <span className="text-[#173F32] font-semibold ml-1.5 tabular-nums">
                          (Save {formatPrice(savingsINR)})
                        </span>
                      )}
                    </span>
                    <span className="tabular-nums">
                      MOQ: {minQty} {minQty === 1 ? 'unit' : 'units'} · {region.currency}
                    </span>
                  </div>
                </div>

                <p className="text-xs sm:text-sm text-[#262D25] leading-relaxed">
                  {product.description}
                </p>
              </div>

              {/* Card 2: Product Options, Quantity & Direct Buy / Cart Controls */}
              <div
                ref={buySectionRef}
                className={`bg-white rounded-2xl border p-5 sm:p-6 space-y-5 transition-colors ${
                  isBuyFocus ? 'border-[#C4A46A] ring-2 ring-[#C4A46A]/25' : 'border-[#E6E0D4]'
                }`}
              >
                {isBuyFocus && (
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#F0EBE0] text-xs">
                    <span className="font-bold text-[#173F32] inline-flex items-center gap-1.5">
                      <Zap className="w-3.5 h-3.5 text-[#6B4C1A]" />
                      Select your pack &amp; quantity, then click Buy Now for direct checkout
                    </span>
                  </div>
                )}

                {/* Size Selector (Clothing) */}
                {product.sizes && product.sizes.length > 0 && (
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-bold text-[#1F241E]">Select Size</span>
                      <span className="text-xs text-[#262D25]">Selected: {selectedSize}</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {product.sizes.map((size) => (
                        <button
                          key={size}
                          type="button"
                          onClick={() => setSelectedSize(size)}
                          className={`min-w-[46px] h-10 px-3 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                            selectedSize === size
                              ? 'bg-[#173F32] border-[#173F32] text-white'
                              : 'bg-white border-[#DFD8CA] text-[#1F241E] hover:border-[#173F32]'
                          }`}
                        >
                          {size}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Colour Selector (Clothing / Finishes) */}
                {product.colors && product.colors.length > 0 && (
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-bold text-[#1F241E]">Select Colour</span>
                      <span className="text-xs text-[#262D25]">{selectedColor}</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {product.colors.map((color) => (
                        <button
                          key={color.name}
                          type="button"
                          onClick={() => setSelectedColor(color.name)}
                          className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-2 cursor-pointer ${
                            selectedColor === color.name
                              ? 'bg-[#173F32] border-[#173F32] text-white'
                              : 'bg-white border-[#DFD8CA] text-[#1F241E] hover:border-[#173F32]'
                          }`}
                        >
                          {color.hex && (
                            <span
                              className="w-3.5 h-3.5 rounded-full border border-black/15 shrink-0"
                              style={{ backgroundColor: color.hex }}
                              aria-hidden="true"
                            />
                          )}
                          <span>{color.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Pack / Variant Selector */}
                <div>
                  <div className="flex items-center justify-between mb-2 gap-2">
                    <span className="text-xs font-bold text-[#141914]">
                      {getVariantSelectorHeading(product.category)}
                    </span>
                    <span className="text-xs text-[#2E352D]">
                      {activeVariant.weightOrSize} · Unit: {activeVariant.sellingUnit}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {product.variants.map((variant) => {
                      const selected = variant.id === activeVariant.id;
                      return (
                        <button
                          key={variant.id}
                          type="button"
                          onClick={() => handleSelectVariant(variant.id)}
                          className={`p-3 rounded-xl text-left border transition-colors cursor-pointer flex items-center justify-between gap-3 ${
                            selected
                              ? 'border-[#173F32] bg-[#EDF3EF] text-[#1F241E]'
                              : 'border-[#E2DCCE] bg-white text-[#1F241E] hover:border-[#173F32]'
                          }`}
                        >
                          <div className="min-w-0">
                            <span className="block text-xs font-bold truncate">{variant.label}</span>
                            <span className="block text-[11px] text-[#262D25] mt-0.5">
                              MOQ: {variant.minOrderQty}{' '}
                              {variant.minOrderQty === 1 ? 'unit' : 'units'}
                              {!variant.inStock ? ' · Out of stock' : ''}
                            </span>
                          </div>
                          <span className="text-xs font-bold text-[#173F32] tabular-nums whitespace-nowrap shrink-0">
                            {formatPrice(variant.priceINR)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Volume Discount Tiers */}
                {activeVariant.volumeDiscounts && activeVariant.volumeDiscounts.length > 0 && (
                  <div className="bg-[#F8F6F1] rounded-xl border border-[#E6E0D4] p-3.5 space-y-2">
                    <span className="block text-xs font-bold text-[#1F241E]">
                      Bulk Volume Pricing Tiers (Tap to Apply)
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => setQuantity(minQty)}
                        className={`p-2.5 rounded-lg text-left border text-xs transition-colors cursor-pointer ${
                          pricing.discountPercent === 0
                            ? 'border-[#173F32] bg-white'
                            : 'border-[#E2DCCE] bg-white/70 hover:border-[#173F32]'
                        }`}
                      >
                        <span className="block font-bold text-[#1F241E] tabular-nums">
                          {minQty}–{Math.max(minQty, activeVariant.volumeDiscounts[0].minQty - 1)} units
                        </span>
                        <span className="block text-[11px] text-[#262D25] tabular-nums mt-0.5">
                          {formatPrice(activeVariant.priceINR)} / unit
                        </span>
                      </button>

                      {activeVariant.volumeDiscounts.map((tier) => {
                        const tierUnitPrice = Math.round(
                          activeVariant.priceINR * (1 - tier.percentOff / 100),
                        );
                        const isActiveTier = pricing.discountPercent === tier.percentOff;
                        return (
                          <button
                            key={tier.minQty}
                            type="button"
                            onClick={() => setQuantity(Math.min(maxQty, tier.minQty))}
                            className={`p-2.5 rounded-lg text-left border text-xs transition-colors cursor-pointer ${
                              isActiveTier
                                ? 'border-[#173F32] bg-[#173F32] text-white'
                                : 'border-[#E2DCCE] bg-white hover:border-[#173F32]'
                            }`}
                          >
                            <span className="block font-bold tabular-nums">
                              {tier.minQty}+ units · {tier.percentOff}% off
                            </span>
                            <span
                              className={`block text-[11px] tabular-nums mt-0.5 ${
                                isActiveTier ? 'text-[#F0D89B]' : 'text-[#173F32] font-semibold'
                              }`}
                            >
                              {formatPrice(tierUnitPrice)} / unit
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Quantity & Primary Purchase Buttons */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-bold text-[#1F241E]">Quantity:</span>
                      <div className="inline-flex items-center rounded-lg border border-[#DFD8CA] bg-white overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setQuantity((q) => Math.max(minQty, q - 1))}
                          disabled={quantity <= minQty || isOutOfStock}
                          aria-label="Decrease quantity"
                          className="w-10 h-10 flex items-center justify-center text-[#1F241E] hover:bg-[#F7F5F0] disabled:opacity-40 cursor-pointer"
                        >
                          <Minus className="w-4 h-4" />
                        </button>
                        <span className="w-12 text-center text-sm font-bold tabular-nums text-[#1F241E]">
                          {quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => setQuantity((q) => Math.min(maxQty, q + 1))}
                          disabled={quantity >= maxQty || isOutOfStock}
                          aria-label="Increase quantity"
                          className="w-10 h-10 flex items-center justify-center text-[#1F241E] hover:bg-[#F7F5F0] disabled:opacity-40 cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="text-right">
                      <span className="block text-[11px] text-[#262D25]">Final Price</span>
                      <span className="text-lg font-bold text-[#173F32] tabular-nums">
                        {formatPrice(pricing.lineTotalINR)}
                      </span>
                    </div>
                  </div>

                  {isOutOfStock ? (
                    <div className="p-4 rounded-xl bg-[#FDF7F2] border border-[#E7D4BF] space-y-3">
                      <div className="flex items-start gap-2.5">
                        <Bell className="w-4 h-4 text-[#8F2424] shrink-0 mt-0.5" />
                        <div>
                          <p className="text-xs font-bold text-[#8F2424]">
                            Currently Out of Stock ({activeVariant.label})
                          </p>
                          <p className="text-xs text-[#262D25] mt-0.5">
                            Leave your email to get notified as soon as fresh stock arrives, or use the bulk enquiry card below for restock schedules.
                          </p>
                        </div>
                      </div>
                      <form onSubmit={handleRestockSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                        <input
                          type="email"
                          required
                          value={restockEmail}
                          onChange={(e) => setRestockEmail(e.target.value)}
                          placeholder="Your email address"
                          className="sm:col-span-5 h-9 px-3 rounded-lg bg-white border border-[#DFD8CA] text-xs focus:border-[#173F32] focus:outline-none"
                        />
                        <input
                          type="tel"
                          value={restockPhone}
                          onChange={(e) => setRestockPhone(e.target.value)}
                          placeholder="Phone / WhatsApp (optional)"
                          className="sm:col-span-4 h-9 px-3 rounded-lg bg-white border border-[#DFD8CA] text-xs focus:border-[#173F32] focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={restockSubmitting}
                          className="sm:col-span-3 h-9 px-3 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                        >
                          {restockSubmitting ? 'Saving...' : 'Notify Me'}
                        </button>
                      </form>
                      <p className="text-[11px] text-[#4A5248] leading-relaxed">
                        Your contact details will only be used to notify you when this product is restocked, in accordance with our{' '}
                        <Link href="/privacy-policy" className="text-[#173F32] font-semibold underline underline-offset-2">
                          Privacy Policy
                        </Link>
                        .
                      </p>
                      {restockMessage && (
                        <p
                          className={`text-xs font-medium ${
                            restockMessage.type === 'success' ? 'text-[#173F32]' : 'text-[#B9382C]'
                          }`}
                        >
                          {restockMessage.text}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className={`grid gap-2.5 ${canBuyNow ? 'grid-cols-2' : 'grid-cols-1'}`}>
                      <button
                        type="button"
                        onClick={handleAddToCart}
                        className={`h-12 px-3 sm:px-5 rounded-xl text-xs sm:text-sm font-bold transition-colors inline-flex items-center justify-center gap-1.5 sm:gap-2 cursor-pointer whitespace-nowrap ${
                          addedFeedback
                            ? 'bg-[#C4A46A] text-[#102B24]'
                            : 'border-2 border-[#173F32] bg-white text-[#173F32] hover:bg-[#EDF3EF]'
                        }`}
                      >
                        {addedFeedback ? (
                          <Check className="w-4 h-4 shrink-0" />
                        ) : (
                          <ShoppingCart className="w-4 h-4 shrink-0" />
                        )}
                        <span>{addedFeedback ? 'Added to Cart' : 'Add to Cart'}</span>
                      </button>

                      {canBuyNow && (
                        <button
                          type="button"
                          onClick={handleDirectBuyNow}
                          className="h-12 px-3 sm:px-5 rounded-xl bg-[#173F32] text-white hover:bg-[#102B24] text-xs sm:text-sm font-bold transition-colors inline-flex items-center justify-center gap-1.5 sm:gap-2 cursor-pointer whitespace-nowrap"
                        >
                          <Zap className="w-4 h-4 text-[#F0D89B] shrink-0" />
                          <span>Buy Now</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Delivery Pincode Check */}
                <div className="pt-4 border-t border-[#F0EBE0] space-y-2">
                  <form onSubmit={handleCheckPincode} className="flex items-center gap-2">
                    <MapPin className="w-4 h-4 text-[#173F32] shrink-0" />
                    <input
                      type="text"
                      value={pinInput}
                      onChange={(e) => {
                        setPinInput(e.target.value);
                        setPinChecked(false);
                        if (pinError) setPinError('');
                      }}
                      placeholder="Enter delivery PIN code / city"
                      aria-label="Enter delivery PIN code or city"
                      className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-[#F8F6F1] border border-[#E2DCCE] text-xs focus:bg-white focus:border-[#173F32] focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="h-9 px-4 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] cursor-pointer"
                    >
                      Check
                    </button>
                  </form>
                  {pinError && (
                    <p className="text-xs text-[#8F2420] font-medium" role="alert">
                      {pinError}
                    </p>
                  )}
                  {pinChecked && pinInput.trim() && (
                    <p className="text-xs text-[#173F32]">
                      Domestic parcel &amp; bulk dispatch available for{' '}
                      <strong>{pinInput.trim()}</strong> (estimated 3–6 business days across India).
                    </p>
                  )}
                </div>
              </div>

              {/* Card 3: Dedicated Bulk Enquiry Form & Direct Trade Contact (Cleanly Separate from Checkout) */}
              {showBulkEnquiry && (
                <ProductBulkEnquiryCard
                  product={product}
                  variantSummary={variantSummary}
                  sellingUnit={activeVariant.sellingUnit}
                />
              )}

              {/* Card 4: Highlights + Specifications / Packaging / Delivery Tabs */}
              <div className="bg-white rounded-2xl border border-[#E6E0D4] p-5 sm:p-6 space-y-5">
                {product.highlights.length > 0 && (
                  <div>
                    <h2 className="text-base font-bold text-[#1F241E] mb-2.5">
                      Product Highlights
                    </h2>
                    <ul className="space-y-1.5 text-xs sm:text-sm text-[#262D25]">
                      {product.highlights.map((item, idx) => (
                        <li key={idx} className="flex items-start gap-2">
                          <span className="text-[#173F32] font-bold" aria-hidden="true">·</span>
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="pt-4 border-t border-[#F0EBE0]">
                  <div className="flex flex-wrap gap-2 mb-4" role="tablist">
                    {(
                      [
                        { id: 'specifications', label: 'Specifications' },
                        { id: 'packaging', label: 'Packaging & Care' },
                        { id: 'shipping', label: 'Delivery & Export' },
                      ] as { id: DetailTab; label: string }[]
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={activeTab === tab.id}
                        onClick={() => setActiveTab(tab.id)}
                        className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                          activeTab === tab.id
                            ? 'bg-[#173F32] text-white'
                            : 'bg-[#F8F6F1] text-[#313730] hover:bg-[#EDF3EF]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {activeTab === 'specifications' && (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-[#EFEAE0] overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <tbody className="divide-y divide-[#EFEAE0] text-xs sm:text-sm">
                            {categoryAttributeEntries.map((attr) => (
                              <tr key={`attr-${attr.key}`}>
                                <th className="py-2.5 px-3 sm:px-4 font-semibold text-[#173F32] bg-[#F5F8F6] w-2/5 break-words">
                                  {attr.label}
                                </th>
                                <td className="py-2.5 px-3 sm:px-4 text-[#1F241E] font-medium break-words">
                                  {attr.displayValue}
                                </td>
                              </tr>
                            ))}
                            {product.specifications
                              .filter(
                                (spec) =>
                                  !spec.value.includes('[Insert') &&
                                  !spec.label.includes('[Insert'),
                              )
                              .map((spec, idx) => (
                                <tr key={`spec-${idx}`}>
                                  <th className="py-2.5 px-4 font-semibold text-[#1F241E] bg-[#FAF8F4] w-2/5">
                                    {spec.label}
                                  </th>
                                  <td className="py-2.5 px-4 text-[#262D25]">{spec.value}</td>
                                </tr>
                              ))}
                            <tr>
                              <th className="py-2.5 px-4 font-semibold text-[#1F241E] bg-[#FAF8F4] w-2/5">
                                Available Trade Units
                              </th>
                              <td className="py-2.5 px-4 text-[#262D25]">
                                {categoryValidUnits.join(' · ')}
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {activeTab === 'packaging' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs sm:text-sm">
                      <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EFEAE0]">
                        <h3 className="font-bold text-[#1F241E] mb-1">Standard Packs</h3>
                        <p className="text-[#262D25] leading-relaxed">{product.packagingInfo.retail}</p>
                      </div>
                      <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EFEAE0]">
                        <h3 className="font-bold text-[#1F241E] mb-1">Bulk Cartons</h3>
                        <p className="text-[#262D25] leading-relaxed">
                          {product.packagingInfo.wholesaleExport}
                        </p>
                      </div>
                      <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EFEAE0]">
                        <h3 className="font-bold text-[#1F241E] mb-1">Storage &amp; Care</h3>
                        <p className="text-[#262D25] leading-relaxed">
                          {product.packagingInfo.shelfLifeOrCare}
                        </p>
                      </div>
                    </div>
                  )}

                  {activeTab === 'shipping' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs sm:text-sm">
                      <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#EFEAE0]">
                        <h3 className="font-bold text-[#1F241E] mb-1">Domestic India Delivery</h3>
                        <p className="text-[#262D25] leading-relaxed mb-2">
                          {product.shippingInfo.domestic}
                        </p>
                        <Link
                          href="/shipping-policy"
                          className="text-xs font-semibold text-[#173F32] hover:underline"
                        >
                          View Shipping Policy
                        </Link>
                      </div>
                      <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#EFEAE0]">
                        <h3 className="font-bold text-[#1F241E] mb-1">International Export Freight</h3>
                        <p className="text-[#262D25] leading-relaxed mb-2">
                          {product.shippingInfo.international}
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            openQuoteModal({
                              productName: product.name,
                              categorySlug: product.category,
                              defaultType: 'international',
                            })
                          }
                          className="text-xs font-semibold text-[#173F32] hover:underline cursor-pointer"
                        >
                          Request Export Freight Quote
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Card 5: Product FAQs (Rendered when configured in Admin) */}
              {productFaqs.length > 0 && (
                <div className="bg-white rounded-2xl border border-[#E6E0D4] p-5 sm:p-6 space-y-3">
                  <h2 className="text-base font-bold text-[#1F241E]">Frequently Asked Questions</h2>
                  <div className="divide-y divide-[#EFEAE0] border border-[#EFEAE0] rounded-xl overflow-hidden">
                    {productFaqs.map((faq, idx) => {
                      const isOpen = openFaqIdx === idx;
                      return (
                        <div key={`${faq.question}-${idx}`} className="bg-white">
                          <button
                            type="button"
                            onClick={() => setOpenFaqIdx(isOpen ? null : idx)}
                            aria-expanded={isOpen}
                            className="w-full px-4 py-3 text-left flex items-center justify-between gap-3 hover:bg-[#FAF8F4] transition-colors cursor-pointer"
                          >
                            <span className="text-xs sm:text-sm font-semibold text-[#1F241E]">
                              {faq.question}
                            </span>
                            <ChevronDown
                              className={`w-4 h-4 text-[#173F32] shrink-0 transition-transform ${
                                isOpen ? 'rotate-180' : ''
                              }`}
                            />
                          </button>
                          {isOpen && (
                            <div className="px-4 pb-3.5 text-xs sm:text-sm text-[#262D25] leading-relaxed bg-[#FAF8F4]/50">
                              {faq.answer}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Card 6: Verified Customer Reviews */}
              <div className="bg-white rounded-2xl border border-[#E6E0D4] p-5 sm:p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-[#1F241E]">Verified Buyer Reviews</h2>
                    {reviewCount > 0 && averageRating !== null ? (
                      <div className="flex items-center gap-2 mt-1">
                        <div className="flex items-center gap-0.5 text-[#C4A46A]" aria-label={`Rated ${averageRating.toFixed(1)} out of 5`}>
                          {[1, 2, 3, 4, 5].map((star) => (
                            <Star
                              key={star}
                              className="w-3.5 h-3.5"
                              fill={star <= Math.round(averageRating) ? 'currentColor' : 'none'}
                            />
                          ))}
                        </div>
                        <span className="text-xs font-bold text-[#1F241E] tabular-nums">
                          {averageRating.toFixed(1)} / 5
                        </span>
                        <span className="text-xs text-[#262D25]">
                          ({reviewCount} verified {reviewCount === 1 ? 'review' : 'reviews'})
                        </span>
                      </div>
                    ) : (
                      <p className="text-xs text-[#262D25] mt-0.5">
                        Only customers with a verified order for this product can publish a review.
                      </p>
                    )}
                  </div>

                  {isAuthenticated ? (
                    <button
                      type="button"
                      onClick={() => {
                        setShowReviewForm((prev) => !prev);
                        setReviewFeedback(null);
                      }}
                      className="px-3.5 py-2 rounded-lg border border-[#173F32] text-[#173F32] hover:bg-[#EDF3EF] text-xs font-semibold transition-colors cursor-pointer"
                    >
                      {showReviewForm ? 'Close Form' : 'Write a Review'}
                    </button>
                  ) : (
                    <Link
                      href={`/login?redirect=${encodeURIComponent(`/product/${product.slug}`)}`}
                      className="px-3.5 py-2 rounded-lg border border-[#E2DCCE] bg-[#F8F6F1] text-[#1F241E] hover:border-[#173F32] text-xs font-semibold transition-colors"
                    >
                      Sign in to Review
                    </Link>
                  )}
                </div>

                {reviewFeedback && (
                  <div
                    className={`p-3 rounded-xl text-xs font-medium border ${
                      reviewFeedback.type === 'success'
                        ? 'bg-[#EDF3EF] border-[#BFD4C6] text-[#173F32]'
                        : 'bg-[#FDF2F2] border-[#F2CACA] text-[#8F2424]'
                    }`}
                  >
                    {reviewFeedback.text}
                  </div>
                )}

                {showReviewForm && isAuthenticated && (
                  <form
                    onSubmit={handleReviewSubmit}
                    className="p-4 rounded-xl bg-[#FAF8F4] border border-[#E6E0D4] space-y-3"
                  >
                    <div>
                      <span className="block text-xs font-bold text-[#1F241E] mb-1.5">
                        Your Rating
                      </span>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            onClick={() => setReviewRating(star)}
                            aria-label={`Rate ${star} out of 5`}
                            className="p-1 text-[#C4A46A] cursor-pointer"
                          >
                            <Star
                              className="w-5 h-5"
                              fill={star <= reviewRating ? 'currentColor' : 'none'}
                            />
                          </button>
                        ))}
                        <span className="ml-2 text-xs font-semibold text-[#1F241E] tabular-nums">
                          {reviewRating} / 5
                        </span>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-[#1F241E] mb-1">
                        Review Headline (optional)
                      </label>
                      <input
                        type="text"
                        maxLength={120}
                        value={reviewTitle}
                        onChange={(e) => setReviewTitle(e.target.value)}
                        placeholder="Summary of quality, packaging, or delivery"
                        className="w-full h-9 px-3 rounded-lg bg-white border border-[#DFD8CA] text-xs focus:border-[#173F32] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-[#1F241E] mb-1">
                        Your Review
                      </label>
                      <textarea
                        rows={3}
                        required
                        minLength={10}
                        maxLength={1500}
                        value={reviewBody}
                        onChange={(e) => setReviewBody(e.target.value)}
                        placeholder="Share details about the product grade, packaging, and experience."
                        className="w-full p-3 rounded-lg bg-white border border-[#DFD8CA] text-xs focus:border-[#173F32] focus:outline-none"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-[#3B433A]">
                        Reviews are verified against past orders and published after moderation.
                      </span>
                      <button
                        type="submit"
                        disabled={reviewSubmitting}
                        className="px-4 py-2 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                      >
                        {reviewSubmitting ? 'Submitting...' : 'Submit Review'}
                      </button>
                    </div>
                  </form>
                )}

                {reviewsLoading ? (
                  <p className="text-xs text-[#262D25]">Loading verified reviews…</p>
                ) : reviews.length === 0 ? (
                  <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#EFEAE0] text-xs text-[#262D25]">
                    No verified buyer reviews yet for this product.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {reviews.map((rev) => (
                      <article
                        key={rev.id}
                        className="p-4 rounded-xl bg-[#FAF8F4] border border-[#EFEAE0] space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <div className="flex items-center gap-0.5 text-[#C4A46A]">
                              {[1, 2, 3, 4, 5].map((star) => (
                                <Star
                                  key={star}
                                  className="w-3.5 h-3.5"
                                  fill={star <= rev.rating ? 'currentColor' : 'none'}
                                />
                              ))}
                            </div>
                            <span className="text-xs font-bold text-[#1F241E]">
                              {rev.reviewerName}
                            </span>
                            {rev.verifiedPurchase && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#173F32]">
                                <ShieldCheck className="w-3.5 h-3.5" />
                                Verified Buyer
                              </span>
                            )}
                          </div>
                          <time className="text-[11px] text-[#3B433A]">
                            {new Date(rev.createdAt).toLocaleDateString('en-IN', {
                              day: 'numeric',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </time>
                        </div>
                        {rev.title && (
                          <h3 className="text-xs sm:text-sm font-bold text-[#1F241E]">
                            {rev.title}
                          </h3>
                        )}
                        <p className="text-xs sm:text-sm text-[#262D25] leading-relaxed">
                          {rev.body}
                        </p>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Similar Products */}
      {relatedProducts.length > 0 && (
        <section className="pt-2">
          <div className="mk-container">
            <div className="bg-white rounded-2xl border border-[#E6E0D4] p-4 sm:p-5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="mk-section-title font-bold text-[#1F241E]">Similar Products</h2>
                <Link
                  href={`/category/${product.category}`}
                  className="text-xs font-semibold text-[#173F32] hover:underline"
                >
                  View All {product.categoryName}
                </Link>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 sm:gap-4">
                {relatedProducts.map((rel) => (
                  <ProductCard key={rel.id} product={rel} />
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Recently Viewed Products */}
      {recentlyViewedProducts.length > 0 && (
        <section className="pt-4">
          <div className="mk-container">
            <div className="bg-white rounded-2xl border border-[#E6E0D4] p-4 sm:p-5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="mk-section-title font-bold text-[#1F241E]">Recently Viewed</h2>
                <Link href="/shop" className="text-xs font-semibold text-[#173F32] hover:underline">
                  Continue Browsing
                </Link>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 sm:gap-4">
                {recentlyViewedProducts.map((item) => (
                  <ProductCard key={item.id} product={item} />
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Mobile Sticky Bottom Purchase Bar (Positioned cleanly above the 56px 5-tab MobileBottomNav) */}
      <div className="md:hidden fixed left-0 right-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-30 bg-white border-t border-[#E6E0D4] px-3 py-2 shadow-[0_-4px_14px_rgba(23,63,50,0.08)]">
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0">
            <span className="block text-[10px] text-[#262D25] truncate">
              {quantity} × {activeVariant.label}
            </span>
            <span className="block text-sm font-bold text-[#1F241E] tabular-nums">
              {formatPrice(pricing.lineTotalINR)}
            </span>
          </div>

          {isOutOfStock ? (
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="h-9 px-3.5 rounded-lg bg-[#173F32] text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <MessageCircle className="w-3.5 h-3.5 text-[#F0D89B]" />
              <span>Enquire Stock</span>
            </a>
          ) : (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleAddToCart}
                className={`h-9 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                  addedFeedback
                    ? 'bg-[#C4A46A] text-[#102B24]'
                    : 'border border-[#173F32] bg-white text-[#173F32]'
                }`}
              >
                {addedFeedback ? <Check className="w-3.5 h-3.5" /> : <ShoppingCart className="w-3.5 h-3.5" />}
                <span>{addedFeedback ? 'Added' : 'Cart'}</span>
              </button>

              {canBuyNow && (
                <button
                  type="button"
                  onClick={handleDirectBuyNow}
                  className="h-9 px-4 rounded-lg bg-[#173F32] text-white text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Zap className="w-3.5 h-3.5 text-[#F0D89B]" />
                  <span>Buy Now</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Interactive Image Zoom & Enlarged Lightbox Modal */}
      {isLightboxOpen && activeImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Enlarged view of ${product.name}`}
          className="fixed inset-0 z-50 bg-[#0B1914]/95 backdrop-blur-xs flex flex-col"
        >
          {/* Top Bar */}
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/10 text-white">
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-semibold truncate">{product.name}</p>
              <p className="text-[11px] text-[#EAF1EC] truncate">
                {activeImage.caption || activeImage.alt}
                {images.length > 1 ? ` · ${activeImageIdx + 1} of ${images.length}` : ''}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsZoomed((z) => !z)}
                className="h-9 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isZoomed ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
                <span>{isZoomed ? '1x' : '2x Zoom'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsLightboxOpen(false);
                  setIsZoomed(false);
                }}
                aria-label="Close enlarged view"
                className="w-9 h-9 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Main Zoomable Stage */}
          <div
            onTouchStart={handleGalleryTouchStart}
            onTouchEnd={handleGalleryTouchEnd}
            className="relative flex-1 overflow-auto flex items-center justify-center p-4 sm:p-8 touch-pan-y"
          >
            <div
              onClick={() => setIsZoomed((z) => !z)}
              className={`transition-transform duration-300 ease-out ${
                isZoomed ? 'scale-150 sm:scale-175 cursor-zoom-out' : 'scale-100 cursor-zoom-in'
              }`}
            >
              <ResilientImage
                src={activeImage.src}
                alt={activeImage.alt}
                fallbackLabel={product.name}
                className="max-h-[70vh] max-w-[90vw] object-contain rounded-lg shadow-2xl"
              />
            </div>

            {images.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={handlePrevImage}
                  aria-label="Previous image"
                  className="fixed left-3 sm:left-6 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 hover:bg-white/30 text-white flex items-center justify-center cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={handleNextImage}
                  aria-label="Next image"
                  className="fixed right-3 sm:right-6 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 hover:bg-white/30 text-white flex items-center justify-center cursor-pointer"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </>
            )}
          </div>

          {/* Lightbox Thumbnails */}
          {images.length > 1 && (
            <div className="px-4 py-3 border-t border-white/10 flex items-center justify-center gap-2 overflow-x-auto">
              {images.map((img, idx) => (
                <button
                  key={`lb-${idx}`}
                  type="button"
                  onClick={() => {
                    setActiveImageIdx(idx);
                    setIsZoomed(false);
                  }}
                  className={`w-14 h-14 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer transition-opacity ${
                    idx === activeImageIdx
                      ? 'border-[#C4A46A] opacity-100'
                      : 'border-transparent opacity-55 hover:opacity-90'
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
      )}
    </div>
  );
}
