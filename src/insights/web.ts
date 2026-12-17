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

export async function feedbackApi(req: Request, env: Env): Promise<Response> {
  if (!env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET) return json({ error: "Feedback is not enabled" }, 503);
  const body = (await req.json().catch(() => ({}))) as { vote?: number; page?: string; token?: string; voter?: string; email?: string };
  const vote = body.vote === 1 ? 1 : body.vote === -1 ? -1 : 0;
  if (!vote || typeof body.voter !== "string" || !/^[\w-]{8,64}$/.test(body.voter) || typeof body.token !== "string") {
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
  return result.ok ? json({ ok: true, changed: result.changed }) : json({ error: result.reason }, 429);
}

/** 👍/👎 widget. Turnstile's script loads only after a click, so page views stay free of third-party code. */
export function feedbackWidget(env: Env, variant: "compact" | "highlight" = "highlight"): string {
  if (!env.TURNSTILE_SITE_KEY) return "";
  return `<div class="fb ${variant}" data-sitekey="${esc(env.TURNSTILE_SITE_KEY)}">
  <span class="fb-q">${variant === "compact" ? "Useful?" : "Like mock4mcp?"}</span>
  <button type="button" class="fb-b" data-vote="1" aria-label="Yes, it was useful" aria-pressed="false">👍</button>
  <button type="button" class="fb-b" data-vote="-1" aria-label="No, it wasn't useful" aria-pressed="false">👎</button>
  <span class="fb-msg" role="status" aria-live="polite"></span>
  <div class="fb-ts"></div>
</div>
<style>
.fb{display:inline-flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:14px;color:var(--muted)}
.fb-b{font-size:16px;line-height:1;padding:6px 10px;border-radius:99px}
.fb-b[aria-pressed=true]{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 14%,var(--panel))}
.fb.compact .fb-b{padding:4px 8px;font-size:14px}
.fb.highlight{padding:5px 6px 5px 14px;border-radius:99px;background:color-mix(in srgb,var(--accent) 10%,var(--panel));border:1px solid color-mix(in srgb,var(--accent) 45%,transparent);box-shadow:0 4px 14px color-mix(in srgb,var(--accent) 18%,transparent)}
.fb.highlight .fb-q{color:var(--ink);font-weight:600}
.fb.highlight .fb-b{background:var(--panel);border-color:color-mix(in srgb,var(--accent) 30%,var(--line));transition:transform .12s}
.fb.highlight .fb-b:hover{transform:scale(1.12);border-color:var(--accent)}
.fb.highlight .fb-msg:empty{display:none}
.fb.highlight .fb-msg{color:var(--ink);font-size:13px;padding-right:8px}
.fb-ts:empty{display:none}
</style>
<script>
(function(){
const w=document.currentScript.previousElementSibling.previousElementSibling;
const msg=w.querySelector('.fb-msg'),ts=w.querySelector('.fb-ts');
let voter=localStorage.getItem('m4m_voter');if(!voter){voter=crypto.randomUUID();localStorage.setItem('m4m_voter',voter)}
function mark(v){w.querySelectorAll('[data-vote]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.vote===String(v))))}
const prev=localStorage.getItem('m4m_vote');if(prev){mark(prev);msg.textContent='Thanks for the feedback'}
let busy=false;
function loadTurnstile(){return window.turnstile?Promise.resolve():new Promise((ok,fail)=>{const s=document.createElement('script');
  s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';s.async=true;s.onload=()=>ok();s.onerror=fail;document.head.appendChild(s)})}
w.addEventListener('click',async e=>{const b=e.target.closest('[data-vote]');if(!b||busy)return;busy=true;const vote=Number(b.dataset.vote);
  msg.textContent='Checking you are human…';
  try{await loadTurnstile();ts.innerHTML='';
    const token=await new Promise((ok,fail)=>turnstile.render(ts,{sitekey:w.dataset.sitekey,appearance:'interaction-only',callback:ok,'error-callback':()=>fail(new Error('Human check failed'))}));
    const r=await fetch('/api/feedback',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({vote,token,voter,page:location.pathname,email:localStorage.getItem('m4m_email')||undefined})});
    const j=await r.json();if(!r.ok)throw new Error(j.error||'Could not save');
    localStorage.setItem('m4m_vote',String(vote));mark(vote);msg.textContent=vote>0?'Thanks! Glad it helped.':'Thanks. Noted.';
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
  const votes = st.feedback.up + st.feedback.down;
  const votesC = st.feedback.upConnected + st.feedback.downConnected;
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
    ${tile("Active test users", String(st.totals.users), "distinct emails with ≥1 tool call")}
    ${tile("Connections", String(st.totals.connections), "client × server × user")}
    ${tile("Tool calls", st.totals.calls.toLocaleString(), `${pct(st.totals.errors, st.totals.calls)} returned errors`)}
    ${tile("👍 Positive", pct(st.feedback.up, votes), `${votes} vote${votes === 1 ? "" : "s"}`)}
    ${tile("👍 from real users", pct(st.feedback.upConnected, votesC), `${votesC} vote${votesC === 1 ? "" : "s"} from people who connected a server`)}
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
      <table class="data"><thead><tr><th></th><th class="n">👍</th><th class="n">👎</th></tr></thead><tbody>
        <tr><td>All verified humans</td><td class="n">${st.feedback.up}</td><td class="n">${st.feedback.down}</td></tr>
        <tr><td>…who also connected a server</td><td class="n">${st.feedback.upConnected}</td><td class="n">${st.feedback.downConnected}</td></tr>
      </tbody></table>
    </div>
  </div>
  <p class="small muted" style="margin-top:28px">Emails and IP addresses are stored only as keyed hashes. Usage counters are kept for about a year. <a href="?days=${st.days}&amp;format=json">JSON</a></p>
</div></section></main>`,
  });
}
