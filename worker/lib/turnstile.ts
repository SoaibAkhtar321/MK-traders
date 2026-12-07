import { isProductionEnv } from './env';
import { jsonError } from './http';
import { getClientIp } from './rateLimit';
import type { Env } from '../types';

interface TurnstileSiteverifyResponse {
  success?: boolean;
  'error-codes'?: string[];
  hostname?: string;
}

/**
 * Verifies a Cloudflare Turnstile token server-side via siteverify.
 * - Production: ALWAYS fails closed if secret is unset or token is missing/invalid.
 * - Development: verifies strictly when TURNSTILE_SECRET_KEY is configured; allows local testing when unset.
 */
export async function verifyTurnstileToken(
  request: Request,
  env: Env,
  token: unknown,
): Promise<{ ok: true; skipped?: boolean } | { ok: false; response: Response }> {
  const secret = env.TURNSTILE_SECRET_KEY?.trim() || '';
  const isProd = isProductionEnv(env);

  if (!secret) {
    if (isProd) {
      return {
        ok: false,
        response: jsonError(
          'Bot protection verification is not configured on this server.',
          503,
          'TURNSTILE_NOT_CONFIGURED',
        ),
      };
    }
    return { ok: true, skipped: true };
  }

  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!trimmedToken || trimmedToken.length > 4096) {
    return {
      ok: false,
      response: jsonError(
        'Please complete the security verification challenge and try again.',
        400,
        'TURNSTILE_REQUIRED',
      ),
    };
  }

  try {
    const ip = getClientIp(request);
    const form = new URLSearchParams({
      secret,
      response: trimmedToken,
      ...(ip && ip !== 'unknown' ? { remoteip: ip } : {}),
    });

    const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });

    if (!verifyRes.ok) {
      return {
        ok: false,
        response: jsonError(
          'Security verification service could not be reached. Please retry.',
          502,
          'TURNSTILE_UNREACHABLE',
        ),
      };
    }

    const result = (await verifyRes.json()) as TurnstileSiteverifyResponse;
    if (!result.success) {
      return {
        ok: false,
        response: jsonError(
          'Security verification expired or failed. Please complete the challenge again.',
          403,
          'TURNSTILE_FAILED',
        ),
      };
    }

    if (isProd && typeof result.hostname === 'string' && result.hostname.trim() && env.APP_URL?.trim()) {
      try {
        const expectedHost = new URL(env.APP_URL.trim()).hostname.toLowerCase();
        const actualHost = result.hostname.trim().toLowerCase();
        if (expectedHost && actualHost !== expectedHost) {
          return {
            ok: false,
            response: jsonError(
              'Security verification domain mismatch. Please reload the page and try again.',
              403,
              'TURNSTILE_HOSTNAME_MISMATCH',
            ),
          };
        }
      } catch {
        // Ignore malformed APP_URL
      }
    }

    return { ok: true };
  } catch {
    return {
      ok: false,
      response: jsonError(
        'Security verification check failed. Please try again.',
        502,
        'TURNSTILE_ERROR',
      ),
    };
  }
}
