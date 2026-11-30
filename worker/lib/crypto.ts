const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Ephemeral isolate-level fallback signing secret when SESSION_SECRET env var is unset
let ephemeralSigningSecret: string | null = null;

export function getSigningSecret(envSecret?: string): string {
  if (envSecret && envSecret.trim().length >= 16) {
    return envSecret.trim();
  }
  if (!ephemeralSigningSecret) {
    ephemeralSigningSecret = randomHex(32);
  }
  return ephemeralSigningSecret;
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
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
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

/**
 * Derives a password hash using Web Crypto PBKDF2-SHA256 (100,000 iterations).
 */
export async function hashPasscode(passcode: string, saltHex: string): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(passcode),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: textEncoder.encode(saltHex),
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return bytesToHex(new Uint8Array(derivedBits));
}

export async function hmacSha256Bytes(secret: string, message: string | ArrayBuffer): Promise<Uint8Array> {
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

export async function hmacSha256Hex(secret: string, message: string | ArrayBuffer): Promise<string> {
  return bytesToHex(await hmacSha256Bytes(secret, message));
}

export async function hmacSha256Base64(secret: string, message: string | ArrayBuffer): Promise<string> {
  return bytesToBase64(await hmacSha256Bytes(secret, message));
}

export async function sha256Hex(message: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(message));
  return bytesToHex(new Uint8Array(digest));
}

export type SignedAdminRole = 'admin' | 'super_admin';

export interface VerifiedAdminTokenClaims {
  role: SignedAdminRole;
  jti: string;
  iat: number;
  exp: number;
}

export async function createAdminToken(
  secret: string,
  role: SignedAdminRole = 'super_admin',
): Promise<{ token: string; jti: string; exp: number }> {
  const iat = Date.now();
  const exp = iat + 1000 * 60 * 60 * 12; // 12 hours
  const jti = randomHex(12);
  const payload = JSON.stringify({
    role,
    iat,
    exp,
    jti,
  });
  const encoded = base64UrlEncode(payload);
  const sigBytes = await hmacSha256Bytes(secret, encoded);
  return {
    token: `${encoded}.${base64UrlEncode(sigBytes)}`,
    jti,
    exp,
  };
}

export async function verifyAdminToken(
  token: string,
  secret: string,
): Promise<VerifiedAdminTokenClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  const expectedSig = base64UrlEncode(await hmacSha256Bytes(secret, encoded));
  if (!timingSafeEqualString(providedSig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecodeToString(encoded)) as {
      role?: string;
      iat?: number;
      exp?: number;
      jti?: string;
    };
    const validRole = parsed.role === 'admin' || parsed.role === 'super_admin';
    if (
      !validRole ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now() ||
      typeof parsed.jti !== 'string' ||
      !parsed.jti
    ) {
      return null;
    }
    return {
      role: parsed.role as SignedAdminRole,
      jti: parsed.jti,
      iat: typeof parsed.iat === 'number' ? parsed.iat : Date.now(),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}
