/**
 * Verifies the Cloudflare Access JWT (Cf-Access-Jwt-Assertion) so /admin is only served behind Access.
 * Checking just the presence of Access headers would be spoofable if Access were ever misconfigured,
 * so we validate the RS256 signature against the team's published keys, plus issuer, audience and expiry.
 */
import { b64urlDecode } from "../lib/jwt";

interface Jwk extends JsonWebKey { kid: string }

let certCache: { team: string; at: number; keys: Jwk[] } | null = null;

async function teamKeys(team: string): Promise<Jwk[]> {
  if (certCache && certCache.team === team && Date.now() - certCache.at < 3_600_000) return certCache.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: HTTP ${res.status}`);
  const keys = ((await res.json()) as { keys: Jwk[] }).keys;
  certCache = { team, at: Date.now(), keys };
  return keys;
}

export type AccessResult = { ok: true; email: string } | { ok: false; status: number; reason: string };

export async function verifyAccess(req: Request, team: string | undefined, aud: string | undefined): Promise<AccessResult> {
  if (!team || !aud) return { ok: false, status: 404, reason: "Admin pages are disabled until Cloudflare Access is configured (ACCESS_TEAM_DOMAIN, ACCESS_AUD)." };
  const token = req.headers.get("cf-access-jwt-assertion");
  if (!token) return { ok: false, status: 403, reason: "Missing Cloudflare Access token" };
  const [h, p, sig] = token.split(".");
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlDecode(h)));
    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(p)));
    const jwk = (await teamKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk || header.alg !== "RS256") return { ok: false, status: 403, reason: "Unknown signing key" };
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(sig), new TextEncoder().encode(`${h}.${p}`));
    const auds: string[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!valid || claims.iss !== `https://${team}` || !auds.includes(aud) || claims.exp * 1000 < Date.now()) {
      return { ok: false, status: 403, reason: "Invalid Cloudflare Access token" };
    }
    return { ok: true, email: String(claims.email ?? "") };
  } catch {
    return { ok: false, status: 403, reason: "Invalid Cloudflare Access token" };
  }
}
