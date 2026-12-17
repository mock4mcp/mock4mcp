/**
 * <service>.<base>/mcp — a stateless Streamable HTTP MCP endpoint (JSON responses, no SSE).
 * Every service is served by this same code; only the registry entry differs.
 */
import { SERVICES } from "../generated/registry";
import { json, preflight, CORS_HEADERS, type Site } from "../lib/http";
import { verifyJwt } from "../lib/jwt";
import { annotate } from "../inspect/capture";
import { authServerMetadata } from "../oauth/server";
import { sepServerCard } from "../web/agentready";
import type { Env, RegisteredService } from "../types";
import { executeTool, userFromEmail, type ToolOutcome } from "./engine";

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function resourceUrl(s: Site, svc: RegisteredService) {
  return `${s.origin(svc.id)}/mcp`;
}

export function protectedResourceMetadata(s: Site, svc: RegisteredService) {
  return {
    resource: resourceUrl(s, svc),
    authorization_servers: [s.origin("oauth")],
    scopes_supported: svc.scopes ?? [],
    bearer_methods_supported: ["header"],
    resource_name: svc.name,
    resource_documentation: `${s.origin("www")}/servers/${svc.id}`,
  };
}

function unauthorized(s: Site, svc: RegisteredService, error?: string, description?: string) {
  const parts = [`Bearer resource_metadata="${s.origin(svc.id)}/.well-known/oauth-protected-resource/mcp"`];
  if (svc.scopes?.length) parts.push(`scope="${svc.scopes.join(" ")}"`);
  if (error) parts.push(`error="${error}"`, `error_description="${description ?? ""}"`);
  return json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message: description ?? "Authentication required" } },
    401,
    { "WWW-Authenticate": parts.join(", ") },
  );
}

/** Accepts tokens minted for this server, for any server ("*"), or with no audience. */
async function authenticate(req: Request, env: Env, s: Site, svc: RegisteredService) {
  const h = req.headers.get("authorization") ?? "";
  if (!h.toLowerCase().startsWith("bearer ")) return { error: unauthorized(s, svc) };
  const claims = await verifyJwt(h.slice(7).trim(), env.JWT_SECRET, "access");
  if (!claims) {
    // Still attribute expired-but-genuine tokens so the failure shows up in the owner's inspector.
    const stale = await verifyJwt(h.slice(7).trim(), env.JWT_SECRET, "access", { ignoreExp: true });
    if (stale) annotate(req, { owner: String(stale.sub), clientId: String(stale.client_id ?? ""), summary: "401: access token expired" });
    return { error: unauthorized(s, svc, "invalid_token", "The access token is invalid or expired") };
  }
  annotate(req, { owner: String(claims.sub), clientId: String(claims.client_id ?? "") });
  const aud = claims.aud as string | undefined;
  const okAud = !aud || aud === "*" || aud.replace(/\/+$/, "") === resourceUrl(s, svc) || aud.replace(/\/+$/, "") === s.origin(svc.id);
  if (!okAud) {
    annotate(req, { summary: "401: token issued for a different server" });
    return { error: unauthorized(s, svc, "invalid_token", `Token audience ${aud} is not this server`) };
  }
  return { email: String(claims.sub) };
}

export async function handleService(req: Request, env: Env, s: Site, svc: RegisteredService, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  annotate(req, { service: svc.id });
  if (req.method === "OPTIONS") return preflight();

  // Machine-readable description of this server (name, MCP URL, auth, tools).
  if (path === "/.well-known/mcp.json" || path === "/.well-known/mcp/server-card.json") {
    return json(sepServerCard(s, svc), 200, { "Cache-Control": "public, max-age=300" });
  }
  if (path.startsWith("/.well-known/oauth-protected-resource")) {
    return json(protectedResourceMetadata(s, svc), 200, { "Cache-Control": "public, max-age=300" });
  }
  // Older (2025-03-26) clients look for AS metadata on the MCP origin itself.
  if (path.startsWith("/.well-known/oauth-authorization-server") || path.startsWith("/.well-known/openid-configuration")) {
    return json(authServerMetadata(s), 200, { "Cache-Control": "public, max-age=300" });
  }
  if (path === "/") return Response.redirect(`${s.origin("www")}/servers/${svc.id}`, 302);
  if (path !== "/mcp") return json({ error: "not_found", message: `The MCP endpoint is ${resourceUrl(s, svc)}` }, 404);

  if (req.method === "GET" || req.method === "DELETE") {
    annotate(req, { summary: `${req.method} /mcp → 405 (no SSE stream)`, isError: false });
    return new Response(null, { status: 405, headers: { Allow: "POST", ...CORS_HEADERS } });
  }
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, { Allow: "POST" });

  const auth = await authenticate(req, env, s, svc);
  if (auth.error || !auth.email) {
    if (!req.headers.get("authorization")) annotate(req, { summary: "401: no token, client should start OAuth", isError: false });
    return auth.error!;
  }
  const user = userFromEmail(auth.email);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }

  const messages = Array.isArray(body) ? body : [body];
  const responses: unknown[] = [];
  const labels: string[] = [];
  let anyError = false;
  let sessionId: string | undefined;
  for (const m of messages) {
    const msg = m as RpcRequest;
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      if (msg && ("result" in msg || "error" in msg)) continue; // client responses: nothing to do
      responses.push({ jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid Request" } });
      continue;
    }
    const isNotification = msg.id === undefined || msg.id === null;
    if (msg.method === "initialize") sessionId = crypto.randomUUID();
    const res = await dispatch(msg, env, svc, user);
    const toolName = msg.method === "tools/call" ? ` ${String(msg.params?.name ?? "")}` : "";
    const failed = "error" in res || (res.result as { isError?: boolean } | undefined)?.isError === true;
    anyError ||= failed;
    labels.push(`${msg.method}${toolName}${failed ? " (error)" : ""}`);
    if (!isNotification) responses.push({ jsonrpc: "2.0", id: msg.id, ...res });
  }

  annotate(req, { summary: labels.join(", ") || "empty batch", isError: anyError });
  const headers: Record<string, string> = sessionId ? { "Mcp-Session-Id": sessionId } : {};
  if (!responses.length) return new Response(null, { status: 202, headers: { ...CORS_HEADERS, ...headers } });
  return json(Array.isArray(body) ? responses : responses[0], 200, headers);
}

async function dispatch(
  msg: RpcRequest, env: Env, svc: RegisteredService, user: ReturnType<typeof userFromEmail>,
): Promise<{ result: unknown } | { error: { code: number; message: string; data?: unknown } }> {
  const p = msg.params ?? {};
  switch (msg.method) {
    case "initialize": {
      const requested = String(p.protocolVersion ?? "");
      return {
        result: {
          protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false }, logging: {} },
          serverInfo: { name: `mock4mcp-${svc.id}`, title: svc.name, version: svc.version ?? "1.0.0" },
          instructions: svc.instructions ?? svc.description,
        },
      };
    }
    case "ping":
      return { result: {} };
    case "notifications/initialized":
    case "notifications/cancelled":
    case "logging/setLevel":
      return { result: {} };
    case "tools/list":
      return {
        result: {
          tools: svc.tools.map((t) => ({
            name: t.name,
            ...(t.title ? { title: t.title } : {}),
            description: t.description,
            inputSchema: t.inputSchema,
            ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
            ...(t.annotations ? { annotations: { title: t.title, ...t.annotations } } : {}),
          })),
        },
      };
    case "resources/list":
      return { result: { resources: [] } };
    case "resources/templates/list":
      return { result: { resourceTemplates: [] } };
    case "prompts/list":
      return { result: { prompts: [] } };
    case "tools/call": {
      const name = String(p.name ?? "");
      const tool = svc.tools.find((t) => t.name === name);
      if (!tool) return { error: { code: -32602, message: `Unknown tool: ${name}` } };
      const args = (p.arguments && typeof p.arguments === "object" ? p.arguments : {}) as Record<string, unknown>;
      let outcome: ToolOutcome;
      try {
        if (tool.handler.type === "static") {
          // No state needed: skip the Durable Object round-trip.
          outcome = await executeTool(svc, tool, args, user, { load: async () => undefined, save: async () => {} });
        } else {
          const stub = env.MOCK_STORE.get(env.MOCK_STORE.idFromName(`${svc.id}:${user.email}`));
          outcome = await stub.callTool(svc.id, name, args, user);
        }
      } catch (e) {
        console.error("tool failure", svc.id, name, e);
        outcome = { isError: true, result: { error: "INTERNAL_ERROR", message: "The mock server failed to run this tool." } };
      }
      return {
        result: {
          content: [{ type: "text", text: JSON.stringify(outcome.result, null, 2) }],
          ...(tool.outputSchema && !outcome.isError ? { structuredContent: outcome.result } : {}),
          isError: outcome.isError,
        },
      };
    }
    default:
      return { error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

export function serviceFor(sub: string | null): RegisteredService | undefined {
  return sub ? SERVICES[sub] : undefined;
}
