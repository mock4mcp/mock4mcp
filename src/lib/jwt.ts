/** Compact HS256 JWTs on WebCrypto. Everything the OAuth server issues is a signed, self-contained token. */
const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(data: ArrayBuffer | Uint8Array | string): string {
  const bytes = typeof data === "string" ? enc.encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const keys = new Map<string, Promise<CryptoKey>>();
function key(secret: string): Promise<CryptoKey> {
  let k = keys.get(secret);
  if (!k) {
    k = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    keys.set(secret, k);
  }
  return k;
}

export interface Claims {
  typ: string;
  exp?: number;
  iat?: number;
  [k: string]: unknown;
}

export async function signJwt(claims: Claims, secret: string, ttlSeconds?: number): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const body = { iat: now, ...claims, ...(ttlSeconds ? { exp: now + ttlSeconds } : {}) };
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify(body));
  const sig = await crypto.subtle.sign("HMAC", await key(secret), enc.encode(`${head}.${payload}`));
  return `${head}.${payload}.${b64url(sig)}`;
}

export async function verifyJwt<T extends Claims = Claims>(token: string, secret: string, typ: string, opts: { ignoreExp?: boolean } = {}): Promise<T | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await key(secret), b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const claims = JSON.parse(dec.decode(b64urlDecode(parts[1]))) as T;
    if (claims.typ !== typ) return null;
    if (!opts.ignoreExp && claims.exp && claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

export async function sha256b64url(input: string): Promise<string> {
  return b64url(await crypto.subtle.digest("SHA-256", enc.encode(input)));
}
