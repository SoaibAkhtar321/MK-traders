'use client';

import { useState } from 'react';
import Link from 'next/link';
import { motion, useReducedMotion } from 'motion/react';
import { Check, Heart, ShoppingCart, Zap } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { Product } from '../types/store';
import { ResilientImage } from './ResilientImage';

interface ProductCardProps {
  product: Product;
}

export function ProductCard({ product }: ProductCardProps) {
  const prefersReduced = useReducedMotion();
  const { addToCart, formatPrice, isProductLiked, toggleLikeProduct } = useStore();
  const [selectedVariantIdx, setSelectedVariantIdx] = useState(0);
  const [addedToCart, setAddedToCart] = useState(false);

  const activeVariant = product.variants[selectedVariantIdx] || product.variants[0];
  const primaryImage = product.images.find((img) => img.isPrimary) || product.images[0];
  // An invalid catalogue record must not crash the entire product grid or display a fake price.
  if (!activeVariant) {
    return (
      <article className="bg-white rounded-lg border border-[#E2DACB] overflow-hidden">
        <Link href={`/product/${product.slug}`} className="block">
          <div className="aspect-[4/3.35] bg-[#F3EFE6]">
            <ResilientImage src={primaryImage?.src || ''} alt={primaryImage?.alt || product.name}
              fallbackLabel={product.name} className="w-full h-full object-cover" />
          </div>
          <div className="p-3">
            <p className="font-semibold text-[#141914]">{product.name}</p>
            <p className="text-xs text-[#6B4C1A]">Pricing details unavailable — contact us for a quote.</p>
          </div>
        </Link>
      </article>
    );
  }
  const liked = isProductLiked(product.id);
  const isOutOfStock = product.availability === 'out_of_stock' || !activeVariant.inStock;
  const canBuyNow = product.enableBuyNow !== false && !isOutOfStock;

  const hasDiscount =
    Boolean(activeVariant.compareAtPriceINR) &&
    (activeVariant.compareAtPriceINR as number) > activeVariant.priceINR;

  const discountPct = hasDiscount
    ? Math.round(
        (((activeVariant.compareAtPriceINR as number) - activeVariant.priceINR) /
          (activeVariant.compareAtPriceINR as number)) *
          100,
      )
    : 0;

  const stockLabel =
    product.availability === 'out_of_stock'
      ? 'Out of Stock'
      : product.availability === 'bulk_enquiry'
      ? 'Bulk Ready'
      : 'In Stock';

  const productDetailUrl = `/product/${product.slug}`;
  const buyNowDetailUrl = `/product/${product.slug}?buy=1&variant=${encodeURIComponent(activeVariant.id)}`;

  const handleAddToCart = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (isOutOfStock) return;
    addToCart(product, activeVariant, activeVariant.minOrderQty, false);
    setAddedToCart(true);
    setTimeout(() => setAddedToCart(false), 1500);
  };

  const handleToggleLike = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    toggleLikeProduct(product);
  };

  return (
    <article className="group flex flex-col bg-white rounded-lg border border-[#E2DACB] transition-all duration-200 sm:hover:-translate-y-0.5 hover:border-[#C4A46A] hover:shadow-[0_6px_20px_rgba(23,63,50,0.07)] overflow-hidden w-full h-full min-w-0">
      {/* Compact Consistent Product Image */}
      <div className="relative aspect-[4/3.35] sm:aspect-[4/3.45] overflow-hidden bg-[#F3EFE6]">
        <Link href={productDetailUrl} className="block w-full h-full">
          <ResilientImage
            src={primaryImage?.src || ''}
            alt={primaryImage?.alt || product.name}
            fallbackLabel={product.name}
            className={`w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03] ${
              primaryImage?.cropClass || ''
            } ${isOutOfStock ? 'opacity-70 grayscale-[20%]' : ''}`}
          />
        </Link>

        {isOutOfStock && (
          <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded bg-[#141914]/90 text-white text-[10px] font-semibold">
            Out of Stock
          </span>
        )}

        {/* Small Floating Wishlist Control */}
        <motion.button
          type="button"
          onClick={handleToggleLike}
          whileTap={prefersReduced ? undefined : { scale: 0.88 }}
          aria-label={liked ? `Remove ${product.name} from wishlist` : `Save ${product.name} to wishlist`}
          aria-pressed={liked}
          className={`absolute top-1.5 right-1.5 sm:top-2 sm:right-2 w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer shadow-xs ${
            liked
              ? 'bg-[#B9382C] text-white'
              : 'bg-white/95 text-[#1F241E] hover:text-[#B9382C]'
          }`}
        >
          <Heart
            className="w-3.5 h-3.5 sm:w-4 sm:h-4"
            fill={liked ? 'currentColor' : 'none'}
            strokeWidth={2}
          />
        </motion.button>
      </div>

      {/* Clean Scannable Marketplace Details */}
      <div className="flex flex-col flex-1 p-2 sm:p-3 min-w-0">
        {/* Quiet Unboxed Category & Availability Metadata (Tablet/Desktop) */}
        <div className="hidden sm:flex items-center gap-1.5 text-[11px] text-[#2E352D] mb-1 truncate">
          <span className="font-medium text-[#6B4C1A] truncate">
            {product.subcategory || product.categoryName}
          </span>
          <span aria-hidden="true">·</span>
          <span
            className={`font-medium shrink-0 ${
              isOutOfStock ? 'text-[#B9382C]' : 'text-[#173F32]'
            }`}
          >
            {stockLabel}
          </span>
        </div>

        {/* Readable 2-Line Product Name */}
        <h3 className="text-[12px] sm:text-[13.5px] font-semibold text-[#141914] leading-[1.32] sm:leading-snug mb-1 sm:mb-1.5 line-clamp-2 min-h-[2rem] sm:min-h-[2.35rem]">
          <Link
            href={productDetailUrl}
            className="hover:text-[#173F32] transition-colors"
            title={product.name}
          >
            {product.name}
          </Link>
        </h3>

        {/* Bold Marketplace Price + Genuine Discount Only */}
        <div className="mb-1.5 sm:mb-2 min-w-0">
          <div className="flex items-baseline gap-1 sm:gap-1.5 flex-wrap">
            <span className="text-[13.5px] sm:text-[16px] font-bold text-[#141914] tabular-nums whitespace-nowrap">
              {formatPrice(activeVariant.priceINR)}
            </span>
            {hasDiscount && activeVariant.compareAtPriceINR && (
              <>
                <span className="text-[10px] sm:text-xs text-[#454D43] line-through tabular-nums whitespace-nowrap">
                  {formatPrice(activeVariant.compareAtPriceINR)}
                </span>
                <span className="text-[10px] sm:text-xs font-bold text-[#173F32] tabular-nums whitespace-nowrap">
                  {discountPct}% off
                </span>
              </>
            )}
          </div>
          {/* Compact Unit / Pack Size & Available Options Line */}
          <p className="text-[10.5px] sm:text-[11px] text-[#2E352D] truncate mt-0.5">
            <span className="sm:hidden">
              {activeVariant.label}
              {product.variants.length > 1 ? ` · ${product.variants.length} options` : ''}
            </span>
            <span className="hidden sm:inline">
              {activeVariant.label} · per {activeVariant.sellingUnit}
              {activeVariant.minOrderQty > 1 ? ` · Min ${activeVariant.minOrderQty}` : ''}
            </span>
          </p>
        </div>

        {/* Sizes hint for Clothing (Tablet/Desktop) */}
        {product.sizes && product.sizes.length > 0 && (
          <p className="hidden sm:block text-[11px] text-[#2E352D] mb-2 truncate">
            Sizes: <span className="font-medium text-[#141914]">{product.sizes.join(', ')}</span>
          </p>
        )}

        {/* Pack / Variant Selector (Tablet/Desktop; mobile selects packs on Product Page) */}
        <div className="hidden sm:block mt-auto mb-2.5">
          <label htmlFor={`pack-${product.id}`} className="sr-only">
            Select pack or option for {product.name}
          </label>
          <select
            id={`pack-${product.id}`}
            value={selectedVariantIdx}
            onChange={(e) => setSelectedVariantIdx(Number(e.target.value))}
            className="w-full h-8 px-2 bg-[#F8F6F1] border border-[#DDD5C5] rounded-md text-[11.5px] font-medium text-[#141914] focus:border-[#173F32] focus:outline-none cursor-pointer"
          >
            {product.variants.map((variant, idx) => (
              <option key={variant.id} value={idx}>
                {variant.label} — {formatPrice(variant.priceINR)}
              </option>
            ))}
          </select>
        </div>

        {/* Mobile Compact Action Row: Prominent Buy Now + Quick Cart Icon (Safe at 320px+) */}
        <div className="sm:hidden mt-auto pt-1 flex items-center gap-1">
          {isOutOfStock ? (
            <Link
              href={productDetailUrl}
              className="w-full h-8.5 px-2 rounded-md border border-[#DED6C6] bg-[#F8F6F1] text-[#262D25] text-[11px] font-semibold inline-flex items-center justify-center whitespace-nowrap"
            >
              View Details
            </Link>
          ) : canBuyNow ? (
            <>
              <Link
                href={buyNowDetailUrl}
                scroll={true}
                className="flex-1 min-w-0 h-8.5 px-1.5 rounded-md bg-[#173F32] text-white active:bg-[#102B24] text-[11px] font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap"
              >
                <Zap className="w-3 h-3 text-[#F0D89B] shrink-0 hidden min-[350px]:inline-block" />
                <span className="truncate">Buy Now</span>
              </Link>
              <button
                type="button"
                onClick={handleAddToCart}
                aria-label={addedToCart ? `Added ${product.name} to cart` : `Add ${product.name} to cart`}
                className={`w-8.5 h-8.5 rounded-md border transition-colors inline-flex items-center justify-center shrink-0 cursor-pointer ${
                  addedToCart
                    ? 'bg-[#C4A46A] border-[#C4A46A] text-[#102B24]'
                    : 'border-[#173F32] bg-white text-[#173F32] active:bg-[#EDF3EF]'
                }`}
              >
                {addedToCart ? <Check className="w-3.5 h-3.5" /> : <ShoppingCart className="w-3.5 h-3.5" />}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleAddToCart}
              className={`w-full h-8.5 px-2 rounded-md text-[11px] font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${
                addedToCart
                  ? 'bg-[#C4A46A] text-[#102B24]'
                  : 'bg-[#173F32] text-white active:bg-[#102B24]'
              }`}
            >
              {addedToCart ? (
                <>
                  <Check className="w-3 h-3 shrink-0" />
                  <span>Added</span>
                </>
              ) : (
                <>
                  <ShoppingCart className="w-3 h-3 shrink-0" />
                  <span>Add to Cart</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Tablet & Desktop Action Row: Prominent Buy Now + Add to Cart */}
        <div className="hidden sm:grid grid-cols-2 gap-1.5">
          {isOutOfStock ? (
            <Link
              href={productDetailUrl}
              className="col-span-2 h-9 px-3 rounded-lg border border-[#DED6C6] bg-[#F8F6F1] text-[#262D25] hover:border-[#173F32] hover:text-[#173F32] text-[11.5px] font-semibold transition-colors inline-flex items-center justify-center whitespace-nowrap"
            >
              Out of Stock · View Details
            </Link>
          ) : canBuyNow ? (
            <>
              <button
                type="button"
                onClick={handleAddToCart}
                className={`h-9 px-2 rounded-lg text-[11.5px] font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${
                  addedToCart
                    ? 'bg-[#C4A46A] border border-[#C4A46A] text-[#102B24]'
                    : 'border border-[#173F32] bg-white text-[#173F32] hover:bg-[#EDF3EF]'
                }`}
              >
                {addedToCart ? (
                  <>
                    <Check className="w-3.5 h-3.5 shrink-0" />
                    <span>Added</span>
                  </>
                ) : (
                  <>
                    <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
                    <span>Add</span>
                  </>
                )}
              </button>

              <Link
                href={buyNowDetailUrl}
                scroll={true}
                className="h-9 px-2 rounded-lg bg-[#173F32] text-white hover:bg-[#102B24] text-[11.5px] font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap"
              >
                <Zap className="w-3.5 h-3.5 text-[#F0D89B] shrink-0" />
                <span>Buy Now</span>
              </Link>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleAddToCart}
                className={`h-9 px-2 rounded-lg text-[11.5px] font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${
                  addedToCart
                    ? 'bg-[#C4A46A] text-[#102B24]'
                    : 'bg-[#173F32] text-white hover:bg-[#102B24]'
                }`}
              >
                {addedToCart ? (
                  <>
                    <Check className="w-3.5 h-3.5 shrink-0" />
                    <span>Added</span>
                  </>
                ) : (
                  <>
                    <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
                    <span>Add to Cart</span>
                  </>
                )}
              </button>

              <Link
                href={productDetailUrl}
                className="h-9 px-2 rounded-lg border border-[#173F32] bg-white text-[#173F32] hover:bg-[#EDF3EF] text-[11.5px] font-semibold transition-colors inline-flex items-center justify-center whitespace-nowrap"
              >
                Details
              </Link>
            </>
          )}
        </div>
      </div>
    </article>
  );
}
