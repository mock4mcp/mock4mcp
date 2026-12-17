/** www.<base> — landing page, per-server tool catalogs, and a test-token helper. */
import { SERVICES } from "../generated/registry";
import { esc, html, json, preflight, type Site } from "../lib/http";
import { signJwt } from "../lib/jwt";
import { userFromEmail } from "../mcp/engine";
import type { Env, RegisteredService, ToolDef } from "../types";
import { brandHead, logo, page, tile, type Section } from "./layout";
import { faqJsonLd, faqs, ISSUES_URL, jsonLd, llmsTxt, robotsTxt, sitemapXml } from "./agents";
import { agentSkill, agentSkillsIndex, apiCatalog, authMd, homeLinkHeader, homeMarkdown, openApi, searchApi, searchMeta, serverCardsIndex, serverCardsList, serverMarkdown, wantsMarkdown, webMcpScript } from "./agentready";
import { authServerMetadata } from "../oauth/server";
import { consoleProtectedResource, consoleResource, consoleServerCard, handleConsole } from "../console/server";
import { agentCard, aiCatalog, handleA2A, poppyManifest } from "./a2a";

/** Embed JSON in a <script> safely. */
const ldScript = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
import { REPO_URL } from "../config";
import { adminStats, feedbackApi, feedbackWidget, likeCountApi, visitApi, visitorCountApi, visitorCounter } from "../insights/web";
import { ADDTO_CSS, ADDTO_SCRIPT, addToButtons, addToDialog, serviceLogo } from "./addto";
import { inspectorApi, inspectorPage } from "./inspector";

const TEST_TOKEN_TTL = 30 * 86400;
const services = () => Object.values(SERVICES).sort((a, b) => a.name.localeCompare(b.name));
const HEAD = `<style>${ADDTO_CSS}</style>`;

export async function handleWeb(req: Request, env: Env, s: Site, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (req.method === "OPTIONS") return preflight();

  // The mock4mcp Console MCP server and the A2A directory agent.
  if (path === "/mcp") return handleConsole(req, env, s);
  if (path === "/a2a") return handleA2A(req, s);
  if (path === "/.well-known/agent-card.json" || path === "/.well-known/agent.json") return json(agentCard(s), 200, { "Cache-Control": "public, max-age=300" });
  if (path === "/.well-known/mcp/server-card.json") return json(consoleServerCard(s), 200, { "Cache-Control": "public, max-age=300" });
  if (path === "/.well-known/oauth-protected-resource") return json(consoleProtectedResource(s, s.origin("www")), 200, { "Cache-Control": "public, max-age=300" });
  if (path === "/.well-known/oauth-protected-resource/mcp") return json(consoleProtectedResource(s, consoleResource(s)), 200, { "Cache-Control": "public, max-age=300" });
  if (path === "/.well-known/ai-catalog.json") return aiCatalog(s);
  if (path === "/.well-known/poppy.json") return poppyManifest(s);

  // Agent-facing discovery and content negotiation.
  if (path === "/.well-known/search") return searchApi(req, s);
  if (path === "/.well-known/api-catalog") return apiCatalog(s);
  if (path === "/openapi.json") return openApi(s);
  if (path === "/.well-known/mcp/server-cards.json") return serverCardsList(s);
  if (path === "/.well-known/mcp.json") return serverCardsIndex(s);
  if (path === "/auth.md") return authMd(s);
  if (path === "/.well-known/agent-skills/index.json") return agentSkillsIndex(s);
  const skill = /^\/\.well-known\/agent-skills\/([a-z0-9-]+)\/SKILL\.md$/.exec(path);
  if (skill) {
    const res = agentSkill(skill[1]);
    if (res) return res;
  }
  if (path.startsWith("/.well-known/oauth-authorization-server") || path.startsWith("/.well-known/openid-configuration")) {
    return json(authServerMetadata(s), 200, { "Cache-Control": "public, max-age=300" });
  }
  if (path === "/" && req.method === "GET") {
    if (wantsMarkdown(req)) return homeMarkdown(s);
    return html(landing(s, env), 200, { Link: homeLinkHeader(s), Vary: "Accept" });
  }
  if (path === "/inspector") return html(inspectorPage(s, env));
  if (path === "/api/feedback" && req.method === "POST") return feedbackApi(req, env, ctx);
  if (path === "/api/feedback/count" && req.method === "GET") return likeCountApi(req, env, ctx);
  if (path === "/api/visit" && req.method === "POST") return visitApi(req, env, ctx);
  if (path === "/api/visitors/count" && req.method === "GET") return visitorCountApi(req, env, ctx);
  if (path === "/admin/stats" || path === "/admin") return adminStats(req, env, s);
  if (path.startsWith("/api/inspector/")) return inspectorApi(req, url, env, path);
  const m = /^\/servers\/([a-z0-9-]+)$/.exec(path);
  if (m && SERVICES[m[1]]) {
    if (wantsMarkdown(req)) return serverMarkdown(s, SERVICES[m[1]]);
    return html(servicePage(s, SERVICES[m[1]], env), 200, { Vary: "Accept", Link: `<${s.origin("www")}/servers/${m[1]}>; rel="alternate"; type="text/markdown"` });
  }
  if (path === "/api/services") {
    return json(
      services().map((svc) => ({
        id: svc.id, name: svc.name, mimics: svc.mimics, description: svc.description,
        url: `${s.origin(svc.id)}/mcp`, tools: svc.tools.map((t) => t.name),
      })),
    );
  }
  if (path === "/api/token" && req.method === "POST") {
    const body = (await req.json().catch(() => ({}))) as { email?: string };
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Enter a valid email address" }, 400);
    const token = await signJwt({ typ: "access", sub: email, client_id: "mock4mcp-web", aud: "*", scope: "mcp" }, env.JWT_SECRET, TEST_TOKEN_TTL);
    return json({ access_token: token, token_type: "Bearer", expires_in: TEST_TOKEN_TTL, email });
  }
  if (path === "/api/reset" && req.method === "POST") {
    const body = (await req.json().catch(() => ({}))) as { email?: string; service?: string };
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Enter a valid email address" }, 400);
    const ids = body.service && SERVICES[body.service] ? [body.service] : Object.keys(SERVICES);
    const user = userFromEmail(email);
    await Promise.all(ids.map((id) => env.MOCK_STORE.get(env.MOCK_STORE.idFromName(`${id}:${user.email}`)).reset(id, user)));
    return json({ ok: true, reset: ids, email });
  }
  if (path === "/robots.txt") return robotsTxt(s);
  if (path === "/sitemap.xml") return sitemapXml(s);
  if (path === "/llms.txt") return llmsTxt(s);
  if (path === "/llms-full.txt") return llmsTxt(s, true);
  return html(page({ title: "Not found · mock4mcp", wwwOrigin: s.origin("www"), body: `<main class="center-card"><div class="card"><h2>Not found</h2><p class="muted">Try the <a href="/">home page</a>.</p></div></main>` }), 404);
}

function copyField(value: string) {
  return `<div class="url"><code>${esc(value)}</code><button type="button" data-copy="${esc(value)}">Copy</button></div>`;
}

const SCRIPT = `<script>
document.addEventListener('click',async e=>{const b=e.target.closest('[data-copy]');if(!b)return;
  const v=b.dataset.copy==='#token'?document.getElementById('tok').textContent:b.dataset.copy;
  try{await navigator.clipboard.writeText(v);const t=b.textContent;b.textContent='Copied';setTimeout(()=>b.textContent=t,1200)}catch{}});
document.querySelectorAll('[role=tablist]').forEach(list=>{const tabs=[...list.querySelectorAll('[role=tab]')];
  tabs.forEach(t=>t.addEventListener('click',()=>{tabs.forEach(x=>{x.setAttribute('aria-selected',x===t);document.getElementById(x.getAttribute('aria-controls')).hidden=x!==t})}))});
const pick=document.getElementById('svc-pick');
function applySvc(){if(!pick)return;const o=pick.selectedOptions[0];
  document.querySelectorAll('[data-tpl]').forEach(el=>{el.textContent=el.dataset.tpl.replaceAll('%URL%',o.value).replaceAll('%ID%',o.dataset.id).replaceAll('%NAME%',o.dataset.name)});
  document.querySelectorAll('[data-copy-tpl]').forEach(el=>{el.dataset.copy=el.dataset.copyTpl.replaceAll('%URL%',o.value).replaceAll('%ID%',o.dataset.id).replaceAll('%NAME%',o.dataset.name)})}
pick&&pick.addEventListener('change',applySvc);applySvc();
if(location.hash==='#token'){const d=document.getElementById('token');if(d)d.open=true}
const tf=document.getElementById('token-form');
tf&&tf.addEventListener('submit',async e=>{e.preventDefault();const email=tf.email.value;const out=document.getElementById('token-out');
  const r=await fetch('/api/token',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email})});const j=await r.json();
  if(!r.ok){out.hidden=false;out.querySelector('#tok').textContent=j.error;return}
  out.hidden=false;document.getElementById('tok').textContent=j.access_token;
  document.querySelectorAll('[data-curl]').forEach(el=>el.textContent=el.dataset.curl.replaceAll('%TOKEN%',j.access_token))});
const rs=document.getElementById('reset-btn');
rs&&rs.addEventListener('click',async()=>{const email=tf.email.value;if(!email){tf.email.focus();return}
  if(!confirm('Reset all mock data for '+email+' back to the original fixtures?'))return;
  const r=await fetch('/api/reset',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email})});
  rs.textContent=r.ok?'Sandbox reset':'Reset failed';setTimeout(()=>rs.textContent='Reset my sandbox',1800)});
</script>`;

function landing(s: Site, env: Env): string {
  const svcs = services();
  const totalTools = svcs.reduce((n, x) => n + x.tools.length, 0);
  const rows = svcs
    .map((svc) => {
      const url = `${s.origin(svc.id)}/mcp`;
      return `<div class="srv">
  ${serviceLogo(svc)}
  <div><a class="srv-name" href="/servers/${esc(svc.id)}">${esc(svc.name)}</a><div class="srv-meta">Imitates ${esc(svc.mimics ?? svc.name)} · <a href="/servers/${esc(svc.id)}">${svc.tools.length} tools</a></div></div>
  ${copyField(url)}
  ${addToButtons(svc, url)}
</div>`;
    })
    .join("\n");
  const hs = SERVICES.hubspot ?? svcs[0];
  const hsUrl = `${s.origin(hs.id)}/mcp`;
  const oauthHost = s.origin("oauth").replace(/^https?:\/\//, "");
  const step = (n: number, title: string, body: string) => `<div class="step"><span class="step-n">${n}</span><div><h3>${title}</h3><p class="small muted">${body}</p></div></div>`;

  return page({
    title: "mock4mcp — mock MCP servers for testing AI integrations",
    wwwOrigin: s.origin("www"),
    analyticsToken: env.WEB_ANALYTICS_TOKEN,
    topRight: feedbackWidget(env),
    head: HEAD + brandHead(s.origin("www"), "mock4mcp: mock MCP servers for testing AI agents", "Sandboxed MCP servers for GitHub, Gmail, Slack, HubSpot and more, with real OAuth and sample data. Free and open source.") + ldScript(jsonLd(s)) + ldScript(faqJsonLd(s)) + `<link rel="alternate" type="text/markdown" href="/llms.txt" title="llms.txt">${searchMeta(s)}<style>${HOME_CSS}</style><meta name="description" content="Realistic mock MCP servers (${esc(svcs.map((x) => x.mimics ?? x.name).join(", "))}) with a no-password OAuth server and a request inspector. Open source.">`,
    body: `<main>
<section class="hero"><div class="wrap hero-grid"><div>
  <h1>Mock MCP servers for testing your AI integrations</h1>
  <p class="lede">High-fidelity mock MCP servers for ${esc(listJoin(svcs.map((x) => x.mimics ?? x.name)))}, with standards-compliant OAuth and realistic sample data. Connect them to your AI assistant, inspect every request, and extend the catalog with your own services.</p>
  <p class="small muted" style="margin:-12px 0 24px;max-width:70ch"><strong style="color:var(--ink)">Free and open source.</strong> No plans, paid tiers or discounts; self-host if you need your own instance. Built for developers testing AI agents and MCP clients.</p>
  <nav class="jump" aria-label="Sections">${jump("connect", "Connect", "#connect", "Add a server to your assistant")}${jump("inspect", "Inspect", "#inspect", "See every request")}${jump("extend", "Extend", "#extend", "Mock your own services")}</nav>
  </div>
  <figure class="sticker-wrap" aria-label="mock4mcp mascot: a sock puppet">${logo(220, "hero-mark")}<figcaption>Mock it till you make it.</figcaption></figure>
</div></section>

<section id="connect"><div class="wrap">
  ${secHead("connect", "1 · Connect", "Pick a server and add it to your assistant")}
  <p class="muted" style="margin:0 0 20px">${svcs.length} servers, ${totalTools} tools. When your assistant asks you to sign in, enter <strong>any</strong> email address. It names your private sandbox of mock data, and writes persist until it re-seeds after 72 hours idle.</p>
  <div class="servers">${rows}</div>
  <details class="more-opts" id="token">
    <summary>Building your own MCP client or writing tests? Get a bearer token</summary>
    <div class="split" style="margin-top:16px">
      <div>
        <p class="small muted" style="margin-top:0">Every server speaks OAuth 2.1 (discovery, PKCE, CIMD and DCR via <code>${esc(oauthHost)}</code>). To skip OAuth, mint a 30-day token that works on all servers and shares the sandbox of the email you enter.</p>
        <form id="token-form" class="row" style="align-items:stretch" toolname="get_test_token" tooldescription="Get a 30-day bearer token that works on every mock4mcp server. Any email works.">
          <input type="email" name="email" required placeholder="dev@example.com" style="flex:1;min-width:200px" aria-label="Test email" toolparamdescription="Any email address; it names your private sandbox of sample data">
          <button class="primary" type="submit">Get token</button>
          <button type="button" id="reset-btn">Reset my sandbox</button>
        </form>
        <div id="token-out" hidden style="margin-top:12px"><div class="url"><code id="tok"></code><button type="button" data-copy="#token">Copy</button></div></div>
      </div>
      <pre><code data-curl="curl -s ${esc(hsUrl)} \\&#10;  -H &quot;Authorization: Bearer %TOKEN%&quot; \\&#10;  -H 'Content-Type: application/json' \\&#10;  -d '{&quot;jsonrpc&quot;:&quot;2.0&quot;,&quot;id&quot;:1,&quot;method&quot;:&quot;tools/list&quot;}'">curl -s ${esc(hsUrl)} \\
  -H "Authorization: Bearer $TOKEN" \\
  -H 'Content-Type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'</code></pre>
    </div>
  </details>
</div></section>

<section id="inspect"><div class="wrap split">
  <div>
    ${secHead("inspect", "2 · Inspect", "See exactly what your client sends")}
    <p class="muted">The request inspector records every request your assistant makes to the OAuth and MCP servers, grouped by connection (client, server and test email).</p>
    <ul class="checks">
      <li>Full request and response <strong>headers</strong> and <strong>bodies</strong>, shown separately</li>
      <li>Each OAuth step: registration, sign-in, token exchange, refresh</li>
      <li>Every MCP call: <code>initialize</code>, <code>tools/list</code>, <code>tools/call</code> with the decoded result</li>
      <li>Live updates, filtering, and "Copy as cURL" to replay a request</li>
    </ul>
    <form class="row" action="/inspector" method="get" style="align-items:stretch;margin-top:18px">
      <input type="email" name="email" required placeholder="The test email you signed in with" style="flex:1;min-width:240px" aria-label="Test email">
      <button class="primary" type="submit">Open inspector</button>
    </form>
  </div>
  <div class="card mini" aria-hidden="true">
    <div class="mini-row head"><span>Status</span><span>What</span></div>
    <div class="mini-row"><span class="st s4">401</span><span>no token, client should start OAuth</span></div>
    <div class="mini-row"><span class="st s2">201</span><span>register client "Claude"</span></div>
    <div class="mini-row"><span class="st s3">302</span><span>authorize: signed in, redirecting with code</span></div>
    <div class="mini-row"><span class="st s2">200</span><span>token: authorization_code</span></div>
    <div class="mini-row"><span class="st s2">200</span><span>initialize</span></div>
    <div class="mini-row"><span class="st s2">200</span><span>tools/call hubspot-search-objects</span></div>
    <div class="mini-detail"><span class="tag h">HEADERS</span><code>authorization: Bearer eyJhbGciOi…</code></div>
    <div class="mini-detail"><span class="tag b">BODY</span><code>{"method":"tools/call","params":{…}}</code></div>
  </div>
</div></section>

<section id="extend"><div class="wrap">
  ${secHead("extend", "3 · Extend", "Open source. Add the services you need.")}
  <p class="muted" style="max-width:70ch">mock4mcp runs as a single Cloudflare Worker, and every mock server is just configuration. Clone it to mock the third-party MCP servers your product integrates with, run it locally or on your own domain, and contribute new services back.</p>
  <div class="row" style="margin:6px 0 30px"><a class="btn btn-primary" href="${esc(REPO_URL)}">${GITHUB_ICON}View on GitHub</a><a class="btn" href="${esc(REPO_URL)}#adding-a-mock-server-config-only">Read the config guide</a></div>

  <h3 style="margin-bottom:12px">How it works</h3>
  <div class="arch">
    <div class="arch-col"><div class="arch-box"><b>Your MCP client</b><span>Claude, ChatGPT, Cursor, your code</span></div></div>
    <div class="arch-arrow">→</div>
    <div class="arch-col">
      <div class="arch-box"><b>oauth.</b><span>OAuth 2.1 server: PKCE, CIMD, DCR, signed tokens, any-email sign-in</span></div>
      <div class="arch-box"><b>&lt;service&gt;.</b><span>Streamable HTTP MCP endpoint, one subdomain per folder in <code>services/</code></span></div>
    </div>
    <div class="arch-arrow">→</div>
    <div class="arch-col">
      <div class="arch-box"><b>Generic engine</b><span>list · search · get · create · update · delete · switch, plus JSON templates</span></div>
      <div class="arch-box"><b>Durable Objects</b><span>A private sandbox per server and email, plus the request log</span></div>
    </div>
  </div>

  <div class="split" style="margin-top:36px">
    <div>
      <h3 style="margin-bottom:12px">Make it yours</h3>
      ${step(1, "Clone and run", `<code>git clone ${esc(REPO_URL)}.git</code>, then <code>npm install</code> and <code>npm run dev</code>. Servers run at <code>http://&lt;service&gt;.localhost:8787/mcp</code>.`)}
      ${step(2, "Add a service folder", "Create <code>services/&lt;id&gt;/</code> with <code>service.json</code>, <code>tools.json</code> and <code>data/*.json</code>. The folder name becomes the subdomain. No TypeScript needed.")}
      ${step(3, "Test it with skills", "Install the Agent Skills in Claude Code with <code>/plugin install mock4mcp --marketplace mock4mcp/mock4mcp</code>, then ask it to smoke-test a server or run the test scenarios. Other agents can load them from <code>/.well-known/agent-skills/index.json</code>.")}
      ${step(4, "Test it", "<code>npm test</code> validates every config and runs each tool. <code>npm run smoke</code> runs the full OAuth and MCP flow.")}
      ${step(5, "Deploy or contribute", "Set <code>BASE_DOMAIN</code> and the routes in <code>wrangler.jsonc</code>, then <code>npm run deploy</code> to your own domain. Or open a pull request so everyone gets the new mock.")}
    </div>
    <div>
      <pre><code>services/linear/
  service.json   <span class="c"># name, logo, scopes, instructions</span>
  tools.json     <span class="c"># MCP tools + handler config</span>
  data/
    issues.json  <span class="c"># seed records, templated per user</span>

<span class="c">// tools.json (one tool)</span>
{
  "name": "list_issues",
  "description": "List issues in the workspace…",
  "inputSchema": { "type": "object", "properties": {
    "assignee": { "type": "string" } } },
  "handler": {
    "type": "list",
    "collection": "issues",
    "where": [{ "field": "assignee", "op": "eq",
                "value": "{{args.assignee}}" }],
    "response": { "issues": "{{results}}" }
  }
}</code></pre>
    </div>
  </div>
</div></section>
<section id="faq"><div class="wrap">
  <div class="eyebrow">FAQ</div>
  <h2 style="margin-bottom:16px">Questions</h2>
  <div class="faq">${faqs(s).map((f) => `<details><summary>${esc(f.q)}</summary><p class="muted">${esc(f.a)}</p></details>`).join("")}</div>
</div></section>
${addToDialog()}
</main>
<footer><div class="wrap row" style="justify-content:space-between"><span>mock4mcp is a testing tool. It is not affiliated with or endorsed by any vendor it imitates. All data is fictional.</span><span class="row" style="gap:18px">${visitorCounter()}<a href="${esc(ISSUES_URL)}">Feedback &amp; issues</a><a href="/llms.txt">llms.txt</a><a href="${esc(REPO_URL)}">GitHub</a></span></div></footer>
${SCRIPT}${ADDTO_SCRIPT}${webMcpScript(s)}`,
  });
}

/** "a, b and c" */
function listJoin(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function jump(sec: Section, label: string, href: string, sub: string) {
  return `<a class="j-${sec}" href="${href}">${tile(sec, 36, "lg")}<span class="j-t"><b>${label}</b><small>${sub}</small></span></a>`;
}

function secHead(sec: Section, eyebrow: string, title: string) {
  return `<div class="sec-head">${tile(sec, 48, "lg")}<div><div class="eyebrow">${eyebrow}</div><h2>${title}</h2></div></div>`;
}

const GITHUB_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="margin-right:8px;vertical-align:-3px"><path d="${esc(SERVICES.github?.logoSvg?.path ?? "")}"/></svg>`;

const HOME_CSS = /* css */ `
.hero{padding:64px 0 40px}
.hero-grid{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:40px;align-items:center}
.sticker-wrap{margin:40px 24px 0 0;display:grid;justify-items:center;gap:14px;cursor:default}
.sticker-wrap .logo-mark{filter:drop-shadow(0 18px 28px rgba(27,31,59,.3))}
.sticker-wrap figcaption{font:700 15px var(--sans);color:var(--muted);background:var(--panel);border:1px solid var(--line);padding:6px 14px;border-radius:99px}
@media (max-width:860px){.hero-grid{grid-template-columns:minmax(0,1fr)}.sticker-wrap{display:none}}
.hero h1{max-width:22ch}
.jump{display:flex;gap:12px;flex-wrap:wrap}
.jump a{margin-left:0;display:inline-flex;align-items:center;gap:12px;padding:8px 18px 8px 8px;border:1px solid var(--line);border-radius:16px;background:var(--panel);color:var(--ink);transition:transform .15s,box-shadow .15s,border-color .15s}
.jump a:hover{text-decoration:none;transform:translateY(-2px);box-shadow:0 8px 20px rgba(20,20,40,.10)}
.jump a:hover .tile{transform:rotate(-8deg) scale(1.05)}
.jump a.j-connect:hover{border-color:#8b5cf6}.jump a.j-inspect:hover{border-color:#06b6d4}.jump a.j-extend:hover{border-color:#f59e0b}
.jump .j-t{display:grid;line-height:1.25}.jump .j-t b{font-size:15px}.jump .j-t small{font-size:12px;color:var(--muted)}
.sec-head{display:flex;gap:16px;align-items:center;margin-bottom:6px}
.sec-head .eyebrow{margin-bottom:2px}.sec-head h2{margin:0}
details.more-opts{margin-top:18px;border:1px solid var(--line);border-radius:12px;padding:12px 16px;background:var(--panel)}
details.more-opts summary{cursor:pointer;font-weight:600;font-size:14px}
ul.checks{padding:0;list-style:none;margin:14px 0}
ul.checks li{padding-left:24px;position:relative;margin:7px 0}
ul.checks li::before{content:"✓";position:absolute;left:0;color:var(--ok);font-weight:700}
.mini{padding:10px 0;font-size:13px;overflow:hidden}
.mini-row{display:grid;grid-template-columns:64px 1fr;gap:10px;padding:7px 16px;border-top:1px solid var(--line)}
.mini-row.head{border-top:0;font:600 11px var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.mini .st{font:700 11px var(--mono);padding:2px 6px;border-radius:5px;background:var(--soft);justify-self:start}
.mini .s2{color:var(--ok)}.mini .s3{color:var(--accent)}.mini .s4{color:#d6453d}
.mini-detail{display:flex;gap:10px;align-items:center;margin:10px 16px 0;padding:8px 10px;border-radius:8px;background:var(--soft);overflow:hidden;white-space:nowrap}
.mini-detail code{background:none;padding:0;overflow:hidden;text-overflow:ellipsis}
.mini .tag{font:700 10px var(--mono);letter-spacing:.08em;padding:2px 6px;border-radius:4px;color:#fff;flex:none}
.mini .tag.h{background:#2f80ed}.mini .tag.b{background:#c87400}
.arch{display:grid;grid-template-columns:1fr auto 1.2fr auto 1.2fr;gap:14px;align-items:center}
.arch-col{display:grid;gap:12px}
.arch-box{border:1px solid var(--line);background:var(--panel);border-radius:12px;padding:12px 14px;display:grid;gap:3px}
.arch-box b{font-family:var(--mono);font-size:14px}
.arch-box span{font-size:13px;color:var(--muted)}
.arch-arrow{font-size:22px;color:var(--muted)}
@media (max-width:860px){.arch{grid-template-columns:1fr}.arch-arrow{transform:rotate(90deg);justify-self:center}}
.faq details{border-top:1px solid var(--line);padding:12px 0}.faq details:last-child{border-bottom:1px solid var(--line)}
.faq summary{cursor:pointer;font-weight:600}.faq p{margin:8px 0 0;max-width:75ch}
.step{display:grid;grid-template-columns:30px 1fr;gap:12px;margin-bottom:14px}
.step h3{font-size:15px;margin:3px 0 2px}.step p{margin:0}
.step-n{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:50%;border:1px solid var(--line);font:700 12px var(--mono);background:var(--panel)}
pre .c{color:var(--muted)}
`;

function toolBlock(t: ToolDef): string {
  const a = (t.annotations ?? {}) as Record<string, unknown>;
  const pills = [
    a.readOnlyHint ? `<span class="pill ok">read-only</span>` : `<span class="pill warn">writes</span>`,
    a.destructiveHint ? `<span class="pill warn">destructive</span>` : "",
  ].join(" ");
  return `<details class="tool"><summary><code>${esc(t.name)}</code> ${pills}<span class="small muted">${esc(t.title ?? "")}</span></summary>
  <p class="small" style="margin:0 0 10px">${esc(t.description)}</p>
  <pre><code>${esc(JSON.stringify(t.inputSchema, null, 2))}</code></pre></details>`;
}

function servicePage(s: Site, svc: RegisteredService, env: Env): string {
  const url = `${s.origin(svc.id)}/mcp`;
  return page({
    title: `${svc.name} MCP server for testing (sample ${svc.mimics ?? svc.name} data) · mock4mcp`,
    wwwOrigin: s.origin("www"),
    head: HEAD + brandHead(s.origin("www"), `${svc.name} MCP server · mock4mcp`, `Free mock ${svc.mimics ?? svc.name} MCP server for testing AI agents and MCP clients.`) + `<meta name="description" content="${esc(`Free mock ${svc.mimics ?? svc.name} MCP server for testing Claude, ChatGPT, Cursor and custom MCP clients with realistic sample data. ${svc.tools.length} tools, real OAuth, any-email sign-in.`)}"><link rel="alternate" type="application/json" href="${esc(s.origin(svc.id))}/.well-known/mcp.json" title="MCP server card">`,
    analyticsToken: env.WEB_ANALYTICS_TOKEN,
    topRight: feedbackWidget(env),
    body: `<main><section><div class="wrap split">
  <div>
    <div class="svc-head">${serviceLogo(svc, 52)}<div><div class="eyebrow" style="margin:0">Mock server</div><h1 style="font-size:34px;margin:0">${esc(svc.name)}</h1></div></div>
    <p class="lede" style="margin-top:14px">${esc(svc.description)}</p>
    ${copyField(url)}
    ${addToButtons(svc, url)}
    <p class="small muted">Not affiliated with ${esc(svc.mimics ?? svc.name)}. All data is fictional and private to your test email.</p>
  </div>
  <div class="card small">
    <h3>Endpoints</h3>
    <dl class="kv" style="margin-top:10px">
      <dt>MCP</dt><dd><code>${esc(url)}</code></dd>
      <dt>Resource metadata</dt><dd><a href="${esc(s.origin(svc.id))}/.well-known/oauth-protected-resource">/.well-known/oauth-protected-resource</a></dd>
      <dt>Auth server</dt><dd><a href="${esc(s.origin("oauth"))}/.well-known/oauth-authorization-server">${esc(s.origin("oauth").replace(/^https?:\/\//, ""))}</a></dd>
      <dt>Transport</dt><dd>Streamable HTTP (JSON responses)</dd>
      <dt>Scopes</dt><dd>${(svc.scopes ?? []).map((x) => `<code>${esc(x)}</code>`).join(" ") || "none"}</dd>
    </dl>
  </div>
</div></section>
<section><div class="wrap">
  <h2>${svc.tools.length} tools</h2>
  <p class="muted" style="margin-top:0">Expand a tool to see its input schema.</p>
  ${svc.tools.map(toolBlock).join("\n")}
</div></section></main>
${addToDialog()}<footer><div class="wrap row" style="justify-content:space-between"><a href="/">← All servers</a><span class="row" style="gap:18px">${visitorCounter()}<a href="${esc(ISSUES_URL)}">Feedback &amp; issues</a><a href="${esc(s.origin(svc.id))}/.well-known/mcp.json">Server card (JSON)</a></span></div></footer>${SCRIPT}${ADDTO_SCRIPT}`,
  });
}
