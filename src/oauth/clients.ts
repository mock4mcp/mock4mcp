/**
 * Client resolution for the authorization server.
 *
 *  1. Client ID Metadata Documents (CIMD): client_id is an https URL that serves the client's metadata.
 *     This is how Claude, ChatGPT, VS Code and other modern MCP clients identify themselves.
 *  2. Dynamic Client Registration (RFC 7591) fallback: /register returns a *signed* client_id that
 *     embeds the registered metadata, so no storage is needed.
 */
import { signJwt, verifyJwt } from "../lib/jwt";

export interface Client {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  logo_uri?: string;
  client_uri?: string;
  kind: "cimd" | "dcr";
  /** Friendly badge for well-known assistants. */
  known?: string;
}

export class ClientError extends Error {}

/** Hosts of well-known assistants whose CIMD documents we label on the consent screen. */
const KNOWN_HOSTS: [RegExp, string][] = [
  [/(^|\.)claude\.ai$|(^|\.)anthropic\.com$/, "Claude"],
  [/(^|\.)chatgpt\.com$|(^|\.)openai\.com$/, "ChatGPT"],
  [/(^|\.)cursor\.(com|sh)$/, "Cursor"],
  [/(^|\.)vscode\.dev$|(^|\.)visualstudio\.com$|(^|\.)github\.com$/, "VS Code / GitHub Copilot"],
  [/(^|\.)modelcontextprotocol\.io$/, "MCP Inspector"],
  [/(^|\.)gemini\.google\.com$|(^|\.)google\.com$/, "Gemini"],
  [/(^|\.)mistral\.ai$/, "Le Chat"],
  [/(^|\.)perplexity\.ai$/, "Perplexity"],
  [/(^|\.)windsurf\.com$|(^|\.)codeium\.com$/, "Windsurf"],
  [/(^|\.)zed\.dev$/, "Zed"],
  [/(^|\.)goose-docs\.ai$|(^|\.)block\.xyz$/, "Goose"],
];

export const KNOWN_ASSISTANT_NAMES = KNOWN_HOSTS.map(([, name]) => name);

export function knownAssistant(clientId: string): string | undefined {
  try {
    const host = new URL(clientId).hostname;
    return KNOWN_HOSTS.find(([re]) => re.test(host))?.[1];
  } catch {
    return undefined;
  }
}

export function isCimdClientId(id: string): boolean {
  return id.startsWith("https://");
}

function validateCimdUrl(id: string): URL {
  let u: URL;
  try {
    u = new URL(id);
  } catch {
    throw new ClientError("client_id is not a valid URL");
  }
  if (u.protocol !== "https:") throw new ClientError("CIMD client_id must use https");
  if (u.hash) throw new ClientError("CIMD client_id must not contain a fragment");
  if (u.username || u.password) throw new ClientError("CIMD client_id must not contain credentials");
  if (u.pathname === "/" || u.pathname === "") throw new ClientError("CIMD client_id must contain a path");
  if (/\/\.\.?(\/|$)/.test(u.pathname)) throw new ClientError("CIMD client_id must not contain dot segments");
  return u;
}

const memo = new Map<string, { at: number; client: Client }>();
const MEMO_MS = 10 * 60_000;

async function fetchCimd(id: string): Promise<Client> {
  validateCimdUrl(id);
  const hit = memo.get(id);
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.client;

  let res: Response;
  try {
    res = await fetch(id, {
      headers: { Accept: "application/json", "User-Agent": "mock4mcp-oauth/1.0 (+https://www.mock4mcp.dev)" },
      redirect: "manual",
      cf: { cacheTtl: 600, cacheEverything: true },
    } as RequestInit);
  } catch (e) {
    throw new ClientError(`Could not fetch client metadata document: ${(e as Error).message}`);
  }
  if (res.status >= 300 && res.status < 400) throw new ClientError("Client metadata document must not redirect");
  if (!res.ok) throw new ClientError(`Client metadata document returned HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > 64 * 1024) throw new ClientError("Client metadata document is too large");
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new ClientError("Client metadata document is not valid JSON");
  }
  if (doc.client_id !== id) throw new ClientError("client_id in metadata document does not match its URL");
  const redirects = doc.redirect_uris;
  if (!Array.isArray(redirects) || !redirects.length || !redirects.every((r) => typeof r === "string")) {
    throw new ClientError("Client metadata document must list redirect_uris");
  }
  const method = doc.token_endpoint_auth_method;
  if (typeof method === "string" && method.startsWith("client_secret")) {
    throw new ClientError("CIMD clients cannot use shared-secret authentication");
  }
  const client: Client = {
    client_id: id,
    client_name: typeof doc.client_name === "string" ? doc.client_name : new URL(id).hostname,
    redirect_uris: redirects as string[],
    logo_uri: typeof doc.logo_uri === "string" ? doc.logo_uri : undefined,
    client_uri: typeof doc.client_uri === "string" ? doc.client_uri : undefined,
    kind: "cimd",
    known: knownAssistant(id),
  };
  memo.set(id, { at: Date.now(), client });
  return client;
}

export async function resolveClient(clientId: string, secret: string): Promise<Client> {
  if (!clientId) throw new ClientError("Missing client_id");
  if (isCimdClientId(clientId)) return fetchCimd(clientId);
  if (clientId.startsWith("dcr.")) {
    const claims = await verifyJwt(clientId.slice(4), secret, "client");
    if (!claims) throw new ClientError("Unknown or tampered client_id (re-register the client)");
    return {
      client_id: clientId,
      client_name: String(claims.client_name ?? "MCP client"),
      redirect_uris: (claims.redirect_uris as string[]) ?? [],
      logo_uri: claims.logo_uri as string | undefined,
      client_uri: claims.client_uri as string | undefined,
      kind: "dcr",
    };
  }
  throw new ClientError(
    "Unknown client_id. Use a Client ID Metadata Document URL (https://…) or register via the /register endpoint.",
  );
}

export async function registerClient(meta: Record<string, unknown>, secret: string) {
  const redirects = meta.redirect_uris;
  if (!Array.isArray(redirects) || !redirects.length || !redirects.every((r) => typeof r === "string")) {
    throw new ClientError("redirect_uris is required");
  }
  for (const r of redirects as string[]) {
    try {
      new URL(r);
    } catch {
      throw new ClientError(`Invalid redirect_uri: ${r}`);
    }
  }
  const name = typeof meta.client_name === "string" ? meta.client_name.slice(0, 120) : "MCP client";
  const authMethod = typeof meta.token_endpoint_auth_method === "string" ? meta.token_endpoint_auth_method : "none";
  const token = await signJwt(
    {
      typ: "client",
      client_name: name,
      redirect_uris: redirects,
      ...(typeof meta.logo_uri === "string" ? { logo_uri: meta.logo_uri } : {}),
      ...(typeof meta.client_uri === "string" ? { client_uri: meta.client_uri } : {}),
    },
    secret,
  );
  const clientId = `dcr.${token}`;
  const out: Record<string, unknown> = {
    ...meta,
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: redirects,
    grant_types: meta.grant_types ?? ["authorization_code", "refresh_token"],
    response_types: meta.response_types ?? ["code"],
    token_endpoint_auth_method: authMethod,
  };
  if (authMethod !== "none") {
    out.client_secret = `mock-secret-${clientId.slice(-24)}`;
    out.client_secret_expires_at = 0;
  }
  return out;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Exact match, except loopback http redirects may use any port (RFC 8252 §7.3). */
export function redirectAllowed(client: Client, redirectUri: string): boolean {
  if (client.redirect_uris.includes(redirectUri)) return true;
  let req: URL;
  try {
    req = new URL(redirectUri);
  } catch {
    return false;
  }
  if (req.protocol !== "http:" || !LOOPBACK.has(req.hostname)) return false;
  return client.redirect_uris.some((r) => {
    try {
      const reg = new URL(r);
      return reg.protocol === "http:" && reg.hostname === req.hostname && reg.pathname === req.pathname && reg.search === req.search;
    } catch {
      return false;
    }
  });
}
