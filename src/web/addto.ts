/**
 * "Add to <assistant>" actions for a mock server.
 *
 * Only IDE clients have real install deep links (Cursor, VS Code). Claude and ChatGPT have no
 * documented link that pre-fills a custom connector, so for those we copy the URL and open a
 * short guided dialog that links to the right settings page.
 */
import { CLIENT_ICONS } from "../generated/icons";
import { esc } from "../lib/http";
import type { RegisteredService } from "../types";

export const CLAUDE_CONNECTORS_URL = "https://claude.ai/customize/connectors";
export const CHATGPT_URL = "https://chatgpt.com/";

export function svgIcon(icon: { path: string; hex: string } | undefined, size = 16, color?: string) {
  if (!icon) return "";
  return `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" fill="${esc(color ?? icon.hex)}"><path d="${esc(icon.path)}"/></svg>`;
}

/** Brand logo for a service, or a coloured letter badge when no logo is configured. */
export function serviceLogo(svc: RegisteredService, size = 40) {
  if (svc.logoSvg) {
    return `<span class="logo" style="width:${size}px;height:${size}px"><svg width="${Math.round(size * 0.55)}" height="${Math.round(size * 0.55)}" viewBox="0 0 24 24" aria-hidden="true" fill="${esc(svc.logoSvg.hex === "#000000" || svc.logoSvg.hex === "#181717" ? "currentColor" : svc.logoSvg.hex)}"><path d="${esc(svc.logoSvg.path)}"/></svg></span>`;
  }
  return `<span class="logo badge" style="width:${size}px;height:${size}px;background:${esc(svc.color ?? "#5b3df5")}">${esc(svc.icon ?? svc.id.slice(0, 2).toUpperCase())}</span>`;
}

function b64(s: string) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(s)));
}

export function installLinks(svc: RegisteredService, url: string) {
  const name = `mock-${svc.id}`;
  return {
    name,
    cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(name)}&config=${encodeURIComponent(b64(JSON.stringify({ url })))}`,
    vscode: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name, type: "http", url }))}`,
    vscodeCli: `code --add-mcp '${JSON.stringify({ name, type: "http", url })}'`,
    claudeCode: `claude mcp add --transport http ${name} ${url}`,
  };
}

/** The button group shown on each server row / page. */
export function addToButtons(svc: RegisteredService, url: string) {
  const l = installLinks(svc, url);
  const data = `data-url="${esc(url)}" data-name="${esc(svc.name)}"`;
  return `<div class="addto" role="group" aria-label="Add ${esc(svc.name)} to an assistant">
  <button type="button" class="btn-sm" data-add="claude" ${data}>${svgIcon(CLIENT_ICONS.claude)}Claude</button>
  <button type="button" class="btn-sm" data-add="chatgpt" ${data}><span class="ico-txt" aria-hidden="true">◎</span>ChatGPT</button>
  <details class="menu"><summary class="btn-sm" aria-label="More clients">More<span aria-hidden="true"> ▾</span></summary>
    <div class="menu-pop" role="menu">
      <a role="menuitem" href="${esc(l.cursor)}">${svgIcon(CLIENT_ICONS.cursor, 14, "currentColor")}Install in Cursor <span class="pill">beta</span></a>
      <a role="menuitem" href="${esc(l.vscode)}"><span class="ico-txt" aria-hidden="true">⟨⟩</span>Install in VS Code <span class="pill">beta</span></a>
      <button type="button" role="menuitem" data-copy="${esc(l.vscodeCli)}" data-copied="VS Code command copied"><span class="ico-txt" aria-hidden="true">$</span>Copy VS Code CLI command</button>
      <button type="button" role="menuitem" data-copy="${esc(l.claudeCode)}" data-copied="Claude Code command copied">${svgIcon(CLIENT_ICONS.claude, 14)}Copy Claude Code command</button>
      <p class="menu-note">Install links open the app if it's installed. They are documented but may not work in every version.</p>
    </div>
  </details>
</div>`;
}

export const ADDTO_CSS = /* css */ `
.logo{display:inline-grid;place-items:center;border-radius:10px;background:var(--soft);border:1px solid var(--line);color:var(--ink);flex:none}
.logo.badge{color:#fff;border:0;font:700 13px var(--mono)}
.ico{flex:none;vertical-align:-3px;margin-right:6px}
.ico-txt{display:inline-block;width:16px;margin-right:6px;text-align:center;font:700 12px var(--mono);color:var(--muted)}
.btn-sm{display:inline-flex;align-items:center;font:600 13px var(--sans);border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:8px;padding:6px 10px;cursor:pointer;white-space:nowrap;list-style:none}
.btn-sm:hover{border-color:var(--muted)}
.addto{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
details.menu{position:relative}
details.menu summary::-webkit-details-marker{display:none}
.menu-pop{position:absolute;right:0;top:calc(100% + 6px);z-index:20;min-width:270px;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.14);padding:6px}
.menu-pop a,.menu-pop button{display:flex;align-items:center;gap:2px;width:100%;text-align:left;padding:8px 10px;border-radius:8px;border:0;background:none;color:var(--ink);font:500 14px var(--sans);text-decoration:none;cursor:pointer}
.menu-pop a:hover,.menu-pop button:hover{background:var(--soft);text-decoration:none}
.menu-pop .pill{margin-left:auto}
.menu-note{font-size:12px;color:var(--muted);margin:6px 10px 4px}
.servers{border:1px solid var(--line);border-radius:14px;background:var(--panel)}
.srv{display:grid;grid-template-columns:44px minmax(180px,1.1fr) minmax(260px,1.4fr) auto;gap:16px;align-items:center;padding:14px 18px;border-top:1px solid var(--line)}
.srv:first-child{border-top:0}
.srv-name{font-weight:650;color:var(--ink)}
.srv-meta{font-size:13px;color:var(--muted)}
.srv .url{margin:0}
@media (max-width:900px){.srv{grid-template-columns:44px 1fr}.srv .url,.srv .addto{grid-column:1 / -1}}
dialog.add{border:1px solid var(--line);border-radius:16px;padding:0;max-width:520px;width:calc(100% - 32px);background:var(--panel);color:var(--ink);box-shadow:0 24px 64px rgba(0,0,0,.25)}
dialog.add::backdrop{background:rgba(10,10,15,.45)}
.dlg-head{display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid var(--line)}
.dlg-body{padding:16px 20px 20px}
.dlg-body ol{padding-left:20px;margin:12px 0 16px}.dlg-body li{margin:6px 0}
.ok-line{display:flex;gap:8px;align-items:center;color:var(--ok);font-weight:600;font-size:14px}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:10px 16px;border-radius:10px;font-size:14px;z-index:50;opacity:0;transition:opacity .2s;pointer-events:none}
.toast.show{opacity:1}
`;

export function addToDialog() {
  return `<dialog class="add" id="add-dlg" aria-labelledby="add-title">
  <div class="dlg-head"><strong id="add-title">Add server</strong><button type="button" class="btn-sm" data-close aria-label="Close">✕</button></div>
  <div class="dlg-body">
    <div class="ok-line" id="add-copied">✓ Server URL copied to your clipboard</div>
    <div class="url" style="margin:10px 0"><code id="add-url"></code><button type="button" id="add-copy">Copy</button></div>
    <ol id="add-steps"></ol>
    <div class="row" style="justify-content:space-between"><span class="small muted" id="add-note"></span><a class="btn btn-primary" id="add-open" target="_blank" rel="noopener">Open</a></div>
  </div>
</dialog>
<div class="toast" id="toast" role="status" aria-live="polite"></div>`;
}

export const ADDTO_SCRIPT = `<script>
(function(){
const dlg=document.getElementById('add-dlg');if(!dlg)return;
const toast=document.getElementById('toast');let tt;
function say(msg){toast.textContent=msg;toast.classList.add('show');clearTimeout(tt);tt=setTimeout(()=>toast.classList.remove('show'),2200)}
window.m4mToast=say;
async function copy(v){try{await navigator.clipboard.writeText(v);return true}catch{return false}}
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const GUIDES={
  claude:{title:n=>'Add '+n+' to Claude',open:'Open Claude connectors',href:${JSON.stringify(CLAUDE_CONNECTORS_URL)},note:'Works in Claude on the web and desktop.',
    steps:(n,u)=>['Open <strong>Customize → Connectors</strong> in Claude (button below).','Click <strong>+ Add</strong> → <strong>Add custom connector</strong>.','Name it <strong>'+esc(n)+'</strong> and paste the URL, then click <strong>Add</strong>.','Click <strong>Connect</strong> and sign in on the mock4mcp page with any test email.']},
  chatgpt:{title:n=>'Add '+n+' to ChatGPT',open:'Open ChatGPT',href:${JSON.stringify(CHATGPT_URL)},note:'Custom MCP servers need a paid ChatGPT plan.',
    steps:(n,u)=>['In ChatGPT, open <strong>Settings</strong>. Custom MCP servers live under <strong>Apps &amp; Connectors</strong> or <strong>Plugins</strong>, depending on your version.','If asked, turn on <strong>Developer mode</strong> under Advanced settings.','Choose <strong>Create</strong> / <strong>Add custom MCP server</strong>, paste the URL and pick <strong>OAuth</strong>.','Sign in on the mock4mcp page with any test email.']},
};
document.addEventListener('click',async e=>{
  const a=e.target.closest('[data-add]');
  if(a){const g=GUIDES[a.dataset.add],u=a.dataset.url,n=a.dataset.name;const ok=await copy(u);
    dlg.querySelector('#add-title').textContent=g.title(n);dlg.querySelector('#add-url').textContent=u;
    const cl=dlg.querySelector('#add-copied');cl.textContent=ok?'✓ Server URL copied to your clipboard':'Copy the server URL:';cl.style.color=ok?'':'var(--ink)';
    dlg.querySelector('#add-steps').innerHTML=g.steps(n,u).map(s=>'<li>'+s+'</li>').join('');
    dlg.querySelector('#add-note').textContent=g.note;const o=dlg.querySelector('#add-open');o.textContent=g.open+' ↗';o.href=g.href;
    dlg.querySelector('#add-copy').dataset.copy=u;dlg.showModal();return}
  if(e.target.closest('[data-close]')){dlg.close();return}
  const m=e.target.closest('.menu-pop [data-copy]');if(m){e.preventDefault();e.stopPropagation();if(await copy(m.dataset.copy))say(m.dataset.copied||'Copied');m.closest('details').open=false;return}
  document.querySelectorAll('details.menu[open]').forEach(d=>{if(!d.contains(e.target))d.open=false});
},true);
dlg.addEventListener('click',e=>{if(e.target===dlg)dlg.close()});
// Shareable links: /servers/<id>?add=claude or /?add=chatgpt&server=<id> open the guided dialog.
const q=new URLSearchParams(location.search),want=q.get('add');
if(want&&GUIDES[want]){const sel=q.get('server')?'[data-add="'+want+'"][data-url*="//'+CSS.escape(q.get('server'))+'."]':'[data-add="'+want+'"]';
  const b=document.querySelector(sel);if(b)b.click();}
})();
</script>`;
