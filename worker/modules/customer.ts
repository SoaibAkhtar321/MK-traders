import {
  LEGAL_POLICY_VERSION,
  VALID_CONSENT_SOURCES,
  type ConsentSource,
} from '../../src/config/legal';
import { randomHex, sha256Hex, timingSafeEqualString } from '../lib/crypto';
import { assertProductionPersistence } from '../lib/env';
import { jsonError, jsonResponse, parseJsonBody, safeDecodeURIComponent } from '../lib/http';
import { enforceRateLimit } from '../lib/rateLimit';
import {
  buildCustomerConsentSummary,
  getPersistedCustomerCart,
  isSupabaseConfigured,
  listCustomerConsents,
  recordAuditLog,
  recordCustomerConsent,
  runtimeState,
  savePersistedCustomerCart,
  supabaseAdminFetch,
  upsertRuntimeOrder,
} from '../lib/state';
import type { Env } from '../types';
import { requireCustomer } from './auth';

const INDIA_PIN_REGEX = /^[1-9][0-9]{5}$/;
const INDIA_MOBILE_REGEX = /^[6-9][0-9]{9}$/;

function normalizePhoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

function stripSensitiveOrderFields(order: Record<string, unknown>): Record<string, unknown> {
  const clone = { ...order };
  delete clone.guestAccessTokenHash;
  return clone;
}

function validateAddressInput(raw: Record<string, unknown>):
  | {
      ok: true;
      address: {
        label: string;
        fullName: string;
        phone: string;
        houseBuilding: string;
        streetArea: string;
        addressLine1: string;
        addressLine2: string;
        landmark: string;
        city: string;
        state: string;
        postalCode: string;
        countryCode: string;
        countryName: string;
        isDefault: boolean;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 40) : 'Home';
  const fullName = typeof raw.fullName === 'string' ? raw.fullName.trim().slice(0, 120) : '';
  const phoneRaw = typeof raw.phone === 'string' ? raw.phone.trim().slice(0, 32) : '';
  const normalizedPhone = normalizePhoneDigits(phoneRaw);

  const countryCode =
    typeof raw.countryCode === 'string' && raw.countryCode.trim()
      ? raw.countryCode.trim().toUpperCase().slice(0, 6)
      : 'IN';
  const countryName =
    typeof raw.countryName === 'string' && raw.countryName.trim()
      ? raw.countryName.trim().slice(0, 80)
      : countryCode === 'IN'
      ? 'India'
      : 'International';
  const isIndia = countryCode === 'IN';

  const houseBuildingInput =
    typeof raw.houseBuilding === 'string' ? raw.houseBuilding.trim().slice(0, 140) : '';
  const streetAreaInput =
    typeof raw.streetArea === 'string' ? raw.streetArea.trim().slice(0, 180) : '';
  const addressLine1Input =
    typeof raw.addressLine1 === 'string' ? raw.addressLine1.trim().slice(0, 220) : '';
  const addressLine2Input =
    typeof raw.addressLine2 === 'string' ? raw.addressLine2.trim().slice(0, 220) : '';

  const houseBuilding = houseBuildingInput || addressLine1Input;
  const streetArea = streetAreaInput || addressLine2Input;
  const addressLine1 =
    addressLine1Input || [houseBuilding, streetArea].filter(Boolean).join(', ').slice(0, 240);
  const addressLine2 = addressLine2Input || (houseBuildingInput ? streetAreaInput : '');
  const landmark = typeof raw.landmark === 'string' ? raw.landmark.trim().slice(0, 140) : '';
  const city = typeof raw.city === 'string' ? raw.city.trim().slice(0, 80) : '';
  const state = typeof raw.state === 'string' ? raw.state.trim().slice(0, 80) : '';
  const postalCode = typeof raw.postalCode === 'string' ? raw.postalCode.trim().slice(0, 20) : '';
  const isDefault = Boolean(raw.isDefault);

  if (fullName.length < 2) {
    fieldErrors.fullName = 'Recipient full name is required.';
  }
  if (isIndia) {
    if (!INDIA_MOBILE_REGEX.test(normalizedPhone)) {
      fieldErrors.phone = 'Enter a valid 10-digit Indian mobile number.';
    }
  } else if (normalizedPhone.length < 7 || normalizedPhone.length > 15) {
    fieldErrors.phone = 'Enter a valid contact phone number (7–15 digits).';
  }
  if (!houseBuilding) {
    fieldErrors.houseBuilding = 'House, flat, or street address is required.';
  }
  if (city.length < 2) {
    fieldErrors.city = 'City is required.';
  }
  if (state.length < 2) {
    fieldErrors.state = 'State or province is required.';
  }
  if (isIndia) {
    if (!INDIA_PIN_REGEX.test(postalCode)) {
      fieldErrors.postalCode = 'Enter a valid 6-digit Indian PIN code.';
    }
  } else if (postalCode.length < 3) {
    fieldErrors.postalCode = 'Postal code is required.';
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, message: Object.values(fieldErrors)[0], fieldErrors };
  }

  return {
    ok: true,
    address: {
      label,
      fullName,
      phone: isIndia ? `+91 ${normalizedPhone.slice(0, 5)} ${normalizedPhone.slice(5)}` : phoneRaw,
      houseBuilding,
      streetArea,
      addressLine1,
      addressLine2,
      landmark,
      city,
      state,
      postalCode,
      countryCode,
      countryName,
      isDefault,
    },
  };
}

function mapSupabaseAddressRow(row: Record<string, unknown>): Record<string, unknown> {
  const houseBuilding = String(row.house_building || '');
  const streetArea = String(row.street_area || '');
  return {
    id: String(row.id || ''),
    label: String(row.label || 'Home'),
    fullName: String(row.recipient_name || ''),
    phone: String(row.phone || ''),
    houseBuilding,
    streetArea,
    addressLine1: [houseBuilding, streetArea].filter(Boolean).join(', '),
    addressLine2: streetArea || undefined,
    landmark: row.landmark ? String(row.landmark) : undefined,
    city: String(row.city || ''),
    state: String(row.state || ''),
    postalCode: String(row.postal_code || ''),
    countryCode: String(row.country_code || 'IN'),
    countryName: String(row.country_name || 'India'),
    isDefault: Boolean(row.is_default),
  };
}

export async function handleCustomerRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  if (!pathname.startsWith('/api/customer/')) {
    return null;
  }

  // Every /api/customer/* route requires a verified Supabase customer JWT
  const auth = await requireCustomer(request, env);
  if (!auth.authorized) return auth.response;
  const user = auth.user;

  // -------------------------------------------------------------------------
  // 1. PROFILE: GET & PATCH /api/customer/profile
  // -------------------------------------------------------------------------
  if (pathname === '/api/customer/profile' && request.method === 'GET') {
    if (isSupabaseConfigured(env)) {
      const res = await supabaseAdminFetch(
        env,
        `profiles?id=eq.${encodeURIComponent(user.id)}&select=id,full_name,email,phone,company_name,gstin,account_type,updated_at&limit=1`,
        { method: 'GET' },
      );
      if (res && res.ok) {
        const rows = (await res.json()) as Record<string, unknown>[];
        const row = rows[0];
        if (row) {
          return jsonResponse({
            ok: true,
            profile: {
              id: user.id,
              email: user.email,
              emailVerified: user.emailVerified,
              fullName: String(row.full_name || user.fullName),
              phone: String(row.phone || user.phone || ''),
              companyName: row.company_name ? String(row.company_name) : user.companyName || '',
              gstin: row.gstin ? String(row.gstin) : '',
              role: user.role,
              provider: user.provider,
              updatedAt: row.updated_at || null,
            },
          });
        }
      }
    }

    const mem = runtimeState.customerProfiles.get(user.id);
    return jsonResponse({
      ok: true,
      profile: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        fullName: String(mem?.fullName || user.fullName),
        phone: String(mem?.phone || user.phone || ''),
        companyName: String(mem?.companyName || user.companyName || ''),
        gstin: String(mem?.gstin || ''),
        role: user.role,
        provider: user.provider,
        updatedAt: mem?.updatedAt || null,
      },
    });
  }

  if (pathname === '/api/customer/profile' && request.method === 'PATCH') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'customer_profile_write',
      limit: 15,
      windowSeconds: 300,
      identifier: user.id,
      identifierLimit: 12,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 32_768);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;

    // Security: NEVER allow customers to modify their own role or user ID
    if ('role' in body || 'roles' in body || 'isAdmin' in body || 'user_roles' in body) {
      return jsonError(
        'Account roles cannot be modified from customer profile settings.',
        403,
        'ROLE_SELF_ASSIGNMENT_FORBIDDEN',
      );
    }

    const fieldErrors: Record<string, string> = {};
    const fullName =
      typeof body.fullName === 'string' ? body.fullName.trim().slice(0, 120) : user.fullName;
    const phoneRaw =
      typeof body.phone === 'string' ? body.phone.trim().slice(0, 32) : user.phone;
    const companyName =
      typeof body.companyName === 'string' ? body.companyName.trim().slice(0, 120) : '';
    const gstin =
      typeof body.gstin === 'string' ? body.gstin.trim().toUpperCase().slice(0, 20) : '';

    if (fullName.length < 2) {
      fieldErrors.fullName = 'Full name must be at least 2 characters.';
    }
    if (phoneRaw) {
      const digits = normalizePhoneDigits(phoneRaw);
      if (digits.length < 7 || digits.length > 15) {
        fieldErrors.phone = 'Enter a valid mobile or contact phone number (7–15 digits).';
      }
    }
    if (Object.keys(fieldErrors).length > 0) {
      return jsonResponse(
        { error: Object.values(fieldErrors)[0], code: 'VALIDATION_ERROR', fieldErrors },
        400,
      );
    }

    const updatedAt = new Date().toISOString();
    const updatedProfile = {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      fullName,
      phone: phoneRaw,
      companyName,
      gstin,
      role: user.role,
      provider: user.provider,
      updatedAt,
    };

    if (isSupabaseConfigured(env)) {
      const profileRes = await supabaseAdminFetch(env, 'profiles', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          id: user.id,
          email: user.email,
          full_name: fullName,
          phone: phoneRaw || null,
          company_name: companyName || null,
          gstin: gstin || null,
          updated_at: updatedAt,
        }),
      });
      if (!profileRes || !profileRes.ok) {
        return jsonError('Could not save profile changes. Please try again.', 502, 'PROFILE_PERSIST_FAILED');
      }
    }

    runtimeState.customerProfiles.set(user.id, updatedProfile);
    return jsonResponse({ ok: true, profile: updatedProfile });
  }

  // -------------------------------------------------------------------------
  // 2. SAVED ADDRESSES: GET, POST, PATCH, DELETE /api/customer/addresses
  // -------------------------------------------------------------------------
  if (pathname === '/api/customer/addresses' && request.method === 'GET') {
    if (isSupabaseConfigured(env)) {
      const res = await supabaseAdminFetch(
        env,
        `addresses?user_id=eq.${encodeURIComponent(user.id)}&select=*&order=is_default.desc,updated_at.desc`,
        { method: 'GET' },
      );
      if (res && res.ok) {
        const rows = (await res.json()) as Record<string, unknown>[];
        return jsonResponse({
          ok: true,
          addresses: rows.map(mapSupabaseAddressRow),
        });
      }
    }

    return jsonResponse({
      ok: true,
      addresses: runtimeState.customerAddresses.get(user.id) || [],
    });
  }

  if (pathname === '/api/customer/addresses' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'customer_address_write',
      limit: 20,
      windowSeconds: 300,
      identifier: user.id,
      identifierLimit: 15,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 32_768);
    if (!parsed.ok) return parsed.response;

    const validation = validateAddressInput(parsed.data);
    if (!validation.ok) {
      return jsonResponse(
        { error: validation.message, code: 'VALIDATION_ERROR', fieldErrors: validation.fieldErrors },
        400,
      );
    }

    const addr = validation.address;
    const now = new Date().toISOString();

    if (isSupabaseConfigured(env)) {
      if (addr.isDefault) {
        const clearRes = await supabaseAdminFetch(
          env,
          `addresses?user_id=eq.${encodeURIComponent(user.id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({ is_default: false, updated_at: now }),
          },
        );
        if (!clearRes || !clearRes.ok) {
          return jsonError('Could not update default address preference.', 502, 'ADDRESS_PERSIST_FAILED');
        }
      }

      const createRes = await supabaseAdminFetch(env, 'addresses', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          user_id: user.id,
          label: addr.label,
          recipient_name: addr.fullName,
          phone: addr.phone,
          house_building: addr.houseBuilding,
          street_area: addr.streetArea,
          landmark: addr.landmark || null,
          city: addr.city,
          state: addr.state,
          postal_code: addr.postalCode,
          country_code: addr.countryCode,
          country_name: addr.countryName,
          is_default: addr.isDefault,
          created_at: now,
          updated_at: now,
        }),
      });
      if (!createRes || !createRes.ok) {
        return jsonError('Could not save address. Please try again.', 502, 'ADDRESS_PERSIST_FAILED');
      }
      const createdRows = (await createRes.json()) as Record<string, unknown>[];
      if (!createdRows[0]) {
        return jsonError('Could not confirm saved address.', 502, 'ADDRESS_PERSIST_FAILED');
      }
      return jsonResponse({ ok: true, address: mapSupabaseAddressRow(createdRows[0]) }, 201);
    }

    const existing = runtimeState.customerAddresses.get(user.id) || [];
    const shouldBeDefault = addr.isDefault || existing.length === 0;
    const record: Record<string, unknown> = {
      id: `addr_${randomHex(8)}`,
      ...addr,
      isDefault: shouldBeDefault,
    };
    const nextList = [
      record,
      ...(shouldBeDefault ? existing.map((a) => ({ ...a, isDefault: false })) : existing),
    ].slice(0, 12);
    runtimeState.customerAddresses.set(user.id, nextList);
    return jsonResponse({ ok: true, address: record }, 201);
  }

  if (pathname.startsWith('/api/customer/addresses/') && request.method === 'PATCH') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'customer_address_write',
      limit: 20,
      windowSeconds: 300,
      identifier: user.id,
      identifierLimit: 15,
    });
    if (rateLimited) return rateLimited;

    const decodedAddressId = safeDecodeURIComponent(pathname.slice('/api/customer/addresses/'.length));
    const addressId = decodedAddressId ? decodedAddressId.trim() : '';
    if (!addressId) return jsonError('Address ID is required.', 400, 'MISSING_ADDRESS_ID');

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 32_768);
    if (!parsed.ok) return parsed.response;
    const now = new Date().toISOString();

    // Quick set-default support or full edit
    const isSetDefaultOnly =
      Object.keys(parsed.data).length === 1 && typeof parsed.data.isDefault === 'boolean';

    if (isSupabaseConfigured(env)) {
      if (parsed.data.isDefault === true) {
        const clearRes = await supabaseAdminFetch(
          env,
          `addresses?user_id=eq.${encodeURIComponent(user.id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({ is_default: false, updated_at: now }),
          },
        );
        if (!clearRes || !clearRes.ok) {
          return jsonError('Could not update default address preference.', 502, 'ADDRESS_PERSIST_FAILED');
        }
      }

      const patchPayload: Record<string, unknown> = { updated_at: now };
      if (isSetDefaultOnly) {
        patchPayload.is_default = Boolean(parsed.data.isDefault);
      } else {
        const validation = validateAddressInput(parsed.data);
        if (!validation.ok) {
          return jsonResponse(
            { error: validation.message, code: 'VALIDATION_ERROR', fieldErrors: validation.fieldErrors },
            400,
          );
        }
        const a = validation.address;
        patchPayload.label = a.label;
        patchPayload.recipient_name = a.fullName;
        patchPayload.phone = a.phone;
        patchPayload.house_building = a.houseBuilding;
        patchPayload.street_area = a.streetArea;
        patchPayload.landmark = a.landmark || null;
        patchPayload.city = a.city;
        patchPayload.state = a.state;
        patchPayload.postal_code = a.postalCode;
        patchPayload.country_code = a.countryCode;
        patchPayload.country_name = a.countryName;
        patchPayload.is_default = a.isDefault;
      }

      const updateRes = await supabaseAdminFetch(
        env,
        `addresses?id=eq.${encodeURIComponent(addressId)}&user_id=eq.${encodeURIComponent(user.id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(patchPayload),
        },
      );
      if (!updateRes || !updateRes.ok) {
        return jsonError('Could not update address. Please try again.', 502, 'ADDRESS_PERSIST_FAILED');
      }
      const rows = (await updateRes.json()) as Record<string, unknown>[];
      if (!rows[0]) return jsonError('Address not found.', 404, 'ADDRESS_NOT_FOUND');
      return jsonResponse({ ok: true, address: mapSupabaseAddressRow(rows[0]) });
    }

    const existing = runtimeState.customerAddresses.get(user.id) || [];
    const targetIdx = existing.findIndex((a) => String(a.id) === addressId);
    if (targetIdx === -1) return jsonError('Address not found.', 404, 'ADDRESS_NOT_FOUND');

    let updatedRecord: Record<string, unknown>;
    if (isSetDefaultOnly) {
      updatedRecord = { ...existing[targetIdx], isDefault: Boolean(parsed.data.isDefault) };
    } else {
      const validation = validateAddressInput(parsed.data);
      if (!validation.ok) {
        return jsonResponse(
          { error: validation.message, code: 'VALIDATION_ERROR', fieldErrors: validation.fieldErrors },
          400,
        );
      }
      updatedRecord = { id: addressId, ...validation.address };
    }

    const nextList = existing.map((a, idx) => {
      if (idx === targetIdx) return updatedRecord;
      return updatedRecord.isDefault ? { ...a, isDefault: false } : a;
    });
    runtimeState.customerAddresses.set(user.id, nextList);
    return jsonResponse({ ok: true, address: updatedRecord });
  }

  if (pathname.startsWith('/api/customer/addresses/') && request.method === 'DELETE') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'customer_address_write',
      limit: 20,
      windowSeconds: 300,
      identifier: user.id,
      identifierLimit: 15,
    });
    if (rateLimited) return rateLimited;

    const decodedAddressId = safeDecodeURIComponent(pathname.slice('/api/customer/addresses/'.length));
    const addressId = decodedAddressId ? decodedAddressId.trim() : '';
    if (!addressId) return jsonError('Address ID is required.', 400, 'MISSING_ADDRESS_ID');

    if (isSupabaseConfigured(env)) {
      const delRes = await supabaseAdminFetch(
        env,
        `addresses?id=eq.${encodeURIComponent(addressId)}&user_id=eq.${encodeURIComponent(user.id)}`,
        { method: 'DELETE', headers: { Prefer: 'return=minimal' } },
      );
      if (!delRes || !delRes.ok) {
        return jsonError('Could not delete address. Please try again.', 502, 'ADDRESS_DELETE_FAILED');
      }
    }

    const existing = runtimeState.customerAddresses.get(user.id) || [];
    const filtered = existing.filter((a) => String(a.id) !== addressId);
    if (filtered.length > 0 && !filtered.some((a) => Boolean(a.isDefault))) {
      filtered[0] = { ...filtered[0], isDefault: true };
    }
    runtimeState.customerAddresses.set(user.id, filtered);
    return jsonResponse({ ok: true });
  }

  // -------------------------------------------------------------------------
  // 3. PERSISTENT ACCOUNT CART: GET & PUT /api/customer/cart
  // -------------------------------------------------------------------------
  if (pathname === '/api/customer/cart' && request.method === 'GET') {
    if (isSupabaseConfigured(env)) {
      const persistedCart = await getPersistedCustomerCart(env, user.id);
      if (persistedCart) {
        return jsonResponse({ ok: true, items: persistedCart });
      }

      const cartRes = await supabaseAdminFetch(
        env,
        `carts?user_id=eq.${encodeURIComponent(user.id)}&select=id&limit=1`,
        { method: 'GET' },
      );
      if (cartRes && cartRes.ok) {
        const carts = (await cartRes.json()) as { id?: string }[];
        const cartId = carts[0]?.id;
        if (cartId) {
          const itemsRes = await supabaseAdminFetch(
            env,
            `cart_items?cart_id=eq.${encodeURIComponent(cartId)}&select=product_id,variant_id,selected_size,selected_color,quantity`,
            { method: 'GET' },
          );
          if (itemsRes && itemsRes.ok) {
            const rows = (await itemsRes.json()) as Record<string, unknown>[];
            return jsonResponse({
              ok: true,
              items: rows.map((r) => ({
                productId: String(r.product_id || ''),
                variantId: String(r.variant_id || ''),
                selectedSize: r.selected_size ? String(r.selected_size) : undefined,
                selectedColor: r.selected_color ? String(r.selected_color) : undefined,
                quantity: Number(r.quantity) || 1,
              })),
            });
          }
        }
      }
    }

    return jsonResponse({
      ok: true,
      items: runtimeState.customerCarts.get(user.id) || [],
    });
  }

  if (pathname === '/api/customer/cart' && request.method === 'PUT') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'customer_cart_write',
      limit: 60,
      windowSeconds: 300,
      identifier: user.id,
      identifierLimit: 60,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<{ items?: unknown }>(request, 65_536);
    if (!parsed.ok) return parsed.response;
    const rawItems = Array.isArray(parsed.data.items) ? parsed.data.items : [];
    if (rawItems.length > 100) {
      return jsonError('Cart cannot exceed 100 line items.', 400, 'CART_LIMIT_EXCEEDED');
    }

    const sanitized = rawItems
      .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === 'object'))
      .map((i) => ({
        productId: String(i.productId || '').trim().slice(0, 120),
        variantId: String(i.variantId || '').trim().slice(0, 160),
        selectedSize:
          typeof i.selectedSize === 'string' && i.selectedSize.trim()
            ? i.selectedSize.trim().slice(0, 40)
            : undefined,
        selectedColor:
          typeof i.selectedColor === 'string' && i.selectedColor.trim()
            ? i.selectedColor.trim().slice(0, 40)
            : undefined,
        quantity: Math.min(500, Math.max(1, Math.floor(Number(i.quantity) || 1))),
      }))
      .filter((i) => i.productId && i.variantId);

    if (isSupabaseConfigured(env)) {
      const now = new Date().toISOString();
      const cartUpsert = await supabaseAdminFetch(env, 'carts?on_conflict=user_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({ user_id: user.id, updated_at: now }),
      });
      if (!cartUpsert || !cartUpsert.ok) {
        return jsonError('Could not save cart. Please try again.', 502, 'CART_PERSIST_FAILED');
      }
      const carts = (await cartUpsert.json()) as { id?: string }[];
      const cartId = carts[0]?.id;
      if (!cartId) {
        return jsonError('Could not confirm saved cart.', 502, 'CART_PERSIST_FAILED');
      }
      const clearItemsRes = await supabaseAdminFetch(
        env,
        `cart_items?cart_id=eq.${encodeURIComponent(cartId)}`,
        {
          method: 'DELETE',
          headers: { Prefer: 'return=minimal' },
        },
      );
      if (!clearItemsRes || !clearItemsRes.ok) {
        return jsonError('Could not update cart items. Please try again.', 502, 'CART_PERSIST_FAILED');
      }
      if (sanitized.length > 0) {
        const insertItemsRes = await supabaseAdminFetch(env, 'cart_items', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(
            sanitized.map((i) => ({
              cart_id: cartId,
              product_id: i.productId,
              variant_id: i.variantId,
              selected_size: i.selectedSize || null,
              selected_color: i.selectedColor || null,
              quantity: i.quantity,
              updated_at: now,
            })),
          ),
        });
        if (!insertItemsRes || !insertItemsRes.ok) {
          return jsonError('Could not persist cart items. Please try again.', 502, 'CART_PERSIST_FAILED');
        }
      }
      await savePersistedCustomerCart(env, user.id, sanitized);
    }

    runtimeState.customerCarts.set(user.id, sanitized);
    return jsonResponse({ ok: true, count: sanitized.length });
  }

  // -------------------------------------------------------------------------
  // 4. AUTHENTICATED CUSTOMER ORDERS: GET /api/customer/orders
  //    Strictly scoped to `user_id = user.id` — NEVER matches by email/phone!
  // -------------------------------------------------------------------------
  if (pathname === '/api/customer/orders' && request.method === 'GET') {
    const byNumber = new Map<string, Record<string, unknown>>();

    for (const memOrder of runtimeState.orders) {
      if (memOrder.userId && String(memOrder.userId) === user.id) {
        byNumber.set(String(memOrder.orderNumber), stripSensitiveOrderFields(memOrder));
      }
    }

    if (isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        `orders?user_id=eq.${encodeURIComponent(user.id)}&select=payload&order=created_at.desc&limit=100`,
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as { payload?: Record<string, unknown> }[];
        for (const row of rows) {
          if (row.payload?.orderNumber) {
            byNumber.set(String(row.payload.orderNumber), stripSensitiveOrderFields(row.payload));
          }
        }
      }
    }

    const orders = Array.from(byNumber.values()).sort(
      (a, b) =>
        new Date(String(b.createdAt || 0)).getTime() - new Date(String(a.createdAt || 0)).getTime(),
    );

    return jsonResponse({ ok: true, orders });
  }

  // -------------------------------------------------------------------------
  // 5. SECURE GUEST ORDER CLAIMING: POST /api/customer/orders/claim
  //    Requires BOTH `orderNumber` AND valid cryptographic `accessToken`.
  //    NEVER links guest orders based only on matching email or phone!
  // -------------------------------------------------------------------------
  if (pathname === '/api/customer/orders/claim' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'order_claim',
      limit: 8,
      windowSeconds: 600,
      identifier: user.id,
      identifierLimit: 6,
      lockoutThreshold: 12,
      lockoutSeconds: 900,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<{ orderNumber?: unknown; accessToken?: unknown }>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const orderNumber =
      typeof parsed.data.orderNumber === 'string' ? parsed.data.orderNumber.trim() : '';
    const accessToken =
      typeof parsed.data.accessToken === 'string' ? parsed.data.accessToken.trim() : '';

    if (!orderNumber || !accessToken) {
      return jsonError(
        'Both your Order Reference and Private Access Code are required to verify ownership and link a guest order.',
        400,
        'CLAIM_FIELDS_REQUIRED',
      );
    }

    const providedHash = await sha256Hex(accessToken);

    // 5a. If Supabase is configured, try atomic DB claim function first
    if (isSupabaseConfigured(env)) {
      const rpcRes = await supabaseAdminFetch(env, 'rpc/claim_guest_order', {
        method: 'POST',
        body: JSON.stringify({
          p_order_number: orderNumber,
          p_token_hash: providedHash,
          p_user_id: user.id,
        }),
      });
      if (rpcRes && rpcRes.ok) {
        const rows = (await rpcRes.json()) as {
          claimed?: boolean;
          reason?: string;
          order_payload?: Record<string, unknown>;
        }[];
        const result = rows[0];
        if (result) {
          if (!result.claimed) {
            if (result.reason === 'ORDER_NOT_FOUND') {
              return jsonError('Order not found. Check your order reference.', 404, 'ORDER_NOT_FOUND');
            }
            if (result.reason === 'ORDER_ALREADY_CLAIMED') {
              return jsonError(
                'This order is already linked to another customer account.',
                409,
                'ORDER_ALREADY_CLAIMED',
              );
            }
            return jsonError(
              'Invalid private access code. Order ownership could not be verified.',
              403,
              'INVALID_ORDER_TOKEN',
            );
          }

          if (result.order_payload) {
            upsertRuntimeOrder({
              ...result.order_payload,
              userId: user.id,
              isGuestOrder: false,
            });
          }

          await recordAuditLog(env, {
            actorRole: 'system',
            action: 'guest_order_claimed',
            entityType: 'order',
            entityId: orderNumber,
            changes: { claimedByUserId: user.id },
          });

          return jsonResponse({
            ok: true,
            order: result.order_payload ? stripSensitiveOrderFields(result.order_payload) : null,
          });
        }
      }

      // Only fall back when the RPC function itself is missing (404 / PGRST202).
      // Fail closed on transient DB/network errors to prevent non-atomic race conditions.
      let rpcMissing = false;
      if (rpcRes && rpcRes.status === 404) {
        rpcMissing = true;
      } else if (rpcRes && !rpcRes.ok) {
        const errText = await rpcRes.text().catch(() => '');
        if (errText.includes('PGRST202')) {
          rpcMissing = true;
        }
      }
      if (!rpcMissing) {
        return jsonError(
          'Order verification service is temporarily unavailable. Please try again shortly.',
          503,
          'ORDER_CLAIM_UNAVAILABLE',
        );
      }
    }

    // 5b. Worker runtime fallback (or if migration 0004 RPC not yet applied)
    let order =
      runtimeState.orders.find((o) => String(o.orderNumber) === orderNumber) || null;

    if (!order && isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        `orders?order_number=eq.${encodeURIComponent(orderNumber)}&select=payload,user_id,guest_access_token_hash&limit=1`,
        { method: 'GET' },
      );
      if (!supaRes || !supaRes.ok) {
        return jsonError(
          'Order verification service is temporarily unavailable. Please try again shortly.',
          503,
          'ORDER_CLAIM_UNAVAILABLE',
        );
      }
      const rows = (await supaRes.json()) as {
        payload?: Record<string, unknown>;
        user_id?: string | null;
        guest_access_token_hash?: string | null;
      }[];
      if (rows[0]?.payload) {
        order = {
          ...rows[0].payload,
          userId: rows[0].user_id ?? rows[0].payload.userId ?? null,
          guestAccessTokenHash:
            rows[0].guest_access_token_hash ?? rows[0].payload.guestAccessTokenHash ?? null,
        };
      }
    }

    if (!order) {
      return jsonError('Order not found. Please check your order reference.', 404, 'ORDER_NOT_FOUND');
    }

    if (order.userId && String(order.userId) !== user.id) {
      return jsonError(
        'This order is already linked to another customer account.',
        409,
        'ORDER_ALREADY_CLAIMED',
      );
    }

    if (
      typeof order.guestAccessTokenHash !== 'string' ||
      !timingSafeEqualString(providedHash, order.guestAccessTokenHash)
    ) {
      return jsonError(
        'Invalid private access code. Order ownership could not be verified.',
        403,
        'INVALID_ORDER_TOKEN',
      );
    }

    const now = new Date().toISOString();
    const claimedOrder: Record<string, unknown> = {
      ...order,
      userId: user.id,
      isGuestOrder: false,
      claimedAt: now,
      updatedAt: now,
    };

    if (isSupabaseConfigured(env)) {
      const claimFilter =
        order.userId && String(order.userId) === user.id
          ? `orders?order_number=eq.${encodeURIComponent(orderNumber)}&user_id=eq.${encodeURIComponent(user.id)}`
          : `orders?order_number=eq.${encodeURIComponent(orderNumber)}&user_id=is.null`;
      const patchRes = await supabaseAdminFetch(env, claimFilter, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          user_id: user.id,
          is_guest: false,
          payload: claimedOrder,
          updated_at: now,
        }),
      });
      if (!patchRes || !patchRes.ok) {
        return jsonError('Could not complete order claim. Please try again.', 502, 'ORDER_CLAIM_FAILED');
      }
      const patchedRows = (await patchRes.json()) as unknown[];
      if (!Array.isArray(patchedRows) || patchedRows.length === 0) {
        return jsonError(
          'This order is already linked to another customer account.',
          409,
          'ORDER_ALREADY_CLAIMED',
        );
      }
    }

    upsertRuntimeOrder(claimedOrder);

    await recordAuditLog(env, {
      actorRole: 'system',
      action: 'guest_order_claimed',
      entityType: 'order',
      entityId: orderNumber,
      changes: { claimedByUserId: user.id },
    });

    return jsonResponse({
      ok: true,
      order: stripSensitiveOrderFields(claimedOrder),
    });
  }

  // 8. Customer Consent & Policy Preferences (GET /api/customer/consents)
  if (pathname === '/api/customer/consents' && request.method === 'GET') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const auth = await requireCustomer(request, env);
    if (!auth.authorized) return auth.response;

    const listed = await listCustomerConsents(env, auth.user.id, 50);
    if (!listed.ok) {
      return jsonError(
        'Could not load your privacy and communication preferences right now.',
        503,
        'CONSENT_READ_UNAVAILABLE',
      );
    }

    return jsonResponse({
      ok: true,
      consents: buildCustomerConsentSummary(listed.records),
    });
  }

  // 9. Append-Only Customer Consent Recording (POST /api/customer/consents)
  if (pathname === '/api/customer/consents' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const auth = await requireCustomer(request, env);
    if (!auth.authorized) return auth.response;

    const limited = await enforceRateLimit(request, env, {
      scope: 'customer_consents_write',
      limit: 20,
      windowSeconds: 300,
      identifier: auth.user.id,
      identifierLimit: 15,
    });
    if (limited) return limited;

    const parsed = await parseJsonBody<{
      category?: unknown;
      status?: unknown;
      policyVersion?: unknown;
      source?: unknown;
      acceptCurrentPolicy?: unknown;
      marketingConsent?: unknown;
    }>(request, 8_192);
    if (!parsed.ok) return parsed.response;

    const body = parsed.data;
    const rawSource = typeof body.source === 'string' ? body.source.trim() : 'account_settings';
    const source: ConsentSource = VALID_CONSENT_SOURCES.has(rawSource as ConsentSource)
      ? (rawSource as ConsentSource)
      : 'account_settings';
    const requestedVersion =
      typeof body.policyVersion === 'string' && body.policyVersion.trim()
        ? body.policyVersion.trim().slice(0, 40)
        : LEGAL_POLICY_VERSION;

    const writes: Array<{
      category: 'terms_and_privacy' | 'marketing_communications';
      status: 'granted' | 'withdrawn';
      policyVersion: string;
    }> = [];

    if (typeof body.category === 'string') {
      const cat = body.category.trim();
      const status = body.status === 'withdrawn' ? 'withdrawn' : body.status === 'granted' ? 'granted' : null;
      if (!status) {
        return jsonError('A valid consent status (granted or withdrawn) is required.', 400, 'INVALID_CONSENT_STATUS');
      }
      if (cat === 'terms_and_privacy') {
        if (status !== 'granted') {
          return jsonError(
            'Terms and Conditions acceptance cannot be set to withdrawn here. Contact support for account closure or erasure requests.',
            400,
            'INVALID_TERMS_STATUS',
          );
        }
        if (requestedVersion !== LEGAL_POLICY_VERSION) {
          return jsonError(
            'Please accept the latest Terms and Conditions and Privacy Policy version.',
            400,
            'POLICY_VERSION_OUTDATED',
          );
        }
        writes.push({ category: 'terms_and_privacy', status: 'granted', policyVersion: LEGAL_POLICY_VERSION });
      } else if (cat === 'marketing_communications') {
        writes.push({ category: 'marketing_communications', status, policyVersion: LEGAL_POLICY_VERSION });
      } else {
        return jsonError('Unsupported customer consent category.', 400, 'INVALID_CONSENT_CATEGORY');
      }
    } else {
      if (body.acceptCurrentPolicy === true) {
        if (requestedVersion !== LEGAL_POLICY_VERSION) {
          return jsonError(
            'Please accept the latest Terms and Conditions and Privacy Policy version.',
            400,
            'POLICY_VERSION_OUTDATED',
          );
        }
        writes.push({
          category: 'terms_and_privacy',
          status: 'granted',
          policyVersion: LEGAL_POLICY_VERSION,
        });
      }
      if (typeof body.marketingConsent === 'boolean') {
        writes.push({
          category: 'marketing_communications',
          status: body.marketingConsent ? 'granted' : 'withdrawn',
          policyVersion: LEGAL_POLICY_VERSION,
        });
      }
    }

    if (writes.length === 0) {
      return jsonError(
        'Specify a valid consent action (policy acceptance or marketing preference).',
        400,
        'MISSING_CONSENT_ACTION',
      );
    }

    // Derive actor strictly from verified JWT (NEVER trust any client-supplied userId)
    for (const write of writes) {
      const saved = await recordCustomerConsent(env, {
        userId: auth.user.id,
        email: auth.user.email,
        category: write.category,
        status: write.status,
        policyVersion: write.policyVersion,
        source,
        metadata: { provider: auth.user.provider },
      });
      if (!saved.ok) {
        return jsonError(
          'Unable to save your consent preference right now. Please try again.',
          503,
          'CONSENT_PERSIST_FAILED',
        );
      }

      await recordAuditLog(env, {
        actorUserId: auth.user.id,
        actorRole: 'system',
        action: `customer_consent_${write.category}_${write.status}`,
        entityType: 'consent',
        entityId: saved.record.id,
        changes: {
          category: write.category,
          status: write.status,
          policyVersion: write.policyVersion,
          source,
        },
      });
    }

    const listed = await listCustomerConsents(env, auth.user.id, 50);
    return jsonResponse({
      ok: true,
      consents: buildCustomerConsentSummary(listed.records),
    });
  }

  return null;
}
