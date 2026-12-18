import { describe, expect, it } from 'vitest';
import {
  formatAttributesSnapshotEntries,
  formatCategoryAttributeEntries,
  getUnitOptionsForCategory,
  isValidSellingUnitForCategory,
  validateCategoryAttributesServer,
} from '../../src/config/categoryAttributes';
import { PRODUCTS } from '../fixtures/legacyProducts';
import {
  buildCartItemFromProduct,
  buildStableCartItemKey,
  mergeGuestCartItems,
  recalculateCartLine,
  reconcileCartWithCatalog,
} from '../../src/lib/cartUtils';

describe('category-specific attributes and unit validation', () => {
  it('exposes curated unit options per category and validates selling units', () => {
    expect(getUnitOptionsForCategory('rice')).toContain('25 kg bag');
    expect(getUnitOptionsForCategory('honey')).toContain('1 kg jar');

    expect(isValidSellingUnitForCategory('rice', '25 kg bag')).toEqual({
      ok: true,
      value: '25 kg bag',
    });
    expect(isValidSellingUnitForCategory('rice', '100 kg bag').ok).toBe(true);

    const invalidRiceUnit = isValidSellingUnitForCategory('rice', 'dozen');
    expect(invalidRiceUnit.ok).toBe(false);

    const invalidHwUnit = isValidSellingUnitForCategory('gate-hardware', '50 kg bag');
    expect(invalidHwUnit.ok).toBe(false);
  });

  it('validates categoryAttributes server-side against category schemas', () => {
    const validRice = validateCategoryAttributesServer('rice', {
      grainType: '1121 Steam Basmati',
      agingMonths: '12–18 Months Aged',
      packagingType: 'PP Woven Sack',
      exportGrade: true,
    });
    expect(validRice).toEqual({
      ok: true,
      attributes: {
        grainType: '1121 Steam Basmati',
        agingMonths: '12–18 Months Aged',
        packagingType: 'PP Woven Sack',
        exportGrade: true,
      },
    });

    const unknownKey = validateCategoryAttributesServer('rice', {
      unknownField: 'abc',
    });
    expect(unknownKey.ok).toBe(false);

    const invalidOption = validateCategoryAttributesServer('honey', {
      rawUnprocessed: 'maybe',
    });
    expect(invalidOption.ok).toBe(false);
  });

  it('formats category attributes and cart/order snapshots cleanly', () => {
    const formatted = formatCategoryAttributeEntries('rice', {
      grainType: '1121 Steam Basmati',
      exportGrade: true,
    });
    expect(formatted).toEqual([
      { key: 'grainType', label: 'Grain / Rice Variety', displayValue: '1121 Steam Basmati' },
      { key: 'exportGrade', label: 'Export Grade Suitable', displayValue: 'Yes' },
    ]);

    const snapshotEntries = formatAttributesSnapshotEntries({
      categorySlug: 'rice',
      sellingUnit: '25 kg bag',
      weightOrSize: '25 kg',
      grainType: '1121 Steam Basmati',
      exportGrade: true,
    });
    expect(snapshotEntries.map((e) => e.key)).toEqual(['grainType', 'exportGrade']);
  });
});

describe('cart keys, pricing recalculation, reconciliation, and guest merge', () => {
  const sampleProduct = PRODUCTS[0];
  const sampleVariant = sampleProduct.variants[0];

  it('builds deterministic cart keys and preserves category attributes snapshot', () => {
    expect(
      buildStableCartItemKey(sampleProduct.id, sampleVariant.id, {
        size: 'Large',
        color: 'Gold',
      }),
    ).toBe(`${sampleVariant.id}__sz-Large__clr-Gold`);

    const item = buildCartItemFromProduct(sampleProduct, sampleVariant, 5);
    expect(item.quantity).toBe(5);
    expect(item.volumeDiscountPercent).toBe(0);
    expect(item.unitPriceINR).toBe(sampleVariant.priceINR);
    expect(item.attributesSnapshot?.categorySlug).toBe(sampleProduct.category);
    expect(item.attributesSnapshot?.sellingUnit).toBe(sampleVariant.sellingUnit);

    const updated = recalculateCartLine(item, 1);
    expect(updated.quantity).toBe(1);
    expect(recalculateCartLine(item, 0).quantity).toBe(1);
  });

  it('reconciles price/stock changes and unpublished items against catalog', () => {
    const item = buildCartItemFromProduct(sampleProduct, sampleVariant, 2);
    const modifiedProduct = {
      ...sampleProduct,
      variants: [
        {
          ...sampleVariant,
          priceINR: sampleVariant.priceINR + 200,
        },
      ],
    };

    const reconciled = reconcileCartWithCatalog([item], [modifiedProduct]);
    expect(reconciled[0].isUnavailable).toBe(false);
    expect(reconciled[0].priceChanged).toBe(true);
    expect(reconciled[0].item.baseUnitPriceINR).toBe(sampleVariant.priceINR + 200);

    const draftReconciled = reconcileCartWithCatalog([item], [
      { ...sampleProduct, status: 'draft' },
    ]);
    expect(draftReconciled[0].isUnavailable).toBe(true);
  });

  it('merges guest and account carts without duplicate variant lines', () => {
    const itemA = buildCartItemFromProduct(sampleProduct, sampleVariant, 2);
    const itemB = buildCartItemFromProduct(sampleProduct, sampleVariant, 3);
    const merged = mergeGuestCartItems([itemA], [itemB], [sampleProduct]);
    expect(merged).toHaveLength(1);
    expect(merged[0].quantity).toBe(5);
  });
});
