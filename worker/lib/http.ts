import type { Env } from '../types';

const BASE_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cache-Control': 'private, no-store, max-age=0',
  Pragma: 'no-cache',
};

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...BASE_SECURITY_HEADERS,
      ...(extraHeaders || {}),
    },
  });
}

export function jsonError(
  message: string,
  status = 400,
  code?: string,
  extraHeaders?: Record<string, string>,
): Response {
  return jsonResponse(
    {
      ok: false,
      error: message,
      ...(code ? { code } : {}),
    },
    status,
    extraHeaders,
  );
}

/**
 * Strict same-origin / APP_URL CORS check for `/api/*`.
 * Never emits wildcard `*` CORS headers.
 */
export function resolveAllowedCorsOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get('origin')?.trim();
  if (!origin) return null;

  let reqOrigin: string;
  try {
    reqOrigin = new URL(request.url).origin;
  } catch {
    return null;
  }

  const allowed = new Set<string>([reqOrigin]);
  const appUrl = env.APP_URL?.trim();
  if (appUrl) {
    try {
      allowed.add(new URL(appUrl).origin);
    } catch {
      // ignore malformed APP_URL
    }
  }

  return allowed.has(origin) ? origin : null;
}

export function applyStrictCorsHeaders(
  request: Request,
  env: Env,
  response: Response,
  isAdminRoute = false,
): Response {
  const headers = new Headers(response.headers);
  const allowedOrigin = resolveAllowedCorsOrigin(request, env);

  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin);
    headers.set('Access-Control-Allow-Credentials', 'true');
    headers.set('Vary', 'Origin');
  }

  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');

  if (isAdminRoute) {
    headers.set('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
    headers.set('Pragma', 'no-cache');
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const MAX_JSON_BODY_BYTES = 524_288; // 512 KB default JSON API body limit

export async function parseJsonBody<T = Record<string, unknown>>(
  request: Request,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return {
      ok: false,
      response: jsonError(
        `Request payload exceeds ${Math.round(maxBytes / 1024)} KB limit.`,
        413,
        'PAYLOAD_TOO_LARGE',
      ),
    };
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: jsonError('Unable to read request body.', 400, 'BAD_BODY'),
    };
  }

  const byteLen = new TextEncoder().encode(rawText).byteLength;
  if (byteLen > maxBytes) {
    return {
      ok: false,
      response: jsonError(
        `Request payload exceeds ${Math.round(maxBytes / 1024)} KB limit.`,
        413,
        'PAYLOAD_TOO_LARGE',
      ),
    };
  }

  if (!rawText.trim()) {
    return { ok: true, data: {} as T };
  }

  try {
    const parsed = JSON.parse(rawText) as T;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: jsonError('JSON object payload expected.', 400, 'INVALID_JSON'),
      };
    }
    return { ok: true, data: parsed };
  } catch {
    return {
      ok: false,
      response: jsonError('Malformed JSON payload.', 400, 'INVALID_JSON'),
    };
  }
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function safeDecodeURIComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function sanitizeSlug(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function isSafeHttpOrMediaUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  if (/^data:image\/(jpeg|jpg|png|webp|avif);base64,/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export interface PaginationParams {
  page: number;
  limit: number;
  offset: number;
  q: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export function parsePaginationParams(
  url: URL,
  defaultLimit = 25,
  maxLimit = 100,
): PaginationParams {
  const rawPage = Number(url.searchParams.get('page') || '1');
  const rawLimit = Number(url.searchParams.get('limit') || String(defaultLimit));
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(maxLimit, Math.floor(rawLimit))
      : defaultLimit;
  const q = (url.searchParams.get('q') || '').trim().slice(0, 120);
  return {
    page,
    limit,
    offset: (page - 1) * limit,
    q,
  };
}

export function buildPaginationMeta(
  page: number,
  limit: number,
  total: number,
): PaginationMeta {
  const safeTotal = Math.max(0, Math.floor(total));
  return {
    page,
    limit,
    total: safeTotal,
    totalPages: Math.max(1, Math.ceil(safeTotal / Math.max(1, limit))),
  };
}

export function parseContentRangeTotal(headerValue: string | null, fallbackCount: number): number {
  if (!headerValue) return fallbackCount;
  const match = headerValue.match(/\/(\d+)$/);
  if (!match) return fallbackCount;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : fallbackCount;
}

