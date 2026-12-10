import { MissingSigningSecretError } from './lib/crypto';
import { validateWorkerEnv } from './lib/env';
import {
  applyStrictCorsHeaders,
  jsonError,
  jsonResponse,
  resolveAllowedCorsOrigin,
} from './lib/http';
import { handleAdminRoutes } from './modules/admin';
import { handleAnalyticsRoutes } from './modules/analytics';
import { handleAuthRoutes, requireAdmin } from './modules/auth';
import { handleCustomerRoutes } from './modules/customer';
import { handleEnquiryRoutes } from './modules/enquiries';
import { isEmailConfigured, processEmailOutbox } from './modules/notifications';
import { handleOrderRoutes } from './modules/orders';
import {
  detectGatewayConfig,
  handlePaymentRoutes,
  reconcilePendingPayments,
} from './modules/payments';
import { handleProductRoutes } from './modules/products';
import {
  handlePushRoutes,
  processPushOutbox,
  runWithPushExecutionContext,
  type PushExecutionContext,
} from './modules/push';
import { handleR2Routes } from './modules/r2';
import { getShippingProviderStatus, handleShippingRoutes } from './modules/shipping';
import { handleStorefrontRoutes } from './modules/storefront';
import type { Env } from './types';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * MK Traders Cloudflare Worker Entry Point
 *
 * - Serves all `/api/*` endpoints using Web Standards (no Node.js runtime dependencies).
 * - Enforces strict same-origin / APP_URL CORS on `/api/*` (exempting server-to-server webhooks).
 * - Applies `no-store` & `X-Robots-Tag: noindex` headers on all `/api/admin/*` routes.
 * - Guarantees unknown `/api/*` paths return JSON 404 (never falls back to HTML).
 */
const workerHandler = {
  async fetch(
    request: Request,
    env: Env,
    ctx?: PushExecutionContext,
  ): Promise<Response> {
    return runWithPushExecutionContext(ctx, async () => {
      const url = new URL(request.url);
      const pathname = url.pathname;

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        const isAdminRoute = pathname === '/api/admin' || pathname.startsWith('/api/admin/');
        const isWebhookRoute = pathname.startsWith('/api/payments/webhook/');
        const originHeader = request.headers.get('origin')?.trim() || '';
        const allowedOrigin = resolveAllowedCorsOrigin(request, env);

        // Strict CORS preflight handling
        if (request.method === 'OPTIONS') {
          if (originHeader && !allowedOrigin) {
            return jsonError('Cross-origin API access is not permitted.', 403, 'CORS_ORIGIN_DENIED');
          }
          const preflightHeaders: Record<string, string> = {
            'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers':
              'Authorization, Content-Type, Idempotency-Key, X-Order-Token',
            'Access-Control-Max-Age': '600',
            Vary: 'Origin',
          };
          if (allowedOrigin) {
            preflightHeaders['Access-Control-Allow-Origin'] = allowedOrigin;
            preflightHeaders['Access-Control-Allow-Credentials'] = 'true';
          }
          return new Response(null, { status: 204, headers: preflightHeaders });
        }

        // Reject disallowed browser cross-origin mutating calls (webhooks are server-to-server)
        if (!isWebhookRoute && originHeader && !allowedOrigin && MUTATING_METHODS.has(request.method)) {
          return jsonError('Cross-origin API request denied.', 403, 'CORS_ORIGIN_DENIED');
        }

        try {
          if (pathname === '/api/health' && request.method === 'GET') {
            const envReport = validateWorkerEnv(env);
            let showDiagnostics = envReport.environment === 'development';

            if (!showDiagnostics) {
              const authHeader = request.headers.get('authorization') || '';
              if (authHeader.startsWith('Bearer ')) {
                const adminGuard = await requireAdmin(request, env, 'dashboard:read');
                if (adminGuard.authorized) {
                  showDiagnostics = true;
                }
              }
            }

            const basePayload = {
              status: envReport.ready ? 'ok' : 'degraded',
              service: 'mk-traders-api',
              ready: envReport.ready,
              timestamp: new Date().toISOString(),
            };

            let payload: Record<string, unknown> = basePayload;
            if (showDiagnostics) {
              const gateway = detectGatewayConfig(env);
              const shipping = getShippingProviderStatus(env);
              payload = {
                ...basePayload,
                runtime: 'cloudflare-workers',
                environment: envReport.environment,
                missingRequiredCount: envReport.missingRequired.length,
                missingRequired: envReport.missingRequired,
                r2BindingConfigured: envReport.configured.r2Binding,
                supabaseConfigured: envReport.configured.supabase,
                sessionSecretConfigured: envReport.configured.sessionSecret,
                turnstileConfigured: envReport.configured.turnstile,
                adminMfaEnforced: envReport.configured.adminMfaEnforced,
                emailConfigured: isEmailConfigured(env),
                webPushConfigured: envReport.configured.webPush,
                shippingProvider: shipping.activeProvider,
                paymentMode: gateway.mode,
                activePaymentProvider: gateway.activeProvider,
              };
            }

            const healthResponse = jsonResponse(
              payload,
              envReport.environment !== 'development' && !envReport.ready ? 503 : 200,
            );
            return applyStrictCorsHeaders(request, env, healthResponse, false);
          }

          const routeHandlers = [
            handleAuthRoutes,
            handleAnalyticsRoutes,
            handleAdminRoutes,
            handleCustomerRoutes,
            handlePushRoutes,
            handleStorefrontRoutes,
            handleR2Routes,
            handleProductRoutes,
            handlePaymentRoutes,
            handleOrderRoutes,
            handleShippingRoutes,
            handleEnquiryRoutes,
          ];

          for (const handler of routeHandlers) {
            const response = await handler(request, env, pathname);
            if (response) {
              return applyStrictCorsHeaders(request, env, response, isAdminRoute);
            }
          }

          return applyStrictCorsHeaders(
            request,
            env,
            jsonError('API endpoint not found.', 404, 'API_NOT_FOUND'),
            isAdminRoute,
          );
        } catch (err) {
          if (err instanceof MissingSigningSecretError) {
            return applyStrictCorsHeaders(
              request,
              env,
              jsonError(
                'Service temporarily unavailable due to missing server security configuration.',
                503,
                'SERVICE_CONFIG_ERROR',
              ),
              isAdminRoute,
            );
          }
          return applyStrictCorsHeaders(
            request,
            env,
            jsonError('An internal server error occurred.', 500, 'INTERNAL_ERROR'),
            isAdminRoute,
          );
        }
      }

      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }

      return jsonError('Static assets binding is not available.', 503, 'ASSETS_UNAVAILABLE');
    });
  },

  async scheduled(
    controller: { cron: string; scheduledTime: number },
    env: Env,
    ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<void> {
    ctx.waitUntil(
      Promise.allSettled([
        reconcilePendingPayments(env),
        processEmailOutbox(env),
        processPushOutbox(env),
      ]).then(([paymentsRes, emailRes, pushRes]) => {
        const pushClaimFailed =
          pushRes.status === 'fulfilled' && Boolean(pushRes.value.claimFailed);

        if (pushClaimFailed) {
          console.error('[cron] push outbox claim failed', {
            cron: controller.cron,
            claimFailed: true,
            status: pushRes.value.claimStatus ?? 0,
            code: pushRes.value.claimErrorCode ?? null,
            error: pushRes.value.claimError ?? 'push_outbox_claim_failed',
          });
        } else if (pushRes.status === 'rejected') {
          console.error('[cron] push outbox flush failed', {
            cron: controller.cron,
            error: 'push_flush_failed',
          });
        }

        const pushLogSummary =
          pushRes.status === 'fulfilled'
            ? pushClaimFailed
              ? {
                  status: 'claim_failed' as const,
                  claimFailed: true,
                  claimStatus: pushRes.value.claimStatus ?? 0,
                  ...(pushRes.value.claimErrorCode
                    ? { claimErrorCode: pushRes.value.claimErrorCode }
                    : {}),
                  claimError: pushRes.value.claimError ?? 'push_outbox_claim_failed',
                }
              : {
                  processed: pushRes.value.processed,
                  sent: pushRes.value.sent,
                  partial: pushRes.value.partial,
                  retried: pushRes.value.retried,
                  failed: pushRes.value.failed,
                  skipped: pushRes.value.skipped,
                }
            : { error: 'push_flush_failed' };

        console.info('[cron] scheduled flush complete', {
          cron: controller.cron,
          payments:
            paymentsRes.status === 'fulfilled'
              ? paymentsRes.value
              : { error: 'reconcile_failed' },
          email:
            emailRes.status === 'fulfilled' ? emailRes.value : { error: 'email_flush_failed' },
          push: pushLogSummary,
        });
      }),
    );
  },
};

export default workerHandler;
