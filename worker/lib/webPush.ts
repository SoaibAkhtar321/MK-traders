import type { Env } from '../types';

/**
 * Pure Web Standards Web Push utility for Cloudflare Workers:
 * - RFC 8292 VAPID ES256 JWT signing via Web Crypto (`ECDSA P-256 SHA-256`)
 * - RFC 8291 (`aes128gcm`) payload encryption via Web Crypto (`ECDH P-256` + `HKDF-SHA256` + `AES-GCM`)
 * - SSRF-hardened endpoint validation (`https:` only, rejects loopback/private/IP literals)
 */

const textEncoder = new TextEncoder();

export interface WebPushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
  orderNumber?: string | null;
  eventType?: string;
  timestamp?: string;
}

export interface PushDeliveryOutcome {
  ok: boolean;
  status: number;
  expired: boolean;
  retryable: boolean;
  error?: string;
}

const PRIVATE_OR_LOCAL_IPV4_RE =
  /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(value: string): Uint8Array {
  const normalized = value.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length === 0) {
    throw new Error('Invalid base64url encoding');
  }
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function isValidVapidSubject(subject: string | undefined): boolean {
  if (!subject) return false;
  const trimmed = subject.trim();
  if (trimmed.startsWith('mailto:')) {
    const email = trimmed.slice('mailto:'.length);
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }
  if (trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'https:' && Boolean(parsed.hostname);
    } catch {
      return false;
    }
  }
  return false;
}

export function isValidVapidPublicKey(publicKey: string | undefined): boolean {
  if (!publicKey) return false;
  try {
    const bytes = fromBase64Url(publicKey);
    return bytes.length === 65 && bytes[0] === 0x04;
  } catch {
    return false;
  }
}

export function isValidVapidPrivateKey(privateKey: string | undefined): boolean {
  if (!privateKey) return false;
  try {
    const bytes = fromBase64Url(privateKey);
    return bytes.length === 32;
  } catch {
    return false;
  }
}

export function isVapidConfigured(env: Env): boolean {
  return (
    isValidVapidPublicKey(env.VAPID_PUBLIC_KEY) &&
    isValidVapidPrivateKey(env.VAPID_PRIVATE_KEY) &&
    isValidVapidSubject(env.VAPID_SUBJECT)
  );
}

const ALLOWED_EXACT_PUSH_HOSTS = new Set<string>([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'updates-autopush.stage.mozaws.net',
  'updates-autopush.dev.mozaws.net',
  'notify.windows.com',
  'push.samsungosp.com',
]);

const ALLOWED_PUSH_HOST_SUFFIXES = [
  '.fcm.googleapis.com',
  '.notify.windows.com',
  '.push.apple.com',
  '.push.samsungosp.com',
] as const;

export function isAllowedWebPushHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  if (ALLOWED_EXACT_PUSH_HOSTS.has(host)) return true;
  return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Validates that a browser push endpoint is a public HTTPS URL on standard port 443
 * belonging to an official Web Push service vendor (mitigates SSRF against internal/arbitrary hosts).
 */
export function isValidPushEndpointUrl(raw: string): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length < 12 || trimmed.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.port && parsed.port !== '443') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return false;
  }
  // Reject IPv4 and IPv6 literals
  if (PRIVATE_OR_LOCAL_IPV4_RE.test(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return false;
  }
  if (host.startsWith('[') || host.includes(':')) {
    return false;
  }
  if (!host.includes('.')) return false;
  return isAllowedWebPushHost(host);
}

export function validatePushSubscriptionKeys(p256dh: string, auth: string): boolean {
  try {
    const p256dhBytes = fromBase64Url(p256dh);
    const authBytes = fromBase64Url(auth);
    return p256dhBytes.length === 65 && p256dhBytes[0] === 0x04 && authBytes.length === 16;
  } catch {
    return false;
  }
}

async function importVapidSigningKey(
  publicKeyB64Url: string,
  privateKeyB64Url: string,
): Promise<CryptoKey> {
  const pub = fromBase64Url(publicKeyB64Url);
  const priv = fromBase64Url(privateKeyB64Url);
  if (pub.length !== 65 || pub[0] !== 0x04 || priv.length !== 32) {
    throw new Error('Invalid VAPID P-256 key material');
  }
  const x = toBase64Url(pub.slice(1, 33));
  const y = toBase64Url(pub.slice(33, 65));
  const d = toBase64Url(priv);
  return crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x, y, d, ext: false },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

export async function createVapidJwt(params: {
  audience: string;
  subject: string;
  publicKey: string;
  privateKey: string;
  expiresInSeconds?: number;
}): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = nowSec + Math.min(24 * 3600, Math.max(60, params.expiresInSeconds ?? 12 * 3600));
  const header = toBase64Url(textEncoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = toBase64Url(
    textEncoder.encode(
      JSON.stringify({
        aud: params.audience,
        exp,
        sub: params.subject,
      }),
    ),
  );
  const signingInput = `${header}.${claims}`;
  const key = await importVapidSigningKey(params.publicKey, params.privateKey);
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      textEncoder.encode(signingInput),
    ),
  );
  return `${signingInput}.${toBase64Url(signature)}`;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, toArrayBuffer(data));
  return new Uint8Array(sig);
}

async function hkdfExpandSingleBlock(
  prk: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const input = concatBytes(info, new Uint8Array([0x01]));
  const okm = await hmacSha256(prk, input);
  return okm.slice(0, length);
}

/**
 * Encrypts a UTF-8 push message using RFC 8291 (`aes128gcm`) Web Push encryption.
 */
export async function encryptWebPushPayload(params: {
  payloadJson: string;
  userPublicKeyB64Url: string;
  authSecretB64Url: string;
  salt?: Uint8Array;
}): Promise<Uint8Array> {
  const uaPublicBytes = fromBase64Url(params.userPublicKeyB64Url);
  const authSecretBytes = fromBase64Url(params.authSecretB64Url);
  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh public key');
  }
  if (authSecretBytes.length !== 16) {
    throw new Error('Invalid subscriber auth secret');
  }

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(uaPublicBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  const asKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const asPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey('raw', asKeyPair.publicKey),
  );
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublicKey },
      asKeyPair.privateKey,
      256,
    ),
  );

  const salt =
    params.salt && params.salt.length === 16
      ? params.salt
      : crypto.getRandomValues(new Uint8Array(16));

  // RFC 8291 Section 3.3 / 3.4 key schedule
  const prkKey = await hmacSha256(authSecretBytes, sharedSecret);
  const keyInfo = concatBytes(
    textEncoder.encode('WebPush: info\0'),
    uaPublicBytes,
    asPublicBytes,
  );
  const ikm = await hkdfExpandSingleBlock(prkKey, keyInfo, 32);

  const prk = await hmacSha256(salt, ikm);
  const cek = await hkdfExpandSingleBlock(
    prk,
    textEncoder.encode('Content-Encoding: aes128gcm\0'),
    16,
  );
  const nonce = await hkdfExpandSingleBlock(
    prk,
    textEncoder.encode('Content-Encoding: nonce\0'),
    12,
  );

  const plaintext = textEncoder.encode(params.payloadJson);
  // RFC 8188 single final record padding delimiter (0x02)
  const record = concatBytes(plaintext, new Uint8Array([0x02]));

  const aesKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(cek),
    { name: 'AES-GCM', length: 128 },
    false,
    ['encrypt'],
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(nonce), tagLength: 128 },
      aesKey,
      toArrayBuffer(record),
    ),
  );

  // RFC 8188 aes128gcm content-coding header: salt(16) || rs(4 BE) || idlen(1=65) || keyid(65)
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096, false);
  const idLen = new Uint8Array([asPublicBytes.length]);

  return concatBytes(salt, rs, idLen, asPublicBytes, ciphertext);
}

/**
 * Signs and delivers an encrypted Web Push payload to a browser push service endpoint.
 */
export async function sendWebPushMessage(
  env: Env,
  subscription: { endpoint: string; p256dh: string; auth: string },
  payload: WebPushPayload,
): Promise<PushDeliveryOutcome> {
  if (!isVapidConfigured(env)) {
    return {
      ok: false,
      status: 0,
      expired: false,
      retryable: true,
      error: 'VAPID configuration is incomplete on the server.',
    };
  }
  if (!isValidPushEndpointUrl(subscription.endpoint)) {
    return {
      ok: false,
      status: 400,
      expired: true,
      retryable: false,
      error: 'Invalid or unsafe push endpoint URL.',
    };
  }
  if (!validatePushSubscriptionKeys(subscription.p256dh, subscription.auth)) {
    return {
      ok: false,
      status: 400,
      expired: true,
      retryable: false,
      error: 'Invalid push subscription key material.',
    };
  }

  const endpointUrl = new URL(subscription.endpoint);
  const audience = endpointUrl.origin;
  const vapidPublicKey = env.VAPID_PUBLIC_KEY!.trim();
  const vapidPrivateKey = env.VAPID_PRIVATE_KEY!.trim();
  const vapidSubject = env.VAPID_SUBJECT!.trim();

  let bodyBytes: Uint8Array;
  let jwt: string;
  try {
    const serialized = JSON.stringify({
      title: payload.title.slice(0, 140),
      body: payload.body.slice(0, 320),
      url: payload.url.startsWith('/') ? payload.url : '/',
      tag: payload.tag || payload.orderNumber || 'mk-traders-alert',
      orderNumber: payload.orderNumber || null,
      eventType: payload.eventType || 'order_update',
      timestamp: payload.timestamp || new Date().toISOString(),
    });
    const encrypted = await encryptWebPushPayload({
      payloadJson: serialized,
      userPublicKeyB64Url: subscription.p256dh,
      authSecretB64Url: subscription.auth,
    });
    bodyBytes = encrypted;
    jwt = await createVapidJwt({
      audience,
      subject: vapidSubject,
      publicKey: vapidPublicKey,
      privateKey: vapidPrivateKey,
    });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      expired: true,
      retryable: false,
      error: err instanceof Error ? err.message : 'Failed to encrypt push payload.',
    };
  }

  try {
    const response = await fetch(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `vapid t=${jwt}, k=${vapidPublicKey}`,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '86400',
        Urgency: 'normal',
      },
      body: toArrayBuffer(bodyBytes),
    });

    if (response.status >= 200 && response.status < 300) {
      return { ok: true, status: response.status, expired: false, retryable: false };
    }

    const errText = (await response.text().catch(() => '')).trim().slice(0, 200);
    if (response.status === 404 || response.status === 410) {
      return {
        ok: false,
        status: response.status,
        expired: true,
        retryable: false,
        error: errText || `Push subscription expired (${response.status}).`,
      };
    }

    if (response.status === 429 || response.status >= 500) {
      return {
        ok: false,
        status: response.status,
        expired: false,
        retryable: true,
        error: errText || `Push service temporary error (${response.status}).`,
      };
    }

    return {
      ok: false,
      status: response.status,
      expired: false,
      retryable: false,
      error: errText || `Push service rejected request (${response.status}).`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      expired: false,
      retryable: true,
      error: err instanceof Error ? err.message : 'Network error sending Web Push.',
    };
  }
}
