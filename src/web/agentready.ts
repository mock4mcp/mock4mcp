/**
 * Agent-readiness surfaces beyond llms.txt: Markdown content negotiation, site search for agents,
 * an RFC 9727 API catalog + OpenAPI description, SEP-1649 MCP server cards, auth.md, an agent
 * skills index, Link headers and WebMCP tool registration.
 */
import { REPO_URL } from "../config";
import { SERVICES } from "../generated/registry";
import { type Site } from "../lib/http";
import type { RegisteredService } from "../types";
import { faqs, ISSUES_URL, llmsTxt, PRICING_LINE } from "./agents";
import { SKILLS } from "../generated/skills";
import { consoleServerCard } from "../console/server";

const services = () => Object.values(SERVICES).sort((a, b) => a.name.localeCompare(b.name));
const CORS = { "Access-Control-Allow-Origin": "*" };

function md(body: string, extra: Record<string, string> = {}) {
  return new Response(body, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "x-markdown-tokens": String(Math.ceil(body.length / 4)),
      Vary: "Accept",
      "Cache-Control": "public, max-age=300",
      ...CORS,
      ...extra,
    },
  });
}

const jsonRes = (data: unknown, type = "application/json", extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data, null, 2), { headers: { "Content-Type": type, "Cache-Control": "public, max-age=300", ...CORS, ...extra } });

/** True when the client asked for Markdown rather than HTML. */
export function wantsMarkdown(req: Request): boolean {
  const accept = (req.headers.get("accept") ?? "").toLowerCase();
  if (!accept.includes("text/markdown")) return false;
  const q = (type: string) => {
    const part = accept.split(",").map((s) => s.trim()).find((s) => s.startsWith(type));
    if (!part) return -1;
    const m = /;\s*q=([\d.]+)/.exec(part);
    return m ? Number(m[1]) : 1;
  };
  return q("text/markdown") >= q("text/html");
}

function searchFrontMatter(s: Site) {
  return `---
agent:
  instructions: "Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown."
  endpoint: "${s.origin("www")}/.well-known/search?q={query}"
  method: "GET"
  documentation: "https://developers.cloudflare.com/ai-search/how-to/search-for-agents/"
---

`;
}

/** <meta> tags advertising the search endpoint on HTML pages. */
export function searchMeta(s: Site) {
  return `<meta name="agent:instructions" content="Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown."><meta name="agent:endpoint" content="${s.origin("www")}/.well-known/search?q={query}"><meta name="agent:method" content="GET"><meta name="agent:documentation" content="https://developers.cloudflare.com/ai-search/how-to/search-for-agents/">`;
}

/** Link headers for the homepage (RFC 8288 / RFC 9727 §3). */
export function homeLinkHeader(s: Site) {
  const w = s.origin("www");
  return [
    `<${w}/.well-known/api-catalog>; rel="api-catalog"`,
    `<${w}/openapi.json>; rel="service-desc"; type="application/openapi+json"`,
    `<${w}/llms.txt>; rel="service-doc"; type="text/markdown"`,
    `<${w}/.well-known/mcp/server-cards.json>; rel="describedby"; type="application/json"`,
    `<${w}/>; rel="alternate"; type="text/markdown"`,
  ].join(", ");
}

// ---------------------------------------------------------------- Markdown pages

export async function homeMarkdown(s: Site) {
  const base = await llmsTxt(s).text();
  const faq = faqs(s).map((f) => `### ${f.q}\n${f.a}`).join("\n\n");
  return md(`${searchFrontMatter(s)}${base}\n## FAQ\n\n${faq}\n`, { Link: homeLinkHeader(s) });
}

export function serverMarkdown(s: Site, x: RegisteredService) {
  const url = `${s.origin(x.id)}/mcp`;
  const tools = x.tools
    .map((t) => {
      const props = ((t.inputSchema as { properties?: Record<string, { type?: string; description?: string }> }).properties) ?? {};
      const req = new Set(((t.inputSchema as { required?: string[] }).required) ?? []);
      const params = Object.entries(props).map(([k, v]) => `  - \`${k}\` (${v.type ?? "any"}${req.has(k) ? ", required" : ""})${v.description ? `: ${v.description}` : ""}`).join("\n");
      const ro = (t.annotations as Record<string, unknown> | undefined)?.readOnlyHint ? "read-only" : "writes";
      return `### ${t.name} (${ro})\n${t.description}${params ? `\n\nParameters:\n${params}` : ""}`;
    })
    .join("\n\n");
  return md(`${searchFrontMatter(s)}# ${x.name} MCP server

> ${x.description}

- MCP endpoint (Streamable HTTP): \`${url}\`
- Sign-in: OAuth 2.1 via ${s.origin("oauth")}; any email works, no password. Or send a bearer token from \`POST ${s.origin("www")}/api/token\`.
- Server card: ${s.origin(x.id)}/.well-known/mcp/server-card.json
- ${PRICING_LINE}

## Connect

- Claude Code: \`claude mcp add --transport http mock-${x.id} ${url}\`
- Claude, ChatGPT, Cursor, VS Code: add \`${url}\` as a custom MCP server or connector.

## Tools (${x.tools.length})

${tools}
`);
}

// ---------------------------------------------------------------- search

interface Doc { title: string; url: string; text: string }

function corpus(s: Site): Doc[] {
  const www = s.origin("www");
  const docs: Doc[] = [
    { title: "mock4mcp: mock MCP servers for testing AI integrations", url: `${www}/`, text: `Mock MCP servers for ${services().map((x) => x.mimics).join(", ")} with OAuth and sample data. ${PRICING_LINE}` },
    { title: "Request inspector", url: `${www}/inspector`, text: "See every OAuth and MCP request your client makes, grouped by connection: headers, bodies, tool calls, decoded results, copy as cURL." },
    { title: "Get a test bearer token", url: `${www}/#token`, text: "POST /api/token with an email to get a 30-day bearer token that works on every mock server without OAuth." },
    { title: "Extend mock4mcp with your own services", url: `${www}/#extend`, text: `Open source on GitHub (${REPO_URL}). Each mock server is a folder of JSON config: service.json, tools.json and data. Clone, add a service, deploy to Cloudflare Workers.` },
    { title: "Report an issue or request a mock server", url: ISSUES_URL, text: "GitHub Issues for feedback, bugs and new mock server requests." },
    ...faqs(s).map((f) => ({ title: f.q, url: `${www}/#faq`, text: f.a })),
  ];
  for (const x of services()) {
    docs.push({ title: `${x.name} MCP server`, url: `${www}/servers/${x.id}`, text: `${x.mimics ?? ""} ${x.description} Endpoint ${s.origin(x.id)}/mcp` });
    for (const t of x.tools) docs.push({ title: `${t.name} (${x.name})`, url: `${www}/servers/${x.id}`, text: `${t.title ?? ""} ${t.description}` });
  }
  return docs;
}

/** Markdown search results (shared by /.well-known/search, the console MCP server and the A2A agent). */
export function searchMarkdown(s: Site, q: string): string {
  const terms = q.toLowerCase().split(/[^a-z0-9_-]+/).filter((t) => t.length > 1);
  const scored = corpus(s)
    .map((d) => {
      const title = d.title.toLowerCase(), text = d.text.toLowerCase();
      let score = 0;
      for (const t of terms) score += (title.includes(t) ? 3 : 0) + (text.includes(t) ? 1 : 0);
      return { d, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
  const body = scored.length
    ? scored.map((r, i) => `${i + 1}. [${r.d.title}](${r.d.url})\n   ${r.d.text.slice(0, 280)}`).join("\n")
    : "No results. Try a service name (gmail, hubspot, github), a tool name, or a topic such as oauth, token or inspector.";
  return `# Search results for: "${q.replace(/"/g, "'")}"\n\n${body}\n`;
}

export function searchApi(req: Request, s: Site) {
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim();
  if (q) return md(searchMarkdown(s, q), { "Accept-Query": "q" });
  return md(`# Search results for: ""\n\nAdd a query, e.g. \`${s.origin("www")}/.well-known/search?q=gmail+search\`.\n`, { "Accept-Query": "q" });
}

// ---------------------------------------------------------------- MCP server cards (SEP-1649)

export function sepServerCard(s: Site, x: RegisteredService) {
  return {
    version: "1.0",
    protocolVersion: "2025-06-18",
    serverInfo: { name: `mock4mcp-${x.id}`, title: x.name, version: x.version ?? "1.0.0" },
    name: `dev.mock4mcp/${x.id}`,
    description: x.description,
    websiteUrl: `${s.origin("www")}/servers/${x.id}`,
    documentationUrl: `${s.origin("www")}/servers/${x.id}`,
    repository: { url: REPO_URL, source: "github" },
    transport: { type: "streamable-http", endpoint: `${s.origin(x.id)}/mcp` },
    remotes: [{ type: "streamable-http", url: `${s.origin(x.id)}/mcp` }],
    capabilities: { tools: { listChanged: false }, resources: {}, prompts: {}, logging: {} },
    authentication: {
      required: true,
      schemes: ["oauth2"],
      protectedResourceMetadata: `${s.origin(x.id)}/.well-known/oauth-protected-resource`,
      authorizationServer: s.origin("oauth"),
      note: `Mock sign-in: any email address works, no password. Or use a bearer token from POST ${s.origin("www")}/api/token`,
    },
    pricing: "free",
    tools: x.tools.map((t) => ({ name: t.name, title: t.title, description: t.description, readOnly: !!(t.annotations as Record<string, unknown> | undefined)?.readOnlyHint })),
  };
}

/** /.well-known/mcp/server-cards.json: a plain array of server cards (www itself is not an MCP server). */
export function serverCardsList(s: Site) {
  return jsonRes([consoleServerCard(s), ...services().map((x) => sepServerCard(s, x))]);
}

/** /.well-known/mcp.json: the same cards with a little context about the publisher. */
export function serverCardsIndex(s: Site) {
  return jsonRes({ version: "1.0", publisher: "mock4mcp", documentation: `${s.origin("www")}/llms.txt`, serverCards: [consoleServerCard(s), ...services().map((x) => sepServerCard(s, x))] });
}

// ---------------------------------------------------------------- API catalog + OpenAPI

export function apiCatalog(s: Site) {
  const w = s.origin("www");
  const linkset = [
    {
      anchor: `${w}/api`,
      "service-desc": [{ href: `${w}/openapi.json`, type: "application/openapi+json" }],
      "service-doc": [{ href: `${w}/llms.txt`, type: "text/markdown" }, { href: `${w}/`, type: "text/html" }],
      status: [{ href: `${w}/api/services`, type: "application/json" }],
    },
    {
      anchor: `${w}/mcp`,
      "service-doc": [{ href: `${w}/llms.txt`, type: "text/markdown" }],
      describedby: [{ href: `${w}/.well-known/mcp/server-card.json`, type: "application/json" }],
    },
    {
      anchor: `${w}/a2a`,
      describedby: [{ href: `${w}/.well-known/agent-card.json`, type: "application/json" }],
    },
    ...services().map((x) => ({
      anchor: `${s.origin(x.id)}/mcp`,
      "service-doc": [{ href: `${w}/servers/${x.id}`, type: "text/html" }, { href: `${w}/servers/${x.id}`, type: "text/markdown" }],
      describedby: [{ href: `${s.origin(x.id)}/.well-known/mcp/server-card.json`, type: "application/json" }],
    })),
  ];
  return jsonRes({ linkset }, 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"');
}

export function openApi(s: Site) {
  const w = s.origin("www");
  const count = (name: string) => ({ type: "object", properties: { [name]: { type: "integer" } }, required: [name] });
  return jsonRes({
    openapi: "3.1.0",
    info: {
      title: "mock4mcp public API",
      version: "1.0.0",
      description: "Helper endpoints for mock4mcp, the mock MCP servers for testing AI integrations. The MCP servers themselves are listed in /.well-known/mcp/server-cards.json.",
      license: { name: "MIT", url: "https://opensource.org/licenses/MIT" },
    },
    servers: [{ url: w }],
    paths: {
      "/api/services": {
        get: {
          operationId: "listServers",
          summary: "List the mock MCP servers",
          responses: { "200": { description: "Mock servers", content: { "application/json": { schema: { type: "array", items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, mimics: { type: "string" }, url: { type: "string", format: "uri" }, tools: { type: "array", items: { type: "string" } } } } } } } } },
        },
      },
      "/api/token": {
        post: {
          operationId: "createTestToken",
          summary: "Get a 30-day bearer token for every mock server (no OAuth needed)",
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { email: { type: "string", format: "email", description: "Any address; it names your private sandbox" } }, required: ["email"] } } } },
          responses: {
            "200": { description: "Token", content: { "application/json": { schema: { type: "object", properties: { access_token: { type: "string" }, token_type: { type: "string", const: "Bearer" }, expires_in: { type: "integer" }, email: { type: "string" } } } } } },
            "400": { description: "Invalid email" },
          },
        },
      },
      "/.well-known/search": {
        get: {
          operationId: "searchSite",
          summary: "Search the site (servers, tools, docs); results in Markdown",
          parameters: [{ name: "q", in: "query", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Search results", content: { "text/markdown": { schema: { type: "string" } } } } },
        },
      },
      "/api/visitors/count": { get: { operationId: "visitorCount", summary: "Unique visitor count", responses: { "200": { description: "Count", content: { "application/json": { schema: count("visitors") } } } } } },
      "/api/feedback/count": { get: { operationId: "likeCount", summary: "Like count", responses: { "200": { description: "Count", content: { "application/json": { schema: count("likes") } } } } } },
    },
  }, "application/openapi+json");
}

// ---------------------------------------------------------------- auth.md + agent skills

export function authMd(s: Site) {
  const w = s.origin("www"), o = s.origin("oauth");
  return md(`# mock4mcp auth.md

How AI agents and MCP clients get credentials for mock4mcp's mock MCP servers. Every credential grants access only to a private sandbox of sample data; nothing real is behind it.

## Agent audience

AI agents, MCP clients and automated tests that call the mock MCP servers (${services().map((x) => `${s.origin(x.id)}/mcp`).join(", ")}). No human account or approval is needed.

## Registration endpoints

- \`POST ${o}/register\`: OAuth Dynamic Client Registration (RFC 7591). Send \`{"client_name": "...", "redirect_uris": ["..."]}\`; the response contains a \`client_id\`. No registration is needed if your \`client_id\` is an https URL serving a Client ID Metadata Document.
- \`POST ${w}/api/token\`: provisions a test credential directly. Send \`{"email": "<any address>"}\`; the response contains an \`access_token\`.

## Supported methods

- \`oauth2-authorization-code\` with PKCE (S256), Client ID Metadata Documents or Dynamic Client Registration (Method 1 below).
- \`test-token\`: a bearer token from \`POST ${w}/api/token\` (Method 2 below).
- \`anonymous\`: Auth.md agent registration at \`POST ${o}/agent/identity\` plus the \`jwt-bearer\` grant (Method 3 below).

## Credential use

Send the access token as \`Authorization: Bearer <access_token>\` to \`https://<server>.mock4mcp.dev/mcp\`.

## Method 1: OAuth 2.1 (what MCP clients do automatically)

1. Call an MCP endpoint without a token. It returns \`401\` with \`WWW-Authenticate: Bearer resource_metadata="https://<server>/.well-known/oauth-protected-resource/mcp"\`.
2. Read the protected resource metadata (RFC 9728). Its \`authorization_servers\` is \`${o}\`.
3. Read \`${o}/.well-known/oauth-authorization-server\` (RFC 8414).
4. Identify your client with a Client ID Metadata Document (an https \`client_id\`), or register with Dynamic Client Registration at \`${o}/register\` (RFC 7591).
5. Authorization code flow with PKCE (S256), sending \`resource=<the MCP URL>\` (RFC 8707). The sign-in page accepts any email address without a password; the email names the sandbox.
6. Exchange the code at \`${o}/token\`. Access tokens last 1 hour; refresh tokens last 30 days. Tokens are bound to the server they were issued for.

## Method 2: test token (no OAuth)

\`POST ${w}/api/token\` with \`{"email": "dev@example.com"}\` returns a 30-day \`access_token\` accepted by every mock server.

## Method 3: anonymous agent registration (Auth.md, no browser)

1. \`POST ${o}/agent/identity\` with \`{"type": "anonymous"}\` (optionally \`"email"\` to choose a sandbox). The response contains a signed \`identity_assertion\` (valid 1 hour) and \`pre_claim_scopes: ["mcp"]\`.
2. \`POST ${o}/token\` (form-encoded) with \`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer\`, \`assertion=<identity_assertion>\` and \`resource=https://<server>.mock4mcp.dev/mcp\`. The response contains an \`access_token\` (1 hour, no refresh token).

The OAuth server advertises this in the \`agent_auth\` block of \`${o}/.well-known/oauth-authorization-server\`. Claiming an anonymous registration is not needed: there is no real account behind it.

## Using the credential

Send \`Authorization: Bearer <access_token>\` on every request to \`https://<server>.mock4mcp.dev/mcp\` (Streamable HTTP, JSON-RPC 2.0).

## Revocation and limits

Tokens are signed and stateless; they expire on their own. Sandbox data re-seeds after 72 hours of inactivity, and \`POST ${w}/api/reset\` resets it on demand.
`);
}

async function sha256hex(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function agentSkillsIndex(s: Site) {
  return jsonRes({
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    skills: await Promise.all(SKILLS.map(async (k) => ({
      name: k.name,
      type: "skill-md",
      description: k.description,
      url: `${s.origin("www")}/.well-known/agent-skills/${k.name}/SKILL.md`,
      digest: `sha256:${await sha256hex(k.content)}`,
    }))),
  });
}

/** /.well-known/agent-skills/<name>/SKILL.md */
export function agentSkill(name: string): Response | null {
  const k = SKILLS.find((x) => x.name === name);
  return k ? md(k.content) : null;
}

// ---------------------------------------------------------------- WebMCP

/** Registers browser-side tools for agents driving the page (WebMCP). No-op in browsers without the API. */
export function webMcpScript(s: Site) {
  const servers = services().map((x) => ({ id: x.id, name: x.name, mimics: x.mimics, url: `${s.origin(x.id)}/mcp`, tools: x.tools.length }));
  return `<script>
(function(){
const mc=document.modelContext||navigator.modelContext;if(!mc||typeof mc.registerTool!=='function')return;
const servers=${JSON.stringify(servers).replace(/</g, "\\u003c")};
const text=t=>({content:[{type:'text',text:typeof t==='string'?t:JSON.stringify(t,null,2)}]});
const reg=t=>{try{const r=mc.registerTool(t);if(r&&r.catch)r.catch(()=>{})}catch(e){}};
reg({name:'list_mock_servers',description:'List the mock MCP servers offered by mock4mcp, with their MCP URLs and tool counts.',inputSchema:{type:'object',properties:{}},
  execute:async()=>text(servers)});
reg({name:'get_test_token',description:'Get a 30-day bearer token that works on every mock4mcp server. Any email works; it names a private sandbox of sample data.',
  inputSchema:{type:'object',properties:{email:{type:'string',description:'Test email address'}},required:['email']},
  execute:async({email})=>{const r=await fetch('/api/token',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email})});return text(await r.json())}});
reg({name:'search_mock4mcp',description:'Search mock4mcp for servers, tools and documentation. Returns Markdown.',
  inputSchema:{type:'object',properties:{query:{type:'string'}},required:['query']},
  execute:async({query})=>text(await (await fetch('/.well-known/search?q='+encodeURIComponent(query))).text())});
})();
</script>`;
}
