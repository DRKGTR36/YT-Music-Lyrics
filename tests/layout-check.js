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

// A small PNG for the ambient light to sample: the top half is a bright warm
// colour, the bottom half is nearly black. The colours the extension samples
// are therefore known, so the check can look for them.
function makeCoverArt() {
  const width = 16;
  const height = 16;
  const crcTable = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) {
      c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };

  // One filter byte and three bytes per pixel for every row.
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const p = rowStart + 1 + x * 3;
      if (y < height / 2) {
        raw[p] = 220;
        raw[p + 1] = 170;
        raw[p + 2] = 120;
      } else {
        raw[p] = 4;
        raw[p + 1] = 2;
        raw[p + 2] = 2;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", require("node:zlib").deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

// The cover art as a data URL. A data URL is same-origin, so it does not
// taint the canvas and the extension can read its colours.
const COVER_SRC = "data:image/png;base64," + makeCoverArt().toString("base64");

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
  /* The sidebar and the bar at the top need a box, so the checks can see
     whether they are moved out of the way. */
  #nav-bar-background{position:fixed;top:0;left:0;right:0;height:64px;background:#030303;}
  ytmusic-nav-bar{position:fixed;top:0;left:0;right:0;height:64px;}
  ytmusic-nav-bar .left-content{width:240px;height:64px;}
  ytmusic-app-layout{position:relative;}
  tp-yt-app-drawer#guide{position:fixed;top:0;left:0;width:240px;height:100%;visibility:visible;}
  tp-yt-app-drawer#guide #contentContainer{position:absolute;top:0;left:0;width:240px;height:100%;transform:none;}
  #guide-wrapper{position:fixed;top:0;left:0;width:240px;height:100%;background:#030303;}
  #mini-guide-background{position:fixed;top:0;left:0;width:72px;height:100%;background:#030303;}
  #player-bar-background{position:fixed;left:0;right:0;bottom:0;height:60px;background:#212121;}
  ytmusic-player-bar{position:fixed;left:0;right:0;bottom:0;height:60px;background:#212121;}
</style></head><body>
<ytmusic-app>
<ytmusic-app-layout player-page-open>
  <div id="nav-bar-background"></div>
  <ytmusic-nav-bar><div class="left-content"></div></ytmusic-nav-bar>
  <tp-yt-app-drawer id="guide" slot="guide" position="left" persistent>
    <div id="scrim"></div>
    <div id="contentContainer"><div id="guide-wrapper"><div id="sections"></div></div></div>
  </tp-yt-app-drawer>
  <div id="mini-guide-background"></div>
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
  <div id="player-bar-background"></div>
  <ytmusic-player-bar slot="player-bar">
    <div class="title"></div>
    <div class="byline"></div>
    <div class="thumbnail-image-wrapper"><img class="image" alt=""></div>
  </ytmusic-player-bar>
</ytmusic-app-layout>
</ytmusic-app>
<div id="song-video"><video src="about:blank"></video></div>
<script>
window.__lines = ${JSON.stringify(LINES)};
window.__coverSrc = ${JSON.stringify(COVER_SRC)};
// The extension reads the clock from the video element, so the element is
// given a fake but usable state: a settable position and a duration that can
// change, the way YouTube Music reports a placeholder length first.
//
// The position and the length are kept on a plain object, because the
// properties of a media element cannot be replaced on the element itself.
(function(){
  var v=document.querySelector('#song-video video');
  var clock={pos:0, dur:200};
  Object.defineProperty(v,'duration',{get:function(){return clock.dur;},configurable:true});
  Object.defineProperty(v,'currentTime',{get:function(){return clock.pos;},set:function(x){clock.pos=x;},configurable:true});
  Object.defineProperty(v,'paused',{get:function(){return false;},configurable:true});
  Object.defineProperty(v,'readyState',{get:function(){return 4;},configurable:true});
  window.__seek=function(sec){
    clock.pos=sec;
    v.dispatchEvent(new Event('timeupdate'));
    v.dispatchEvent(new Event('seeked'));
  };
  window.__setDuration=function(sec){
    clock.dur=sec;
    v.dispatchEvent(new Event('durationchange'));
  };
  // YouTube Music fills the player bar a moment after the page opens, so the
  // title shows up late here too.
  window.__setTitle=function(title,artist){
    document.querySelector('ytmusic-player-bar .title').textContent=title;
    document.querySelector('ytmusic-player-bar .byline').textContent=artist;
  };
  setTimeout(function(){window.__setTitle('Test Track','Test Artist');},800);
  // The cover art for the ambient light to sample. It is a data URL, so it
  // carries no CORS headers of its own, but a data URL is same-origin and so
  // does not taint the canvas.
  document.querySelector('ytmusic-player-bar .thumbnail-image-wrapper img').src=window.__coverSrc;
})();
</script>
<script src="content.js"></script>
</body></html>`;

// The extension fetches the lyrics from LRCLIB. The page intercepts that call
// and answers with the lines above, so the real rendering path is used.
//
// window.__candidateDuration controls the length the fake candidates report.
// window.__lastLineAt controls where the last line sits, which decides how
// much of the track the lyrics cover. A track whose lyrics stop halfway is a
// mashup, and the extension is expected to say so. A track whose lyrics reach
// the outro is just ending, and the last line has to stay on screen.
//
// window.__candidates replaces the whole answer with a list of candidates, so
// a song that exists in two versions can be tested: each version is filed
// under the same title, and the extension has to pick the right one.
const INTERCEPT = "(()=>{" +
  "if(window.__intercepted)return 'already';" +
  "window.__intercepted=true;" +
  "window.__candidateDuration=200;" +
  "window.__lastLineAt=null;" +
  "window.__candidates=null;" +
  "const origFetch=window.fetch;" +
  "window.fetch=function(url,opts){" +
  "  const u=String(url);" +
  "  if(u.indexOf('lrclib.net')>=0){" +
  "    window.__asked=window.__asked||[];" +
  "    try{const p=new URL(u).searchParams;window.__asked.push({track:p.get('track_name'),artist:p.get('artist_name')});}catch(e){}" +
  "    if(window.__candidates){" +
  "      return Promise.resolve(new Response(JSON.stringify(window.__candidates),{status:200,headers:{'Content-Type':'application/json'}}));" +
  "    }" +
  "    const last=window.__lastLineAt;" +
  "    const synced=window.__lines.map(function(t,i){" +
  "      const sec=(last===null?i*7:(i===window.__lines.length-1?last:i*7));" +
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

// Two versions of the same song: one with a featured artist and one without.
// The lyric source files both under the same title, and it also files the
// lyrics of the featured version under the solo artist, with the length of the
// shorter recording. The extension has to pick the right one.
const TWO_VERSIONS = [
  {
    // The featured version, filed correctly: it credits both singers and its
    // lyrics stop at the end of the track.
    syncedLyrics: "[00:00] All these girls in the club\n[03:27] Strung out on bad bitches and money",
    plainLyrics: "All these girls in the club\nStrung out on bad bitches and money",
    trackName: "U Are My High",
    artistName: "DJ Snake, Future",
    albumName: "U Are My High",
    duration: 211
  },
  {
    // The featured lyrics under the solo artist, with the length of the solo
    // recording. The lyrics run past the length they claim.
    syncedLyrics: "[00:00] All these girls in the club\n[03:27] Strung out on bad bitches and money",
    plainLyrics: "All these girls in the club\nStrung out on bad bitches and money",
    trackName: "U Are My High",
    artistName: "DJ Snake",
    albumName: "U Are My High",
    duration: 180
  },
  {
    // The solo recording with its own lyrics, which stop inside its length.
    syncedLyrics: "[00:00] You, you are my high\n[02:42] Do you hear me, love?",
    plainLyrics: "You, you are my high\nDo you hear me, love?",
    trackName: "U Are My High",
    artistName: "DJ Snake",
    albumName: "DJ Snake Songs",
    duration: 180
  }
];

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

  console.log("the lookup waits for the title of the track");
  // The player bar is not there yet when the page opens, so the title is
  // empty for a moment. A lookup with an empty title finds the wrong song,
  // so it has to wait until the title is there.
  const asked = await ev("(()=>JSON.stringify(window.__asked||[]))()");
  const askedList = JSON.parse(asked || "[]");
  check(
    "no lookup with an empty title",
    !askedList.some((q) => !q.track || q.track === "Unknown Track"),
    JSON.stringify(askedList)
  );
  check(
    "the lookup used the title of the track",
    askedList.some((q) => q.track === "Test Track"),
    JSON.stringify(askedList)
  );

  console.log("a track that is only ending keeps its last line");
  // The lyrics reach 85% of the track and then the audio plays on for an
  // outro. That is a normal ending, not a mashup, so the "no lyrics" notice
  // must not appear.
  //
  // The timings have to be in place before the extension fetches them, so the
  // page is reloaded with a different last line.
  await b.send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.__lastLineAt=170;window.__candidateDuration=200;"
  }, sessionId);
  await b.send("Page.reload", { ignoreCache: true }, sessionId);
  await sleep(2000);
  for (let i = 0; i < 30; i++) {
    const n = await ev("document.querySelectorAll('#ytm-lyrics-track .ytm-lyric-line').length");
    if (n > 5) break;
    await sleep(500);
  }
  await ev("(()=>{window.__seek(185);return 1;})()");
  await sleep(1500);
  const outro = await ev(
    "(()=>JSON.stringify({ended:!!document.querySelector('.ytm-lyric-ended-note.is-visible')," +
    "empty:!!document.querySelector('.ytm-lyric-empty.is-visible')," +
    "active:(document.querySelector('#ytm-lyrics-track .ytm-lyric-line.is-active')||{}).textContent}))()"
  );
  const outroState = JSON.parse(outro || "{}");
  console.log("  " + JSON.stringify(outroState));
  check("no 'no lyrics' notice at the end of a normal track", !outroState.ended, JSON.stringify(outroState));

  console.log("a mashup shows the 'no lyrics' notice");
  // The lyrics stop halfway through, so the second song has no lyrics.
  await b.send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.__lastLineAt=90;window.__candidateDuration=200;"
  }, sessionId);
  await b.send("Page.reload", { ignoreCache: true }, sessionId);
  await sleep(2000);
  for (let i = 0; i < 30; i++) {
    const n = await ev("document.querySelectorAll('#ytm-lyrics-track .ytm-lyric-line').length");
    if (n > 5) break;
    await sleep(500);
  }
  await ev("(()=>{window.__seek(120);return 1;})()");
  await sleep(1500);
  const mashup = await ev(
    "(()=>JSON.stringify({ended:!!document.querySelector('.ytm-lyric-ended-note.is-visible')," +
    "empty:!!document.querySelector('.ytm-lyric-empty.is-visible')," +
    "active:(document.querySelector('#ytm-lyrics-track .ytm-lyric-line.is-active')||{}).textContent}))()"
  );
  const mashupState = JSON.parse(mashup || "{}");
  console.log("  " + JSON.stringify(mashupState));
  check("the 'no lyrics' notice appears on a mashup", mashupState.ended === true, JSON.stringify(mashupState));

  console.log("a song that exists in two versions gets the lyrics of the one that plays");
  // The lyric source files the same title under several artists. The
  // featured version and the solo version have different words, so the panel
  // has to show the words of the version in the player.
  //
  // The byline and the length have to be in place before the extension
  // fetches, so the page is reloaded for each version.
  await b.send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.__candidates=" + JSON.stringify(TWO_VERSIONS) + ";" +
      "document.addEventListener('DOMContentLoaded',function(){" +
      "  setTimeout(function(){window.__setTitle('U Are My High','DJ Snake & Future');},800);" +
      "  window.__setDuration(211);" +
      "});"
  }, sessionId);
  await b.send("Page.reload", { ignoreCache: true }, sessionId);
  await sleep(2500);
  let versionLines = 0;
  for (let i = 0; i < 30; i++) {
    versionLines = await ev("document.querySelectorAll('#ytm-lyrics-track .ytm-lyric-line').length");
    if (versionLines > 0) break;
    await sleep(500);
  }
  const featured = await ev(
    "(()=>{var l=[...document.querySelectorAll('#ytm-lyrics-track .ytm-lyric-line')];" +
    "return JSON.stringify({n:l.length,first:l.length?l[0].textContent.trim():null," +
    "last:l.length?l[l.length-1].textContent.trim():null});})()"
  );
  const featuredState = JSON.parse(featured || "{}");
  console.log("  " + JSON.stringify(featuredState));
  check(
    "the featured version shows the featured lyrics",
    /All these girls in the club/.test(featuredState.first || "") &&
      !/You, you are my high/.test(featuredState.first || ""),
    JSON.stringify(featuredState)
  );

  await b.send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.__candidates=" + JSON.stringify(TWO_VERSIONS) + ";" +
      "document.addEventListener('DOMContentLoaded',function(){" +
      "  setTimeout(function(){window.__setTitle('U Are My High','DJ Snake');},800);" +
      "  window.__setDuration(180);" +
      "});"
  }, sessionId);
  await b.send("Page.reload", { ignoreCache: true }, sessionId);
  await sleep(2500);
  for (let i = 0; i < 30; i++) {
    versionLines = await ev("document.querySelectorAll('#ytm-lyrics-track .ytm-lyric-line').length");
    if (versionLines > 0) break;
    await sleep(500);
  }
  const solo = await ev(
    "(()=>{var l=[...document.querySelectorAll('#ytm-lyrics-track .ytm-lyric-line')];" +
    "return JSON.stringify({n:l.length,first:l.length?l[0].textContent.trim():null});})()"
  );
  const soloState = JSON.parse(solo || "{}");
  console.log("  " + JSON.stringify(soloState));
  check(
    "the solo version shows the solo lyrics",
    /You, you are my high/.test(soloState.first || "") &&
      !/All these girls in the club/.test(soloState.first || ""),
    JSON.stringify(soloState)
  );

  console.log("the ambient light takes the colours of the cover art");
  // The colours are sampled from the cover art, which takes a moment, so the
  // check waits for them.
  let ambientState = {};
  for (let i = 0; i < 30; i++) {
    const ambient = await ev(
      "(()=>{var l=document.getElementById('ytm-dynamic-ambient-bg');" +
      "if(!l)return JSON.stringify({present:false});" +
      "var front=l.querySelector('.ytm-ambient-stack.is-front');" +
      "var cs=getComputedStyle(l);" +
      "return JSON.stringify({present:true,parent:l.parentElement.tagName," +
      "active:l.classList.contains('is-active'),pe:cs.pointerEvents,z:cs.zIndex," +
      "stacks:l.querySelectorAll('.ytm-ambient-stack').length," +
      "bright:front?front.style.getPropertyValue('--ytm-ambient-bright'):null," +
      "dark:front?front.style.getPropertyValue('--ytm-ambient-dark'):null});})()"
    );
    ambientState = JSON.parse(ambient || "{}");
    if (ambientState.bright) break;
    await sleep(300);
  }
  console.log("  " + JSON.stringify(ambientState));
  check("the ambient layer is in the page", ambientState.present && ambientState.parent === "BODY", JSON.stringify(ambientState));
  check("the ambient layer never takes a click", ambientState.pe === "none", ambientState.pe);
  check("the ambient layer sits behind the content", ambientState.z === "-1", ambientState.z);
  check("the ambient layer is on", ambientState.active === true, JSON.stringify(ambientState));
  check("the ambient layer keeps two stacks for the crossfade", ambientState.stacks === 2, ambientState.stacks);
  check(
    "the ambient light takes the warm colour of the cover art",
    /rgb\(220, 170, 120\)/.test(ambientState.bright || ""),
    ambientState.bright
  );
  check(
    "the ambient light takes the dark colour of the cover art",
    /rgb\(4, 2, 2\)/.test(ambientState.dark || ""),
    ambientState.dark
  );

  console.log("the ambient light waits for artwork that arrives late");
  // YouTube Music loads the artwork of a track some time after the track
  // starts. The lookup has to be tried again, or the light stays empty.
  //
  // The scripts of the other checks are still registered, so this one puts
  // the late title and the late artwork on top of whatever they set.
  await b.send("Page.addScriptToEvaluateOnNewDocument", {
    source: "document.addEventListener('DOMContentLoaded',function(){" +
      "  var img=document.querySelector('ytmusic-player-bar .thumbnail-image-wrapper img');" +
      "  if(img)img.removeAttribute('src');" +
      "  var setTitle=setInterval(function(){" +
      "    window.__setTitle('Late Track','Late Artist');" +
      "  },100);" +
      "  setTimeout(function(){" +
      "    clearInterval(setTitle);" +
      "    window.__setTitle('Late Track','Late Artist');" +
      "    if(img)img.src=window.__coverSrc;" +
      "  },6000);" +
      "});"
  }, sessionId);
  await b.send("Page.reload", { ignoreCache: true }, sessionId);

  const LATE_STATE =
    "(()=>{var l=document.getElementById('ytm-dynamic-ambient-bg');" +
    "var f=l?l.querySelector('.ytm-ambient-stack.is-front'):null;" +
    "var img=document.querySelector('ytmusic-player-bar .thumbnail-image-wrapper img');" +
    "return JSON.stringify({active:l?l.classList.contains('is-active'):false," +
    "frontBright:f?f.style.getPropertyValue('--ytm-ambient-bright'):null," +
    "imgW:img?img.naturalWidth:null});})()";

  // The artwork only shows up after six seconds, so the light has to be
  // empty at first and filled later.
  await sleep(2500);
  const earlyState = JSON.parse((await ev(LATE_STATE)) || "{}");
  console.log("  early: " + JSON.stringify(earlyState));
  check(
    "the ambient light is empty while the artwork is missing",
    earlyState.active === false && !earlyState.frontBright,
    JSON.stringify(earlyState)
  );

  let lateState = {};
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    lateState = JSON.parse((await ev(LATE_STATE)) || "{}");
    if (lateState.frontBright && lateState.active) break;
  }
  console.log("  late: " + JSON.stringify(lateState));
  check(
    "the ambient light comes on once the artwork arrives",
    lateState.active === true && Boolean(lateState.frontBright),
    JSON.stringify(lateState)
  );
  check(
    "the ambient light takes the colour of the late artwork",
    /rgb\(220, 170, 120\)/.test(lateState.frontBright || ""),
    lateState.frontBright
  );

  console.log("one light for the whole tab of YouTube Music");
  // The light covers the entire window, so the top bar, the sidebar, the
  // player and the player bar all sit on the same colours.
  const globalState = JSON.parse(
    (await ev(
      "(()=>{var l=document.getElementById('ytm-dynamic-ambient-bg');" +
      "var cs=l?getComputedStyle(l):null;" +
      "var r=l?l.getBoundingClientRect():null;" +
      "return JSON.stringify({present:!!l,parent:l?l.parentElement.tagName:null," +
      "pos:cs?cs.position:null,z:cs?cs.zIndex:null,pe:cs?cs.pointerEvents:null," +
      "op:cs?cs.opacity:null," +
      "rect:r?[Math.round(r.width),Math.round(r.height)]:null," +
      "inner:[window.innerWidth,window.innerHeight]," +
      "bodyBg:getComputedStyle(document.body).backgroundColor});})()"
    )) || "{}"
  );
  console.log("  " + JSON.stringify(globalState));
  check("the light covers the whole window", globalState.rect !== null && globalState.rect[0] === globalState.inner[0] && globalState.rect[1] === globalState.inner[1], JSON.stringify(globalState.rect));
  check("the light never takes a click", globalState.pe === "none", globalState.pe);
  check("the page lets the light through", globalState.bodyBg === "rgba(0, 0, 0, 0)", globalState.bodyBg);
  check(
    "the chrome of YouTube Music lets the light through",
    (await ev(
      "(()=>{var a=document.querySelector('#nav-bar-background');" +
      "var b=document.querySelector('#player-bar-background');" +
      "return JSON.stringify([getComputedStyle(a).backgroundColor,getComputedStyle(b).backgroundColor]);})()"
    )) === '["rgba(0, 0, 0, 0)","rgba(0, 0, 0, 0)"]',
    await ev(
      "(()=>{var a=document.querySelector('#nav-bar-background');" +
      "var b=document.querySelector('#player-bar-background');" +
      "return JSON.stringify([getComputedStyle(a).backgroundColor,getComputedStyle(b).backgroundColor]);})()"
    )
  );

  console.log("the sidebar keeps the shape of YouTube Music and the player bar stays");
  // The cursor in the middle of the page: the sidebar is the way YouTube
  // Music draws it and the player bar stays where it is.
  const moveTo = async (x, y) => {
    await ev(
      "(()=>{var e=new MouseEvent('mousemove',{clientX:" + x + ",clientY:" + y +
      ",bubbles:true});document.dispatchEvent(e);return 1;})()"
    );
    await sleep(250);
  };
  const STOW =
    "(()=>{var w=document.getElementById('guide-wrapper');" +
    "var b=document.querySelector('ytmusic-player-bar');" +
    "var p=document.querySelector('#player-bar-background');" +
    "var wr=w?w.getBoundingClientRect():null;" +
    "var br=b?b.getBoundingClientRect():null;" +
    "return JSON.stringify({body:document.body.className," +
    "guideX:wr?Math.round(wr.left):null," +
    "guideW:wr?Math.round(wr.width):null," +
    "guideBg:w?getComputedStyle(w).backgroundColor:null," +
    "barY:br?Math.round(br.top):null," +
    "barOpacity:b?getComputedStyle(b).opacity:null," +
    "barBg:p?getComputedStyle(p).backgroundColor:null," +
    "barShadeContent:p?getComputedStyle(p,'::after').content:null," +
    "barShadeOp:p?getComputedStyle(p,'::after').opacity:null," +
    "innerH:window.innerHeight,innerW:window.innerWidth});})()";

  const view = JSON.parse((await ev(STOW)) || "{}");
  const midX = Math.round(view.innerW / 2);

  await moveTo(midX, 300);
  const away = JSON.parse((await ev(STOW)) || "{}");
  console.log("  away: " + JSON.stringify(away));
  check("the sidebar keeps the width of YouTube Music", away.guideW === 240, "w=" + away.guideW);
  check("the sidebar sits at the left edge", away.guideX !== null && away.guideX >= 0, "x=" + away.guideX);
  check("the sidebar lets the light through", away.guideBg === "rgba(0, 0, 0, 0)", away.guideBg);
  check("the player bar stays at the bottom", away.barY !== null && away.barY < away.innerH, "y=" + away.barY + " innerH=" + away.innerH);
  check("the player bar stays visible", Number(away.barOpacity) > 0.9, away.barOpacity);
  check("the player bar is clear of the light when the cursor is away", away.barBg === "rgba(0, 0, 0, 0)", away.barBg);
  check(
    "the player bar has no shade when the cursor is away",
    away.barShadeContent === "none" || Number(away.barShadeOp) < 0.05,
    away.barShadeContent + " " + away.barShadeOp
  );

  // The cursor at the bottom: the player bar turns more solid.
  await moveTo(midX, view.innerH - 4);
  await sleep(450);
  const bottom = JSON.parse((await ev(STOW)) || "{}");
  console.log("  bottom: " + JSON.stringify(bottom));
  check("the player bar is still there at the bottom", bottom.barY !== null && bottom.barY < bottom.innerH, "y=" + bottom.barY);
  check(
    "the player bar turns more solid near the cursor",
    bottom.barShadeContent !== "none" && Number(bottom.barShadeOp) > 0.9,
    bottom.barShadeContent + " " + bottom.barShadeOp
  );

  // The cursor back in the middle: the sidebar does not change.
  await moveTo(4, 300);
  await sleep(250);
  await moveTo(midX, 300);
  const again = JSON.parse((await ev(STOW)) || "{}");
  check("the sidebar does not move when the cursor leaves", again.guideW === 240, "w=" + again.guideW);
  check("the player bar stays visible", Number(again.barOpacity) > 0.9, again.barOpacity);

  console.log("outside the player the chrome stays where it is");
  // On the browse page the sidebar and the player bar are what the user
  // needs to find a song, so they keep their own background.
  await ev("(()=>{document.querySelector('ytmusic-app-layout').removeAttribute('player-page-open');return 1;})()");
  await moveTo(midX, 300);
  await sleep(1600);
  const outside = JSON.parse((await ev(STOW)) || "{}");
  console.log("  outside: " + JSON.stringify(outside));
  check("the sidebar is not put away outside the player", outside.guideW === 240, "w=" + outside.guideW);
  check("the player bar is not put away outside the player", outside.barY !== null && outside.barY < outside.innerH, "y=" + outside.barY);
  check("the player bar keeps its own background outside the player", outside.barBg !== null && outside.barBg !== "rgba(0, 0, 0, 0)", outside.barBg);
  check(
    "the player bar has no shade outside the player",
    outside.barShadeContent === "none" || Number(outside.barShadeOp) < 0.05,
    outside.barShadeContent + " " + outside.barShadeOp
  );
  const outsideChrome = JSON.parse(
    (await ev(
      "(()=>{var a=document.querySelector('#nav-bar-background');" +
      "var b=document.querySelector('#player-bar-background');" +
      "return JSON.stringify({nav:getComputedStyle(a).backgroundColor," +
      "bar:getComputedStyle(b).backgroundColor," +
      "body:getComputedStyle(document.body).backgroundColor});})()"
    )) || "{}"
  );
  console.log("  " + JSON.stringify(outsideChrome));
  check("the chrome keeps its own background outside the player", outsideChrome.nav !== "rgba(0, 0, 0, 0)" && outsideChrome.bar !== "rgba(0, 0, 0, 0)", JSON.stringify(outsideChrome));
  check("the page keeps its own background outside the player", outsideChrome.body !== "rgba(0, 0, 0, 0)", outsideChrome.body);
  const outsideLight = JSON.parse(
    (await ev(
      "(()=>{var l=document.getElementById('ytm-dynamic-ambient-bg');" +
      "return JSON.stringify({op:l?getComputedStyle(l).opacity:null});})()"
    )) || "{}"
  );
  check("the light is off outside the player", Number(outsideLight.op) === 0, outsideLight.op);

  // Back into the player: the light comes back.
  await ev("(()=>{document.querySelector('ytmusic-app-layout').setAttribute('player-page-open','');return 1;})()");
  await sleep(1600);
  await moveTo(midX, 300);
  await sleep(1600);
  const backIn = JSON.parse((await ev(STOW)) || "{}");
  check("the sidebar is the sidebar of YouTube Music again", backIn.guideW === 240, "w=" + backIn.guideW);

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
