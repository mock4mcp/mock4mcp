/** www.<base>/inspector — live view of every OAuth + MCP request, grouped by connection. */
import { SERVICES } from "../generated/registry";
import { json, type Site } from "../lib/http";
import type { Env } from "../types";
import { feedbackWidget } from "../insights/web";
import { page } from "./layout";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function hub(env: Env) {
  return env.LOG_HUB.get(env.LOG_HUB.idFromName("global"));
}

export async function inspectorApi(req: Request, url: URL, env: Env, path: string): Promise<Response> {
  const q = url.searchParams;
  let email = (q.get("email") ?? "").trim().toLowerCase();
  if (req.method === "POST") email = String(((await req.json().catch(() => ({}))) as { email?: string }).email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return json({ error: "Enter the test email you signed in with" }, 400);

  if (path === "/api/inspector/connections") {
    const services = Object.fromEntries(Object.values(SERVICES).map((s) => [s.id, { name: s.name, color: s.color, icon: s.icon }]));
    return json({ connections: await hub(env).connections(email), services });
  }
  if (path === "/api/inspector/events") {
    const num = (k: string) => (q.get(k) ? Number(q.get(k)) : undefined);
    const events = await hub(env).events({
      owner: email,
      scope: q.get("scope") === "unattributed" ? "unattributed" : "mine",
      conn: q.get("conn") ?? undefined,
      since: num("since"),
      before: num("before"),
      limit: num("limit"),
    });
    return json({ events });
  }
  const m = /^\/api\/inspector\/events\/(\d+)$/.exec(path);
  if (m) {
    const ev = await hub(env).event(Number(m[1]), email);
    return ev ? json(ev) : json({ error: "not_found" }, 404);
  }
  if (path === "/api/inspector/clear" && req.method === "POST") {
    return json({ deleted: await hub(env).clear(email) });
  }
  return json({ error: "not_found" }, 404);
}

const STYLE = /* css */ `
body{overflow:hidden}
.insp{display:grid;grid-template-rows:auto 1fr;height:calc(100vh - 61px)}
.toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 16px;border-bottom:1px solid var(--line);background:var(--panel)}
.toolbar input[type=email]{width:250px;padding:7px 10px;font-size:14px}
.toolbar input[type=search]{width:220px;padding:7px 10px;font:14px var(--sans);border-radius:9px;border:1px solid var(--line);background:var(--panel);color:var(--ink)}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.seg button{border:0;border-radius:0;padding:6px 10px;font-weight:600}
.seg button[aria-pressed=true]{background:var(--ink);color:var(--bg)}
.live-dot{width:8px;height:8px;border-radius:50%;background:var(--muted);display:inline-block;margin-right:6px}
.live .live-dot{background:var(--ok);box-shadow:0 0 0 3px color-mix(in srgb,var(--ok) 25%,transparent)}
.panes{display:grid;grid-template-columns:270px minmax(0,1fr);min-height:0}
.panes.with-detail{grid-template-columns:270px minmax(0,1fr) minmax(0,1.15fr)}
.pane{overflow:auto;min-height:0}
.side{border-right:1px solid var(--line);background:var(--panel);padding:10px}
.side h4{font:600 11px var(--mono);text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:14px 6px 6px}
.conn{display:block;width:100%;text-align:left;border:1px solid transparent;background:none;border-radius:10px;padding:8px 10px;margin-bottom:2px;font-weight:400}
.conn:hover{background:var(--soft);border-color:transparent}
.conn[aria-current=true]{background:var(--soft);border-color:var(--line)}
.conn .t{display:flex;gap:8px;align-items:center;font-weight:600;font-size:14px}
.conn .m{font-size:12px;color:var(--muted);margin-top:2px;display:flex;gap:8px}
.chip{display:inline-grid;place-items:center;min-width:22px;height:18px;padding:0 4px;border-radius:5px;color:#fff;font:700 10px var(--mono)}
.dot{width:7px;height:7px;border-radius:50%;background:var(--line);flex:none}.dot.on{background:var(--ok)}
.list table{width:100%;border-collapse:collapse;font-size:13px}
.list th{position:sticky;top:0;background:var(--bg);text-align:left;font:600 11px var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--muted);padding:8px 10px;border-bottom:1px solid var(--line);z-index:1}
.list td{padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:middle;white-space:nowrap}
.with-detail .list .c-path,.with-detail .list .c-dur,.with-detail .list td.sum .pill{display:none}
.list td.sum{white-space:normal;color:var(--muted);min-width:180px}
.list td.path{max-width:260px;overflow:hidden;text-overflow:ellipsis;font-family:var(--mono);font-size:12px}
.list tr.ev{cursor:pointer}.list tr.ev:hover{background:var(--soft)}
.list tr.ev[aria-selected=true]{background:color-mix(in srgb,var(--accent) 12%,transparent)}
.list tr.grp td{background:var(--soft);font-weight:600;padding:9px 10px;position:sticky;top:31px}
.st{font:700 11px var(--mono);padding:2px 6px;border-radius:5px;background:var(--soft)}
.st.s2{color:var(--ok)}.st.s3{color:var(--accent)}.st.s4,.st.s5,.st.err{color:#d6453d}
.mth{font:700 11px var(--mono)}
.mono{font-family:var(--mono);font-size:12px}
.empty{padding:40px 24px;color:var(--muted);text-align:center}
.detail{border-left:1px solid var(--line);background:var(--panel);padding:14px 18px 40px}
.d-head{display:flex;gap:10px;align-items:flex-start;justify-content:space-between;margin-bottom:6px}
.d-url{font:600 13px var(--mono);overflow-wrap:anywhere}
.d-meta{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--muted);margin-bottom:12px}
.d-sec{font:700 12px var(--mono);text-transform:uppercase;letter-spacing:.1em;margin:22px 0 10px;padding-bottom:6px;border-bottom:2px solid var(--ink);display:flex;justify-content:space-between}
.blk{border:1px solid var(--line);border-radius:10px;margin-bottom:12px;overflow:hidden}
.blk-label{display:flex;gap:8px;align-items:center;padding:7px 10px;font-size:12px;font-weight:600;border-bottom:1px solid var(--line)}
.tag{font:700 10px var(--mono);letter-spacing:.08em;padding:2px 6px;border-radius:4px}
.blk.h{background:color-mix(in srgb,#2f80ed 6%,var(--panel))}
.blk.h .blk-label{background:color-mix(in srgb,#2f80ed 12%,var(--panel))}
.blk.h .tag{background:#2f80ed;color:#fff}
.blk.b .blk-label{background:color-mix(in srgb,#e08a00 12%,var(--panel))}
.blk.b .tag{background:#c87400;color:#fff}
.blk.x .blk-label{background:color-mix(in srgb,var(--ok) 12%,var(--panel))}
.blk.x .tag{background:var(--ok);color:#fff}
.htable{width:100%;border-collapse:collapse;font:12px/1.45 var(--mono)}
.htable td{padding:4px 10px;border-top:1px solid color-mix(in srgb,var(--line) 70%,transparent);vertical-align:top}
.htable tr:first-child td{border-top:0}
.htable td.k{color:#2f6fd0;white-space:nowrap;width:1%;font-weight:600}
@media (prefers-color-scheme:dark){.htable td.k{color:#7fb0ff}}
.htable td.v{overflow-wrap:anywhere;word-break:break-all}
.blk pre{border:0;border-radius:0;margin:0;max-height:520px;font-size:12px;line-height:1.5;background:transparent}
.j-k{color:#2f6fd0}.j-s{color:#1c7c54}.j-n{color:#b4580b}.j-l{color:#8e44ad}
@media (prefers-color-scheme:dark){.j-k{color:#7fb0ff}.j-s{color:#7ed3a6}.j-n{color:#f0a447}.j-l{color:#c39bff}}
.none{padding:8px 10px;font-size:12px;color:var(--muted);font-style:italic}
.gate{max-width:460px;margin:10vh auto;padding:0 20px}
@media (max-width:1000px){.panes,.panes.with-detail{grid-template-columns:1fr}.side{max-height:180px}.detail{border-left:0;border-top:1px solid var(--line)}body{overflow:auto}.insp{height:auto}}
`;

const SCRIPT = String.raw`<script>
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const S={email:'',scope:'mine',conn:null,group:false,live:true,filter:'',events:new Map(),conns:[],services:{},sel:null,lastId:0,oldest:null,more:true,timer:null};
const ACTIVE_MS=15*60e3;

function ago(ts){const s=Math.round((Date.now()-ts)/1000);if(s<60)return s+'s ago';const m=Math.round(s/60);if(m<60)return m+'m ago';const h=Math.round(m/60);return h<48?h+'h ago':Math.round(h/24)+'d ago'}
function clock(ts){const d=new Date(ts);return d.toLocaleTimeString([], {hour12:false})+'.'+String(d.getMilliseconds()).padStart(3,'0')}
function svcChip(id){const s=S.services[id];if(!s)return '<span class="chip" style="background:var(--muted)">'+esc((id||'?').slice(0,2).toUpperCase())+'</span>';return '<span class="chip" style="background:'+esc(s.color)+'">'+esc(s.icon)+'</span>'}
function connName(c){const s=S.services[c.service];return (c.clientLabel||'Unknown client')+' → '+(s?s.name:(c.service||'OAuth'))}
function stClass(e){return 'st s'+String(e.status)[0]+(e.isError?' err':'')}

async function api(path,opts){const r=await fetch(path,opts);const j=await r.json();if(!r.ok)throw new Error(j.error||r.status);return j}
function qs(o){return Object.entries(o).filter(([,v])=>v!==null&&v!==undefined&&v!=='').map(([k,v])=>k+'='+encodeURIComponent(v)).join('&')}

async function loadConnections(){
  const j=await api('/api/inspector/connections?'+qs({email:S.email}));
  S.conns=j.connections;S.services=j.services;renderSide();
}
async function loadEvents(reset){
  if(reset){S.events.clear();S.lastId=0;S.oldest=null;S.more=true}
  const params={email:S.email,scope:S.scope,conn:S.scope==='mine'?S.conn:null,limit:200};
  if(!reset&&S.lastId)params.since=S.lastId;
  const j=await api('/api/inspector/events?'+qs(params));
  for(const e of j.events){S.events.set(e.id,e);S.lastId=Math.max(S.lastId,e.id);S.oldest=S.oldest===null?e.id:Math.min(S.oldest,e.id)}
  if(reset&&j.events.length<200)S.more=false;
  renderList();
}
async function loadOlder(){
  const j=await api('/api/inspector/events?'+qs({email:S.email,scope:S.scope,conn:S.scope==='mine'?S.conn:null,before:S.oldest,limit:200}));
  for(const e of j.events){S.events.set(e.id,e);S.oldest=Math.min(S.oldest,e.id)}
  if(j.events.length<200)S.more=false;renderList();
}

function renderSide(){
  const total=S.conns.reduce((a,c)=>a+c.requests,0);
  let h='<h4>Connections</h4><button class="conn" data-conn="" aria-current="'+(S.scope==='mine'&&!S.conn)+'"><div class="t">All requests</div><div class="m">'+total+' requests · '+S.conns.length+' connections</div></button>';
  if(!S.conns.length)h+='<div class="none">No connections yet for '+esc(S.email)+'. Connect a client and sign in with this email.</div>';
  for(const c of S.conns){
    const on=Date.now()-c.lastSeen<ACTIVE_MS;
    h+='<button class="conn" data-conn="'+esc(c.conn)+'" aria-current="'+(S.scope==='mine'&&S.conn===c.conn)+'" title="'+esc(c.clientId||'')+'">'
     +'<div class="t">'+svcChip(c.service)+'<span style="overflow:hidden;text-overflow:ellipsis">'+esc(connName(c))+'</span></div>'
     +'<div class="m"><span class="dot'+(on?' on':'')+'" style="margin-top:5px"></span><span>'+(on?'active':'idle')+' · '+ago(c.lastSeen)+'</span><span>'+c.requests+' req'+(c.errors?' · <span style="color:#d6453d">'+c.errors+' err</span>':'')+'</span></div></button>';
  }
  h+='<h4>Other traffic</h4><button class="conn" data-scope="unattributed" aria-current="'+(S.scope==='unattributed')+'"><div class="t">Unattributed</div><div class="m">Discovery &amp; pre-sign-in requests from all users (last 6h)</div></button>';
  $('#side').innerHTML=h;
}

function matches(e){if(!S.filter)return true;const f=S.filter.toLowerCase();return (e.method+' '+e.host+e.path+' '+e.summary+' '+e.status+' '+(e.clientLabel||'')).toLowerCase().includes(f)}
function row(e,showConn){
  const host=e.host.split('.')[0];
  return '<tr class="ev" data-id="'+e.id+'" aria-selected="'+(S.sel===e.id)+'"><td class="mono">'+clock(e.ts)+'</td><td><span class="'+stClass(e)+'">'+e.status+'</span></td><td class="mth">'+esc(e.method)+'</td>'
   +'<td class="path c-path" title="'+esc(e.host+e.path)+'"><span style="color:var(--muted)">'+esc(host)+'</span>'+esc(e.path)+'</td><td class="sum">'+(showConn&&e.clientLabel?'<span class="pill" style="margin-right:6px">'+esc(e.clientLabel)+'</span>':'')+esc(e.summary)+'</td><td class="mono c-dur" style="text-align:right">'+e.durationMs+'ms</td></tr>';
}
function renderList(){
  const evs=[...S.events.values()].filter(matches).sort((a,b)=>b.id-a.id);
  const head='<thead><tr><th>Time</th><th>Status</th><th>Method</th><th class="c-path">Host / path</th><th>What</th><th class="c-dur" style="text-align:right">Time</th></tr></thead>';
  let body='';
  const all=S.scope==='mine'&&!S.conn;
  if(S.group&&all){
    const groups=new Map();for(const e of evs){if(!groups.has(e.conn))groups.set(e.conn,[]);groups.get(e.conn).push(e)}
    for(const c of S.conns){const g=groups.get(c.conn);if(!g)continue;
      body+='<tr class="grp"><td colspan="6">'+svcChip(c.service)+' '+esc(connName(c))+' <span class="small muted" style="font-weight:400">· '+g.length+' shown</span></td></tr>'+g.map(e=>row(e,false)).join('')}
  } else body=evs.map(e=>row(e,all)).join('');
  const more=S.more&&S.events.size?'<div style="padding:12px;text-align:center"><button id="older">Load older requests</button></div>':'';
  $('#list').innerHTML=evs.length?'<table>'+head+'<tbody>'+body+'</tbody></table>'+more:'<div class="empty">'+(S.events.size?'No requests match the filter.':'No requests yet. Requests appear here within a few seconds.')+'</div>';
}

function hl(txt){
  return esc(txt).replace(/(&quot;(?:[^&]|&(?!quot;))*?&quot;)(\s*:)?|\b(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b|\b(true|false|null)\b/g,(m,str,colon,num,lit)=>
    str?(colon?'<span class="j-k">'+str+'</span>'+colon:'<span class="j-s">'+str+'</span>'):num?'<span class="j-n">'+num+'</span>':'<span class="j-l">'+lit+'</span>');
}
function headerBlock(title,headers){
  const rows=headers.map(([k,v])=>'<tr><td class="k">'+esc(k)+'</td><td class="v">'+esc(v)+'</td></tr>').join('');
  return '<div class="blk h"><div class="blk-label"><span class="tag">HEADERS</span>'+esc(title)+' <span class="muted" style="font-weight:400">('+headers.length+')</span></div>'+(rows?'<table class="htable">'+rows+'</table>':'<div class="none">none</div>')+'</div>';
}
function bodyBlock(title,body,headers,truncated){
  const ct=(headers.find(([k])=>k==='content-type')||[])[1]||'';
  let inner,extra='';
  if(body===null||body===undefined||body===''){inner='<div class="none">empty body</div>'}
  else{
    let parsed=null;try{parsed=JSON.parse(body)}catch{}
    if(parsed!==null){inner='<pre>'+hl(JSON.stringify(parsed,null,2))+'</pre>';extra=decodedToolResults(parsed)}
    else if(ct.includes('x-www-form-urlencoded')||/^[\w.%-]+=[^\s]*(&[\w.%-]+=[^\s]*)*$/.test(body)){
      const p=[...new URLSearchParams(body)];
      inner='<table class="htable">'+p.map(([k,v])=>'<tr><td class="k" style="color:var(--warn)">'+esc(k)+'</td><td class="v">'+esc(v)+'</td></tr>').join('')+'</table><pre style="border-top:1px solid var(--line)">'+esc(body)+'</pre>';
    } else inner='<pre>'+esc(body)+'</pre>';
  }
  const size=body?new Blob([body]).size:0;
  return '<div class="blk b"><div class="blk-label"><span class="tag">BODY</span>'+esc(title)+' <span class="muted" style="font-weight:400">'+esc(ct.split(';')[0])+(size?' · '+size.toLocaleString()+' bytes':'')+(truncated?' · truncated to 64 KB':'')+'</span></div>'+inner+'</div>'+extra;
}
function decodedToolResults(parsed){
  const msgs=Array.isArray(parsed)?parsed:[parsed];let out='';
  for(const m of msgs){const c=m&&m.result&&m.result.content;if(!Array.isArray(c))continue;
    c.forEach((part,i)=>{if(part.type!=='text')return;let v;try{v=JSON.parse(part.text)}catch{return}
      out+='<div class="blk x"><div class="blk-label"><span class="tag">DECODED</span>Tool result: result.content['+i+'].text parsed as JSON'+(m.result.isError?' <span class="st err">isError</span>':'')+'</div><pre>'+hl(JSON.stringify(v,null,2))+'</pre></div>'})}
  return out;
}
function curl(e){
  const skip=/^(host|content-length|cf-|x-forwarded-proto|accept-encoding|connection|cdn-loop)/i;
  const q=s=>"'"+String(s).replace(/'/g,"'\\''")+"'";
  let c='curl -i -X '+e.method+' '+q(e.detail.url);
  for(const [k,v] of e.detail.reqHeaders)if(!skip.test(k))c+=' \\\n  -H '+q(k+': '+v);
  if(e.detail.reqBody)c+=' \\\n  --data-raw '+q(e.detail.reqBody);
  return c;
}
async function showDetail(id){
  S.sel=id;history.replaceState(null,'','#e'+id);document.querySelectorAll('tr.ev').forEach(r=>r.setAttribute('aria-selected',r.dataset.id==id));
  $('#panes').classList.add('with-detail');$('#detail').hidden=false;$('#detail').innerHTML='<div class="empty">Loading…</div>';
  let e;try{e=await api('/api/inspector/events/'+id+'?'+qs({email:S.email}))}catch(err){$('#detail').innerHTML='<div class="empty">'+esc(err.message)+'</div>';return}
  const d=e.detail;
  $('#detail').innerHTML='<div class="d-head"><div class="d-url"><span class="mth">'+esc(e.method)+'</span> '+esc(d.url)+'</div><div class="row" style="flex:none"><button id="copy-curl">Copy as cURL</button><button id="close-detail" aria-label="Close">✕</button></div></div>'
   +'<div class="d-meta"><span class="'+stClass(e)+'">'+e.status+'</span><span>'+new Date(e.ts).toLocaleString()+'</span><span>'+e.durationMs+' ms</span>'+(e.clientLabel?'<span>client: '+esc(e.clientLabel)+'</span>':'')+'<span>'+esc(e.summary)+'</span></div>'
   +'<div class="d-sec"><span>→ Request</span></div>'+headerBlock('Request headers',d.reqHeaders)+bodyBlock('Request body',d.reqBody,d.reqHeaders,d.reqBodyTruncated)
   +'<div class="d-sec"><span>← Response</span><span class="'+stClass(e)+'">'+e.status+'</span></div>'+headerBlock('Response headers',d.resHeaders)+bodyBlock('Response body',d.resBody,d.resHeaders,d.resBodyTruncated)
   +'<p class="small muted">IP address and cookie headers are removed before logs are stored.</p>';
  $('#copy-curl').onclick=async ev=>{await navigator.clipboard.writeText(curl(e));ev.target.textContent='Copied';setTimeout(()=>ev.target.textContent='Copy as cURL',1200)};
  $('#close-detail').onclick=()=>{S.sel=null;history.replaceState(null,'',location.pathname+location.search);$('#detail').hidden=true;$('#panes').classList.remove('with-detail');renderList()};
}

function schedule(){clearTimeout(S.timer);if(S.live)S.timer=setTimeout(tick,3000)}
async function tick(){try{await Promise.all([loadConnections(),loadEvents(false)])}catch{}schedule()}
async function start(email){
  S.email=email.trim().toLowerCase();localStorage.setItem('m4m_email',S.email);
  const u=new URL(location);u.searchParams.set('email',S.email);history.replaceState(null,'',u);
  $('#gate').hidden=true;$('#app').hidden=false;$('#who').value=S.email;
  try{await loadConnections();await loadEvents(true)}catch(err){alert(err.message)}schedule();
  const m=/^#e(\d+)$/.exec(location.hash);if(m)showDetail(Number(m[1]));
}

document.addEventListener('click',async ev=>{
  const c=ev.target.closest('.conn');
  if(c){if(c.dataset.scope){S.scope='unattributed';S.conn=null}else{S.scope='mine';S.conn=c.dataset.conn||null}renderSide();await loadEvents(true);return}
  const r=ev.target.closest('tr.ev');if(r){showDetail(Number(r.dataset.id));return}
  if(ev.target.id==='older')loadOlder();
});
$('#gate-form').addEventListener('submit',e=>{e.preventDefault();start(e.target.email.value)});
$('#who-form').addEventListener('submit',e=>{e.preventDefault();S.conn=null;S.scope='mine';S.sel=null;$('#detail').hidden=true;$('#panes').classList.remove('with-detail');start($('#who').value)});
$('#filter').addEventListener('input',e=>{S.filter=e.target.value;renderList()});
document.querySelectorAll('[data-group]').forEach(b=>b.addEventListener('click',()=>{S.group=b.dataset.group==='1';document.querySelectorAll('[data-group]').forEach(x=>x.setAttribute('aria-pressed',x===b));renderList()}));
$('#live').addEventListener('click',()=>{S.live=!S.live;$('#live').classList.toggle('live',S.live);$('#live').lastChild.textContent=S.live?'Live':'Paused';if(S.live)tick();else clearTimeout(S.timer)});
$('#clear').addEventListener('click',async()=>{if(!confirm('Delete all logged requests for '+S.email+'?'))return;await api('/api/inspector/clear',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:S.email})});S.conn=null;await loadConnections();await loadEvents(true)});
setInterval(()=>{if(S.conns.length)renderSide()},30e3);

const initial=new URLSearchParams(location.search).get('email')||localStorage.getItem('m4m_email');
if(initial)start(initial);else $('#gate').hidden=false;
</script>`;

export function inspectorPage(s: Site, env: Env): string {
  return page({
    title: "Inspector · mock4mcp",
    wwwOrigin: s.origin("www"),
    analyticsToken: env.WEB_ANALYTICS_TOKEN,
    head: `<style>${STYLE}</style>`,
    body: `<div id="gate" class="gate" hidden><div class="card">
  <div class="eyebrow">Request inspector</div>
  <h2>See every request your client makes</h2>
  <p class="muted small">Enter the test email you signed in with. You'll see each connection (client → server) and the full HTTP traffic for it, including OAuth steps, MCP JSON-RPC calls, headers and bodies.</p>
  <form id="gate-form" class="row"><input type="email" name="email" required placeholder="dev@example.com" style="flex:1"><button class="primary">Open</button></form>
</div></div>
<div id="app" class="insp" hidden>
  <div class="toolbar">
    <form id="who-form" class="row" style="gap:6px"><input type="email" id="who" required aria-label="Test email"><button>Switch</button></form>
    <input type="search" id="filter" placeholder="Filter: tool, path, status…" aria-label="Filter requests">
    <div class="seg" role="group" aria-label="Layout"><button type="button" data-group="0" aria-pressed="true">List</button><button type="button" data-group="1" aria-pressed="false">Group by connection</button></div>
    <button type="button" id="live" class="live"><span class="live-dot"></span>Live</button>
    <span style="flex:1"></span>
    ${feedbackWidget(env, "compact")}
    <button type="button" id="clear">Clear my logs</button>
  </div>
  <div id="panes" class="panes">
    <aside id="side" class="pane side"></aside>
    <div id="list" class="pane list"></div>
    <div id="detail" class="pane detail" hidden></div>
  </div>
</div>
${SCRIPT}`,
  });
}
