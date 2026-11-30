# MK Traders — Cloudflare R2 Media Storage Guide

MK Traders uses **Cloudflare R2** via the native Workers `MEDIA_BUCKET` binding (`worker/modules/media.ts`) to store uploaded product photos, category hero banners, and promotional campaign banners.

## 1. Bucket Configuration (`wrangler.jsonc`)

```jsonc
"r2_buckets": [
  {
    "binding": "MEDIA_BUCKET",
    "bucket_name": "mk-traders-media",
    "preview_bucket_name": "mk-traders-media-preview"
  }
]
```

## 2. Folder & Object Key Structure

Uploaded assets are strictly scoped to sanitized public folders:
- `products/<slug>/<timestamp>-<random>.<ext>`
- `categories/<slug>/<timestamp>-<random>.<ext>`
- `banners/<slug>/<timestamp>-<random>.<ext>`
- `uploads/<slug>/<timestamp>-<random>.<ext>`

Path traversal segments (`..`, backslashes, leading slashes) and private prefixes (such as `private/`, `invoices/`, or `exports/`) are rejected on public delivery routes.

## 3. Upload Validation Rules (`POST /api/admin/uploads/r2`)

- **Authentication**: Requires a verified Admin Bearer token (`requireAdminAuth`).
- **Allowed MIME Types**: `image/jpeg`, `image/png`, `image/webp`, `image/avif`.
- **Maximum File Size**: 10 MB per image.
- **Metadata**: Stores `uploadedAt`, `originalFilename`, `folder`, and optional `productId` in R2 custom metadata.
- **Fallback in Local Dev without R2**: When `MEDIA_BUCKET` is unavailable, Admin image pickers cleanly fall back to client-side compressed data URLs for local preview while flagging R2 status honestly via `GET /api/admin/uploads/status`.

## 4. Public Media Delivery

Two delivery modes are supported:
1. **Custom Public Domain (Recommended for Production)**: Set `R2_PUBLIC_BASE_URL` (e.g., `https://media.mktraders.in`) after attaching a custom domain to `mk-traders-media` in Cloudflare Dashboard. Upload responses return `${R2_PUBLIC_BASE_URL}/${objectKey}`.
2. **Worker Proxy Route (Zero-Config Default)**: When `R2_PUBLIC_BASE_URL` is unset, upload responses return `/api/media/${objectKey}`, served by `GET /api/media/*` with `Cache-Control: public, max-age=31536000, immutable` and `ETag` headers.

## 5. Deleting Media (`DELETE /api/admin/uploads/r2`)

Admins can delete unused objects by key via `DELETE /api/admin/uploads/r2?key=<objectKey>` (protected by `requireAdminAuth`).
