const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const DEV_FALLBACK_SECRET =
  'mk-traders-local-dev-only-session-secret-replace-in-production-32ch';
let warnedDevFallback = false;

export class MissingSigningSecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MissingSigningSecretError';
  }
}

/**
 * Returns the server signing secret.
 * - Production: throws MissingSigningSecretError if unset or shorter than 32 chars (never random per-isolate).
 * - Development: logs a one-time warning and uses a fixed dev-only fallback.
 */
export function getSigningSecret(envSecret?: string, isProduction = false): string {
  const trimmed = envSecret?.trim() || '';
  if (trimmed.length >= 32) {
    return trimmed;
  }
  if (isProduction) {
    throw new MissingSigningSecretError(
      'SESSION_SECRET must be configured with at least 32 characters in production.',
    );
  }
  if (!warnedDevFallback) {
    warnedDevFallback = true;
    console.warn(
      '[MK Traders] SESSION_SECRET is unset or shorter than 32 chars. Using fixed development fallback secret.',
    );
  }
  return DEV_FALLBACK_SECRET;
}

export function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function randomInt(min: number, maxExclusive: number): number {
  const range = maxExclusive - min;
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return min + (buf[0] % range);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecodeToString(input: string): string {
  const padded =
    input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return textDecoder.decode(bytes);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Constant-time string comparison using fixed-length byte XOR accumulation.
 */
export function timingSafeEqualString(a: string, b: string): boolean {
  const aBytes = textEncoder.encode(a);
  const bBytes = textEncoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    const aByte = i < aBytes.length ? aBytes[i] : 0;
    const bByte = i < bBytes.length ? bBytes[i] : 0;
    diff |= aByte ^ bByte;
  }
  return diff === 0;
}

export async function hmacSha256Bytes(
  secret: string,
  message: string | ArrayBuffer,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const data = typeof message === 'string' ? textEncoder.encode(message) : new Uint8Array(message);
  const sig = await crypto.subtle.sign('HMAC', key, data);
  return new Uint8Array(sig);
}

export async function hmacSha256Hex(
  secret: string,
  message: string | ArrayBuffer,
): Promise<string> {
  return bytesToHex(await hmacSha256Bytes(secret, message));
}

export async function hmacSha256Base64(
  secret: string,
  message: string | ArrayBuffer,
): Promise<string> {
  return bytesToBase64(await hmacSha256Bytes(secret, message));
}

export async function sha256Hex(message: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(message));
  return bytesToHex(new Uint8Array(digest));
}

export type SignedAdminRole = 'admin' | 'super_admin';

/**
 * Decodes JWT payload claims safely (caller MUST always verify signature/session via Supabase `/auth/v1/user`).
 */
export function decodeJwtClaims(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const decoded = base64UrlDecodeToString(parts[1]);
    const parsed = JSON.parse(decoded);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
