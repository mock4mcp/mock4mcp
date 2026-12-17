import { esc } from "../lib/http";
import { REPO_URL } from "../config";
import { CLIENT_ICONS, UI_ICONS } from "../generated/icons";
import { LOGO_INNER } from "../generated/logo";

/** The sock-puppet logo, defined once per page and drawn with <use>. */
export const LOGO_SYMBOL = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><symbol id="m4m-logo" viewBox="0 0 128 128">${LOGO_INNER}</symbol></svg>`;
export function logo(size: number, cls = ""): string {
  return `<svg class="logo-mark${cls ? " " + cls : ""}" width="${size}" height="${size}" viewBox="0 0 128 128" aria-hidden="true"><use href="#m4m-logo"/></svg>`;
}

/** Favicon, touch icon and link-preview tags shared by every page. */
export function brandHead(origin: string, title?: string, description?: string): string {
  return title ? ogTags(origin, title, description) : `<link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="theme-color" content="#1b1f3b">`;
}

/** Link-preview (Open Graph / Twitter) tags. */
function ogTags(origin: string, title: string, description?: string): string {
  return (true
      ? `<meta property="og:type" content="website"><meta property="og:site_name" content="mock4mcp"><meta property="og:title" content="${esc(title)}">` +
        (description ? `<meta property="og:description" content="${esc(description)}"><meta name="twitter:description" content="${esc(description)}">` : "") +
        `<meta property="og:image" content="${esc(origin)}/og-image.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${esc(origin)}/og-image.png">`
      : "");
}

export type Section = "connect" | "inspect" | "extend";

/** A Lucide icon on a gradient tile, e.g. tile("connect", 28). */
export function tile(name: Section, size = 28, cls = ""): string {
  const icon = Math.round(size * 0.56);
  return `<span class="tile tile-${name}${cls ? " " + cls : ""}" style="width:${size}px;height:${size}px" aria-hidden="true"><svg width="${icon}" height="${icon}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${UI_ICONS[name] ?? ""}</svg></span>`;
}

const GH = CLIENT_ICONS.github;
const githubIcon = GH ? `<svg class="gh" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${GH.path}"/></svg>` : "";

export const CSS = /* css */ `
:root{
  --bg:#f7f6f2;--panel:#ffffff;--ink:#16181d;--muted:#5d6370;--line:#e3e1da;--soft:#efede6;
  --accent:#5b3df5;--accent-ink:#ffffff;--ok:#1c7c54;--warn:#a15c00;--code:#f1efe8;
  --mono:ui-monospace,SFMono-Regular,"JetBrains Mono",Menlo,Consolas,monospace;
  --sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  color-scheme:light dark;
}
@media (prefers-color-scheme:dark){:root{
  --bg:#0f1014;--panel:#16181e;--ink:#ecebe6;--muted:#9a9ea8;--line:#272a33;--soft:#1c1f26;
  --accent:#8f7bff;--accent-ink:#0f1014;--ok:#4cc38a;--warn:#f0a447;--code:#1b1e25;
}}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 var(--sans);-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
code,pre,kbd{font-family:var(--mono);font-size:.875em}
code{background:var(--code);padding:.1em .35em;border-radius:5px}
pre{background:var(--code);border:1px solid var(--line);border-radius:10px;padding:14px 16px;overflow:auto;margin:0}
pre code{background:none;padding:0}
.wrap{max-width:1080px;margin:0 auto;padding:0 24px}
header.top{border-bottom:1px solid var(--line);background:var(--panel)}
header.top .wrap{display:flex;align-items:center;justify-content:space-between;height:60px}
.brand{display:inline-flex;align-items:center;gap:10px;font-family:var(--mono);font-weight:800;font-size:18px;color:var(--ink);letter-spacing:-.03em}
.brand:hover{text-decoration:none}
.brand b{color:var(--accent)}
.logo-mark{flex:none;transform:rotate(-6deg);transition:transform .3s cubic-bezier(.34,1.56,.64,1);filter:drop-shadow(0 3px 6px rgba(27,31,59,.25))}
.brand:hover .logo-mark,.sticker-wrap:hover .logo-mark{transform:rotate(3deg) scale(1.06)}
@media (prefers-reduced-motion:reduce){.logo-mark,.brand:hover .logo-mark,.sticker-wrap:hover .logo-mark{transition:none;transform:rotate(-6deg)}}
nav a{color:var(--muted);margin-left:22px;font-size:14px}
header.top nav{display:flex;align-items:center;gap:4px}
header.top nav a{display:inline-flex;align-items:center;gap:8px;margin-left:0;padding:6px 10px;border-radius:10px;color:var(--ink);font-weight:550;transition:background .15s}
header.top nav a:hover{background:var(--soft);text-decoration:none}
header.top nav a:hover .tile{transform:translateY(-1px) rotate(-6deg)}
header.top nav .gh{opacity:.8}
.tile{display:inline-grid;place-items:center;flex:none;border-radius:8px;color:#fff;transition:transform .18s;box-shadow:inset 0 1px 0 rgba(255,255,255,.35),0 2px 6px rgba(20,20,40,.18)}
.tile.lg{border-radius:12px}
.tile-connect{background:linear-gradient(135deg,#8b5cf6,#3b82f6)}
.tile-inspect{background:linear-gradient(135deg,#06b6d4,#10b981)}
.tile-extend{background:linear-gradient(135deg,#f59e0b,#ec4899)}
@media (max-width:640px){header.top nav a{padding:6px 6px}header.top nav .lbl{display:none}}
h1{font-size:clamp(30px,4.4vw,46px);line-height:1.08;letter-spacing:-.025em;margin:0 0 16px;max-width:20ch;text-wrap:balance}
h2{font-size:24px;letter-spacing:-.015em;margin:0 0 6px}
h3{font-size:17px;margin:0 0 4px}
.lede{color:var(--muted);font-size:18px;max-width:62ch;margin:0 0 28px}
.muted{color:var(--muted)}
.small{font-size:14px}
section{padding:56px 0;border-bottom:1px solid var(--line)}
section:last-of-type{border-bottom:0}
.eyebrow{font-family:var(--mono);font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--accent);margin-bottom:10px}
.grid{display:grid;gap:16px}
.cards{grid-template-columns:repeat(auto-fill,minmax(320px,1fr))}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:20px}
.svc-head{display:flex;gap:12px;align-items:center;margin-bottom:10px}
.svc-icon{width:38px;height:38px;border-radius:10px;display:grid;place-items:center;font-weight:700;color:#fff;font-family:var(--mono);flex:none}
.url{display:flex;gap:8px;align-items:center;background:var(--code);border:1px solid var(--line);border-radius:9px;padding:6px 6px 6px 12px;margin:12px 0}
.url code{background:none;padding:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button,.btn{font:600 14px var(--sans);border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:8px;padding:7px 12px;cursor:pointer}
button:hover,.btn:hover{border-color:var(--muted);text-decoration:none}
.btn-primary,button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.btn-primary:hover,button.primary:hover{filter:brightness(1.08);border-color:var(--accent)}
.pill{display:inline-block;font:600 11px var(--mono);padding:2px 7px;border-radius:99px;background:var(--soft);color:var(--muted);border:1px solid var(--line)}
.pill.ok{color:var(--ok)}.pill.warn{color:var(--warn)}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px}
.tabs button[aria-selected=true]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.tabpanel[hidden]{display:none}
ol.steps{padding-left:20px;margin:0 0 14px}ol.steps li{margin:4px 0}
details.tool{border-top:1px solid var(--line);padding:10px 0}
details.tool summary{cursor:pointer;display:flex;gap:10px;align-items:baseline;list-style:none}
details.tool summary::-webkit-details-marker{display:none}
details.tool summary code{font-weight:600}
details.tool[open] summary{margin-bottom:8px}
input[type=email],input[type=text]{font:16px var(--sans);width:100%;padding:11px 13px;border-radius:9px;border:1px solid var(--line);background:var(--panel);color:var(--ink)}
input:focus,button:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
label{font-weight:600;font-size:14px;display:block;margin-bottom:6px}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.notice{border:1px dashed var(--line);border-radius:10px;padding:12px 14px;background:var(--soft);font-size:14px;color:var(--muted)}
footer{padding:32px 0 48px;color:var(--muted);font-size:14px}
.split{display:grid;grid-template-columns:1.1fr .9fr;gap:40px;align-items:start}
@media (max-width:860px){.split{grid-template-columns:1fr}}
.top-extra{position:relative;height:0;z-index:5}
.top-extra>div{position:absolute;right:24px;top:12px}
@media (max-width:760px){.top-extra{height:auto}.top-extra>div{position:static;display:flex;justify-content:flex-end;margin-top:12px}}
.center-card{max-width:440px;margin:8vh auto;padding:0 20px}
.kv{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;font-size:14px}
.kv dt{color:var(--muted)}.kv dd{margin:0;overflow-wrap:anywhere}
`;

export function page(opts: { title: string; body: string; head?: string; bare?: boolean; wwwOrigin?: string; analyticsToken?: string; topRight?: string }): string {
  const beacon = opts.analyticsToken
    ? `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${esc(JSON.stringify({ token: opts.analyticsToken }))}'></script>`
    : "";
  const www = opts.wwwOrigin ?? "";
  const header = opts.bare
    ? ""
    : `<header class="top"><div class="wrap">
  <a class="brand" href="${esc(www)}/" aria-label="mock4mcp home">${logo(34)}<span>mock<b>4</b>mcp</span></a>
  <nav aria-label="Main"><a href="${esc(www)}/#connect">${tile("connect", 22)}<span class="lbl">Connect</span></a><a href="${esc(www)}/inspector">${tile("inspect", 22)}<span class="lbl">Inspect</span></a><a href="${esc(www)}/#extend">${tile("extend", 22)}<span class="lbl">Extend</span></a><a href="${esc(REPO_URL)}" aria-label="GitHub">${githubIcon}<span class="lbl">GitHub</span></a></nav>
</div></header>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(opts.title)}</title>
${brandHead(www)}
<style>${CSS}</style>${opts.head ?? ""}</head><body>${LOGO_SYMBOL}${header}${opts.topRight ? `<div class="wrap top-extra"><div>${opts.topRight}</div></div>` : ""}${opts.body}${beacon}</body></html>`;
}
