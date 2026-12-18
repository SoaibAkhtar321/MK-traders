import type { Env } from '../types';

export const PREVIEW_DISALLOW_ROBOTS_TXT = 'User-agent: *\nDisallow: /\n';

/**
 * Identifies non-canonical preview, local, development, or staging hostnames
 * that must never be indexed as duplicate production sites.
 *
 * Production custom domain `mktraders.cc` (when APP_ENV is 'production' or unset)
 * is never treated as a preview host.
 */
export function isNonIndexablePreviewHost(
  hostname: string,
  env?: Pick<Env, 'APP_ENV'>,
): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) {
    return true;
  }

  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '[::1]' ||
    host.endsWith('.workers.dev') ||
    host.endsWith('.run.app')
  ) {
    return true;
  }

  const appEnv = typeof env?.APP_ENV === 'string' ? env.APP_ENV.trim().toLowerCase() : '';
  if (appEnv && appEnv !== 'production') {
    return true;
  }

  return false;
}

/**
 * Serves `Disallow: /` for `/robots.txt` on dev/staging/`*.workers.dev`/`*.run.app` hosts.
 */
export function resolvePreviewRobotsResponse(
  request: Request,
  env?: Pick<Env, 'APP_ENV'>,
): Response | null {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return null;
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }

  if (url.pathname !== '/robots.txt') {
    return null;
  }

  if (!isNonIndexablePreviewHost(url.hostname, env)) {
    return null;
  }

  return new Response(method === 'HEAD' ? null : PREVIEW_DISALLOW_ROBOTS_TXT, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

/**
 * Adds `X-Robots-Tag: noindex, nofollow` to responses served on non-canonical preview hosts
 * without ever mutating responses served on https://mktraders.cc.
 */
export function applyPreviewNoIndexHeader(
  request: Request,
  response: Response,
  env?: Pick<Env, 'APP_ENV'>,
): Response {
  if (response.status === 101) {
    return response;
  }

  let hostname = '';
  try {
    hostname = new URL(request.url).hostname;
  } catch {
    return response;
  }

  if (!isNonIndexablePreviewHost(hostname, env)) {
    return response;
  }

  const headers = new Headers(response.headers);
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
