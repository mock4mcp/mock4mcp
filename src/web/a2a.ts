/**
 * A2A directory agent at www.<base>/a2a, plus the ARD catalog and Poppy manifest.
 *
 * The agent is deterministic (no LLM): it answers questions about mock4mcp with the site search,
 * lists the mock servers, and explains how to get credentials. Its Agent Card describes exactly that.
 */
import { REPO_URL } from "../config";
import { SERVICES } from "../generated/registry";
import { json, preflight, type Site } from "../lib/http";
import { annotate } from "../inspect/capture";
import { SKILLS } from "../generated/skills";
import { searchMarkdown } from "./agentready";

const CORS = { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" };
const services = () => Object.values(SERVICES).sort((a, b) => a.name.localeCompare(b.name));

export function agentCard(s: Site) {
  const endpoint = `${s.origin("www")}/a2a`;
  return {
    name: "mock4mcp directory agent",
    description: "Answers questions about mock4mcp: which mock MCP servers exist, their URLs and tools, how to authenticate, and where things are documented. Deterministic (search-based), no LLM.",
    version: "1.0.0",
    provider: { organization: "mock4mcp", url: s.origin("www") },
    documentationUrl: `${s.origin("www")}/llms.txt`,
    iconUrl: `${s.origin("www")}/logo.svg`,
    supportedInterfaces: [{ url: endpoint, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
    // A2A 0.2/0.3 fields, for older clients.
    url: endpoint,
    preferredTransport: "JSONRPC",
    protocolVersion: "0.3.0",
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/markdown", "text/plain"],
    skills: [
      { id: "list-mock-servers", name: "List mock servers", description: "List mock4mcp's mock MCP servers with URLs and tool counts.", tags: ["mcp", "mock", "directory"], examples: ["Which mock servers are available?", "What is the Gmail mock URL?"] },
      { id: "search-docs", name: "Search documentation", description: "Search servers, tools and docs and return Markdown results with links.", tags: ["search", "docs"], examples: ["How do I search HubSpot contacts?", "Which tool sends a Slack message?"] },
      { id: "auth-help", name: "Explain authentication", description: "Explain how to sign in with OAuth (any email) or get a test bearer token.", tags: ["oauth", "token"], examples: ["How do I get a token?", "How does sign-in work?"] },
    ],
  };
}

function reply(s: Site, text: string): string {
  const t = text.toLowerCase();
  if (/\b(list|which|what)\b.*\bservers?\b|\bservers?\b.*\b(list|available)\b/.test(t)) {
    return `# mock4mcp mock servers\n\n${services().map((x) => `- **${x.name}** (${x.mimics}): \`${s.origin(x.id)}/mcp\`, ${x.tools.length} tools`).join("\n")}\n\nSign in with any email, or use a test token from \`POST ${s.origin("www")}/api/token\`.`;
  }
  if (/\b(token|auth|oauth|sign[ -]?in|login|credential)/.test(t)) {
    return `# Getting credentials\n\n- **OAuth 2.1:** add a server URL to your MCP client; sign in with any email on ${s.origin("oauth")}. PKCE, Client ID Metadata Documents and Dynamic Client Registration are supported.\n- **Test token:** \`POST ${s.origin("www")}/api/token\` with \`{"email":"dev@example.com"}\`, then send \`Authorization: Bearer <access_token>\`.\n\nDetails: ${s.origin("www")}/auth.md`;
  }
  const svc = services().find((x) => t.includes(x.id) || t.includes((x.mimics ?? "").toLowerCase()));
  const q = text.trim() || "mock servers";
  return searchMarkdown(s, svc && !/\b(tool|how|search|send|create|list)\b/.test(t) ? svc.id : q);
}

/** JSON-RPC: message/send (A2A 0.2/0.3) and SendMessage (A2A 1.0). Messages only, no tasks. */
export async function handleA2A(req: Request, s: Site): Promise<Response> {
  annotate(req, { service: "a2a" });
  if (req.method === "OPTIONS") return preflight();
  if (req.method === "GET") return json(agentCard(s));
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, { Allow: "GET, POST" });
  const body = (await req.json().catch(() => null)) as { jsonrpc?: string; id?: unknown; method?: string; params?: { message?: { parts?: { kind?: string; text?: string }[]; contextId?: string } } } | null;
  if (!body || body.jsonrpc !== "2.0") return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, 400);
  annotate(req, { summary: `a2a ${body.method}` });
  if (body.method !== "message/send" && body.method !== "SendMessage") {
    const code = body.method === "message/stream" || body.method === "SendStreamingMessage" ? -32004 : -32601;
    return json({ jsonrpc: "2.0", id: body.id ?? null, error: { code, message: code === -32004 ? "Streaming is not supported" : `Method not found: ${body.method}` } });
  }
  const text = (body.params?.message?.parts ?? []).map((p) => p.text ?? "").join(" ").trim();
  const answer = reply(s, text);
  const message = {
    kind: "message",
    messageId: crypto.randomUUID(),
    role: "agent",
    contextId: body.params?.message?.contextId ?? crypto.randomUUID(),
    parts: [{ kind: "text", text: answer }],
  };
  return json({ jsonrpc: "2.0", id: body.id ?? null, result: body.method === "SendMessage" ? { message } : message });
}

/** ARD capability manifest (ai-catalog data model). */
export function aiCatalog(s: Site) {
  const host = new URL(s.origin("www")).hostname;
  const id = (ns: string, name: string) => `urn:air:${host}:${ns}:${name}`;
  const entries = [
    {
      identifier: id("server", "console"),
      displayName: "mock4mcp Console (MCP)",
      type: "application/mcp-server-card+json",
      url: `${s.origin("www")}/.well-known/mcp/server-card.json`,
      representativeQueries: ["list mock MCP servers for testing", "get a test token for mock MCP servers", "show my recent MCP requests"],
    },
    ...services().map((x) => ({
      identifier: id("server", x.id),
      displayName: `${x.name} (MCP)`,
      type: "application/mcp-server-card+json",
      url: `${s.origin(x.id)}/.well-known/mcp/server-card.json`,
      representativeQueries: [`mock ${x.mimics} MCP server for testing`, `test an AI agent against fake ${x.mimics} data`, ...x.tools.slice(0, 2).map((t) => `${t.title ?? t.name} in ${x.mimics}`)],
    })),
    {
      identifier: id("agent", "directory"),
      displayName: "mock4mcp directory agent (A2A)",
      type: "application/a2a-agent-card+json",
      url: `${s.origin("www")}/.well-known/agent-card.json`,
      representativeQueries: ["which mock MCP servers are available", "how do I authenticate to mock4mcp"],
    },
    {
      identifier: id("skills", "index"),
      displayName: `mock4mcp Agent Skills (${SKILLS.length})`,
      type: "application/agent-skills+json",
      url: `${s.origin("www")}/.well-known/agent-skills/index.json`,
      representativeQueries: ["smoke-test mock MCP servers", "test scenarios for mock MCP servers", "check an MCP client's OAuth flow"],
    },
    {
      identifier: id("api", "helper"),
      displayName: "mock4mcp helper API (OpenAPI)",
      type: "application/openapi+json",
      url: `${s.origin("www")}/openapi.json`,
      representativeQueries: ["get a bearer token for mock MCP servers", "list mock MCP servers via API"],
    },
  ];
  return new Response(JSON.stringify({ specVersion: "1.0", host: { displayName: "mock4mcp", identifier: `did:web:${host}`, documentationUrl: `${s.origin("www")}/llms.txt` }, entries }, null, 2), {
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

/** Personal Agent Protocol (Poppy) discovery: declares only what exists. */
export function poppyManifest(s: Site) {
  return new Response(JSON.stringify({
    protocol_version: "1.0",
    organization: { name: "mock4mcp", domain: new URL(s.origin("www")).hostname, url: s.origin("www") },
    agent: { protocols: [{ type: "a2a", endpoint: `${s.origin("www")}/a2a`, description: "Directory agent: lists mock MCP servers and answers questions about using them." }] },
    apis: [
      { type: "openapi", url: `${s.origin("www")}/openapi.json`, description: "Helper API: list mock servers, mint test tokens, search the docs." },
      { type: "mcp", url: `${s.origin("www")}/mcp`, description: "mock4mcp Console MCP server (sign in with any email)." },
    ],
    auth: { issuer: s.origin("oauth") },
    web: {},
    links: { documentation: `${s.origin("www")}/llms.txt`, source: REPO_URL },
  }, null, 2), { headers: { "Content-Type": "application/json", ...CORS } });
}
