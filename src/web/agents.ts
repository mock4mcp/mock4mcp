/**
 * Machine-readable surfaces for crawlers and AI agents: robots.txt, sitemap.xml, llms.txt,
 * llms-full.txt, a JSON-LD description of the site, and MCP server listings.
 */
import { REPO_URL } from "../config";
import { SERVICES } from "../generated/registry";
import type { Site } from "../lib/http";
import type { RegisteredService } from "../types";

export const ISSUES_URL = `${REPO_URL}/issues`;
const services = () => Object.values(SERVICES).sort((a, b) => a.name.localeCompare(b.name));

const text = (body: string, type = "text/plain; charset=utf-8") =>
  new Response(body, { headers: { "Content-Type": type, "Cache-Control": "public, max-age=3600", "Access-Control-Allow-Origin": "*" } });

export const PRICING_LINE = "Free and open source (MIT). No plans, paid tiers or discounts; self-host if you need your own instance.";
export const AUDIENCE_LINE = "For developers building AI agents, MCP clients and MCP-powered features, QA engineers writing integration tests, and anyone demoing or teaching MCP without connecting real accounts.";

export function robotsTxt(s: Site) {
  return text(`User-agent: *\nAllow: /\n# Per-user logs and actions; /api/services stays public.\nDisallow: /api/inspector/\nDisallow: /api/reset\nDisallow: /api/token\nDisallow: /api/feedback\nDisallow: /api/visit\nDisallow: /admin\n\nSitemap: ${s.origin("www")}/sitemap.xml\n`);
}

export function sitemapXml(s: Site) {
  const www = s.origin("www");
  const urls = ["/", "/inspector", "/llms.txt", ...services().map((x) => `/servers/${x.id}`)];
  return text(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${www}${u}</loc></url>`).join("\n")}\n</urlset>\n`,
    "application/xml; charset=utf-8",
  );
}

function serverLine(s: Site, x: RegisteredService) {
  return `- [${x.name}](${s.origin("www")}/servers/${x.id}): mock ${x.mimics ?? x.name} MCP server at \`${s.origin(x.id)}/mcp\` (${x.tools.length} tools). ${x.description}`;
}

export function llmsTxt(s: Site, full = false) {
  const www = s.origin("www");
  const list = services();
  let out = `# mock4mcp

> Mock MCP servers for testing AI integrations. High-fidelity mock servers for ${list.map((x) => x.mimics ?? x.name).join(", ")}, each a Streamable HTTP MCP endpoint with standards-compliant OAuth 2.1 (sign in with any email, no password) and realistic sample data in a private per-user sandbox. ${PRICING_LINE}

${AUDIENCE_LINE}

## How to use it
- Add a server URL below to Claude (Customize → Connectors → Add custom connector), ChatGPT, Cursor, VS Code or Claude Code, e.g. \`claude mcp add --transport http mock-hubspot ${s.origin("hubspot")}/mcp\`.
- When asked to sign in, enter any email address. It names a private sandbox of mock data; writes persist and re-seed after 72 hours idle.
- No account, payment or API key is needed.
- For scripts and tests, get a 30-day bearer token without OAuth: \`POST ${www}/api/token\` with JSON \`{"email":"dev@example.com"}\`. The response contains \`access_token\`; send it as \`Authorization: Bearer <token>\` to any \`/mcp\` endpoint.
- Every request is visible in the request inspector: ${www}/inspector?email=<the email you signed in with>

## Mock servers
${list.map((x) => serverLine(s, x)).join("\n")}

## Machine-readable
- [Server directory (JSON)](${www}/.well-known/mcp.json): every mock server with its MCP URL, auth and tools.
- [Services API](${www}/api/services): a compact JSON list of servers and tool names.
- [OAuth authorization server metadata](${s.origin("oauth")}/.well-known/oauth-authorization-server): supports PKCE (S256), Client ID Metadata Documents and Dynamic Client Registration.
- [Full tool catalog](${www}/llms-full.txt): every tool's description and input schema.

## Project
- [Source code on GitHub](${REPO_URL}): one Cloudflare Worker; each mock server is a folder of JSON config.
- [Report an issue or request a mock server](${ISSUES_URL})
`;
  if (full) {
    out += `\n## Tool catalog\n`;
    for (const x of list) {
      out += `\n### ${x.name} (${s.origin(x.id)}/mcp)\n\n${x.instructions ?? x.description}\n`;
      for (const t of x.tools) {
        const ro = (t.annotations as Record<string, unknown> | undefined)?.readOnlyHint ? "read-only" : "writes";
        out += `\n#### ${t.name} (${ro})\n${t.description}\n\nInput schema: \`${JSON.stringify(t.inputSchema)}\`\n`;
      }
    }
  }
  return text(out, "text/markdown; charset=utf-8");
}

/** Per-server card, shaped like the MCP registry's server.json (name, remotes) plus auth and tools. */
export function serverCard(s: Site, x: RegisteredService) {
  return {
    name: `dev.mock4mcp/${x.id}`,
    title: x.name,
    description: x.description,
    version: x.version ?? "1.0.0",
    websiteUrl: `${s.origin("www")}/servers/${x.id}`,
    repository: { url: REPO_URL, source: "github" },
    remotes: [{ type: "streamable-http", url: `${s.origin(x.id)}/mcp` }],
    authentication: {
      type: "oauth2",
      protectedResourceMetadata: `${s.origin(x.id)}/.well-known/oauth-protected-resource`,
      authorizationServer: s.origin("oauth"),
      note: "Mock sign-in: any email address works, no password. Or use a bearer token from POST " + `${s.origin("www")}/api/token`,
    },
    pricing: "free",
    mimics: x.mimics,
    tools: x.tools.map((t) => ({ name: t.name, title: t.title, description: t.description, readOnly: !!(t.annotations as Record<string, unknown> | undefined)?.readOnlyHint })),
  };
}

export function serverDirectory(s: Site) {
  return {
    name: "mock4mcp",
    description: "Mock MCP servers for testing AI integrations, with a no-password OAuth server and a request inspector.",
    pricing: PRICING_LINE,
    documentation: `${s.origin("www")}/llms.txt`,
    repository: REPO_URL,
    servers: services().map((x) => serverCard(s, x)),
  };
}

export function jsonLd(s: Site) {
  const www = s.origin("www");
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${www}/#website`,
        name: "mock4mcp",
        url: `${www}/`,
        description: "Mock MCP servers for testing AI integrations.",
      },
      {
        "@type": "SoftwareApplication",
        "@id": `${www}/#app`,
        name: "mock4mcp",
        url: `${www}/`,
        applicationCategory: "DeveloperApplication",
        operatingSystem: "Web",
        description: `Mock MCP servers (${services().map((x) => x.mimics ?? x.name).join(", ")}) with real OAuth and fictional data, for testing Claude, ChatGPT, Cursor and custom MCP clients without real accounts.`,
        isAccessibleForFree: true,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        license: "https://opensource.org/licenses/MIT",
        audience: { "@type": "Audience", audienceType: "Software developers building AI agents and MCP clients" },
        sameAs: [REPO_URL],
      },
      {
        "@type": "SoftwareSourceCode",
        name: "mock4mcp",
        codeRepository: REPO_URL,
        programmingLanguage: "TypeScript",
        license: "https://opensource.org/licenses/MIT",
      },
    ],
  };
}

/** Questions phrased the way people search; rendered on the homepage and as FAQPage JSON-LD. */
export function faqs(s: Site): { q: string; a: string }[] {
  const names = services().map((x) => x.mimics ?? x.name).join(", ");
  return [
    { q: "Is there a mock MCP server for testing?", a: `Yes. mock4mcp hosts mock MCP servers for ${names}. Each one returns realistic sample data, so you can test an AI agent or MCP client without connecting real accounts.` },
    { q: "How do I test a Claude or Cursor MCP integration without real accounts?", a: "Add a mock server URL (for example the Mock Gmail or Mock GitHub URL above) to Claude, Cursor, ChatGPT or VS Code, and sign in with any email. Tools behave like the real service but only read and write your private sandbox of sample data." },
    { q: "Is there a fake Gmail, Slack or GitHub MCP server?", a: `Yes. mock4mcp provides mock servers that stand in for the real ones during testing: ${services().map((x) => `${x.name} at ${s.origin(x.id)}/mcp`).join("; ")}.` },
    { q: "Does it support OAuth like real MCP servers?", a: "Yes. Each server is protected by a real OAuth 2.1 flow with discovery, PKCE, Client ID Metadata Documents and Dynamic Client Registration. The only difference is that sign-in accepts any email without a password." },
    { q: "How much does mock4mcp cost?", a: PRICING_LINE },
    { q: "Who is mock4mcp for?", a: AUDIENCE_LINE },
    { q: "Can I mock my own service or self-host it?", a: `Yes. Clone ${REPO_URL}, add a folder of JSON config for your service, and deploy to your own Cloudflare account.` },
    { q: "How do I report a problem or request a new mock server?", a: `Open an issue at ${ISSUES_URL}.` },
  ];
}

export function faqJsonLd(s: Site) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs(s).map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
  };
}
