'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  Info,
  Minus,
  Plus,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import { ProductCard } from '../components/ProductCard';
import { ResilientImage } from '../components/ResilientImage';
import { SeoHead } from '../components/SeoHead';
import { BUSINESS_CONFIG } from '../config/business';
import { formatAttributesSnapshotEntries } from '../config/categoryAttributes';
import { useStore } from '../context/StoreContext';
import { getBalancedFeaturedProducts } from '../data/products';

export function CartPage() {
  const router = useRouter();
  const {
    products,
    reconciledCartItems,
    hasUnavailableCartItems,
    hasCartPriceChanges,
    hasCartStockAdjustments,
    cartCount,
    subtotalINR,
    volumeSavingsINR,
    promoCode,
    promoLabel,
    discountINR,
    region,
    changeCartItemVariant,
    updateCartItemOptions,
    removeUnavailableItems,
    syncCartWithCatalog,
    updateQuantity,
    removeItem,
    applyPromoCode,
    removePromoCode,
    openQuoteModal,
    formatPrice,
  } = useStore();

  const [codeInput, setCodeInput] = useState('');
  const [promoFeedback, setPromoFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  const recommended = getBalancedFeaturedProducts(1, products);
  const availableLineCount = reconciledCartItems.filter((r) => !r.isUnavailable).length;

  const handleApplyPromo = (e: React.FormEvent) => {
    e.preventDefault();
    const result = applyPromoCode(codeInput);
    setPromoFeedback(result);
    if (result.ok) setCodeInput('');
  };

  const domesticShippingEstimate =
    subtotalINR === 0
      ? 0
      : subtotalINR >= BUSINESS_CONFIG.domesticShipping.freeThresholdINR
      ? 0
      : BUSINESS_CONFIG.domesticShipping.standardRateINR;

  const discountedSubtotalINR = Math.max(0, subtotalINR - discountINR);
  const estimatedTotalINR = region.isDomestic
    ? discountedSubtotalINR + domesticShippingEstimate
    : discountedSubtotalINR;

  const handleProceedToCheckout = () => {
    if (hasUnavailableCartItems || availableLineCount === 0) return;
    if (hasCartPriceChanges || hasCartStockAdjustments) {
      syncCartWithCatalog();
    }
    router.push('/checkout');
  };

  return (
    <>
      <SeoHead
        title="Shopping Cart | MK Traders"
        description="Review your MK Traders shopping cart, adjust pack sizes or quantities, and proceed directly to guest checkout."
        path="/cart"
        noIndex
      />

      <section className="bg-[#102B24] text-[#F6F1E7] border-b border-[#C4A46A]/25">
        <div className="mk-container py-8 sm:py-11">
          <nav aria-label="Breadcrumb" className="text-xs text-[#EAF1EC] mb-2.5 flex items-center gap-2">
            <Link href="/" className="hover:text-[#F0D89B]">Home</Link>
            <span aria-hidden="true">/</span>
            <span className="text-[#F6F1E7]">Shopping Cart</span>
          </nav>
          <p className="eyebrow-label text-[#F0D89B] mb-1">Guest &amp; Retail Checkout</p>
          <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-white">
            Shopping Cart ({cartCount})
          </h1>
        </div>
      </section>

      <section className="py-8 sm:py-12 pb-32 md:pb-16 bg-[#F6F1E7]">
        <div className="mk-container">
          {reconciledCartItems.length === 0 ? (
            <div className="space-y-12 sm:space-y-16">
              <div className="bg-white border border-[#DED6C6] rounded-xl py-12 sm:py-16 px-5 sm:px-6 text-center">
                <ShoppingBag className="w-10 h-10 text-[#C4A46A] mx-auto mb-4" strokeWidth={1.3} />
                <h2 className="font-serif text-2xl sm:text-3xl font-semibold text-[#252821] mb-2">
                  Your shopping cart is empty
                </h2>
                <p className="text-sm text-[#262D25] max-w-md mx-auto mb-7">
                  Browse our six curated categories — Rice &amp; Grains, Natural Honey, Spices &amp; Masala, Clothing, Copper &amp; Brass Utensils, and Gate Hardware.
                </p>
                <div className="flex flex-wrap justify-center gap-3">
                  <Link
                    href="/shop"
                    className="inline-flex items-center gap-2 px-7 py-3.5 bg-[#173F32] text-white text-xs font-semibold rounded-lg hover:bg-[#102B24] transition-colors"
                  >
                    <span>Continue Shopping</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                  <Link
                    href="/categories"
                    className="px-6 py-3.5 border border-[#173F32] text-[#173F32] text-xs font-semibold rounded-lg hover:bg-[#F6F1E7] transition-colors"
                  >
                    Browse Categories
                  </Link>
                </div>
              </div>

              <div>
                <p className="eyebrow-label text-[#6B4C1A] mb-2">Popular Marketplace Picks</p>
                <h2 className="font-serif text-2xl sm:text-3xl font-semibold text-[#252821] mb-6">
                  Featured Across All Six Categories
                </h2>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-4">
                  {recommended.map((product) => (
                    <ProductCard key={product.id} product={product} />
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Reconciliation alerts for unavailable items, changed prices, or stock adjustments */}
              {hasUnavailableCartItems && (
                <div
                  role="alert"
                  className="p-4 rounded-xl bg-[#FDF2F2] border border-[#F2C6C6] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 text-xs sm:text-sm text-[#8F2424]">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <p>
                      <strong>Some items in your cart are currently unavailable.</strong> Switch to an in-stock pack option or remove them before proceeding to checkout.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={removeUnavailableItems}
                    className="px-4 py-2 rounded-lg bg-[#9E2A2B] text-white text-xs font-semibold hover:bg-[#7F2021] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Remove Unavailable Items
                  </button>
                </div>
              )}

              {(hasCartPriceChanges || hasCartStockAdjustments) && (
                <div className="p-4 rounded-xl bg-[#FAF4E8] border border-[#E5D4B3] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 text-xs text-[#6B4C1A]">
                    <Info className="w-4 h-4 shrink-0 mt-0.5" />
                    <p>
                      {hasCartPriceChanges && hasCartStockAdjustments
                        ? 'Catalog prices and available stock have updated for one or more items. Your subtotal reflects the latest verified prices.'
                        : hasCartPriceChanges
                        ? 'One or more item prices updated since you added them. Your subtotal reflects the latest catalog pricing.'
                        : 'Item quantities were adjusted to match available stock.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={syncCartWithCatalog}
                    className="px-3.5 py-1.5 rounded-lg bg-white border border-[#C4A46A] text-[#6B4C1A] text-xs font-semibold hover:bg-[#F3E9D2] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Acknowledge Updates
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
                <div className="lg:col-span-8 bg-white border border-[#DED6C6] rounded-xl overflow-hidden">
                  <div className="hidden sm:grid grid-cols-12 gap-4 px-6 py-3.5 border-b border-[#DED6C6] bg-[#FAF8F3] text-xs font-semibold text-[#262D25]">
                    <span className="col-span-6">Product &amp; Packaging</span>
                    <span className="col-span-2 text-center">Quantity</span>
                    <span className="col-span-2 text-right">Unit Price</span>
                    <span className="col-span-2 text-right">Item Total</span>
                  </div>

                  <ul className="divide-y divide-[#DED6C6]">
                    {reconciledCartItems.map((entry) => {
                      const {
                        item,
                        baseVariantId,
                        catalogProduct,
                        isUnavailable,
                        unavailableReason,
                        priceChanged,
                        previousUnitPriceINR,
                        stockAdjusted,
                        maxAvailableQty,
                      } = entry;
                      const minQty = item.minOrderQty || 1;

                      return (
                        <li
                          key={`${item.productId}-${item.variantId}`}
                          className={`p-4 sm:p-6 grid grid-cols-1 sm:grid-cols-12 gap-4 sm:gap-5 items-start sm:items-center ${
                            isUnavailable ? 'bg-[#FCF8F8]' : ''
                          }`}
                        >
                          <div className="sm:col-span-6 flex gap-3.5 sm:gap-4 items-start">
                            <Link
                              href={`/product/${item.productSlug}`}
                              className="w-20 h-20 sm:w-22 sm:h-22 shrink-0 bg-[#ECE4D5] border border-[#DED6C6] rounded-lg overflow-hidden"
                            >
                              <ResilientImage
                                src={item.imageSrc}
                                alt={item.imageAlt}
                                className="w-full h-full object-cover"
                              />
                            </Link>
                            <div className="min-w-0 flex-1">
                              <p className="text-[11px] font-semibold text-[#6B4C1A] mb-0.5">
                                {item.categoryName}
                              </p>
                              <Link
                                href={`/product/${item.productSlug}`}
                                className="font-serif text-lg sm:text-xl font-semibold text-[#252821] hover:text-[#173F32] block leading-snug"
                              >
                                {item.productName}
                              </Link>
                              <p className="text-xs text-[#262D25] mt-0.5">
                                {item.variantLabel}
                                {item.selectedSize ? ` · Size ${item.selectedSize}` : ''}
                                {item.selectedColor ? ` · ${item.selectedColor}` : ''} · MOQ {minQty}
                              </p>
                              {formatAttributesSnapshotEntries(item.attributesSnapshot).length > 0 && (
                                <div className="mt-1.5 flex flex-wrap gap-1.5">
                                  {formatAttributesSnapshotEntries(item.attributesSnapshot).map((attr) => (
                                    <span
                                      key={attr.key}
                                      className="inline-block px-2 py-0.5 rounded bg-[#FAF8F4] border border-[#E6E0D4] text-[10.5px] text-[#262D25]"
                                    >
                                      <strong>{attr.label}:</strong> {attr.displayValue}
                                    </span>
                                  ))}
                                </div>
                              )}

                              {/* Inline variant, size & colour selectors */}
                              {catalogProduct && (
                                <div className="mt-2.5 flex flex-wrap gap-2">
                                  {catalogProduct.variants.length > 1 && (
                                    <div>
                                      <label className="sr-only" htmlFor={`variant-${item.variantId}`}>
                                        Change pack size for {item.productName}
                                      </label>
                                      <select
                                        id={`variant-${item.variantId}`}
                                        value={baseVariantId}
                                        onChange={(e) => {
                                          const nextVar = catalogProduct.variants.find(
                                            (v) => v.id === e.target.value,
                                          );
                                          if (nextVar) {
                                            changeCartItemVariant(item.variantId, catalogProduct, nextVar);
                                          }
                                        }}
                                        className="max-w-full px-2.5 py-1.5 bg-[#F8F6F1] border border-[#D4CBB8] rounded-md text-xs text-[#141914] focus:border-[#173F32] focus:outline-none cursor-pointer"
                                      >
                                        {catalogProduct.variants.map((v) => (
                                          <option key={v.id} value={v.id} disabled={v.inStock === false}>
                                            {v.label} — {formatPrice(v.priceINR)}
                                            {v.inStock === false ? ' (Out of Stock)' : ''}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                  )}

                                  {catalogProduct.sizes && catalogProduct.sizes.length > 1 && (
                                    <div>
                                      <label className="sr-only" htmlFor={`size-${item.variantId}`}>
                                        Change size for {item.productName}
                                      </label>
                                      <select
                                        id={`size-${item.variantId}`}
                                        value={item.selectedSize || catalogProduct.sizes[0]}
                                        onChange={(e) =>
                                          updateCartItemOptions(item.variantId, catalogProduct, {
                                            size: e.target.value,
                                          })
                                        }
                                        className="px-2.5 py-1.5 bg-[#F8F6F1] border border-[#D4CBB8] rounded-md text-xs text-[#141914] focus:border-[#173F32] focus:outline-none cursor-pointer"
                                      >
                                        {catalogProduct.sizes.map((sz) => (
                                          <option key={sz} value={sz}>
                                            Size: {sz}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                  )}

                                  {catalogProduct.colors && catalogProduct.colors.length > 1 && (
                                    <div>
                                      <label className="sr-only" htmlFor={`color-${item.variantId}`}>
                                        Change colour for {item.productName}
                                      </label>
                                      <select
                                        id={`color-${item.variantId}`}
                                        value={item.selectedColor || catalogProduct.colors[0].name}
                                        onChange={(e) =>
                                          updateCartItemOptions(item.variantId, catalogProduct, {
                                            color: e.target.value,
                                          })
                                        }
                                        className="px-2.5 py-1.5 bg-[#F8F6F1] border border-[#D4CBB8] rounded-md text-xs text-[#141914] focus:border-[#173F32] focus:outline-none cursor-pointer"
                                      >
                                        {catalogProduct.colors.map((clr) => (
                                          <option key={clr.name} value={clr.name}>
                                            Colour: {clr.name}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                  )}
                                </div>
                              )}

                              {isUnavailable && unavailableReason && (
                                <p className="text-xs font-semibold text-[#9E2A2B] mt-2">
                                  {unavailableReason}
                                </p>
                              )}

                              {!isUnavailable && priceChanged && previousUnitPriceINR !== null && (
                                <p className="text-xs font-semibold text-[#8A5A00] mt-1.5">
                                  Price updated from{' '}
                                  <span className="line-through">{formatPrice(previousUnitPriceINR)}</span>{' '}
                                  to {formatPrice(item.unitPriceINR)}.
                                </p>
                              )}

                              {!isUnavailable && stockAdjusted && (
                                <p className="text-xs font-semibold text-[#8A5A00] mt-1">
                                  Quantity adjusted to available stock ({item.quantity}).
                                </p>
                              )}

                              {!isUnavailable && item.volumeDiscountPercent > 0 && (
                                <p className="text-xs font-semibold text-[#173F32] mt-1">
                                  {item.volumeDiscountPercent}% volume discount applied
                                </p>
                              )}

                              <button
                                type="button"
                                onClick={() => removeItem(item.variantId)}
                                className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-[#262D25] hover:text-[#9E2A2B] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Remove</span>
                              </button>
                            </div>
                          </div>

                          {/* Mobile combined quantity & price row / Desktop split columns */}
                          <div className="sm:col-span-2 flex items-center justify-between sm:justify-center">
                            <span className="sm:hidden text-xs font-medium text-[#262D25]">Qty</span>
                            {!isUnavailable ? (
                              <div className="inline-flex items-center border border-[#DED6C6] rounded-lg overflow-hidden bg-white">
                                <button
                                  type="button"
                                  onClick={() =>
                                    item.quantity <= minQty
                                      ? removeItem(item.variantId)
                                      : updateQuantity(item.variantId, item.quantity - 1)
                                  }
                                  aria-label={`Decrease quantity for ${item.productName}`}
                                  className="w-9 h-9 flex items-center justify-center hover:bg-[#ECE4D5] cursor-pointer"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                                <span className="w-10 text-center text-sm font-semibold tabular-nums">
                                  {item.quantity}
                                </span>
                                <button
                                  type="button"
                                  disabled={item.quantity >= maxAvailableQty}
                                  onClick={() => updateQuantity(item.variantId, item.quantity + 1)}
                                  aria-label={`Increase quantity for ${item.productName}`}
                                  className="w-9 h-9 flex items-center justify-center hover:bg-[#ECE4D5] disabled:opacity-40 cursor-pointer"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs font-bold text-[#9E2A2B]">Out of Stock</span>
                            )}
                          </div>

                          <div className="sm:col-span-2 flex items-center justify-between sm:block sm:text-right text-sm text-[#262D25] tabular-nums">
                            <span className="sm:hidden text-xs">Unit Price</span>
                            <div>
                              <span className="block font-medium text-[#252821]">
                                {formatPrice(item.unitPriceINR)}
                              </span>
                              <span className="block text-[11px] text-[#4A5248]">
                                / {item.sellingUnit}
                              </span>
                            </div>
                          </div>

                          <div className="sm:col-span-2 flex items-center justify-between sm:block sm:text-right text-base font-bold text-[#252821] tabular-nums">
                            <span className="sm:hidden text-xs font-medium text-[#262D25]">Item Total</span>
                            <span>
                              {isUnavailable ? '—' : formatPrice(item.unitPriceINR * item.quantity)}
                            </span>
                          </div>
                        </li>
                      );
                    })}
                  </ul>

                  <div className="px-5 sm:px-6 py-4 border-t border-[#DED6C6] bg-[#FAF8F3] flex flex-wrap items-center justify-between gap-2">
                    <Link href="/shop" className="text-xs font-semibold text-[#173F32] hover:underline">
                      ← Continue Shopping
                    </Link>
                    <span className="text-xs text-[#4A5248]">
                      Guest cart saved automatically on this browser
                    </span>
                  </div>
                </div>

                <aside className="lg:col-span-4 bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-6 space-y-5">
                  <h2 className="font-serif text-2xl font-semibold text-[#252821] pb-4 border-b border-[#DED6C6]">
                    Order Summary
                  </h2>

                  <div className="space-y-2">
                    <label htmlFor="promo-code" className="block text-xs font-semibold text-[#252821]">
                      Promo Code (Optional)
                    </label>
                    {promoCode ? (
                      <div className="flex items-center justify-between px-3.5 py-2.5 bg-[#EFF7F1] border border-[#C6E2CE] rounded-lg text-xs">
                        <span className="text-[#173F32]">
                          <strong>{promoCode}</strong> · {promoLabel}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            removePromoCode();
                            setPromoFeedback(null);
                          }}
                          aria-label="Remove promo code"
                          className="text-[#262D25] hover:text-[#252821] cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <form onSubmit={handleApplyPromo} className="flex gap-2">
                        <input
                          id="promo-code"
                          type="text"
                          value={codeInput}
                          onChange={(e) => setCodeInput(e.target.value)}
                          placeholder="Enter promo code"
                          className="flex-1 min-w-0 px-3 py-2 bg-[#F8F6F1] border border-[#DED6C6] rounded-lg text-sm focus:bg-white focus:border-[#173F32] focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="px-4 py-2 border border-[#173F32] text-[#173F32] rounded-lg text-xs font-semibold hover:bg-[#ECE4D5] transition-colors cursor-pointer"
                        >
                          Apply
                        </button>
                      </form>
                    )}
                    {promoFeedback && (
                      <p className={`text-xs ${promoFeedback.ok ? 'text-[#173F32]' : 'text-[#9E2A2B]'}`}>
                        {promoFeedback.message}
                      </p>
                    )}
                  </div>

                  <dl className="space-y-3 text-sm pt-2 border-t border-[#DED6C6]">
                    {volumeSavingsINR > 0 && (
                      <div className="flex justify-between text-[#173F32]">
                        <dt className="font-medium">Volume Tier Savings</dt>
                        <dd className="font-semibold tabular-nums">-{formatPrice(volumeSavingsINR)}</dd>
                      </div>
                    )}

                    <div className="flex justify-between">
                      <dt className="text-[#262D25]">Subtotal ({cartCount} {cartCount === 1 ? 'unit' : 'units'})</dt>
                      <dd className="font-medium text-[#252821] tabular-nums">
                        {formatPrice(subtotalINR)}
                      </dd>
                    </div>

                    {discountINR > 0 && (
                      <div className="flex justify-between text-[#173F32]">
                        <dt>Promo Discount ({promoCode})</dt>
                        <dd className="font-medium tabular-nums">-{formatPrice(discountINR)}</dd>
                      </div>
                    )}

                    <div className="flex justify-between">
                      <dt className="text-[#262D25]">Standard Shipping</dt>
                      <dd className="font-medium text-[#252821] tabular-nums text-right">
                        {region.isDomestic ? (
                          domesticShippingEstimate === 0 ? (
                            <span className="text-[#173F32] font-semibold">Free</span>
                          ) : (
                            formatPrice(domesticShippingEstimate)
                          )
                        ) : (
                          <span className="text-xs text-[#6B4C1A]">Quoted on Export</span>
                        )}
                      </dd>
                    </div>

                    <div className="pt-3 border-t border-[#DED6C6] flex justify-between items-baseline">
                      <dt className="font-semibold text-[#252821]">Estimated Total</dt>
                      <dd className="text-xl font-bold text-[#252821] tabular-nums">
                        {formatPrice(estimatedTotalINR)}
                      </dd>
                    </div>
                  </dl>

                  <p className="text-[11px] text-[#4A5248] leading-relaxed">
                    Final total, applicable taxes, and shipping are verified on the server during checkout. No account required.
                  </p>

                  <div className="space-y-3">
                    <button
                      type="button"
                      disabled={hasUnavailableCartItems || availableLineCount === 0}
                      onClick={handleProceedToCheckout}
                      className="w-full py-3.5 px-6 bg-[#173F32] text-white text-xs sm:text-sm font-semibold rounded-lg hover:bg-[#102B24] disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <span>Proceed to Guest Checkout</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                      className="w-full py-2.5 px-4 text-center text-xs font-medium text-[#262D25] hover:text-[#173F32] underline cursor-pointer"
                    >
                      Need a bulk wholesale quote instead?
                    </button>
                  </div>
                </aside>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Mobile Sticky Checkout Bar (sits cleanly above the 56px bottom navigation) */}
      {reconciledCartItems.length > 0 && (
        <div className="md:hidden fixed left-0 right-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-30 bg-white border-t border-[#DED6C6] px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.06)]">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] text-[#4A5248] font-medium">Estimated Total</p>
              <p className="text-lg font-bold text-[#141914] tabular-nums leading-tight">
                {formatPrice(estimatedTotalINR)}
              </p>
            </div>
            <button
              type="button"
              disabled={hasUnavailableCartItems || availableLineCount === 0}
              onClick={handleProceedToCheckout}
              className="px-5 py-3 bg-[#173F32] text-white text-xs font-bold rounded-lg hover:bg-[#102B24] disabled:opacity-50 flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <span>Checkout</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
