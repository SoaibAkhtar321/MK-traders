'use client';

import Link from 'next/link';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertTriangle, Minus, Plus, ShoppingBag, Trash2, X } from 'lucide-react';
import { BUSINESS_CONFIG } from '../config/business';
import { formatAttributesSnapshotEntries } from '../config/categoryAttributes';
import { useStore } from '../context/StoreContext';
import { EASE_EDITORIAL } from './MotionPrimitives';
import { ResilientImage } from './ResilientImage';

export function CartDrawer() {
  const {
    reconciledCartItems,
    hasUnavailableCartItems,
    cartCount,
    subtotalINR,
    volumeSavingsINR,
    region,
    isCartDrawerOpen,
    closeCartDrawer,
    updateQuantity,
    removeItem,
    formatPrice,
  } = useStore();
  const prefersReduced = useReducedMotion();

  const remainingForFreeShipping = Math.max(
    0,
    BUSINESS_CONFIG.domesticShipping.freeThresholdINR - subtotalINR,
  );

  return (
    <AnimatePresence>
      {isCartDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="Shopping Cart"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 bg-[#102B24]/60 backdrop-blur-[2px]"
            onClick={closeCartDrawer}
            aria-hidden="true"
          />

          <motion.div
            initial={prefersReduced ? { opacity: 0 } : { x: '100%' }}
            animate={prefersReduced ? { opacity: 1 } : { x: 0 }}
            exit={prefersReduced ? { opacity: 0 } : { x: '100%' }}
            transition={{ duration: 0.32, ease: EASE_EDITORIAL }}
            className="relative z-10 w-full max-w-md bg-[#F6F1E7] h-full flex flex-col border-l border-[#DED6C6]"
          >
            <div className="flex items-center justify-between px-5 sm:px-6 py-4 sm:py-5 border-b border-[#C4A46A]/25 bg-[#102B24] text-[#F6F1E7]">
              <div className="flex items-center gap-2.5">
                <ShoppingBag className="w-4 h-4 text-[#F0D89B]" />
                <h2 className="font-serif text-xl sm:text-2xl font-semibold text-white">
                  Shopping Cart ({cartCount})
                </h2>
              </div>
              <button
                type="button"
                onClick={closeCartDrawer}
                aria-label="Close shopping cart"
                className="p-2 text-[#F8F5EE] hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {reconciledCartItems.length > 0 && (
              <div className="px-5 sm:px-6 py-3 bg-[#ECE4D5] border-b border-[#DED6C6] text-xs text-[#252821]">
                {region.isDomestic ? (
                  remainingForFreeShipping > 0 ? (
                    <span>
                      Add <strong className="tabular-nums">{formatPrice(remainingForFreeShipping)}</strong> more for free standard domestic shipping.
                    </span>
                  ) : (
                    <span className="font-medium text-[#173F32]">
                      Eligible for free standard domestic shipping.
                    </span>
                  )
                ) : (
                  <span>
                    Display currency: <strong>{region.currency}</strong> ({region.countryName}). Export freight is quoted separately.
                  </span>
                )}
              </div>
            )}

            <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 sm:py-5">
              {reconciledCartItems.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center py-12">
                  <ShoppingBag className="w-10 h-10 text-[#C4A46A] mb-4" strokeWidth={1.3} />
                  <p className="font-serif text-2xl text-[#252821] mb-2">Your cart is empty</p>
                  <p className="text-sm text-[#262D25] max-w-xs mb-6">
                    Explore rice, natural honey, spices &amp; masala, clothing, copper &amp; brass utensils, and gate hardware.
                  </p>
                  <div className="flex flex-col gap-2.5 w-full max-w-[240px]">
                    <Link
                      href="/shop"
                      onClick={closeCartDrawer}
                      className="px-6 py-3 bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] transition-colors whitespace-nowrap rounded-lg"
                    >
                      Continue Shopping
                    </Link>
                    <Link
                      href="/categories"
                      onClick={closeCartDrawer}
                      className="px-6 py-3 border border-[#173F32] text-[#173F32] text-xs font-semibold hover:bg-[#ECE4D5] transition-colors whitespace-nowrap rounded-lg"
                    >
                      Browse Categories
                    </Link>
                  </div>
                </div>
              ) : (
                <ul className="divide-y divide-[#DED6C6]">
                  {reconciledCartItems.map((entry) => {
                    const { item, isUnavailable, unavailableReason, priceChanged, maxAvailableQty } = entry;
                    const minQty = item.minOrderQty || 1;
                    return (
                      <li
                        key={`${item.productId}-${item.variantId}`}
                        className={`py-4 flex gap-3.5 ${isUnavailable ? 'opacity-75' : ''}`}
                      >
                        <Link
                          href={`/product/${item.productSlug}`}
                          onClick={closeCartDrawer}
                          className="w-20 h-20 shrink-0 bg-[#ECE4D5] border border-[#DED6C6] rounded-lg overflow-hidden"
                        >
                          <ResilientImage
                            src={item.imageSrc}
                            alt={item.imageAlt}
                            className="w-full h-full object-cover"
                          />
                        </Link>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <Link
                              href={`/product/${item.productSlug}`}
                              onClick={closeCartDrawer}
                              className="font-serif text-base sm:text-lg font-semibold text-[#252821] hover:text-[#173F32] leading-tight line-clamp-2"
                            >
                              {item.productName}
                            </Link>
                            <button
                              type="button"
                              onClick={() => removeItem(item.variantId)}
                              aria-label={`Remove ${item.productName}`}
                              className="text-[#262D25] hover:text-[#9E2A2B] p-1 cursor-pointer shrink-0"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>

                          <p className="text-xs text-[#262D25] mt-0.5">
                            {item.variantLabel}
                            {item.selectedSize ? ` · Size ${item.selectedSize}` : ''}
                            {item.selectedColor ? ` · ${item.selectedColor}` : ''} · {formatPrice(item.unitPriceINR)} / {item.sellingUnit}
                          </p>
                          {formatAttributesSnapshotEntries(item.attributesSnapshot).length > 0 && (
                            <p className="text-[11px] text-[#4A5248] mt-0.5 line-clamp-2">
                              {formatAttributesSnapshotEntries(item.attributesSnapshot)
                                .slice(0, 4)
                                .map((a) => `${a.label}: ${a.displayValue}`)
                                .join(' · ')}
                            </p>
                          )}

                          {isUnavailable && unavailableReason && (
                            <p className="text-[11px] font-semibold text-[#9E2A2B] mt-1 flex items-center gap-1">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              <span>{unavailableReason}</span>
                            </p>
                          )}

                          {!isUnavailable && priceChanged && (
                            <p className="text-[11px] font-semibold text-[#8A5A00] mt-1">
                              Price updated to latest catalog rate.
                            </p>
                          )}

                          {!isUnavailable && item.volumeDiscountPercent > 0 && (
                            <p className="text-[11px] font-semibold text-[#173F32] mt-0.5">
                              {item.volumeDiscountPercent}% volume tier applied
                            </p>
                          )}

                          <div className="mt-3 flex items-center justify-between gap-2">
                            {!isUnavailable ? (
                              <div className="inline-flex items-center border border-[#DED6C6] bg-white rounded-md overflow-hidden">
                                <button
                                  type="button"
                                  onClick={() =>
                                    item.quantity <= minQty
                                      ? removeItem(item.variantId)
                                      : updateQuantity(item.variantId, item.quantity - 1)
                                  }
                                  aria-label="Decrease quantity"
                                  className="w-8 h-8 flex items-center justify-center text-[#252821] hover:bg-[#ECE4D5] cursor-pointer"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                                <span className="w-9 text-center text-xs font-semibold tabular-nums">
                                  {item.quantity}
                                </span>
                                <button
                                  type="button"
                                  disabled={item.quantity >= maxAvailableQty}
                                  onClick={() => updateQuantity(item.variantId, item.quantity + 1)}
                                  aria-label="Increase quantity"
                                  className="w-8 h-8 flex items-center justify-center text-[#252821] hover:bg-[#ECE4D5] disabled:opacity-40 cursor-pointer"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <span className="text-[11px] font-bold uppercase text-[#9E2A2B]">
                                Unavailable
                              </span>
                            )}

                            <span className="text-sm font-semibold text-[#252821] tabular-nums">
                              {isUnavailable ? '—' : formatPrice(item.unitPriceINR * item.quantity)}
                            </span>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {reconciledCartItems.length > 0 && (
              <div className="p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-6 border-t border-[#DED6C6] bg-white space-y-3.5">
                {hasUnavailableCartItems && (
                  <p className="text-xs font-semibold text-[#9E2A2B] bg-[#FDF2F2] border border-[#F2C6C6] rounded-lg px-3 py-2">
                    Remove or update unavailable items in your cart before checkout.
                  </p>
                )}
                {volumeSavingsINR > 0 && (
                  <div className="flex items-center justify-between text-xs text-[#173F32] font-semibold">
                    <span>Volume Tier Savings</span>
                    <span className="tabular-nums">-{formatPrice(volumeSavingsINR)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#262D25]">Subtotal</span>
                  <span className="text-lg font-bold text-[#252821] tabular-nums">
                    {formatPrice(subtotalINR)}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Link
                    href="/cart"
                    onClick={closeCartDrawer}
                    className="py-3 px-4 text-center text-xs font-semibold border border-[#173F32] text-[#173F32] hover:bg-[#ECE4D5] transition-colors whitespace-nowrap rounded-lg"
                  >
                    View Cart
                  </Link>
                  <Link
                    href={hasUnavailableCartItems ? '/cart' : '/checkout'}
                    onClick={closeCartDrawer}
                    className="py-3 px-4 text-center text-xs font-semibold bg-[#173F32] text-white hover:bg-[#102B24] transition-colors whitespace-nowrap rounded-lg"
                  >
                    {hasUnavailableCartItems ? 'Review Cart' : 'Checkout'}
                  </Link>
                </div>
              </div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
