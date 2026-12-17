/**
 * www.<base>/mcp — the "mock4mcp Console": an OAuth-protected MCP server about mock4mcp itself.
 * It lists the mock servers, searches the docs, mints test tokens, resets the caller's sandbox and
 * reads the caller's own request log. The signed-in email (any address) scopes everything.
 */
import { SERVICES } from "../generated/registry";
import { annotate } from "../inspect/capture";
import { CORS_HEADERS, json, preflight, type Site } from "../lib/http";
import { signJwt, verifyJwt } from "../lib/jwt";
import { userFromEmail } from "../mcp/engine";
import { CONSOLE_NAME } from "../oauth/server";
import type { Env } from "../types";
import { searchMarkdown, sepServerCard } from "../web/agentready";

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const TEST_TOKEN_TTL = 30 * 86400;

interface ConsoleTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, boolean>;
  run(args: Record<string, unknown>, ctx: { env: Env; s: Site; email: string }): Promise<unknown>;
}

const obj = (properties: Record<string, unknown> = {}, required: string[] = []) => ({ type: "object", properties, ...(required.length ? { required } : {}) });
const hub = (env: Env) => env.LOG_HUB.get(env.LOG_HUB.idFromName("global"));
const serverIds = () => Object.keys(SERVICES).sort();

export const CONSOLE_TOOLS: ConsoleTool[] = [
  {
    name: "list_mock_servers",
    title: "List mock servers",
    description: "List every mock MCP server mock4mcp offers, with its MCP URL, the product it imitates and its tool count.",
    inputSchema: obj(),
    annotations: { readOnlyHint: true },
    run: async (_a, { s }) => ({
      servers: Object.values(SERVICES).sort((a, b) => a.name.localeCompare(b.name)).map((x) => ({
        id: x.id, name: x.name, mimics: x.mimics, url: `${s.origin(x.id)}/mcp`, tools: x.tools.length, card: `${s.origin(x.id)}/.well-known/mcp/server-card.json`,
      })),
    }),
  },
  {
    name: "get_mock_server",
    title: "Get mock server details",
    description: "Get one mock server's details: MCP URL, authentication and every tool with its description.",
    inputSchema: obj({ id: { type: "string", enum: serverIds(), description: "Server id, e.g. gmail" } }, ["id"]),
    annotations: { readOnlyHint: true },
    run: async (a, { s }) => {
      const x = SERVICES[String(a.id)];
      if (!x) throw new Error(`Unknown server "${a.id}". Use list_mock_servers.`);
      return sepServerCard(s, x);
    },
  },
  {
    name: "search_mock4mcp",
    title: "Search mock4mcp",
    description: "Search mock4mcp's servers, tools and documentation. Returns Markdown results with links.",
    inputSchema: obj({ query: { type: "string", description: "Keywords or a question" } }, ["query"]),
    annotations: { readOnlyHint: true },
    run: async (a, { s }) => searchMarkdown(s, String(a.query ?? "")),
  },
  {
    name: "get_test_token",
    title: "Get a test token",
    description: "Mint a 30-day bearer token for your sandbox that works on every mock server, for scripts and tests outside this assistant.",
    inputSchema: obj(),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (_a, { env, s, email }) => {
      const token = await signJwt({ typ: "access", sub: email, client_id: "mock4mcp-console", aud: "*", scope: "mcp" }, env.JWT_SECRET, TEST_TOKEN_TTL);
      return {
        email, access_token: token, token_type: "Bearer", expires_in: TEST_TOKEN_TTL,
        example: `curl -s ${s.origin("gmail")}/mcp -H "Authorization: Bearer ${token.slice(0, 12)}…" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
      };
    },
  },
  {
    name: "reset_sandbox",
    title: "Reset my sandbox",
    description: "Restore your sandbox's sample data to the original seed, for one server or all of them. Changes you made are lost.",
    inputSchema: obj({ server: { type: "string", enum: serverIds(), description: "Server id; omit to reset every server" } }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    run: async (a, { env, email }) => {
      const ids = a.server ? [String(a.server)] : serverIds();
      const user = userFromEmail(email);
      await Promise.all(ids.map((id) => env.MOCK_STORE.get(env.MOCK_STORE.idFromName(`${id}:${user.email}`)).reset(id, user)));
      return { reset: ids, email };
    },
  },
  {
    name: "list_my_requests",
    title: "List my recent requests",
    description: "List your most recent requests to the mock servers and OAuth server (from the request inspector), newest first.",
    inputSchema: obj({
      limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      server: { type: "string", enum: [...serverIds(), "console"], description: "Only requests to this server" },
      errors_only: { type: "boolean", description: "Only failed requests" },
    }),
    annotations: { readOnlyHint: true },
    run: async (a, { env, s, email }) => {
      const limit = Math.min(Math.max(Number(a.limit ?? 20), 1), 100);
      let events = Array.from(await hub(env).events({ owner: email, scope: "mine", limit: a.server || a.errors_only ? 500 : limit }));
      if (a.server) events = events.filter((e) => e.service === a.server);
      if (a.errors_only) events = events.filter((e) => e.isError);
      return {
        inspector: `${s.origin("www")}/inspector?email=${encodeURIComponent(email)}`,
        requests: events.slice(0, limit).map((e) => ({ id: e.id, time: new Date(e.ts).toISOString(), status: e.status, method: e.method, url: `${e.host}${e.path}`, summary: e.summary, client: e.clientLabel, error: e.isError })),
      };
    },
  },
  {
    name: "get_request",
    title: "Get request details",
    description: "Get one logged request with its full request and response headers and bodies.",
    inputSchema: obj({ id: { type: "integer", description: "Request id from list_my_requests" } }, ["id"]),
    annotations: { readOnlyHint: true },
    run: async (a, { env, email }) => {
      const ev = await hub(env).event(Number(a.id), email);
      if (!ev) throw new Error(`No request ${a.id} in your log (requests are kept for 48 hours).`);
      return ev;
    },
  },
];

export function consoleResource(s: Site) {
  return `${s.origin("www")}/mcp`;
}

export function consoleProtectedResource(s: Site, resource: string) {
  return {
    resource,
    authorization_servers: [s.origin("oauth")],
    scopes_supported: ["mcp"],
    bearer_methods_supported: ["header"],
    resource_name: CONSOLE_NAME,
    resource_documentation: `${s.origin("www")}/auth.md`,
  };
}

export function consoleServerCard(s: Site) {
  return {
    version: "1.0",
    protocolVersion: "2025-06-18",
    serverInfo: { name: "mock4mcp-console", title: CONSOLE_NAME, version: "1.0.0" },
    name: "dev.mock4mcp/console",
    description: "Manage your mock4mcp testing: list the mock MCP servers, search the docs, get a test token, reset your sandbox and read your own request log.",
    websiteUrl: s.origin("www"),
    documentationUrl: `${s.origin("www")}/llms.txt`,
    transport: { type: "streamable-http", endpoint: consoleResource(s) },
    remotes: [{ type: "streamable-http", url: consoleResource(s) }],
    capabilities: { tools: { listChanged: false } },
    authentication: {
      required: true,
      schemes: ["oauth2"],
      protectedResourceMetadata: `${s.origin("www")}/.well-known/oauth-protected-resource/mcp`,
      authorizationServer: s.origin("oauth"),
      note: "Sign in with any email address; it selects your sandbox and request log.",
    },
    pricing: "free",
    tools: CONSOLE_TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, readOnly: !!t.annotations.readOnlyHint })),
  };
}

function unauthorized(s: Site, error?: string, description?: string) {
  const parts = [`Bearer resource_metadata="${s.origin("www")}/.well-known/oauth-protected-resource/mcp"`, `scope="mcp"`];
  if (error) parts.push(`error="${error}"`, `error_description="${description ?? ""}"`);
  return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: description ?? "Authentication required" } }, 401, { "WWW-Authenticate": parts.join(", ") });
}

export async function handleConsole(req: Request, env: Env, s: Site): Promise<Response> {
  annotate(req, { service: "console" });
  if (req.method === "OPTIONS") return preflight();
  if (req.method === "GET" || req.method === "DELETE") return new Response(null, { status: 405, headers: { Allow: "POST", ...CORS_HEADERS } });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, { Allow: "POST" });

  const h = req.headers.get("authorization") ?? "";
  if (!h.toLowerCase().startsWith("bearer ")) {
    annotate(req, { summary: "401: no token, client should start OAuth", isError: false });
    return unauthorized(s);
  }
  const claims = await verifyJwt(h.slice(7).trim(), env.JWT_SECRET, "access");
  if (!claims) return unauthorized(s, "invalid_token", "The access token is invalid or expired");
  const aud = (claims.aud as string | undefined)?.replace(/\/+$/, "");
  if (aud && aud !== "*" && aud !== consoleResource(s) && aud !== s.origin("www")) {
    annotate(req, { summary: "401: token issued for a different server" });
    return unauthorized(s, "invalid_token", `Token audience ${aud} is not this server`);
  }
  const email = userFromEmail(String(claims.sub)).email;
  annotate(req, { owner: email, clientId: String(claims.client_id ?? "") });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  const messages = Array.isArray(body) ? body : [body];
  const out: unknown[] = [];
  const labels: string[] = [];
  let sessionId: string | undefined;
  for (const m of messages as { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }[]) {
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") {
      if (m && ("result" in m || "error" in m)) continue;
      out.push({ jsonrpc: "2.0", id: m?.id ?? null, error: { code: -32600, message: "Invalid Request" } });
      continue;
    }
    const p = m.params ?? {};
    let res: { result: unknown } | { error: { code: number; message: string } };
    if (m.method === "initialize") {
      sessionId = crypto.randomUUID();
      const v = String(p.protocolVersion ?? "");
      res = { result: {
        protocolVersion: PROTOCOL_VERSIONS.includes(v) ? v : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "mock4mcp-console", title: CONSOLE_NAME, version: "1.0.0" },
        instructions: `You are connected to the ${CONSOLE_NAME} as ${email}. Use list_mock_servers to find mock MCP servers to test against, get_test_token for scripts, list_my_requests to debug what a client sent, and reset_sandbox to restore sample data.`,
      } };
    } else if (m.method === "tools/list") {
      res = { result: { tools: CONSOLE_TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, ...t.annotations } })) } };
    } else if (m.method === "tools/call") {
      const tool = CONSOLE_TOOLS.find((t) => t.name === p.name);
      if (!tool) res = { error: { code: -32602, message: `Unknown tool: ${p.name}` } };
      else {
        try {
          const r = await tool.run((p.arguments ?? {}) as Record<string, unknown>, { env, s, email });
          res = { result: { content: [{ type: "text", text: typeof r === "string" ? r : JSON.stringify(r, null, 2) }], isError: false } };
        } catch (e) {
          res = { result: { content: [{ type: "text", text: JSON.stringify({ error: (e as Error).message }) }], isError: true } };
        }
      }
    } else if (["ping", "notifications/initialized", "notifications/cancelled", "logging/setLevel"].includes(m.method)) {
      res = { result: {} };
    } else if (m.method === "resources/list") res = { result: { resources: [] } };
    else if (m.method === "prompts/list") res = { result: { prompts: [] } };
    else res = { error: { code: -32601, message: `Method not found: ${m.method}` } };
    labels.push(m.method === "tools/call" ? `tools/call ${p.name}` : m.method);
    if (m.id !== undefined && m.id !== null) out.push({ jsonrpc: "2.0", id: m.id, ...res });
  }
  annotate(req, { summary: labels.join(", ") });
  const headers: Record<string, string> = sessionId ? { "Mcp-Session-Id": sessionId } : {};
  if (!out.length) return new Response(null, { status: 202, headers: { ...CORS_HEADERS, ...headers } });
  return json(Array.isArray(body) ? out : out[0], 200, headers);
}
