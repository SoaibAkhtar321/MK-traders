import { randomHex } from '../lib/crypto';
import { assertProductionPersistence, isStrictRuntimeEnv } from '../lib/env';
import {
  jsonError,
  jsonResponse,
  parseJsonBody,
  safeDecodeURIComponent,
  sanitizeSlug,
} from '../lib/http';
import { enforceRateLimit } from '../lib/rateLimit';
import {
  isSupabaseConfigured,
  recordAuditLog,
  runtimeState,
  supabaseAdminFetch,
} from '../lib/state';
import type { Env } from '../types';
import { requireAdmin } from './auth';

const APPROVED_PUBLIC_FOLDERS = new Set(['products', 'categories', 'banners', 'uploads']);

const ALLOWED_MIME_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB max per image upload
const MAX_JSON_UPLOAD_BYTES = 11 * 1024 * 1024; // base64 overhead for 8 MB binary

function normalizeFolder(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  return APPROVED_PUBLIC_FOLDERS.has(cleaned) ? cleaned : 'products';
}

function sanitizeFileName(raw: string): string {
  return (
    raw
      .replace(/[/\\]/g, '')
      .replace(/[^\w.\- ]+/g, '_')
      .replace(/\.{2,}/g, '.')
      .trim()
      .slice(0, 100) || 'upload'
  );
}

/**
 * Verifies actual file magic bytes against declared MIME type to prevent polyglot/spoofed uploads.
 */
function verifyImageMagicBytes(bytes: Uint8Array, mimeType: string): boolean {
  if (bytes.byteLength < 12) return false;

  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }

  if (mimeType === 'image/png') {
    return (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }

  if (mimeType === 'image/webp') {
    // RIFF .... WEBP
    return (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }

  if (mimeType === 'image/avif') {
    // ISO Base Media File Format: bytes 4..7 === 'ftyp', brand contains avif/avis/mif1
    const ftyp =
      bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
    if (!ftyp) return false;
    const headerSlice = new TextDecoder('ascii').decode(bytes.slice(8, Math.min(32, bytes.length)));
    return (
      headerSlice.includes('avif') ||
      headerSlice.includes('avis') ||
      headerSlice.includes('mif1')
    );
  }

  return false;
}

export function isApprovedPublicKey(objectKey: string): boolean {
  if (!objectKey || objectKey.includes('..') || objectKey.startsWith('/') || objectKey.includes('\\')) {
    return false;
  }
  const topFolder = objectKey.split('/')[0];
  return APPROVED_PUBLIC_FOLDERS.has(topFolder);
}

export function extractR2ObjectKeyFromUrl(src: string, env: Env): string | null {
  const trimmed = (src || '').trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/api/media/')) {
    try {
      const key = decodeURIComponent(trimmed.slice('/api/media/'.length));
      return isApprovedPublicKey(key) ? key : null;
    } catch {
      return null;
    }
  }

  const publicBase = env.R2_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
  if (publicBase && trimmed.startsWith(`${publicBase}/`)) {
    try {
      const key = decodeURIComponent(trimmed.slice(publicBase.length + 1));
      return isApprovedPublicKey(key) ? key : null;
    } catch {
      return null;
    }
  }

  if (isApprovedPublicKey(trimmed)) {
    return trimmed;
  }

  return null;
}

export type R2CleanupFailureCode =
  | 'R2_NOT_BOUND'
  | 'REFERENCE_LOOKUP_FAILED'
  | 'R2_DELETE_FAILED'
  | 'METADATA_DELETE_FAILED';

export interface R2CleanupResult {
  deleted: string[];
  retained: string[];
  failed: Array<{ key: string; code: R2CleanupFailureCode }>;
}

export type R2ReferenceCheck =
  | { ok: true; referenced: boolean }
  | { ok: false; code: 'REFERENCE_LOOKUP_FAILED' };

/**
 * Fail-closed reference check. Anything other than a clean, parsed "no references" answer is
 * reported as a lookup failure so callers never delete on uncertainty.
 */
export async function checkR2ObjectReferenced(
  env: Env,
  objectKey: string,
  excludeProductId?: string,
): Promise<R2ReferenceCheck> {
  for (const [pid, imgs] of runtimeState.productImages.entries()) {
    if (excludeProductId && pid === excludeProductId) continue;
    if (
      imgs.some(
        (img) =>
          img.objectKey === objectKey ||
          extractR2ObjectKeyFromUrl(String(img.src || ''), env) === objectKey,
      )
    ) {
      return { ok: true, referenced: true };
    }
  }

  if (!isSupabaseConfigured(env)) {
    // Deployed (staging/production) runtimes must have a database to prove the key is unused.
    if (isStrictRuntimeEnv(env)) return { ok: false, code: 'REFERENCE_LOOKUP_FAILED' };
    return { ok: true, referenced: false };
  }

  const exclude = excludeProductId
    ? `&product_id=neq.${encodeURIComponent(excludeProductId)}`
    : '';
  const res = await supabaseAdminFetch(
    env,
    `product_images?object_key=eq.${encodeURIComponent(objectKey)}${exclude}&select=id&limit=1`,
    { method: 'GET' },
  );
  if (!res || !res.ok) return { ok: false, code: 'REFERENCE_LOOKUP_FAILED' };

  let rows: unknown;
  try {
    rows = await res.json();
  } catch {
    return { ok: false, code: 'REFERENCE_LOOKUP_FAILED' };
  }
  if (!Array.isArray(rows)) return { ok: false, code: 'REFERENCE_LOOKUP_FAILED' };
  return { ok: true, referenced: rows.length > 0 };
}

/**
 * R2 and Supabase are not atomic. Order: (1) R2 delete (idempotent: deleting a missing key
 * succeeds), (2) metadata delete (checked). If (2) fails the metadata row remains and a retry
 * re-runs both steps safely. Audit is written only after both succeed.
 */
async function removeR2ObjectAndMetadata(
  env: Env,
  objectKey: string,
): Promise<{ ok: true } | { ok: false; code: R2CleanupFailureCode }> {
  if (!env.MEDIA_BUCKET) return { ok: false, code: 'R2_NOT_BOUND' };

  try {
    await env.MEDIA_BUCKET.delete(objectKey);
  } catch {
    return { ok: false, code: 'R2_DELETE_FAILED' };
  }

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `product_media?object_key=eq.${encodeURIComponent(objectKey)}`,
      { method: 'DELETE' },
    );
    if (!res || !res.ok) return { ok: false, code: 'METADATA_DELETE_FAILED' };
  } else if (isStrictRuntimeEnv(env)) {
    return { ok: false, code: 'METADATA_DELETE_FAILED' };
  }

  runtimeState.mediaMetadata = runtimeState.mediaMetadata.filter(
    (m) => m.object_key !== objectKey,
  );
  return { ok: true };
}

export async function deleteR2ObjectsIfOrphaned(
  env: Env,
  objectKeys: string[],
  excludeProductId: string,
  actor: { id?: string | null; role: 'admin' | 'super_admin' | 'system' },
): Promise<R2CleanupResult> {
  const result: R2CleanupResult = { deleted: [], retained: [], failed: [] };
  const uniqueKeys = Array.from(
    new Set(objectKeys.map((k) => k.trim()).filter((k) => isApprovedPublicKey(k))),
  );

  for (const objectKey of uniqueKeys) {
    const ref = await checkR2ObjectReferenced(env, objectKey, excludeProductId);
    if (!ref.ok) {
      result.failed.push({ key: objectKey, code: ref.code });
      continue;
    }
    if (ref.referenced) {
      result.retained.push(objectKey);
      continue;
    }

    const removed = await removeR2ObjectAndMetadata(env, objectKey);
    if (!removed.ok) {
      result.failed.push({ key: objectKey, code: removed.code });
      continue;
    }

    await recordAuditLog(env, {
      actorUserId: actor.id,
      actorRole: actor.role,
      action: 'media_object_deleted',
      entityType: 'media',
      entityId: objectKey,
      changes: { deleted: true, reason: 'orphaned_product_image', productId: excludeProductId },
    });
    result.deleted.push(objectKey);
  }

  return result;
}

function buildPublicMediaUrl(objectKey: string, env: Env): string {
  const publicBase = env.R2_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
  if (publicBase) {
    return `${publicBase}/${objectKey}`;
  }
  return `/api/media/${objectKey}`;
}

function decodeBase64ToBytes(rawBase64: string): Uint8Array | null {
  try {
    const cleaned = rawBase64.replace(/^data:[^;]+;base64,/i, '').trim();
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export async function handleR2Routes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // 1. Public read route for approved public media prefixes (products/, categories/, banners/, uploads/)
  if (pathname.startsWith('/api/media/') && (request.method === 'GET' || request.method === 'HEAD')) {
    const objectKey = safeDecodeURIComponent(pathname.slice('/api/media/'.length));
    if (objectKey === null) {
      return jsonError('Invalid media object path encoding.', 400, 'INVALID_MEDIA_PATH');
    }
    if (!isApprovedPublicKey(objectKey)) {
      return jsonError('Invalid or restricted media object path.', 403, 'FORBIDDEN_MEDIA_PATH');
    }

    if (!env.MEDIA_BUCKET) {
      return jsonError('R2 media bucket binding is not configured.', 503, 'R2_UNAVAILABLE');
    }

    const object = await env.MEDIA_BUCKET.get(objectKey);
    if (!object) {
      return jsonError('Media object not found.', 404, 'MEDIA_NOT_FOUND');
    }

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    const servedMime = (headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_MIME_TYPES[servedMime]) {
      headers.set('Content-Type', 'application/octet-stream');
    }
    headers.set('etag', object.httpEtag);
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    headers.set('Cross-Origin-Resource-Policy', 'same-site');

    return new Response(request.method === 'HEAD' ? null : object.body, {
      status: 200,
      headers,
    });
  }

  // 2. Admin R2 storage status (`media:write`)
  if (pathname === '/api/admin/uploads/status' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'media:write');
    if (!guard.authorized) return guard.response;

    return jsonResponse({
      r2BindingConfigured: Boolean(env.MEDIA_BUCKET),
      publicBaseUrlConfigured: Boolean(env.R2_PUBLIC_BASE_URL?.trim()),
      approvedFolders: Array.from(APPROVED_PUBLIC_FOLDERS),
      maxUploadBytes: MAX_UPLOAD_BYTES,
      allowedMimeTypes: Object.keys(ALLOWED_MIME_TYPES),
      recentUploadsCount: runtimeState.mediaMetadata.length,
    });
  }

  // 3. Admin R2 Upload (`media:write`) with MIME allow-list, size cap, filename sanitisation, and magic-byte validation
  if (pathname === '/api/admin/uploads/r2' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const guard = await requireAdmin(request, env, 'media:write');
    if (!guard.authorized) return guard.response;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'admin_media_upload',
      limit: 30,
      windowSeconds: 300,
      identifier: guard.actor.id,
      identifierLimit: 30,
    });
    if (rateLimited) return rateLimited;

    if (!env.MEDIA_BUCKET) {
      return jsonError(
        'Cloudflare R2 binding (MEDIA_BUCKET) is not attached. Configure r2_buckets in wrangler.jsonc.',
        503,
        'R2_NOT_BOUND',
      );
    }

    const contentTypeHeader = (request.headers.get('content-type') || '').toLowerCase();
    let folder = 'products';
    let slug = 'item';
    let mimeType = '';
    let originalName = 'upload.jpg';
    let fileBytes: Uint8Array | null = null;
    let productId: string | null = null;

    if (contentTypeHeader.includes('multipart/form-data')) {
      const contentLength = Number(request.headers.get('content-length') || '0');
      if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BYTES + 256 * 1024) {
        return jsonError('Image exceeds the 8 MB upload limit.', 413, 'FILE_TOO_LARGE');
      }
      const form = await request.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        return jsonError('Form field "file" with an image file is required.', 400, 'MISSING_FILE');
      }
      folder = normalizeFolder(String(form.get('folder') || 'products'));
      originalName = sanitizeFileName(file.name || 'upload.jpg');
      slug = sanitizeSlug(String(form.get('slug') || originalName.replace(/\.[^.]+$/, ''))) || 'item';
      productId = form.get('productId') ? String(form.get('productId')).slice(0, 80) : null;
      mimeType = (file.type || '').toLowerCase().trim();
      if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
        return jsonError('Image must be non-empty and under the 8 MB upload limit.', 413, 'FILE_TOO_LARGE');
      }
      fileBytes = new Uint8Array(await file.arrayBuffer());
    } else {
      const parsed = await parseJsonBody<{
        folder?: unknown;
        slug?: unknown;
        productId?: unknown;
        fileName?: unknown;
        contentType?: unknown;
        base64Data?: unknown;
      }>(request, MAX_JSON_UPLOAD_BYTES);
      if (!parsed.ok) return parsed.response;

      folder = normalizeFolder(String(parsed.data.folder || 'products'));
      originalName = sanitizeFileName(String(parsed.data.fileName || 'upload.jpg'));
      slug =
        sanitizeSlug(String(parsed.data.slug || originalName.replace(/\.[^.]+$/, ''))) || 'item';
      productId = parsed.data.productId ? String(parsed.data.productId).slice(0, 80) : null;
      mimeType = String(parsed.data.contentType || '').toLowerCase().trim();
      const rawData = typeof parsed.data.base64Data === 'string' ? parsed.data.base64Data : '';

      if (!rawData) {
        return jsonError('base64Data or multipart file is required.', 400, 'MISSING_DATA');
      }
      fileBytes = decodeBase64ToBytes(rawData);
      if (!fileBytes || fileBytes.byteLength === 0) {
        return jsonError('Invalid base64 image payload.', 400, 'INVALID_BASE64');
      }
      if (fileBytes.byteLength > MAX_UPLOAD_BYTES) {
        return jsonError('Image exceeds the 8 MB upload limit.', 413, 'FILE_TOO_LARGE');
      }
    }

    const ext = ALLOWED_MIME_TYPES[mimeType];
    if (!ext) {
      return jsonError(
        'Unsupported image type. Allowed formats: JPEG, PNG, WebP, AVIF.',
        400,
        'UNSUPPORTED_MIME',
      );
    }

    if (!verifyImageMagicBytes(fileBytes, mimeType)) {
      return jsonError(
        'Uploaded file signature does not match the declared image format.',
        400,
        'INVALID_IMAGE_SIGNATURE',
      );
    }

    const normalizedMime = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
    const objectKey = `${folder}/${slug}/${Date.now()}-${randomHex(6)}.${ext}`;
    try {
      await env.MEDIA_BUCKET.put(objectKey, fileBytes, {
        httpMetadata: {
          contentType: normalizedMime,
          cacheControl: 'public, max-age=31536000, immutable',
        },
        customMetadata: {
          folder,
          originalName,
          uploadedAt: new Date().toISOString(),
          ...(productId ? { productId } : {}),
        },
      });
    } catch {
      console.error('[media-upload] R2 put failed');
      return jsonError('Media storage is temporarily unavailable.', 502, 'R2_UPLOAD_FAILED');
    }

    const publicUrl = buildPublicMediaUrl(objectKey, env);
    const metadataRecord = {
      object_key: objectKey,
      public_url: publicUrl,
      folder,
      product_id: productId,
      content_type: normalizedMime,
      size_bytes: fileBytes.byteLength,
      original_name: originalName,
      created_at: new Date().toISOString(),
    };

    if (isSupabaseConfigured(env)) {
      const metadataRes = await supabaseAdminFetch(env, 'product_media?on_conflict=object_key', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(metadataRecord),
      });
      if (!metadataRes || !metadataRes.ok) {
        console.error('[media-upload] Product media metadata persistence failed', metadataRes?.status ?? 'unreachable');
        try {
          // The key is freshly generated for this request; never delete a pre-existing object.
          await env.MEDIA_BUCKET.delete(objectKey);
        } catch {
          console.error('[media-upload] Compensating R2 delete failed for new object');
          return jsonError('Media upload could not be saved or safely cleaned up. Please contact support.', 502, 'MEDIA_METADATA_CLEANUP_FAILED');
        }
        return jsonError('Media upload could not be saved. Please try again.', 502, 'MEDIA_METADATA_PERSIST_FAILED');
      }
    } else if (isStrictRuntimeEnv(env)) {
      try {
        await env.MEDIA_BUCKET.delete(objectKey);
      } catch {
        console.error('[media-upload] Missing database and R2 compensation failed');
        return jsonError('Media persistence unavailable; cleanup failed.', 503, 'MEDIA_METADATA_CLEANUP_FAILED');
      }
      return jsonError('Media database is unavailable.', 503, 'MEDIA_DATABASE_UNAVAILABLE');
    }

    runtimeState.mediaMetadata.unshift(metadataRecord);
    if (runtimeState.mediaMetadata.length > 200) {
      runtimeState.mediaMetadata = runtimeState.mediaMetadata.slice(0, 200);
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'media_object_uploaded',
      entityType: 'media',
      entityId: objectKey,
      changes: { folder, contentType: normalizedMime, sizeBytes: fileBytes.byteLength },
    });

    return jsonResponse(
      {
        ok: true,
        storage: 'r2',
        objectKey,
        url: publicUrl,
        contentType: normalizedMime,
        sizeBytes: fileBytes.byteLength,
      },
      201,
    );
  }

  // 4. Admin R2 Delete (`media:write`, approved public media prefixes only)
  if (pathname.startsWith('/api/admin/uploads/r2/') && request.method === 'DELETE') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const guard = await requireAdmin(request, env, 'media:write');
    if (!guard.authorized) return guard.response;

    if (!env.MEDIA_BUCKET) {
      return jsonError('Cloudflare R2 binding is not configured.', 503, 'R2_NOT_BOUND');
    }

    const objectKey = safeDecodeURIComponent(pathname.slice('/api/admin/uploads/r2/'.length));
    if (objectKey === null) {
      return jsonError('Invalid media object path encoding.', 400, 'INVALID_MEDIA_PATH');
    }
    if (!isApprovedPublicKey(objectKey)) {
      return jsonError('Cannot delete outside approved media folders.', 403, 'FORBIDDEN_MEDIA_PATH');
    }

    const ref = await checkR2ObjectReferenced(env, objectKey);
    if (!ref.ok) {
      return jsonError(
        'Could not verify that the media object is unused. Nothing was deleted.',
        503,
        'MEDIA_REFERENCE_CHECK_FAILED',
      );
    }
    if (ref.referenced) {
      return jsonError('Media object is still referenced by a product.', 409, 'MEDIA_IN_USE');
    }

    const removed = await removeR2ObjectAndMetadata(env, objectKey);
    if (!removed.ok) {
      const status = removed.code === 'R2_NOT_BOUND' ? 503 : 502;
      return jsonError('Media deletion did not complete. It is safe to retry.', status, removed.code);
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'media_object_deleted',
      entityType: 'media',
      entityId: objectKey,
      changes: { deleted: true },
    });

    return jsonResponse({ ok: true, deleted: objectKey });
  }

  return null;
}
