/**
 * oauth.<base> — an OAuth 2.1 authorization server that authenticates nobody.
 * It speaks the real protocol (PKCE, CIMD, DCR, resource indicators, refresh tokens) so MCP clients
 * exercise their genuine auth code paths, but the "login" is just typing any test email address.
 */
import { SERVICES } from "../generated/registry";
import { esc, html, json, preflight, site, type Site } from "../lib/http";
import { sha256b64url, signJwt, verifyJwt } from "../lib/jwt";
import type { Env } from "../types";
import { logo, page } from "../web/layout";
import { annotate } from "../inspect/capture";
import { ClientError, redirectAllowed, registerClient, resolveClient, type Client } from "./clients";

export const ACCESS_TTL = 3600;
const REFRESH_TTL = 30 * 86400;
const CODE_TTL = 300;
const REQUEST_TTL = 900;

export function authServerMetadata(s: Site) {
  const issuer = s.origin("oauth");
  const scopes = new Set<string>(["mcp", "openid", "email", "profile", "offline_access"]);
  for (const svc of Object.values(SERVICES)) for (const sc of svc.scopes ?? []) scopes.add(sc);
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    revocation_endpoint: `${issuer}/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [...scopes],
    client_id_metadata_document_supported: true,
    // Auth.md: agents can register anonymously (no browser) and exchange the assertion for tokens.
    agent_auth: {
      skill: `${s.origin("www")}/auth.md`,
      identity_endpoint: `${issuer}/agent/identity`,
      identity_types_supported: ["anonymous"],
      pre_claim_scopes: ["mcp"],
    },
    protected_resources: [s.origin("www"), `${s.origin("www")}/mcp`, ...Object.keys(SERVICES).map((id) => `${s.origin(id)}/mcp`)],
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${s.origin("www")}/#connect`,
  };
}

/** Map a resource indicator (https://hubspot.mock4mcp.dev/mcp) to a service id. */
/** Map a resource indicator (https://hubspot.mock4mcp.dev/mcp) to a service id; www is the "console". */
export function serviceForResource(resource: string, env: Env): string | null {
  try {
    const u = new URL(resource);
    const sub = site(u, env.BASE_DOMAIN).sub;
    if (sub === "www") return "console";
    return sub && SERVICES[sub] ? sub : null;
  } catch {
    return null;
  }
}

export const CONSOLE_NAME = "mock4mcp Console";
const resourceName = (id: string | null) => (id === "console" ? CONSOLE_NAME : id ? SERVICES[id]?.name ?? null : null);

interface AuthzRequest {
  typ: "authz_req";
  client_id: string;
  client_name: string;
  redirect_uri: string;
  state?: string;
  scope?: string;
  resource?: string;
  code_challenge: string;
  flow: string;
}

function errorPage(s: Site, title: string, detail: string, status = 400) {
  return html(
    page({
      title: `${title} · mock4mcp`,
      wwwOrigin: s.origin("www"),
      body: `<main class="center-card"><div class="card">
  <div class="eyebrow">Authorization error</div>
  <h2>${esc(title)}</h2>
  <p class="muted">${esc(detail)}</p>
  <p class="small muted">This came from the mock4mcp OAuth server. If you're building an MCP client, this is the error your users would see.</p>
</div></main>`,
    }),
    status,
  );
}

function redirectWithError(redirectUri: string, error: string, description: string, state: string | undefined, iss: string) {
  const u = new URL(redirectUri);
  u.searchParams.set("error", error);
  u.searchParams.set("error_description", description);
  if (state) u.searchParams.set("state", state);
  u.searchParams.set("iss", iss);
  return Response.redirect(u.toString(), 302);
}

async function readParams(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(body)) if (v !== undefined && v !== null) p.set(k, String(v));
    return p;
  }
  const text = await req.text();
  return new URLSearchParams(text);
}

function tokenError(error: string, description: string, status = 400) {
  return json({ error, error_description: description }, status);
}

export async function handleOAuth(req: Request, env: Env, s: Site): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (req.method === "OPTIONS") return preflight();

  if (
    path.startsWith("/.well-known/oauth-authorization-server") ||
    path.startsWith("/.well-known/openid-configuration")
  ) {
    return json(authServerMetadata(s), 200, { "Cache-Control": "public, max-age=300" });
  }
  if (path === "/authorize" && req.method === "GET") return authorizeGet(req, url, env, s);
  if (path === "/authorize" && req.method === "POST") return authorizePost(req, env, s);
  if (path === "/token" && req.method === "POST") return token(req, env);
  if (path === "/register" && req.method === "POST") {
    try {
      const meta = (await req.json()) as Record<string, unknown>;
      const registered = await registerClient(meta, env.JWT_SECRET);
      annotate(req, { clientId: String(registered.client_id), summary: `register client "${registered.client_name}"` });
      return json(registered, 201);
    } catch (e) {
      const msg = e instanceof ClientError ? e.message : "Body must be a JSON client metadata object";
      return json({ error: "invalid_client_metadata", error_description: msg }, 400);
    }
  }
  if (path === "/agent/identity" && req.method === "POST") return agentIdentity(req, env);
  if (path === "/revoke" && req.method === "POST") return new Response(null, { status: 200, headers: { "Access-Control-Allow-Origin": "*" } });
  if (path === "/") return Response.redirect(`${s.origin("www")}/#connect`, 302);
  return json({ error: "not_found" }, 404);
}

async function authorizeGet(req: Request, url: URL, env: Env, s: Site): Promise<Response> {
  const q = url.searchParams;
  const clientId = q.get("client_id") ?? "";
  const flow = crypto.randomUUID();
  const resourceParam = q.get("resource");
  annotate(req, {
    clientId, flow, summary: "authorize: sign-in page",
    service: (resourceParam && serviceForResource(resourceParam, env)) || undefined,
  });
  const redirectUri = q.get("redirect_uri") ?? "";
  const state = q.get("state") ?? undefined;
  const iss = s.origin("oauth");

  let client: Client;
  try {
    client = await resolveClient(clientId, env.JWT_SECRET);
  } catch (e) {
    annotate(req, { summary: `authorize: client rejected (${(e as Error).message})`, isError: true });
    return errorPage(s, "Unrecognized client", (e as Error).message);
  }
  if (!redirectUri) return errorPage(s, "Missing redirect_uri", "The authorization request must include a redirect_uri.");
  if (!redirectAllowed(client, redirectUri)) {
    annotate(req, { summary: "authorize: redirect_uri not registered", isError: true });
    return errorPage(
      s,
      "Redirect URI not registered",
      `${redirectUri} is not one of the redirect_uris registered for ${client.client_name}: ${client.redirect_uris.join(", ")}`,
    );
  }
  // From here on, errors are reported back to the client per RFC 6749 §4.1.2.1.
  if (q.get("response_type") !== "code") {
    return redirectWithError(redirectUri, "unsupported_response_type", "Only response_type=code is supported", state, iss);
  }
  const challenge = q.get("code_challenge");
  if (!challenge) return redirectWithError(redirectUri, "invalid_request", "PKCE code_challenge is required", state, iss);
  if ((q.get("code_challenge_method") ?? "plain") !== "S256") {
    return redirectWithError(redirectUri, "invalid_request", "code_challenge_method must be S256", state, iss);
  }
  const resource = q.get("resource") ?? undefined;
  if (resource && !serviceForResource(resource, env)) {
    return redirectWithError(redirectUri, "invalid_target", `Unknown resource ${resource}`, state, iss);
  }

  const reqToken = await signJwt(
    {
      typ: "authz_req",
      client_id: client.client_id,
      client_name: client.client_name,
      redirect_uri: redirectUri,
      state,
      scope: q.get("scope") ?? undefined,
      resource,
      code_challenge: challenge,
      flow,
    } satisfies AuthzRequest,
    env.JWT_SECRET,
    REQUEST_TTL,
  );
  const svcId = resource ? serviceForResource(resource, env) : null;
  const svcName = resourceName(svcId);
  return signInPage(s, client, svcName, redirectUri, q.get("scope"), reqToken);
}

function signInPage(
  s: Site, client: Client, serviceName: string | null, redirectUri: string, scope: string | null, reqToken: string,
  lastEmail?: string, error?: string,
) {
  const title = serviceName ? `Sign in to ${serviceName}` : "Sign in to mock4mcp";
  const badge = client.known
    ? `<span class="pill ok">${esc(client.known)}</span>`
    : `<span class="pill">${client.kind === "cimd" ? "metadata document" : "dynamically registered"}</span>`;
  const redirectHost = (() => {
    try {
      return new URL(redirectUri).host || redirectUri;
    } catch {
      return redirectUri;
    }
  })();
  return html(
    page({
      title: `${title} · mock4mcp`,
      bare: true,
      body: `<main class="center-card">
  <div style="text-align:center;margin-bottom:18px"><span class="brand">${logo(36)}<span>mock<b>4</b>mcp</span></span></div>
  <div class="card">
    <div class="eyebrow">Mock sign-in</div>
    <h2 style="margin-bottom:10px">${esc(title)}</h2>
    <p class="muted small" style="margin-top:0"><strong style="color:var(--ink)">${esc(client.client_name)}</strong> ${badge} wants to connect.</p>
    <form method="post" action="/authorize" id="f">
      <input type="hidden" name="req" value="${esc(reqToken)}">
      <label for="email">Test email address</label>
      <input type="email" id="email" name="email" required autocomplete="email" autofocus placeholder="dev@example.com" value="${esc(lastEmail ?? "")}">
      ${error ? `<p class="small" style="color:#c0392b;margin:6px 0 0">${esc(error)}</p>` : ""}
      <p class="small muted" style="margin:8px 0 16px">No password, no verification. Any address works and simply names your private sandbox of mock data. Use the same one to see the same data.</p>
      <div class="row" style="justify-content:space-between">
        <button type="submit" name="action" value="deny">Cancel</button>
        <button type="submit" name="action" value="approve" class="primary">Continue</button>
      </div>
    </form>
  </div>
  <dl class="kv small" style="margin:16px 4px">
    <dt>Client ID</dt><dd><code>${esc(client.client_id.length > 80 ? client.client_id.slice(0, 77) + "…" : client.client_id)}</code></dd>
    <dt>Redirects to</dt><dd>${esc(redirectHost)}</dd>
    ${scope ? `<dt>Scopes</dt><dd>${esc(scope)}</dd>` : ""}
  </dl>
</main>
<script>
const e=document.getElementById('email');
if(!e.value){const m=document.cookie.match(/(?:^|; )m4m_email=([^;]+)/);if(m)e.value=decodeURIComponent(m[1]);}
document.getElementById('f').addEventListener('submit',()=>{if(e.value)document.cookie='m4m_email='+encodeURIComponent(e.value)+';path=/;max-age=31536000;secure;samesite=lax';});
</script>`,
    }),
  );
}

const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;

async function authorizePost(req: Request, env: Env, s: Site): Promise<Response> {
  const form = await req.formData();
  const r = await verifyJwt<AuthzRequest & { exp: number; [k: string]: unknown }>(String(form.get("req") ?? ""), env.JWT_SECRET, "authz_req");
  if (!r) annotate(req, { summary: "authorize: sign-in form expired", isError: true });
  if (!r) return errorPage(s, "Sign-in expired", "This sign-in form expired or was tampered with. Start the connection again from your client.");
  const iss = s.origin("oauth");
  const flowService = (r.resource && serviceForResource(r.resource, env)) || undefined;
  annotate(req, { clientId: r.client_id, flow: r.flow, service: flowService });
  if (form.get("action") === "deny") {
    annotate(req, { summary: "authorize: user cancelled" });
    return redirectWithError(r.redirect_uri, "access_denied", "The user cancelled the sign-in", r.state, iss);
  }
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 200) {
    const client = await resolveClient(r.client_id, env.JWT_SECRET).catch(() => null);
    if (!client) return errorPage(s, "Unrecognized client", "Client could not be resolved.");
    const svcId = r.resource ? serviceForResource(r.resource, env) : null;
    return signInPage(s, client, resourceName(svcId), r.redirect_uri, r.scope ?? null, String(form.get("req")), email, "Enter a valid email address, e.g. dev@example.com");
  }
  annotate(req, { owner: email, summary: "authorize: signed in, redirecting with code" });
  const code = await signJwt(
    {
      typ: "code",
      flow: r.flow,
      sub: email,
      client_id: r.client_id,
      redirect_uri: r.redirect_uri,
      scope: r.scope,
      resource: r.resource,
      code_challenge: r.code_challenge,
      jti: crypto.randomUUID(),
    },
    env.JWT_SECRET,
    CODE_TTL,
  );
  const u = new URL(r.redirect_uri);
  u.searchParams.set("code", code);
  if (r.state) u.searchParams.set("state", r.state);
  u.searchParams.set("iss", iss);
  return new Response(null, {
    status: 302,
    headers: {
      Location: u.toString(),
      "Set-Cookie": `m4m_email=${encodeURIComponent(email)}; Path=/; Max-Age=31536000; Secure; SameSite=Lax`,
    },
  });
}

function basicAuthClientId(req: Request): string | null {
  const h = req.headers.get("authorization");
  if (!h?.startsWith("Basic ")) return null;
  try {
    const [id] = atob(h.slice(6)).split(":");
    return decodeURIComponent(id);
  } catch {
    return null;
  }
}

export async function issueTokens(env: Env, sub: string, clientId: string, scope: string | undefined, resource: string | undefined) {
  const access = await signJwt({ typ: "access", sub, client_id: clientId, scope, aud: resource }, env.JWT_SECRET, ACCESS_TTL);
  const refresh = await signJwt(
    { typ: "refresh", sub, client_id: clientId, scope, aud: resource, jti: crypto.randomUUID() },
    env.JWT_SECRET,
    REFRESH_TTL,
  );
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TTL,
    refresh_token: refresh,
    ...(scope ? { scope } : {}),
  };
}

async function token(req: Request, env: Env): Promise<Response> {
  const p = await readParams(req);
  const grant = p.get("grant_type");
  const clientId = p.get("client_id") ?? basicAuthClientId(req) ?? "";
  annotate(req, { clientId, summary: `token: ${grant ?? "missing grant_type"}` });

  if (grant === "authorization_code") {
    const code = await verifyJwt(p.get("code") ?? "", env.JWT_SECRET, "code", { ignoreExp: true });
    if (code) {
      const res = (code.resource as string | undefined) ?? p.get("resource") ?? "";
      annotate(req, { owner: String(code.sub), clientId: String(code.client_id), flow: code.flow as string | undefined, service: serviceForResource(res, env) ?? undefined });
    }
    if (!code || (code.exp && code.exp < Date.now() / 1000)) return tokenError("invalid_grant", "Authorization code is invalid or expired");
    if (clientId && clientId !== code.client_id) return tokenError("invalid_grant", "Code was issued to a different client");
    const redirectUri = p.get("redirect_uri");
    if (redirectUri && redirectUri !== code.redirect_uri) return tokenError("invalid_grant", "redirect_uri does not match the authorization request");
    const verifier = p.get("code_verifier");
    if (!verifier) return tokenError("invalid_request", "code_verifier is required (PKCE)");
    if ((await sha256b64url(verifier)) !== code.code_challenge) return tokenError("invalid_grant", "PKCE verification failed");
    const resource = p.get("resource") ?? (code.resource as string | undefined);
    if (code.resource && resource !== code.resource) return tokenError("invalid_target", "resource does not match the authorization request");
    if (resource && !serviceForResource(resource, env)) return tokenError("invalid_target", `Unknown resource ${resource}`);
    return json(await issueTokens(env, String(code.sub), String(code.client_id), code.scope as string | undefined, resource));
  }

  if (grant === "refresh_token") {
    const rt = await verifyJwt(p.get("refresh_token") ?? "", env.JWT_SECRET, "refresh");
    if (rt) annotate(req, { owner: String(rt.sub), clientId: String(rt.client_id), service: serviceForResource(String(rt.aud ?? ""), env) ?? undefined });
    if (!rt) return tokenError("invalid_grant", "Refresh token is invalid or expired");
    if (clientId && clientId !== rt.client_id) return tokenError("invalid_grant", "Refresh token was issued to a different client");
    const resource = p.get("resource") ?? (rt.aud as string | undefined);
    if (resource && !serviceForResource(resource, env)) return tokenError("invalid_target", `Unknown resource ${resource}`);
    return json(await issueTokens(env, String(rt.sub), String(rt.client_id), (p.get("scope") ?? rt.scope) as string | undefined, resource));
  }

  if (grant === "urn:ietf:params:oauth:grant-type:jwt-bearer") {
    // Auth.md anonymous registration: exchange the identity assertion for an access token (no refresh token).
    const a = await verifyJwt(p.get("assertion") ?? "", env.JWT_SECRET, "agent_assertion");
    if (!a) return tokenError("invalid_grant", "Identity assertion is invalid or expired; register again at /agent/identity");
    const resource = p.get("resource") ?? undefined;
    if (resource && !serviceForResource(resource, env)) return tokenError("invalid_target", `Unknown resource ${resource}`);
    annotate(req, { owner: String(a.sub), clientId: "agent-anonymous", service: resource ? serviceForResource(resource, env) ?? undefined : undefined, summary: "token: jwt-bearer (anonymous agent)" });
    const access = await signJwt({ typ: "access", sub: a.sub, client_id: "agent-anonymous", scope: "mcp", aud: resource }, env.JWT_SECRET, ACCESS_TTL);
    return json({ access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL, scope: "mcp" });
  }

  return tokenError("unsupported_grant_type", "Supported grants: authorization_code, refresh_token, urn:ietf:params:oauth:grant-type:jwt-bearer");
}

/** POST /agent/identity {"type":"anonymous"}: registers an agent with no identity proof (Auth.md). */
async function agentIdentity(req: Request, env: Env): Promise<Response> {
  const body = (await req.json().catch(() => ({}))) as { type?: string; email?: string };
  if (body.type !== "anonymous") return json({ error: "identity_type_not_supported", error_description: 'Only {"type":"anonymous"} is supported' }, 400);
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  // The assertion's subject picks the sandbox: a given test email, or a fresh anonymous one.
  const email = typeof body.email === "string" && EMAIL_RE.test(body.email.trim()) ? body.email.trim().toLowerCase() : `agent-${id}@anonymous.mock4mcp.dev`;
  const ttl = 3600;
  const assertion = await signJwt({ typ: "agent_assertion", sub: email, reg: `reg_${id}` }, env.JWT_SECRET, ttl);
  annotate(req, { owner: email, clientId: "agent-anonymous", summary: "agent identity: anonymous registration" });
  return json({
    registration_id: `reg_${id}`,
    registration_type: "anonymous",
    identity_assertion: assertion,
    assertion_expires: new Date(Date.now() + ttl * 1000).toISOString(),
    pre_claim_scopes: ["mcp"],
    sandbox_email: email,
    token_request: { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: "<identity_assertion>", resource: "https://<server>.mock4mcp.dev/mcp" },
  });
}


