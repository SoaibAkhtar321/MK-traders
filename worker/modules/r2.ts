import { randomHex } from '../lib/crypto';
import { jsonError, jsonResponse, parseJsonBody, sanitizeSlug } from '../lib/http';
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

function normalizeFolder(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  return APPROVED_PUBLIC_FOLDERS.has(cleaned) ? cleaned : 'products';
}

function isApprovedPublicKey(objectKey: string): boolean {
  if (!objectKey || objectKey.includes('..') || objectKey.startsWith('/') || objectKey.includes('\\')) {
    return false;
  }
  const topFolder = objectKey.split('/')[0];
  return APPROVED_PUBLIC_FOLDERS.has(topFolder);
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
    const objectKey = decodeURIComponent(pathname.slice('/api/media/'.length));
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
    headers.set('etag', object.httpEtag);
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    headers.set('X-Content-Type-Options', 'nosniff');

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

  // 3. Admin R2 Upload (`media:write`)
  if (pathname === '/api/admin/uploads/r2' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'media:write');
    if (!guard.authorized) return guard.response;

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
      const form = await request.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        return jsonError('Form field "file" with an image file is required.', 400, 'MISSING_FILE');
      }
      folder = normalizeFolder(String(form.get('folder') || 'products'));
      slug = sanitizeSlug(String(form.get('slug') || file.name.replace(/\.[^.]+$/, ''))) || 'item';
      productId = form.get('productId') ? String(form.get('productId')).slice(0, 80) : null;
      mimeType = (file.type || '').toLowerCase();
      originalName = file.name || 'upload';
      if (file.size > MAX_UPLOAD_BYTES) {
        return jsonError('Image exceeds the 8 MB upload limit.', 413, 'FILE_TOO_LARGE');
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
      }>(request);
      if (!parsed.ok) return parsed.response;

      folder = normalizeFolder(String(parsed.data.folder || 'products'));
      originalName = String(parsed.data.fileName || 'upload.jpg').slice(0, 120);
      slug =
        sanitizeSlug(String(parsed.data.slug || originalName.replace(/\.[^.]+$/, ''))) || 'item';
      productId = parsed.data.productId ? String(parsed.data.productId).slice(0, 80) : null;
      mimeType = String(parsed.data.contentType || '').toLowerCase();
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

    const objectKey = `${folder}/${slug}/${Date.now()}-${randomHex(6)}.${ext}`;
    await env.MEDIA_BUCKET.put(objectKey, fileBytes, {
      httpMetadata: {
        contentType: mimeType,
        cacheControl: 'public, max-age=31536000, immutable',
      },
      customMetadata: {
        folder,
        originalName: originalName.slice(0, 120),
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
      content_type: mimeType,
      size_bytes: fileBytes.byteLength,
      original_name: originalName.slice(0, 120),
      created_at: new Date().toISOString(),
    };

    runtimeState.mediaMetadata.unshift(metadataRecord);
    if (runtimeState.mediaMetadata.length > 200) {
      runtimeState.mediaMetadata = runtimeState.mediaMetadata.slice(0, 200);
    }

    // Store image metadata (not binary!) in Supabase when configured
    await supabaseAdminFetch(env, 'product_media', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(metadataRecord),
    });

    return jsonResponse(
      {
        ok: true,
        storage: 'r2',
        objectKey,
        url: publicUrl,
        contentType: mimeType,
        sizeBytes: fileBytes.byteLength,
      },
      201,
    );
  }

  // 4. Admin R2 Delete (`media:write`, approved public media prefixes only)
  if (pathname.startsWith('/api/admin/uploads/r2/') && request.method === 'DELETE') {
    const guard = await requireAdmin(request, env, 'media:write');
    if (!guard.authorized) return guard.response;

    if (!env.MEDIA_BUCKET) {
      return jsonError('Cloudflare R2 binding is not configured.', 503, 'R2_NOT_BOUND');
    }

    const objectKey = decodeURIComponent(pathname.slice('/api/admin/uploads/r2/'.length));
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
