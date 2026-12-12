import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getUnitOptionsForCategory,
  isValidSellingUnitForCategory,
} from '../../src/config/categoryAttributes';
import {
  IMAGE_SLOT_LABELS,
  MAX_IMAGES_HELPER_TEXT,
  MAX_PRODUCT_IMAGES,
  isSafeHttpOrRelativeImageUrl,
  normalizeSlotsToGalleryImages,
  productImagesToSlots,
  validateProductImageFile,
} from '../../src/lib/imageOptimization';
import { runtimeState } from '../../worker/lib/state';
import { MAX_PRODUCT_IMAGES as SERVER_MAX_PRODUCT_IMAGES, handleProductRoutes } from '../../worker/modules/products';
import type { Env } from '../../worker/types';

function makeFakeJwt(sub: string, email: string, aal: 'aal1' | 'aal2' = 'aal2'): string {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    sub,
    email,
    aal,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.signature`;
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    SUPABASE_URL: 'https://test-project.supabase.co',
    SUPABASE_ANON_KEY: 'test-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    R2_PUBLIC_BASE_URL: 'https://media.mktraders.in',
    ...overrides,
  } as Env;
}

function makeDevInMemoryEnv(overrides: Partial<Env> = {}): Env {
  // Without SUPABASE_URL, worker uses in-memory runtimeState + dev session tokens
  return {
    APP_ENV: 'development',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    R2_PUBLIC_BASE_URL: 'https://media.mktraders.in',
    ...overrides,
  } as Env;
}

function mockSupabaseAdminFetch(options: {
  role?: 'admin' | 'super_admin' | 'customer';
  isStaff?: boolean;
  productsDb?: Map<string, Record<string, unknown>>;
} = {}) {
  const role = options.role ?? 'admin';
  const isStaff = options.isStaff ?? role !== 'customer';
  const productsDb = options.productsDb ?? new Map<string, Record<string, unknown>>();

  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    const method = (init?.method || 'GET').toUpperCase();

    if (url.endsWith('/auth/v1/user')) {
      return new Response(
        JSON.stringify({ id: 'user-owner-1', email: 'owner@mktraders.in' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.includes('/rest/v1/user_roles')) {
      return new Response(JSON.stringify([{ role, is_staff: isStaff }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('/rest/v1/rpc/sync_product_images_atomic')) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('/rest/v1/products') && method === 'POST') {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.id) {
        productsDb.set(String(body.id), body);
      }
      return new Response('', { status: 201 });
    }

    if (url.includes('/rest/v1/products') && method === 'DELETE') {
      const match = url.match(/id=eq\.([^&]+)/);
      if (match) {
        productsDb.delete(decodeURIComponent(match[1]));
      }
      return new Response('', { status: 204 });
    }

    if (url.includes('/rest/v1/products') && method === 'GET') {
      const idMatch = url.match(/id=eq\.([^&]+)/);
      if (idMatch) {
        const found = productsDb.get(decodeURIComponent(idMatch[1]));
        return new Response(JSON.stringify(found ? [found] : []), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(Array.from(productsDb.values())), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('/rest/v1/product_images')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('/rest/v1/admin_audit_logs')) {
      return new Response('', { status: 201 });
    }

    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

function buildProductPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: `test-prod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: 'Sharbati Golden Rice',
    category: 'rice',
    categoryName: 'Rice & Grains',
    description: 'Fragrant long-grain rice sourced directly from Punjab mills.',
    availability: 'in_stock',
    status: 'published',
    bestseller: true,
    images: [
      {
        src: 'https://media.mktraders.in/products/sharbati-1.webp',
        alt: 'Sharbati Golden Rice',
        caption: 'Main Product Image',
        isPrimary: true,
        sortOrder: 0,
      },
    ],
    variants: [
      {
        id: 'var-1',
        label: 'kg',
        sellingUnit: 'kg',
        weightOrSize: 'kg',
        priceINR: 145,
        sku: 'MK-SHARBATI-1',
        inStock: true,
        minOrderQty: 1,
      },
    ],
    ...overrides,
  };
}

describe('Simplified Admin Product Listing & 3-Image Limit Workflow', () => {
  const initialProductIds = new Set(runtimeState.products.map((p) => String(p.id)));
  const createdIds: string[] = [];

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // Clean up any products created in runtimeState during this test
    for (let i = runtimeState.products.length - 1; i >= 0; i -= 1) {
      const id = String(runtimeState.products[i].id || '');
      if (createdIds.includes(id) || !initialProductIds.has(id)) {
        runtimeState.products.splice(i, 1);
      }
    }
    for (const id of createdIds) {
      runtimeState.productImages.delete(id);
    }
    createdIds.length = 0;
  });

  describe('1. Product creation with 1, 2, and 3 images + rejection of 4th image', () => {
    it('allows an admin to create a product with 1, 2, or 3 images and automatically makes slot 1 primary', async () => {
      const env = makeEnv();
      const adminToken = makeFakeJwt('user-owner-1', 'owner@mktraders.in', 'aal2');
      mockSupabaseAdminFetch({ role: 'admin', isStaff: true });

      expect(SERVER_MAX_PRODUCT_IMAGES).toBe(3);
      expect(MAX_PRODUCT_IMAGES).toBe(3);

      for (const count of [1, 2, 3]) {
        const images = Array.from({ length: count }, (_, idx) => ({
          src: `https://media.mktraders.in/products/rice-photo-${count}-${idx + 1}.webp`,
          alt: `Rice photo ${idx + 1}`,
          caption: IMAGE_SLOT_LABELS[idx],
        }));

        const payload = buildProductPayload({
          id: `test-create-${count}-imgs`,
          name: `Test Basmati ${count} Photos`,
          images,
        });
        createdIds.push(payload.id);

        const req = new Request('https://mktraders.in/api/admin/products', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });

        const res = await handleProductRoutes(req, env, '/api/admin/products');
        expect(res).not.toBeNull();
        expect(res!.status).toBe(201);
        const body = (await res!.json()) as {
          ok: boolean;
          product: { id: string; images: Array<{ isPrimary: boolean; sortOrder: number; src: string }> };
        };
        expect(body.ok).toBe(true);
        expect(body.product.images).toHaveLength(count);
        expect(body.product.images[0].isPrimary).toBe(true);
        expect(body.product.images[0].sortOrder).toBe(0);
        for (let i = 1; i < count; i += 1) {
          expect(body.product.images[i].isPrimary).toBe(false);
          expect(body.product.images[i].sortOrder).toBe(i);
        }
      }
    });

    it('rejects saving a 4th image on both POST and PUT with a clear plain-language error', async () => {
      const env = makeEnv();
      const adminToken = makeFakeJwt('user-owner-1', 'owner@mktraders.in', 'aal2');
      mockSupabaseAdminFetch({ role: 'admin', isStaff: true });

      const fourImages = [
        { src: 'https://media.mktraders.in/products/img-1.webp', alt: 'Photo 1' },
        { src: 'https://media.mktraders.in/products/img-2.webp', alt: 'Photo 2' },
        { src: 'https://media.mktraders.in/products/img-3.webp', alt: 'Photo 3' },
        { src: 'https://media.mktraders.in/products/img-4.webp', alt: 'Photo 4' },
      ];

      const createReq = new Request('https://mktraders.in/api/admin/products', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(buildProductPayload({ id: 'test-four-imgs', images: fourImages })),
      });
      const createRes = await handleProductRoutes(createReq, env, '/api/admin/products');
      expect(createRes!.status).toBe(400);
      const createBody = (await createRes!.json()) as { error: string; code: string };
      expect(createBody.code).toBe('INVALID_PRODUCT');
      expect(createBody.error).toBe('You can upload up to 3 images per product.');

      const updateReq = new Request('https://mktraders.in/api/admin/products/test-four-imgs', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(buildProductPayload({ id: 'test-four-imgs', images: fourImages })),
      });
      const updateRes = await handleProductRoutes(
        updateReq,
        env,
        '/api/admin/products/test-four-imgs',
      );
      expect(updateRes!.status).toBe(400);
      const updateBody = (await updateRes!.json()) as { error: string; code: string };
      expect(updateBody.code).toBe('INVALID_PRODUCT');
      expect(updateBody.error).toBe('You can upload up to 3 images per product.');
    });
  });

  describe('2. Editing existing product, replacing images, and R2 orphan cleanup', () => {
    it('updates an existing product without creating duplicates and deletes replaced R2 images', async () => {
      const deletedR2Keys: string[] = [];
      const mockBucket = {
        delete: vi.fn(async (key: string) => {
          deletedR2Keys.push(key);
        }),
      } as unknown as Env['MEDIA_BUCKET'];

      const env = makeEnv({ MEDIA_BUCKET: mockBucket });
      const adminToken = makeFakeJwt('user-owner-1', 'owner@mktraders.in', 'aal2');
      mockSupabaseAdminFetch({ role: 'admin', isStaff: true });

      const productId = 'test-edit-replace-img';
      createdIds.push(productId);

      // Step 1: Create initial product with 2 R2 images
      const createRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/admin/products', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(
            buildProductPayload({
              id: productId,
              name: 'Pure Himalayan Honey',
              category: 'honey',
              categoryName: 'Honey',
              variants: [
                {
                  id: 'var-h-1',
                  label: 'litre',
                  sellingUnit: 'litre',
                  weightOrSize: 'litre',
                  priceINR: 720,
                  sku: 'MK-HONEY-1L',
                  inStock: true,
                  minOrderQty: 1,
                },
              ],
              images: [
                {
                  src: 'https://media.mktraders.in/products/old-main-honey.webp',
                  objectKey: 'products/old-main-honey.webp',
                  alt: 'Old Honey Photo',
                  isPrimary: true,
                },
                {
                  src: 'https://media.mktraders.in/products/keep-side-honey.webp',
                  objectKey: 'products/keep-side-honey.webp',
                  alt: 'Side Honey Photo',
                  isPrimary: false,
                },
              ],
            }),
          ),
        }),
        env,
        '/api/admin/products',
      );
      expect(createRes!.status).toBe(201);

      // Step 2: Edit product and replace Main Product Image
      const updateRes = await handleProductRoutes(
        new Request(`https://mktraders.in/api/admin/products/${productId}`, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(
            buildProductPayload({
              id: productId,
              name: 'Pure Himalayan Forest Honey',
              category: 'honey',
              categoryName: 'Honey',
              availability: 'bulk_enquiry',
              variants: [
                {
                  id: 'var-h-1',
                  label: 'drum',
                  sellingUnit: 'drum',
                  weightOrSize: 'drum',
                  priceINR: 15500,
                  sku: 'MK-HONEY-1L',
                  inStock: true,
                  minOrderQty: 1,
                },
              ],
              images: [
                {
                  src: 'https://media.mktraders.in/products/new-main-honey.webp',
                  objectKey: 'products/new-main-honey.webp',
                  alt: 'New Honey Photo',
                  isPrimary: true,
                },
                {
                  src: 'https://media.mktraders.in/products/keep-side-honey.webp',
                  objectKey: 'products/keep-side-honey.webp',
                  alt: 'Side Honey Photo',
                  isPrimary: false,
                },
              ],
            }),
          ),
        }),
        env,
        `/api/admin/products/${productId}`,
      );
      expect(updateRes!.status).toBe(200);
      const updatedBody = (await updateRes!.json()) as {
        ok: boolean;
        product: { id: string; name: string; availability: string; images: Array<{ src: string }> };
      };
      expect(updatedBody.ok).toBe(true);
      expect(updatedBody.product.id).toBe(productId);
      expect(updatedBody.product.name).toBe('Pure Himalayan Forest Honey');
      expect(updatedBody.product.availability).toBe('bulk_enquiry');
      expect(updatedBody.product.images[0].src).toBe(
        'https://media.mktraders.in/products/new-main-honey.webp',
      );

      // Confirm no duplicate product record exists
      const matches = runtimeState.products.filter((p) => String(p.id) === productId);
      expect(matches).toHaveLength(1);

      // Confirm replaced R2 image key was cleaned up while kept key was NOT deleted
      expect(deletedR2Keys).toContain('products/old-main-honey.webp');
      expect(deletedR2Keys).not.toContain('products/keep-side-honey.webp');
    });
  });

  describe('3. Draft vs Published visibility on the public storefront', () => {
    it('hides draft products from GET /api/products and exposes them once published', async () => {
      const env = makeEnv();
      const adminToken = makeFakeJwt('user-owner-1', 'owner@mktraders.in', 'aal2');
      mockSupabaseAdminFetch({ role: 'admin', isStaff: true });

      const draftId = 'test-draft-then-publish';
      createdIds.push(draftId);

      // Create as Draft
      const draftPayload = buildProductPayload({
        id: draftId,
        name: 'Handcrafted Brass Kalash',
        category: 'copper-brass',
        categoryName: 'Copper & Brass',
        status: 'draft',
        variants: [
          {
            id: 'var-b-1',
            label: 'set',
            sellingUnit: 'set',
            weightOrSize: 'set',
            priceINR: 1890,
            sku: 'MK-KALASH-1',
            inStock: true,
            minOrderQty: 1,
          },
        ],
      });

      const createDraftRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/admin/products', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(draftPayload),
        }),
        env,
        '/api/admin/products',
      );
      expect(createDraftRes!.status).toBe(201);

      // Verify draft is hidden from public catalog (in-memory dev catalog pool)
      const publicEnv = makeDevInMemoryEnv();
      const publicBeforeRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/products?category=copper-brass', { method: 'GET' }),
        publicEnv,
        '/api/products',
      );
      expect(publicBeforeRes!.status).toBe(200);
      const beforeBody = (await publicBeforeRes!.json()) as {
        products: Array<{ id: string; name: string }>;
      };
      expect(beforeBody.products.some((p) => p.id === draftId)).toBe(false);

      // Publish the product via PUT
      const publishRes = await handleProductRoutes(
        new Request(`https://mktraders.in/api/admin/products/${draftId}`, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ...draftPayload, status: 'published' }),
        }),
        env,
        `/api/admin/products/${draftId}`,
      );
      expect(publishRes!.status).toBe(200);

      // Verify published product now appears on public storefront
      const publicAfterRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/products?category=copper-brass', { method: 'GET' }),
        publicEnv,
        '/api/products',
      );
      expect(publicAfterRes!.status).toBe(200);
      const afterBody = (await publicAfterRes!.json()) as {
        products: Array<{
          id: string;
          name: string;
          status: string;
          images: Array<{ isPrimary: boolean; src: string }>;
          variants: Array<{ priceINR: number; sellingUnit: string }>;
        }>;
      };
      const published = afterBody.products.find((p) => p.id === draftId);
      expect(published).toBeDefined();
      expect(published!.name).toBe('Handcrafted Brass Kalash');
      expect(published!.status).toBe('published');
      expect(published!.images[0].isPrimary).toBe(true);
      expect(published!.variants[0].priceINR).toBe(1890);
      expect(published!.variants[0].sellingUnit).toBe('set');
    });
  });

  describe('4. Unauthorized access protection (unauthenticated & non-admin customers)', () => {
    it('blocks unauthenticated requests from creating, editing, or deleting products', async () => {
      const env = makeEnv();
      const payload = buildProductPayload({ id: 'test-unauth-prod' });

      const createRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/admin/products', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        env,
        '/api/admin/products',
      );
      expect(createRes!.status).toBe(401);

      const editRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/admin/products/test-unauth-prod', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        env,
        '/api/admin/products/test-unauth-prod',
      );
      expect(editRes!.status).toBe(401);

      const deleteRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/admin/products/test-unauth-prod', {
          method: 'DELETE',
        }),
        env,
        '/api/admin/products/test-unauth-prod',
      );
      expect(deleteRes!.status).toBe(401);
    });

    it('blocks signed-in non-admin customers with 403 ADMIN_ACCESS_REQUIRED on create, edit, and delete', async () => {
      const env = makeEnv();
      const customerToken = makeFakeJwt('cust-user-9', 'customer@example.com', 'aal2');
      mockSupabaseAdminFetch({ role: 'customer', isStaff: false });

      const payload = buildProductPayload({ id: 'test-cust-blocked' });

      const createRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/admin/products', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${customerToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        }),
        env,
        '/api/admin/products',
      );
      expect(createRes!.status).toBe(403);
      expect(((await createRes!.json()) as { code: string }).code).toBe('ADMIN_ACCESS_REQUIRED');

      const editRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/admin/products/test-cust-blocked', {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${customerToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        }),
        env,
        '/api/admin/products/test-cust-blocked',
      );
      expect(editRes!.status).toBe(403);

      const deleteRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/admin/products/test-cust-blocked', {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${customerToken}` },
        }),
        env,
        '/api/admin/products/test-cust-blocked',
      );
      expect(deleteRes!.status).toBe(403);
    });
  });

  describe('5. Client image validation, 3-slot helpers, and owner-friendly units', () => {
    it('accepts JPG, JPEG, PNG, and WebP files under 8 MB and rejects unsupported or oversized files', () => {
      expect(validateProductImageFile({ name: 'rice.jpg', type: 'image/jpeg', size: 150_000 }).ok).toBe(true);
      expect(validateProductImageFile({ name: 'honey.jpeg', type: 'image/jpeg', size: 500_000 }).ok).toBe(true);
      expect(validateProductImageFile({ name: 'spice.png', type: 'image/png', size: 2_000_000 }).ok).toBe(true);
      expect(validateProductImageFile({ name: 'brass.webp', type: 'image/webp', size: 900_000 }).ok).toBe(true);

      const badType = validateProductImageFile({
        name: 'catalog.pdf',
        type: 'application/pdf',
        size: 100_000,
      });
      expect(badType.ok).toBe(false);

      const tooLarge = validateProductImageFile({
        name: 'huge.jpg',
        type: 'image/jpeg',
        size: 9 * 1024 * 1024,
      });
      expect(tooLarge.ok).toBe(false);

      expect(isSafeHttpOrRelativeImageUrl('https://media.mktraders.in/a.webp')).toBe(true);
      expect(isSafeHttpOrRelativeImageUrl('/images/rice.jpg')).toBe(true);
      expect(isSafeHttpOrRelativeImageUrl('javascript:alert(1)')).toBe(false);
    });

    it('normalizes 3 image slots so the first remaining image is always primary and caps at 3', () => {
      const normalized = normalizeSlotsToGalleryImages(
        [
          null,
          { src: '/images/two.jpg', alt: 'Two', caption: 'Two', isPrimary: false },
          { src: '/images/three.jpg', alt: 'Three', caption: 'Three', isPrimary: false },
          { src: '/images/four.jpg', alt: 'Four', caption: 'Four', isPrimary: false },
        ],
        'Test Product',
      );
      expect(normalized).toHaveLength(2);
      expect(normalized[0].src).toBe('/images/two.jpg');
      expect(normalized[0].isPrimary).toBe(true);
      expect(normalized[0].sortOrder).toBe(0);
      expect(normalized[1].isPrimary).toBe(false);

      const slots = productImagesToSlots([
        { src: '/images/a.jpg', alt: 'A', caption: 'A', isPrimary: false },
        { src: '/images/b.jpg', alt: 'B', caption: 'B', isPrimary: true },
        { src: '/images/c.jpg', alt: 'C', caption: 'C', isPrimary: false },
        { src: '/images/d.jpg', alt: 'D', caption: 'D', isPrimary: false },
      ]);
      expect(slots[0]?.src).toBe('/images/b.jpg');
      expect(slots[1]?.src).toBe('/images/a.jpg');
      expect(slots[2]?.src).toBe('/images/c.jpg');
    });

    it('supports owner-friendly units (kg, gram, litre, piece, set, packet, drum, tonne) while rejecting mismatched units', () => {
      expect(getUnitOptionsForCategory('rice')).toEqual(
        expect.arrayContaining(['kg', 'gram', 'packet', 'tonne', '25 kg bag']),
      );
      expect(getUnitOptionsForCategory('honey')).toEqual(
        expect.arrayContaining(['kg', 'gram', 'litre', 'drum', '1 kg jar']),
      );
      expect(getUnitOptionsForCategory('clothing')).toEqual(
        expect.arrayContaining(['piece', 'set', 'packet']),
      );
      expect(getUnitOptionsForCategory('copper-brass')).toEqual(
        expect.arrayContaining(['piece', 'set', 'kg']),
      );
      expect(getUnitOptionsForCategory('gate-hardware')).toEqual(
        expect.arrayContaining(['piece', 'pair', 'set']),
      );

      expect(isValidSellingUnitForCategory('rice', 'kg').ok).toBe(true);
      expect(isValidSellingUnitForCategory('honey', 'litre').ok).toBe(true);
      expect(isValidSellingUnitForCategory('spices-masala', '250 g packet').ok).toBe(true);
      expect(isValidSellingUnitForCategory('rice', 'dozen').ok).toBe(false);
      expect(isValidSellingUnitForCategory('gate-hardware', '50 kg bag').ok).toBe(false);
    });
  });

  describe('6. Simplified Admin UI structure & non-technical cleanliness checks', () => {
    it('renders the 3 labelled image slots, helper text, 9 fields, and clear Draft/Publish/Cancel actions', () => {
      const formSource = readFileSync(
        path.resolve(process.cwd(), 'src/components/admin/SimpleProductForm.tsx'),
        'utf8',
      );
      const listSource = readFileSync(
        path.resolve(process.cwd(), 'src/components/admin/SimpleProductList.tsx'),
        'utf8',
      );
      const adminPageSource = readFileSync(
        path.resolve(process.cwd(), 'src/views/AdminPage.tsx'),
        'utf8',
      );

      expect(IMAGE_SLOT_LABELS).toEqual([
        'Main Product Image',
        'Additional Image 2',
        'Additional Image 3',
      ]);
      expect(MAX_IMAGES_HELPER_TEXT).toBe('You can upload up to 3 images per product.');

      // Exact ordered labels in SimpleProductForm
      expect(formSource).toContain('1. Product Name');
      expect(formSource).toContain('2. Product Category');
      expect(formSource).toContain('3. Product Description');
      expect(formSource).toContain('4. Product Images');
      expect(formSource).toContain('5. Price');
      expect(formSource).toContain('6. Unit');
      expect(formSource).toContain('7. Stock / Availability');
      expect(formSource).toContain('8. Featured Product');
      expect(formSource).toContain('9. Product Status');
      expect(formSource).toContain('Save as Draft');
      expect(formSource).toContain('Publish Product');
      expect(formSource).toContain('Made to Order');

      // Clean product list & delete confirmation dialog
      expect(listSource).toContain('Add New Product');
      expect(listSource).toContain('Delete Product?');
      expect(listSource).toContain('Yes, Delete Product');
      expect(listSource).toContain('All Statuses');

      // Security regression guard: AdminPage must never reintroduce base64 fallback or legacy direct login
      expect(adminPageSource).not.toContain('compressImageFileToDataUrl');
      expect(adminPageSource).not.toContain('handleSupabaseAdminLogin');
    });
  });
});
