import { randomHex } from '../lib/crypto';
import { assertProductionPersistence } from '../lib/env';
import {
  jsonError,
  jsonResponse,
  parseJsonBody,
  safeDecodeURIComponent,
  sanitizeSlug,
} from '../lib/http';
import { enforceRateLimit } from '../lib/rateLimit';
import { recordAuditLog, runtimeState, supabaseAdminFetch } from '../lib/state';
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

export async function deleteR2ObjectsIfOrphaned(
  env: Env,
  objectKeys: string[],
  excludeProductId: string,
  actor: { id?: string | null; role: 'admin' | 'super_admin' | 'system' },
): Promise<string[]> {
  const uniqueKeys = Array.from(
    new Set(objectKeys.map((k) => k.trim()).filter((k) => isApprovedPublicKey(k))),
  );
  if (uniqueKeys.length === 0) return [];

  const deletedKeys: string[] = [];

  for (const objectKey of uniqueKeys) {
    // Verify no other product still references this R2 key in runtimeState
    let stillReferenced = false;
    for (const [pid, imgs] of runtimeState.productImages.entries()) {
      if (pid === excludeProductId) continue;
      if (
        imgs.some(
          (img) =>
            img.objectKey === objectKey ||
            extractR2ObjectKeyFromUrl(String(img.src || ''), env) === objectKey,
        )
      ) {
        stillReferenced = true;
        break;
      }
    }

    // Verify no other product still references this R2 key in Supabase product_images
    if (!stillReferenced) {
      const checkRes = await supabaseAdminFetch(
        env,
        `product_images?object_key=eq.${encodeURIComponent(objectKey)}&product_id=neq.${encodeURIComponent(excludeProductId)}&select=id&limit=1`,
        { method: 'GET' },
      );
      if (checkRes && checkRes.ok) {
        const rows = (await checkRes.json()) as unknown[];
        if (Array.isArray(rows) && rows.length > 0) {
          stillReferenced = true;
        }
      }
    }

    if (stillReferenced) continue;

    if (env.MEDIA_BUCKET) {
      await env.MEDIA_BUCKET.delete(objectKey);
    }

    runtimeState.mediaMetadata = runtimeState.mediaMetadata.filter(
      (m) => m.object_key !== objectKey,
    );

    await supabaseAdminFetch(
      env,
      `product_media?object_key=eq.${encodeURIComponent(objectKey)}`,
      { method: 'DELETE' },
    );

    await recordAuditLog(env, {
      actorUserId: actor.id,
      actorRole: actor.role,
      action: 'media_object_deleted',
      entityType: 'media',
      entityId: objectKey,
      changes: { deleted: true, reason: 'orphaned_product_image', productId: excludeProductId },
    });

    deletedKeys.push(objectKey);
  }

  return deletedKeys;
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

    runtimeState.mediaMetadata.unshift(metadataRecord);
    if (runtimeState.mediaMetadata.length > 200) {
      runtimeState.mediaMetadata = runtimeState.mediaMetadata.slice(0, 200);
    }

    await supabaseAdminFetch(env, 'product_media', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(metadataRecord),
    });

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

    await env.MEDIA_BUCKET.delete(objectKey);
    runtimeState.mediaMetadata = runtimeState.mediaMetadata.filter(
      (m) => m.object_key !== objectKey,
    );

    await supabaseAdminFetch(
      env,
      `product_media?object_key=eq.${encodeURIComponent(objectKey)}`,
      { method: 'DELETE' },
    );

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
