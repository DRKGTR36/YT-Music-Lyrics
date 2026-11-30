// Self-check for the lyric panel layout.
//
// Loads the real content.js in a page that mimics the YouTube Music player
// page, then asserts that no line is cut off, that the panel stays visible
// wherever YouTube Music mounts it, and that the highlighted line can be
// parked exactly on the eye level.
//
// Usage: node tests/layout-check.js
// Needs a Chrome or Chromium binary. Set CHROME_PATH to point at one.

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = Number(process.env.PORT || 9957);
const EXT_DIR = path.join(__dirname, "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    "C:\\Program Files\\Google\\Chrome Dev\\Application\\chrome.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// Long lines, so the check fails if the text outgrows the column.
const LINES = [
  "Il etait brun, le teint bane",
  "Le regard timide, les mains toutes abimees",
  "Il taillait la pierre, fils d ouvrier",
  "Il en etait fier, mais pourquoi vous riez",
  "Non, ne le jugez pas",
  "Vous qui ne connaissez pas",
  "Les vertiges et la douleur qui m envahissent",
  "Coincee dans mes yeux, qui ne veut plus s en aller",
  "Oh non, ne riez pas, ca va aller",
  "Sais tu mon bel amour, mon beau soldat",
  "Qui te fait tourner dans le vide, tournez",
  "Tourner dans le vide",
  "Il me fait tourner dans le vide",
  "J aimerais tellement lui dire mais je n ose pas"
];

// The page mimics the YouTube Music player page: a narrow column on the
// right, a player bar at the bottom and a LIRIK tab.
const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<style>
${fs.readFileSync(path.join(EXT_DIR, "styles.css"), "utf8")}
</style>
<style>
  html,body{margin:0;background:#000;color:#fff;font-family:"YouTube Sans",Roboto,Arial,sans-serif;}
  ytmusic-player-page, ytmusic-section-list-renderer, ytmusic-player-bar{display:block;}
  ytmusic-player-page{width:435px;margin-left:auto;}
  ytmusic-player-bar{position:fixed;left:0;right:0;bottom:0;height:60px;}
  tp-yt-paper-tab{display:inline-block;padding:8px;}
  tp-yt-paper-tab[aria-selected="true"]{font-weight:bold;}
</style></head><body>
<ytmusic-player-page>
  <div id="tabs">
    <tp-yt-paper-tab role="tab">BERIKUTNYA</tp-yt-paper-tab>
    <tp-yt-paper-tab role="tab" aria-selected="true">LIRIK</tp-yt-paper-tab>
    <tp-yt-paper-tab role="tab">KOMENTAR</tp-yt-paper-tab>
  </div>
  <ytmusic-section-list-renderer>
    <ytmusic-description-shelf-renderer>
      <div class="wrapper"><yt-formatted-string class="description">Some song description that is not lyrics at all.</yt-formatted-string></div>
    </ytmusic-description-shelf-renderer>
  </ytmusic-section-list-renderer>
</ytmusic-player-page>
<ytmusic-player-bar>
  <div class="title">Test Track</div>
  <div class="byline">Test Artist</div>
</ytmusic-player-bar>
<div id="song-video"><video src="about:blank"></video></div>
<script>
window.__lines = ${JSON.stringify(LINES)};
// The extension reads the clock from the video element, so the element is
// given a fake but usable state: a settable position and a duration that can
// change, the way YouTube Music reports a placeholder length first.
(function(){
  var v=document.querySelector('#song-video video');
  var pos=0;
  var dur=200;
  Object.defineProperty(v,'duration',{get:function(){return dur;}});
  Object.defineProperty(v,'currentTime',{get:function(){return pos;},set:function(x){pos=x;}});
  Object.defineProperty(v,'paused',{get:function(){return false;}});
  Object.defineProperty(v,'readyState',{get:function(){return 4;}});
  window.__seek=function(sec){
    pos=sec;
    v.dispatchEvent(new Event('timeupdate'));
  };
  window.__setDuration=function(sec){
    dur=sec;
    v.dispatchEvent(new Event('durationchange'));
  };
})();
</script>
<script src="content.js"></script>
</body></html>`;

// The extension fetches the lyrics from LRCLIB. The page intercepts that call
// and answers with the lines above, so the real rendering path is used.
//
// window.__candidateDuration controls the length the fake candidates report.
// Setting it to a value far from the real duration makes the extension reject
// the synced entry, which is what YouTube Music's placeholder duration used
// to trigger.
const INTERCEPT = "(()=>{" +
  "if(window.__intercepted)return 'already';" +
  "window.__intercepted=true;" +
  "window.__candidateDuration=200;" +
  "const origFetch=window.fetch;" +
  "window.fetch=function(url,opts){" +
  "  const u=String(url);" +
  "  if(u.indexOf('lrclib.net')>=0){" +
  "    const synced=window.__lines.map(function(t,i){" +
  "      const sec=i*7;" +
  "      const mm=String(Math.floor(sec/60)).padStart(2,'0');" +
  "      const ss=String(sec%60).padStart(2,'0');" +
  "      return '['+mm+':'+ss+'] '+t;" +
  "    }).join('\\n');" +
  "    return Promise.resolve(new Response(JSON.stringify([{syncedLyrics:synced,plainLyrics:window.__lines.join('\\n'),trackName:'Test Track',artistName:'Test Artist',duration:window.__candidateDuration}]),{status:200,headers:{'Content-Type':'application/json'}}));" +
  "  }" +
  "  return origFetch.apply(this,arguments);" +
  "};" +
  "return 'ok';" +
  "})()";

const CHECK = "(()=>{" +
  "var vp=document.getElementById('ytm-lyrics-viewport');var tr=document.getElementById('ytm-lyrics-track');" +
  "var host=document.getElementById('ytm-lyric-tab-host');" +
  "if(!vp||!tr)return{err:'no panel'};" +
  "var vr=vp.getBoundingClientRect();var cR=vr.left+vp.clientLeft+vp.clientWidth;" +
  "var lines=[...tr.querySelectorAll('.ytm-lyric-line')];" +
  "var rows=function(el){var r=document.createRange();r.selectNodeContents(el);return [...r.getClientRects()].filter(function(x){return x.width>1;}).length;};" +
  "var over=0;var worst=null;" +
  "lines.forEach(function(el){var r=el.getBoundingClientRect();var o=Math.round(r.right-cR);if(o>over){over=o;worst={t:el.textContent.trim().slice(0,34),o:o};}});" +
  "var act=tr.querySelector('.ytm-lyric-line.is-active');var ar=act?act.getBoundingClientRect():null;" +
  "return{lines:lines.length,maxOverflow:over,worst:worst,colW:vp.clientWidth," +
  " fontSize:lines.length?getComputedStyle(lines[0]).fontSize:null," +
  " hostDisplay:getComputedStyle(host).display," +
  " delta:act?Math.round((ar.top+ar.height/2)-(vr.top+vr.height/2)):null};})()";

const failures = [];
function check(name, cond, detail) {
  if (cond) {
    console.log("  PASS  " + name + (detail ? "  (" + detail + ")" : ""));
  } else {
    console.log("  FAIL  " + name + (detail ? "  (" + detail + ")" : ""));
    failures.push(name);
  }
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.p = new Map(); }
  static async connect(u) {
    const ws = new WebSocket(u);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new CDP(ws);
    ws.onmessage = (m) => { const g = JSON.parse(m.data); if (g.id && c.p.has(g.id)) { const { resolve, reject } = c.p.get(g.id); c.p.delete(g.id); g.error ? reject(new Error(JSON.stringify(g.error))) : resolve(g.result); } };
    return c;
  }
  send(method, params = {}, sessionId) { const id = ++this.id; const p = { id, method, params }; if (sessionId) p.sessionId = sessionId; this.ws.send(JSON.stringify(p)); return new Promise((resolve, reject) => this.p.set(id, { resolve, reject })); }
}

(async () => {
  const chromePath = findChrome();
  if (!chromePath) {
    console.log("SKIP: no Chrome binary found (set CHROME_PATH)");
    process.exit(0);
  }

  // Everything the run produces goes into a temporary folder, so the
  // repository stays clean and the files disappear with the session.
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "ytm-layout-"));
  const profile = path.join(runDir, "profile");
  fs.mkdirSync(profile, { recursive: true });
  const pageFile = path.join(runDir, "harness.html");
  fs.writeFileSync(pageFile, PAGE);
  // The content script is loaded from the repository, so the harness always
  // runs the current code.
  fs.copyFileSync(path.join(EXT_DIR, "content.js"), path.join(runDir, "content.js"));
  fs.copyFileSync(path.join(EXT_DIR, "styles.css"), path.join(runDir, "styles.css"));
  console.log("run folder: " + runDir);

  const chrome = spawn(chromePath, [
    "--remote-debugging-port=" + PORT,
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--no-default-browser-check",
    // Headless has no window, so the panel has to be laid out explicitly.
    "--headless=new",
    // Continuous integration runs as root, where the sandbox cannot start.
    "--no-sandbox",
    "--disable-gpu",
    "--window-size=1600,950",
    "about:blank"
  ], { stdio: ["ignore", "pipe", "pipe"] });

  let version = null;
  for (let i = 0; i < 60 && !version; i++) {
    try { version = await (await fetch("http://127.0.0.1:" + PORT + "/json/version")).json(); } catch { await sleep(500); }
  }
  if (!version) {
    console.log("SKIP: could not start Chrome");
    chrome.kill();
    process.exit(0);
  }

  const b = await CDP.connect(version.webSocketDebuggerUrl);
  const { targetId } = await b.send("Target.createTarget", { url: "file:///" + pageFile.replace(/\\/g, "/") });
  const { sessionId } = await b.send("Target.attachToTarget", { targetId, flatten: true });
  await b.send("Runtime.enable", {}, sessionId);
  await b.send("Page.enable", {}, sessionId);
  const ev = async (e) => {
    const x = await b.send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }, sessionId);
    if (x.exceptionDetails) return { __err: ((x.exceptionDetails.exception || {}).description || x.exceptionDetails.text).slice(0, 300) };
    return x.result.value;
  };

  // The extension asks LRCLIB for the lyrics. The request is intercepted
  // before the page loads, so the real rendering path is used.
  await b.send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.__lines=" + JSON.stringify(LINES) + ";\n" + INTERCEPT
  }, sessionId);

  // Reload so the interceptor is in place before content.js runs.
  await b.send("Page.reload", { ignoreCache: true }, sessionId);
  await sleep(1500);

  // Wait until the extension rendered the lines.
  let rendered = false;
  for (let i = 0; i < 40; i++) {
    const n = await ev("document.querySelectorAll('#ytm-lyrics-track .ytm-lyric-line').length");
    if (n > 5) { rendered = true; break; }
    await sleep(500);
  }
  check("the extension rendered the lyrics", rendered);
  if (!rendered) {
    console.log("  debug: " + JSON.stringify(await ev(CHECK)));
  }

  console.log("the synced lyrics are used, not the plain fallback");
  const source = await ev("(()=>{var m=document.getElementById('ytm-meta-source');return m?m.textContent:'';})()");
  check("the source is the synced lyrics", /Synced/.test(source), source);

  console.log("a placeholder duration does not lock in the plain fallback");
  // YouTube Music reports a short placeholder length before the real one.
  // The lookup has to be repeated, otherwise the plain fallback stays cached.
  await ev("(()=>{window.__candidateDuration=15;window.__setDuration(15);return 1;})()");
  await sleep(1500);
  await ev("(()=>{window.__setDuration(200);return 1;})()");
  await sleep(2500);
  const afterUpgrade = await ev("(()=>{var m=document.getElementById('ytm-meta-source');return m?m.textContent:'';})()");
  check("the source is the synced lyrics after the duration settles", /Synced/.test(afterUpgrade), afterUpgrade);

  console.log("no line is cut off, at every column width");
  for (const w of [300, 435, 700, 1200]) {
    await ev("(()=>{document.querySelector('ytmusic-player-page').style.width='" + w + "px';return 1;})()");
    await sleep(600);
    const r = await ev(CHECK);
    check("column " + w + "px", r.maxOverflow === 0, "overflow=" + r.maxOverflow + "px font=" + r.fontSize);
  }

  await ev("(()=>{document.querySelector('ytmusic-player-page').style.width='435px';return 1;})()");
  await sleep(500);

  console.log("the panel stays visible at both mount points");
  const mountA = await ev("(()=>{var h=document.getElementById('ytm-lyric-tab-host');var sl=document.querySelector('ytmusic-section-list-renderer');var shelf=sl.querySelector('ytmusic-description-shelf-renderer');if(h.parentElement!==shelf)shelf.appendChild(h);return getComputedStyle(h).display;})()");
  check("mounted in the description shelf", mountA === "flex", "display=" + mountA);
  const mountB = await ev("(()=>{var h=document.getElementById('ytm-lyric-tab-host');document.querySelector('ytmusic-section-list-renderer').appendChild(h);return getComputedStyle(h).display;})()");
  check("mounted as a direct child of the section list", mountB === "flex", "display=" + mountB);

  console.log("the active line is not cut off and sits on the eye level");
  // The extension parks the active line itself, so the check only reads the
  // result instead of scrolling by hand.
  for (const sec of [14, 42, 70]) {
    await ev("(()=>{window.__seek(" + sec + ");return 1;})()");
    await sleep(900);
    const r = await ev(CHECK);
    check("t=" + sec + "s active line not cut off", r.maxOverflow === 0, "overflow=" + r.maxOverflow + "px");
    check("t=" + sec + "s active line on the eye level", r.delta === 0, "delta=" + r.delta + "px");
  }

  // A picture of the panel, kept in the temporary folder for this session.
  const shot = await b.send("Page.captureScreenshot", { format: "png" }, sessionId);
  const shotPath = path.join(runDir, "panel.png");
  fs.writeFileSync(shotPath, Buffer.from(shot.data, "base64"));
  console.log("  screenshot: " + shotPath);

  chrome.kill();
  await sleep(1500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome still holds the profile */ }

  console.log("");
  if (failures.length) {
    console.log("FAILED: " + failures.join(", "));
    process.exit(1);
  }
  console.log("all layout checks passed");
  process.exit(0);
})().catch((e) => { console.error("ERR", e && e.message); process.exit(1); });
