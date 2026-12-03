import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.describe('MK Traders storefront smoke & accessibility', () => {
  test('homepage renders and passes critical axe accessibility check', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/MK Traders/i);
    await expect(page.getByRole('link', { name: /MK Traders/i }).first()).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();
    const seriousOrCritical = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    );
    expect(seriousOrCritical).toEqual([]);
  });

  test('shop catalog, product detail, and cart flow work cleanly', async ({ page }) => {
    await page.goto('/shop');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    await page.goto('/product/premium-basmati-rice-1121');
    await expect(page.getByRole('heading', { name: /Premium Basmati Rice/i })).toBeVisible();
    await expect(page.locator('text=Selling Unit')).toBeVisible();

    const addBtn = page.getByRole('button', { name: /add to cart/i }).first();
    await addBtn.click();

    await page.goto('/cart');
    await expect(
      page.getByRole('link', { name: /Premium Basmati Rice/i }).first(),
    ).toBeVisible();
  });

  test('contact page displays phone, WhatsApp link, and showroom map without mobile overflow', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/contact');

    await expect(page.locator('main a[href="tel:+918057384418"]').first()).toBeVisible();
    await expect(
      page.locator('main a[href="https://wa.me/918057384418"]').first(),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: /visit our showroom/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /get directions/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /open in google maps/i })).toBeVisible();

    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(hasHorizontalOverflow).toBe(false);

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();
    const critical = results.violations.filter((v) => v.impact === 'critical');
    expect(critical).toEqual([]);
  });

  test('unknown routes render custom 404 page cleanly', async ({ page }) => {
    const response = await page.goto('/nonexistent-route-smoke-check');
    expect(response?.status()).toBe(404);
  });
});
