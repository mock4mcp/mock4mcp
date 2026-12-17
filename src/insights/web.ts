/**
 * Feedback (👍/👎 behind Cloudflare Turnstile) and the private /admin/stats page (behind Cloudflare Access).
 */
import { SERVICES } from "../generated/registry";
import { esc, html, json, type Site } from "../lib/http";
import { KNOWN_ASSISTANT_NAMES } from "../oauth/clients";

const KNOWN = new Set(KNOWN_ASSISTANT_NAMES);
import type { Env } from "../types";
import { page } from "../web/layout";
import { verifyAccess } from "./access";
import type { Stats } from "./db";

function hub(env: Env) {
  return env.LOG_HUB.get(env.LOG_HUB.idFromName("global"));
}

/** Group IPv6 by /64 so rotating addresses inside one allocation still count as one network. */
function networkOf(req: Request): string {
  const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  return ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
}

const COUNT_PATH = "/api/feedback/count";

/** Public like count, edge-cached for a minute (purged when someone likes or un-likes). */
export async function likeCountApi(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const cacheKey = new Request(new URL(COUNT_PATH, req.url).toString());
  const cache = (caches as unknown as { default: Cache }).default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const res = json({ likes: await hub(env).likes() }, 200, { "Cache-Control": "public, max-age=60" });
  ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}

export async function feedbackApi(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET) return json({ error: "Feedback is not enabled" }, 503);
  const body = (await req.json().catch(() => ({}))) as { vote?: number; page?: string; token?: string; voter?: string; email?: string };
  const vote = body.vote === 1 ? 1 : body.vote === 0 ? 0 : null;
  if (vote === null || typeof body.voter !== "string" || !/^[\w-]{8,64}$/.test(body.voter) || typeof body.token !== "string") {
    return json({ error: "Invalid feedback" }, 400);
  }
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", body.token);
  const ip = req.headers.get("cf-connecting-ip");
  if (ip) form.append("remoteip", ip);
  const check = (await (await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form })).json()) as { success: boolean };
  if (!check.success) return json({ error: "Human check failed. Please try again." }, 403);
  const email = typeof body.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email) ? body.email : undefined;
  const result = await hub(env).vote({ voter: body.voter, network: networkOf(req), vote, page: String(body.page ?? "/"), email });
  if (!result.ok) return json({ error: result.reason }, 429);
  ctx.waitUntil((caches as unknown as { default: Cache }).default.delete(new Request(new URL(COUNT_PATH, req.url).toString())));
  return json({ ok: true, liked: vote === 1, likes: result.likes });
}

const VISITORS_PATH = "/api/visitors/count";
const BOT_UA = /bot|crawl|spider|slurp|headless|preview|fetch|curl|wget|python|axios|node|go-http|java\/|lighthouse|phantom|puppeteer|playwright|selenium/i;

/** Public unique-visitor count, edge-cached for five minutes. */
export async function visitorCountApi(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const cacheKey = new Request(new URL(VISITORS_PATH, req.url).toString());
  const cache = (caches as unknown as { default: Cache }).default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const res = json({ visitors: await hub(env).visitors() }, 200, { "Cache-Control": "public, max-age=300" });
  ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}

/** Records one visit per browser per day (sent by the footer script). Automated clients are ignored. */
export async function visitApi(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const body = (await req.json().catch(() => ({}))) as { visitor?: string; webdriver?: boolean };
  const ua = req.headers.get("user-agent") ?? "";
  const automated = !ua || BOT_UA.test(ua) || body.webdriver === true || req.headers.get("sec-fetch-site") === "cross-site";
  if (automated || typeof body.visitor !== "string" || !/^[\w-]{8,64}$/.test(body.visitor)) {
    return json({ visitors: await hub(env).visitors(), counted: false });
  }
  const visitors = await hub(env).visit({ visitor: body.visitor, network: networkOf(req) });
  ctx.waitUntil((caches as unknown as { default: Cache }).default.delete(new Request(new URL(VISITORS_PATH, req.url).toString())));
  return json({ visitors, counted: true });
}

/** Footer line: "👀 1,234 unique visitors". Counts each browser once, sends at most one ping a day. */
export function visitorCounter(): string {
  return `<span class="visitors" title="Unique browsers that have visited mock4mcp. Counted anonymously, without cookies."><span aria-hidden="true">👀</span> <b class="visitors-n">…</b> unique visitors</span>
<script>
(function(){
const el=document.currentScript.previousElementSibling.querySelector('.visitors-n');
const show=n=>{if(typeof n==='number'){el.textContent=n.toLocaleString();el.parentElement.style.visibility='visible'}};
el.parentElement.style.visibility='hidden';
let id,last;try{id=localStorage.getItem('m4m_voter');if(!id){id=crypto.randomUUID();localStorage.setItem('m4m_voter',id)}last=localStorage.getItem('m4m_visit_day')}catch(e){}
const today=new Date().toISOString().slice(0,10);
if(id&&last!==today&&!navigator.webdriver){
  fetch('/api/visit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({visitor:id,webdriver:!!navigator.webdriver})})
    .then(r=>r.json()).then(j=>{try{localStorage.setItem('m4m_visit_day',today)}catch(e){}show(j.visitors)}).catch(()=>{});
}else fetch('/api/visitors/count').then(r=>r.json()).then(j=>show(j.visitors)).catch(()=>{});
})();
</script>`;
}

/** "Like" button with a public count. Turnstile's script loads only after a click. */
export function feedbackWidget(env: Env, variant: "compact" | "highlight" = "highlight"): string {
  if (!env.TURNSTILE_SITE_KEY) return "";
  return `<div class="fb ${variant}" data-sitekey="${esc(env.TURNSTILE_SITE_KEY)}">
  <button type="button" class="fb-like" aria-pressed="false" aria-label="Like mock4mcp"><span class="fb-ico" aria-hidden="true">👍</span><span class="fb-word">Like</span><span class="fb-count" aria-label="likes"></span></button>
  <span class="fb-msg" role="status" aria-live="polite"></span>
  <div class="fb-ts"></div>
</div>
<style>
.fb{display:inline-flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:14px;color:var(--muted)}
.fb-like{display:inline-flex;align-items:center;gap:7px;border-radius:99px;padding:6px 8px 6px 12px;font:600 14px var(--sans)}
.fb-ico{font-size:16px;line-height:1;transition:transform .15s}
.fb-like:hover .fb-ico{transform:scale(1.2) rotate(-8deg)}
.fb-count{min-width:22px;padding:1px 8px;border-radius:99px;background:var(--soft);font:700 12px var(--mono);color:var(--ink);text-align:center}
.fb-count:empty{display:none}
.fb-like[aria-pressed=true]{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 14%,var(--panel))}
.fb-like[aria-pressed=true] .fb-count{background:var(--accent);color:var(--accent-ink)}
.fb.compact .fb-like{padding:4px 6px 4px 10px;font-size:13px}
.fb.highlight{padding:4px;border-radius:99px;background:color-mix(in srgb,var(--accent) 10%,var(--panel));border:1px solid color-mix(in srgb,var(--accent) 45%,transparent);box-shadow:0 4px 14px color-mix(in srgb,var(--accent) 18%,transparent)}
.fb.highlight .fb-like{background:var(--panel);border-color:color-mix(in srgb,var(--accent) 30%,var(--line))}
.fb.highlight .fb-msg:empty{display:none}
.fb.highlight .fb-msg{color:var(--ink);font-size:13px;padding-right:10px}
.fb-ts:empty{display:none}
</style>
<script>
(function(){
const w=document.currentScript.previousElementSibling.previousElementSibling;
const btn=w.querySelector('.fb-like'),word=w.querySelector('.fb-word'),count=w.querySelector('.fb-count'),msg=w.querySelector('.fb-msg'),ts=w.querySelector('.fb-ts');
let voter=localStorage.getItem('m4m_voter');if(!voter){voter=crypto.randomUUID();localStorage.setItem('m4m_voter',voter)}
let liked=localStorage.getItem('m4m_vote')==='1';
function show(n){if(typeof n==='number')count.textContent=n.toLocaleString();btn.setAttribute('aria-pressed',String(liked));word.textContent=liked?'Liked':'Like';
  btn.setAttribute('aria-label',(liked?'Remove your like':'Like mock4mcp')+(count.textContent?' ('+count.textContent+' likes)':''))}
show();
fetch('/api/feedback/count').then(r=>r.json()).then(j=>show(j.likes)).catch(()=>{});
let busy=false;
function loadTurnstile(){return window.turnstile?Promise.resolve():new Promise((ok,fail)=>{const s=document.createElement('script');
  s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';s.async=true;s.onload=()=>ok();s.onerror=fail;document.head.appendChild(s)})}
btn.addEventListener('click',async()=>{if(busy)return;busy=true;const vote=liked?0:1;msg.textContent='';
  try{await loadTurnstile();ts.innerHTML='';
    const token=await new Promise((ok,fail)=>turnstile.render(ts,{sitekey:w.dataset.sitekey,appearance:'interaction-only',callback:ok,'error-callback':()=>fail(new Error('Human check failed'))}));
    const r=await fetch('/api/feedback',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({vote,token,voter,page:location.pathname,email:localStorage.getItem('m4m_email')||undefined})});
    const j=await r.json();if(!r.ok)throw new Error(j.error||'Could not save');
    liked=j.liked;localStorage.setItem('m4m_vote',liked?'1':'0');show(j.likes);msg.textContent=liked?'Thanks!':'';
  }catch(err){msg.textContent=err.message||'Could not save'}
  finally{busy=false;ts.innerHTML=''}});
})();
</script>`;
}

// ---------------------------------------------------------------- /admin/stats

function clientKind(label: string): { kind: string; cls: string } {
  if (label === "mock4mcp-web") return { kind: "test token", cls: "" };
  if (label.endsWith("(DCR)")) return { kind: "self-registered", cls: "warn" };
  if (KNOWN.has(label)) {
    return { kind: "known assistant", cls: "ok" };
  }
  return { kind: "other", cls: "" };
}

export async function adminStats(req: Request, env: Env, s: Site): Promise<Response> {
  const local = env.BASE_DOMAIN === "localhost";
  const access = local ? { ok: true as const, email: "local dev" } : await verifyAccess(req, env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD);
  if (!access.ok) {
    // No Access token on www: Access may protect the apex instead, so send the browser there to log in.
    // (The apex never redirects /admin back, so this can't loop.)
    const host = new URL(req.url).hostname;
    if (access.status === 403 && !req.headers.get("cf-access-jwt-assertion") && host === `www.${env.BASE_DOMAIN}`) {
      const u = new URL(req.url);
      return Response.redirect(`${s.origin("")}${u.pathname}${u.search}`, 302);
    }
    return new Response(access.reason, { status: access.status, headers: { "Content-Type": "text/plain" } });
  }
  const url = new URL(req.url);
  const days = [7, 30, 90, 365].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 30;
  const st = await hub(env).stats(days);
  if (url.searchParams.get("format") === "json") return json(st);
  return html(statsPage(s, st, access.email), 200, { "Cache-Control": "no-store" });
}

function statsPage(s: Site, st: Stats, viewer: string): string {
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");
  // Fill missing days so the time axis is continuous.
  const byDay = new Map(st.daily.map((d) => [d.day, d]));
  const series: { day: string; users: number; calls: number }[] = [];
  for (let i = st.days - 1; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    series.push(byDay.get(day) ?? { day, users: 0, calls: 0 });
  }
  const max = Math.max(1, ...series.map((d) => d.users));
  const bars = series
    .map((d) => `<div class="bar" tabindex="0" style="--h:${(d.users / max) * 100}%" data-tip="${esc(d.day)}: ${d.users} user${d.users === 1 ? "" : "s"}, ${d.calls} tool call${d.calls === 1 ? "" : "s"}"><span></span></div>`)
    .join("");
  const tile = (label: string, value: string, note = "") => `<div class="tile"><div class="t-label">${label}</div><div class="t-value">${value}</div>${note ? `<div class="t-note">${note}</div>` : ""}</div>`;
  const svcName = (id: string) => SERVICES[id]?.name ?? id;
  const ranges = [7, 30, 90, 365].map((d) => `<a href="?days=${d}" ${d === st.days ? 'aria-current="page"' : ""}>${d === 365 ? "1y" : `${d}d`}</a>`).join("");

  return page({
    title: "Stats · mock4mcp",
    wwwOrigin: s.origin("www"),
    head: `<meta name="robots" content="noindex"><style>
.ranges{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.ranges a{margin-left:0;padding:6px 12px;color:var(--ink);font-weight:600;font-size:14px}.ranges a[aria-current]{background:var(--ink);color:var(--bg);text-decoration:none}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:20px 0}
.tile{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.t-label{font-size:13px;color:var(--muted)}.t-value{font-size:28px;font-weight:700;letter-spacing:-.02em;margin-top:2px}.t-note{font-size:12px;color:var(--muted)}
.chart{display:flex;align-items:flex-end;justify-content:space-between;gap:2px;height:160px;padding:8px 0;border-bottom:1px solid var(--line);position:relative}
.bar{flex:1;max-width:36px;height:100%;display:flex;align-items:flex-end;outline:none;cursor:default}
.bar span{display:block;width:100%;height:var(--h);min-height:1px;background:var(--accent);border-radius:4px 4px 0 0}
.bar:hover span,.bar:focus span{filter:brightness(1.15)}
.bar:hover::after,.bar:focus::after{content:attr(data-tip);position:absolute;top:-6px;left:50%;transform:translateX(-50%);background:var(--ink);color:var(--bg);font-size:12px;padding:4px 8px;border-radius:6px;white-space:nowrap;pointer-events:none}
.axis{display:flex;justify-content:space-between;font:12px var(--mono);color:var(--muted);margin-top:6px}
table.data{width:100%;border-collapse:collapse;font-size:14px;margin-top:10px}
table.data th{text-align:left;font:600 11px var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--muted);padding:6px 8px;border-bottom:1px solid var(--line)}
table.data td{padding:7px 8px;border-bottom:1px solid var(--line)}table.data td.n{text-align:right;font-variant-numeric:tabular-nums}
</style>`,
    body: `<main><section><div class="wrap">
  <div class="row" style="justify-content:space-between"><div><div class="eyebrow">Private · ${esc(viewer)}</div><h2>Usage &amp; feedback</h2></div><nav class="ranges" aria-label="Time range">${ranges}</nav></div>
  <div class="tiles">
    ${tile("Unique visitors", st.visitors.allTime.toLocaleString(), `${st.visitors.newInPeriod.toLocaleString()} new · ${st.visitors.activeInPeriod.toLocaleString()} active in this period`)}
    ${tile("Active test users", String(st.totals.users), "distinct emails with ≥1 tool call")}
    ${tile("Connections", String(st.totals.connections), "client × server × user")}
    ${tile("Tool calls", st.totals.calls.toLocaleString(), `${pct(st.totals.errors, st.totals.calls)} returned errors`)}
    ${tile("👍 Likes", String(st.feedback.up), "verified humans who currently like it")}
    ${tile("👍 from real users", String(st.feedback.upConnected), "likes from people who connected a server")}
  </div>

  <h3>Daily active users</h3>
  <div class="chart" role="img" aria-label="Daily active users over the last ${st.days} days, peak ${max}">${bars}</div>
  <div class="axis"><span>${esc(series[0].day)}</span><span>peak ${max}</span><span>${esc(series[series.length - 1].day)}</span></div>
  <details style="margin-top:10px"><summary class="small">Show as table</summary>
    <table class="data"><thead><tr><th>Day</th><th class="n">Users</th><th class="n">Tool calls</th></tr></thead><tbody>
    ${series.filter((d) => d.calls).reverse().map((d) => `<tr><td>${esc(d.day)}</td><td class="n">${d.users}</td><td class="n">${d.calls}</td></tr>`).join("") || `<tr><td colspan="3" class="muted">No activity yet</td></tr>`}
    </tbody></table></details>

  <div class="split" style="margin-top:36px">
    <div><h3>By client</h3>
      <table class="data"><thead><tr><th>Client</th><th>Kind</th><th class="n">Users</th><th class="n">Calls</th></tr></thead><tbody>
      ${st.byClient.map((c) => { const k = clientKind(c.client); return `<tr><td>${esc(c.client)}</td><td><span class="pill ${k.cls}">${k.kind}</span></td><td class="n">${c.users}</td><td class="n">${c.calls.toLocaleString()}</td></tr>`; }).join("") || `<tr><td colspan="4" class="muted">No activity yet</td></tr>`}
      </tbody></table>
      <p class="small muted">"Known assistant" means the client identified itself with a published metadata document (e.g. Claude) and a person signed in through the browser: the strongest signal of a real user.</p>
    </div>
    <div><h3>By server</h3>
      <table class="data"><thead><tr><th>Server</th><th class="n">Users</th><th class="n">Calls</th><th class="n">Errors</th></tr></thead><tbody>
      ${st.byService.map((x) => `<tr><td>${esc(svcName(x.service))}</td><td class="n">${x.users}</td><td class="n">${x.calls.toLocaleString()}</td><td class="n">${x.errors}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No activity yet</td></tr>`}
      </tbody></table>
      <h3 style="margin-top:28px">Feedback</h3>
      <table class="data"><thead><tr><th></th><th class="n">👍 Likes</th><th class="n">👎 (retired)</th></tr></thead><tbody>
        <tr><td>All verified humans</td><td class="n">${st.feedback.up}</td><td class="n">${st.feedback.down}</td></tr>
        <tr><td>…who also connected a server</td><td class="n">${st.feedback.upConnected}</td><td class="n">${st.feedback.downConnected}</td></tr>
      </tbody></table>
      <p class="small muted">The thumbs-down button was removed; earlier 👎 votes are kept for reference.</p>
    </div>
  </div>
  <p class="small muted" style="margin-top:28px">Emails and IP addresses are stored only as keyed hashes. Usage counters are kept for about a year. <a href="?days=${st.days}&amp;format=json">JSON</a></p>
</div></section></main>`,
  });
}
