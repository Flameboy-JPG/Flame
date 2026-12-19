// The error page the second engine (STomp) answers a document with when it
// could not load one: a file, written at build time (vite.config.ts) and served
// beside the engine, because the engine's worker fetches it by URL. It is the
// same page faults.ts draws for the first engine, except that the cause is
// worked out here in the page, from the engine's own words
// (`globalThis.stompError = { url, status, error, kind }`), by the same rules
// faults.ts uses: they travel in the page as data.
import { FAULTS } from "./faultCodes";
import { RULES } from "./faults";

/** What the page carries: the rules and the texts, as plain data. */
export function faultShellData() {
  return {
    rules: RULES.map(([re, code]) => [re.source, re.flags, code] as const),
    faults: Object.fromEntries(Object.entries(FAULTS).map(([code, d]) => [code, { title: d.title, hint: d.hint, stage: d.stage }])),
  };
}

export function renderEngineErrorPage(): string {
  // "<" never appears raw inside the script element.
  const data = JSON.stringify(faultShellData()).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>This page did not load</title>
<style>
:root{color-scheme:light dark;--bg:#fff8f7;--card:#ffe9e8;--fg:#3a1d20;--mute:#85525a;--pri:#9c4054;--onpri:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#1a1112;--card:#271d1e;--fg:#f0dee0;--mute:#c9b3b5;--pri:#ffb2bd;--onpri:#5f1129}}
*{box-sizing:border-box}html,body{height:100%;margin:0}
body{display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,sans-serif}
main{width:min(460px,100%);text-align:center}
.tag{display:inline-block;margin-bottom:14px;padding:4px 12px;border-radius:999px;background:var(--card);color:var(--pri);font:600 12px/1.4 ui-monospace,monospace;letter-spacing:.04em}
h1{margin:0 0 8px;font:600 22px/1.3 system-ui,sans-serif}
p{margin:0 auto 22px;max-width:40ch;color:var(--mute)}
.host{display:block;color:var(--fg);font-weight:600;word-break:break-all}
.row{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}
button{font:500 14px/1 system-ui,sans-serif;border:0;border-radius:999px;padding:12px 22px;cursor:pointer}
.go{background:var(--pri);color:var(--onpri)}.alt{background:var(--card);color:var(--fg)}
details{margin-top:26px;text-align:left;color:var(--mute);font-size:13px}
summary{cursor:pointer;text-align:center}
textarea{width:100%;height:150px;margin-top:10px;padding:12px;border:0;border-radius:14px;background:var(--card);color:var(--fg);font:12px/1.5 ui-monospace,monospace;resize:none}
</style></head><body><main>
<div class="tag" id="g"></div>
<h1 id="h"></h1>
<p id="p"></p>
<div class="row"><button class="go" id="r" type="button">Try again</button><button class="alt" id="c" type="button">Copy diagnostic</button></div>
<details><summary>Details</summary><textarea id="t" readonly spellcheck="false"></textarea></details>
</main>
<script id="d" type="application/json">${data}</script>
<script>
(function(){
var D=JSON.parse(document.getElementById("d").textContent),E=globalThis.stompError||{};
var text=String(E.error||""),code="ST05";
if(E.kind==="timeout"||E.status===504)code="TO01";
else{for(var i=0;i<D.rules.length;i++){if(new RegExp(D.rules[i][0],D.rules[i][1]).test(text)){code=D.rules[i][2];break}}}
var f=D.faults[code],host="";
try{host=new URL(E.url).hostname.replace(/^www\\./,"")}catch(e){}
var ref=Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(3)),function(b){return("0"+b.toString(16)).slice(-2)}).join("");
var tag="CH-"+code+"-"+ref;
document.title=f.title;
document.getElementById("g").textContent=tag;
document.getElementById("h").textContent=f.title;
var p=document.getElementById("p");
if(host){var s=document.createElement("span");s.className="host";s.textContent=host;p.appendChild(s)}
p.appendChild(document.createTextNode(f.hint));
var rows=[["code",tag],["stage",f.stage],["what",f.title],["time",new Date().toISOString()],["connection","stomp"],["site",host],["detail",text.replace(/\\b(?:https?|wss?):\\/\\/\\S+/gi,"<url>").slice(0,200)]];
var t=document.getElementById("t"),c=document.getElementById("c");
t.value=rows.filter(function(r){return r[1]}).map(function(r){return r[0]+": "+r[1]}).join("\\n");
document.getElementById("r").onclick=function(){location.reload()};
c.onclick=function(){
var done=function(){c.textContent="Copied";setTimeout(function(){c.textContent="Copy diagnostic"},1800)};
var fb=function(){t.parentNode.open=true;t.focus();t.select();try{if(document.execCommand("copy"))done();else c.textContent="Select and copy below"}catch(e){c.textContent="Select and copy below"}};
try{navigator.clipboard.writeText(t.value).then(done,fb)}catch(e){fb()}
};
})();
</script></body></html>
`;
}
