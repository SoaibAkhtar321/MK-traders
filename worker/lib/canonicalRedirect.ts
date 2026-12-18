const REDIRECT_TO_CANONICAL_HOSTS = new Set([
  'www.mktraders.cc',
  'mktraders.in',
  'www.mktraders.in',
]);

function isHttpsForwarded(request: Request): boolean {
  const cfVisitor = request.headers.get('cf-visitor');
  if (cfVisitor && cfVisitor.includes('"https"')) {
    return true;
  }
  const forwardedProto = request.headers.get('x-forwarded-proto');
  return forwardedProto?.split(',')[0]?.trim().toLowerCase() === 'https';
}

/**
 * Redirects www.mktraders.cc, http://mktraders.cc, and legacy mktraders.in hosts
 * to the canonical HTTPS apex origin https://mktraders.cc while preserving path + query.
 * Leaves localhost, 127.0.0.1, *.workers.dev, and *.run.app untouched.
 */
export function resolveCanonicalDomainRedirect(request: Request): Response | null {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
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
  const status = request.method === 'GET' || request.method === 'HEAD' ? 301 : 308;
  return new Response(null, {
    status,
    headers: {
      Location: target,
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
