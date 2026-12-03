import { getApplicableVolumeDiscount } from '../data/products';
import type { CartItem, Product, ProductVariant } from '../types/store';

export interface CartItemOptions {
  size?: string;
  color?: string;
}

export interface ReconciledCartItem {
  item: CartItem;
  baseVariantId: string;
  catalogProduct: Product | null;
  catalogVariant: ProductVariant | null;
  isUnavailable: boolean;
  unavailableReason: string | null;
  priceChanged: boolean;
  previousUnitPriceINR: number | null;
  stockAdjusted: boolean;
  maxAvailableQty: number;
}

/**
 * Generates a stable, deterministic cart line key based on product + variant + selected size/colour.
 * Ensures identical product-variant combinations never duplicate across cart adds or future account merges.
 */
export function buildStableCartItemKey(
  productId: string,
  variantId: string,
  options?: CartItemOptions,
): string {
  const baseVariant = variantId.split('__')[0].trim();
  const normalizedSize = options?.size?.trim() || '';
  const normalizedColor = options?.color?.trim() || '';
  return [
    baseVariant,
    normalizedSize ? `sz-${normalizedSize}` : '',
    normalizedColor ? `clr-${normalizedColor}` : '',
    !baseVariant.startsWith(productId) ? '' : '',
  ]
    .filter(Boolean)
    .join('__');
}

export function extractBaseVariantId(compositeVariantId: string): string {
  return (compositeVariantId || '').split('__')[0].trim();
}

export function isSameCartIdentity(a: Pick<CartItem, 'productId' | 'variantId'>, b: Pick<CartItem, 'productId' | 'variantId'>): boolean {
  return a.productId === b.productId && a.variantId === b.variantId;
}

export function buildCartItemFromProduct(
  product: Product,
  variant: ProductVariant,
  quantity?: number,
  options?: CartItemOptions,
): CartItem {
  const minQty = Math.max(1, variant.minOrderQty || 1);
  const maxQty =
    typeof product.stockQuantity === 'number' && product.stockQuantity > 0
      ? Math.max(minQty, Math.min(500, product.stockQuantity))
      : 500;
  const requestedQty = Math.min(maxQty, Math.max(minQty, quantity ?? minQty));
  const chosenSize = options?.size || product.sizes?.[0];
  const chosenColor = options?.color || product.colors?.[0]?.name;
  const compositeVariantId = buildStableCartItemKey(product.id, variant.id, {
    size: chosenSize,
    color: chosenColor,
  });

  const discountPct = getApplicableVolumeDiscount(variant.volumeDiscounts, requestedQty);
  const effectivePrice = Math.round(variant.priceINR * (1 - discountPct / 100));

  const primaryImg = product.images.find((i) => i.isPrimary) || product.images[0];
  const attributesSnapshot: Record<string, unknown> = {
    ...(product.categoryAttributes || {}),
    ...(variant.attributes || {}),
    categorySlug: product.category,
    sellingUnit: variant.sellingUnit,
    ...(variant.weightOrSize ? { weightOrSize: variant.weightOrSize } : {}),
    ...(chosenSize ? { size: chosenSize } : {}),
    ...(chosenColor ? { color: chosenColor } : {}),
  };

  return {
    productId: product.id,
    productSlug: product.slug,
    productName: product.name,
    categoryName: product.categoryName,
    imageSrc: primaryImg?.src || '',
    imageAlt: primaryImg?.alt || product.name,
    variantId: compositeVariantId,
    variantLabel: variant.label,
    sellingUnit: variant.sellingUnit,
    sku: variant.sku,
    selectedSize: chosenSize,
    selectedColor: chosenColor,
    baseUnitPriceINR: variant.priceINR,
    unitPriceINR: effectivePrice,
    volumeDiscountPercent: discountPct,
    minOrderQty: minQty,
    volumeDiscounts: variant.volumeDiscounts,
    quantity: requestedQty,
    attributesSnapshot,
  };
}

export function recalculateCartLine(
  item: CartItem,
  nextQuantity: number,
  maxStock = 500,
): CartItem {
  const minQty = Math.max(1, item.minOrderQty || 1);
  const safeMax = Math.max(minQty, Math.min(500, maxStock));
  const safeQty = Math.min(safeMax, Math.max(minQty, Math.floor(nextQuantity)));
  const discountPct = getApplicableVolumeDiscount(item.volumeDiscounts, safeQty);
  const effectivePrice = Math.round(item.baseUnitPriceINR * (1 - discountPct / 100));
  return {
    ...item,
    quantity: safeQty,
    volumeDiscountPercent: discountPct,
    unitPriceINR: effectivePrice,
  };
}

/**
 * Reconciles persisted cart items against the live product catalog:
 * - Flags removed, archived, draft, or out-of-stock items/variants
 * - Syncs updated prices, labels, images, MOQ, and volume discounts
 * - Caps quantity if available stock decreased
 */
export function reconcileCartWithCatalog(
  cartItems: CartItem[],
  catalogProducts: Product[],
): ReconciledCartItem[] {
  return cartItems.map((item) => {
    const baseVariantId = extractBaseVariantId(item.variantId);
    const catalogProduct = catalogProducts.find((p) => p.id === item.productId) || null;
    const catalogVariant =
      catalogProduct?.variants.find((v) => v.id === baseVariantId) || null;

    if (!catalogProduct) {
      return {
        item,
        baseVariantId,
        catalogProduct: null,
        catalogVariant: null,
        isUnavailable: true,
        unavailableReason: 'This product is no longer available in the catalog.',
        priceChanged: false,
        previousUnitPriceINR: null,
        stockAdjusted: false,
        maxAvailableQty: item.quantity,
      };
    }

    if ((catalogProduct.status || 'published') !== 'published') {
      return {
        item,
        baseVariantId,
        catalogProduct,
        catalogVariant,
        isUnavailable: true,
        unavailableReason: 'This product is currently unpublished.',
        priceChanged: false,
        previousUnitPriceINR: null,
        stockAdjusted: false,
        maxAvailableQty: 0,
      };
    }

    if (!catalogVariant) {
      return {
        item,
        baseVariantId,
        catalogProduct,
        catalogVariant: null,
        isUnavailable: true,
        unavailableReason: 'Selected pack/variant is no longer offered. Switch pack or remove.',
        priceChanged: false,
        previousUnitPriceINR: null,
        stockAdjusted: false,
        maxAvailableQty: 0,
      };
    }

    const outOfStock =
      catalogProduct.availability === 'out_of_stock' ||
      catalogVariant.inStock === false ||
      (typeof catalogProduct.stockQuantity === 'number' && catalogProduct.stockQuantity <= 0);

    const minQty = Math.max(1, catalogVariant.minOrderQty || 1);
    const maxAvailableQty =
      typeof catalogProduct.stockQuantity === 'number' && catalogProduct.stockQuantity > 0
        ? Math.min(500, catalogProduct.stockQuantity)
        : 500;

    const catalogPrimaryImg =
      catalogProduct.images.find((i) => i.isPrimary) || catalogProduct.images[0];

    if (outOfStock) {
      return {
        item: {
          ...item,
          productName: catalogProduct.name,
          productSlug: catalogProduct.slug,
          imageSrc: catalogPrimaryImg?.src || item.imageSrc,
          imageAlt: catalogPrimaryImg?.alt || catalogProduct.name,
        },
        baseVariantId,
        catalogProduct,
        catalogVariant,
        isUnavailable: true,
        unavailableReason: 'Currently out of stock. Switch pack option or remove before checkout.',
        priceChanged: false,
        previousUnitPriceINR: null,
        stockAdjusted: false,
        maxAvailableQty: 0,
      };
    }

    const effectiveQty = Math.min(maxAvailableQty, Math.max(minQty, item.quantity));
    const stockAdjusted = effectiveQty !== item.quantity;
    const discountPct = getApplicableVolumeDiscount(catalogVariant.volumeDiscounts, effectiveQty);
    const currentEffectivePrice = Math.round(catalogVariant.priceINR * (1 - discountPct / 100));
    const priceChanged =
      item.baseUnitPriceINR !== catalogVariant.priceINR ||
      item.unitPriceINR !== currentEffectivePrice;

    const syncedAttributesSnapshot: Record<string, unknown> = {
      ...(catalogProduct.categoryAttributes || {}),
      ...(catalogVariant.attributes || {}),
      ...(item.attributesSnapshot || {}),
      categorySlug: catalogProduct.category,
      sellingUnit: catalogVariant.sellingUnit,
      ...(catalogVariant.weightOrSize ? { weightOrSize: catalogVariant.weightOrSize } : {}),
      ...(item.selectedSize ? { size: item.selectedSize } : {}),
      ...(item.selectedColor ? { color: item.selectedColor } : {}),
    };

    const syncedItem: CartItem = {
      ...item,
      productName: catalogProduct.name,
      productSlug: catalogProduct.slug,
      categoryName: catalogProduct.categoryName,
      imageSrc: catalogPrimaryImg?.src || item.imageSrc,
      imageAlt: catalogPrimaryImg?.alt || catalogProduct.name,
      variantLabel: catalogVariant.label,
      sellingUnit: catalogVariant.sellingUnit,
      sku: catalogVariant.sku,
      baseUnitPriceINR: catalogVariant.priceINR,
      unitPriceINR: currentEffectivePrice,
      volumeDiscountPercent: discountPct,
      minOrderQty: minQty,
      volumeDiscounts: catalogVariant.volumeDiscounts,
      quantity: effectiveQty,
      attributesSnapshot: syncedAttributesSnapshot,
    };

    return {
      item: syncedItem,
      baseVariantId,
      catalogProduct,
      catalogVariant,
      isUnavailable: false,
      unavailableReason: null,
      priceChanged,
      previousUnitPriceINR: priceChanged ? item.unitPriceINR : null,
      stockAdjusted,
      maxAvailableQty,
    };
  });
}

/**
 * Deterministic guest-to-account cart merge architecture (ready for Phase D sign-in).
 * Merges matching product + variant (+ size/colour) lines by summing quantities without duplication.
 */
export function mergeGuestCartItems(
  accountItems: CartItem[],
  guestItems: CartItem[],
  catalogProducts: Product[],
): CartItem[] {
  const merged: CartItem[] = [...accountItems];

  for (const guestItem of guestItems) {
    const existingIdx = merged.findIndex((m) => isSameCartIdentity(m, guestItem));
    if (existingIdx >= 0) {
      const existing = merged[existingIdx];
      merged[existingIdx] = recalculateCartLine(existing, existing.quantity + guestItem.quantity);
    } else {
      merged.push(guestItem);
    }
  }

  return reconcileCartWithCatalog(merged, catalogProducts).map((r) => r.item);
}
