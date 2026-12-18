const REDIRECT_TO_CANONICAL_HOSTS = new Set([
  'www.mktraders.cc',
  'mktraders.in',
  'www.mktraders.in',
]);

const NON_REDIRECT_PATH_PREFIXES = [
  '/api',
  '/auth',
  '/payment',
  '/reset-password',
  '/verify-email',
  '/_next',
];

function isHttpsForwarded(request: Request): boolean {
  const cfVisitor = request.headers.get('cf-visitor');
  if (cfVisitor && cfVisitor.includes('"https"')) {
    return true;
  }
  const forwardedProto = request.headers.get('x-forwarded-proto');
  return forwardedProto?.split(',')[0]?.trim().toLowerCase() === 'https';
}

function matchesPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function isRedirectExcludedPath(pathname: string): boolean {
  return NON_REDIRECT_PATH_PREFIXES.some((prefix) => matchesPathPrefix(pathname, prefix));
}

/**
 * Redirects GET/HEAD page navigation on www.mktraders.cc, http://mktraders.cc, and legacy
 * mktraders.in hosts to the canonical HTTPS apex origin https://mktraders.cc (301).
 *
 * Never redirects:
 * - Non-GET/HEAD requests (POST/PUT/PATCH/DELETE/OPTIONS)
 * - API & webhook endpoints (/api, /api/*)
 * - Auth / OAuth / PKCE / password recovery callbacks (/auth/*, /reset-password, /verify-email)
 * - Gateway payment return callbacks (/payment, /payment/*)
 * - Internal Next.js asset/chunk requests (/_next/*)
 * - localhost, 127.0.0.1, *.workers.dev, and *.run.app preview hosts
 */
export function resolveCanonicalDomainRedirect(request: Request): Response | null {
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

  if (isRedirectExcludedPath(url.pathname)) {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const shouldForceCanonicalHost = REDIRECT_TO_CANONICAL_HOSTS.has(host);
  const shouldUpgradeApexHttp =
    host === 'mktraders.cc' && url.protocol === 'http:' && !isHttpsForwarded(request);

  if (!shouldForceCanonicalHost && !shouldUpgradeApexHttp) {
    return null;
  }

  const target = `https://mktraders.cc${url.pathname}${url.search}`;
  return new Response(null, {
    status: 301,
    headers: {
      Location: target,
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
