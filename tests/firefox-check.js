// Check the extension in Firefox.
//
// Firefox has no service worker in Manifest V3, so it needs its own manifest
// with a background event page. This script installs the extension over the
// WebDriver BiDi protocol and checks that the lyric panel shows up.
//
// Usage: node tests/firefox-check.js
// Set FIREFOX_PATH to point at a Firefox binary. Without one it prints SKIP.

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");

const EXT_DIR = path.join(__dirname, "..");
const PORT = Number(process.env.FIREFOX_PORT || 6014);
const TRACK = process.env.FIREFOX_TRACK || "ONlMB2oGWwE";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findFirefox() {
  if (process.env.FIREFOX_PATH) return process.env.FIREFOX_PATH;
  const candidates = [
    "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
    "C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe",
    path.join(os.homedir(), "AppData", "Local", "Mozilla", "Firefox", "firefox.exe"),
    "/Applications/Firefox.app/Contents/MacOS/firefox",
    "/usr/bin/firefox",
    "/usr/bin/firefox-esr"
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (found) return found;

  const pwBase = path.join(os.homedir(), "AppData", "Local", "ms-playwright");
  if (fs.existsSync(pwBase)) {
    for (const dir of fs.readdirSync(pwBase)) {
      if (!dir.startsWith("firefox-")) continue;
      const exe = path.join(pwBase, dir, "firefox", "firefox.exe");
      if (fs.existsSync(exe)) return exe;
    }
  }
  return null;
}

// Firefox speaks the BiDi protocol over a websocket that needs a specific
// upgrade, so the handshake is done by hand.
class BiDi extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.id = 0;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);

    socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drain();
    });
    socket.on("error", () => {});
    socket.on("close", () => this.emit("close"));
  }

  drain() {
    for (;;) {
      const frame = this.readFrame();
      if (!frame) return;
      if (frame.opcode === 0x8) {
        this.socket.destroy();
        return;
      }
      if (frame.opcode !== 0x1) continue;
      let msg;
      try { msg = JSON.parse(frame.payload.toString("utf8")); } catch { continue; }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.type === "error" ? reject(new Error(msg.error + ": " + msg.message)) : resolve(msg.result);
      }
    }
  }

  readFrame() {
    const buf = this.buffer;
    if (buf.length < 2) return null;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (buf.length < 4) return null;
      len = buf.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (buf.length < 10) return null;
      len = Number(buf.readBigUInt64BE(2));
      offset = 10;
    }
    let mask = null;
    if (masked) {
      if (buf.length < offset + 4) return null;
      mask = buf.slice(offset, offset + 4);
      offset += 4;
    }
    if (buf.length < offset + len) return null;
    const payload = Buffer.from(buf.slice(offset, offset + len));
    if (mask) {
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    }
    this.buffer = buf.slice(offset + len);
    return { opcode, payload };
  }

  send(method, params = {}) {
    const id = ++this.id;
    this.wsSend({ id, method, params });
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  wsSend(msg) {
    const payload = Buffer.from(JSON.stringify(msg), "utf8");
    const mask = crypto.randomBytes(4);
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x81, 0x80 | len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 0xfe;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 0xff;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4];
    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  async eval(expression, context) {
    const r = await this.send("script.evaluate", {
      expression,
      target: { context },
      awaitPromise: true
    });
    if (r.type === "exception") {
      return { __err: JSON.stringify(r.exceptionDetails || r.realm).slice(0, 300) };
    }
    return r.result;
  }

  close() {
    try { this.socket.destroy(); } catch {}
  }
}

function connectBidi(url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const key = crypto.randomBytes(16).toString("base64");
    const req = http.request({
      host: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": key,
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Protocol": "web-bidi"
      }
    });
    req.on("upgrade", (res, socket) => resolve(new BiDi(socket)));
    req.on("response", (res) => reject(new Error("no upgrade, status " + res.statusCode)));
    req.on("error", reject);
    req.end();
  });
}

const failures = [];
function check(name, cond, detail) {
  if (cond) console.log("  PASS  " + name + (detail ? "  (" + detail + ")" : ""));
  else {
    console.log("  FAIL  " + name + (detail ? "  (" + detail + ")" : ""));
    failures.push(name);
  }
}

(async () => {
  const firefoxPath = findFirefox();
  if (!firefoxPath) {
    console.log("SKIP: no Firefox binary found (set FIREFOX_PATH)");
    process.exit(0);
  }
  console.log("firefox: " + firefoxPath);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ytm-firefox-"));
  const profileDir = path.join(workDir, "profile");
  fs.mkdirSync(profileDir, { recursive: true });

  // Firefox has no service worker in MV3. The manifest declares a background
  // script as well, which Firefox uses and Chrome ignores.
  const extDir = path.join(workDir, "extension");
  fs.mkdirSync(extDir, { recursive: true });
  for (const file of ["manifest.json", "background.js", "content.js", "styles.css"]) {
    fs.copyFileSync(path.join(EXT_DIR, file), path.join(extDir, file));
  }

  // The background script counts the requests it makes. Without this it is
  // impossible to tell a working lookup from a lookup in a loop.
  const realBackground = fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf8");
  fs.writeFileSync(
    path.join(extDir, "background.js"),
    `let requestCount = 0;
${realBackground.replace(
  "chrome.runtime.onMessage.addListener",
  `chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === "FETCH_LRCLIB_SEARCH") {
    requestCount++;
    chrome.storage.local.set({ requestCount });
  }
});
chrome.runtime.onMessage.addListener`
)}`
  );

  // The content script publishes the counter into the page, where the test can
  // read it.
  const realContent = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
  fs.writeFileSync(
    path.join(extDir, "content.js"),
    realContent +
      `
(function(){
  function publish(){
    try {
      chrome.storage.local.get("requestCount", function(r){
        var el = document.getElementById("ytm-request-count");
        if (!el) {
          el = document.createElement("div");
          el.id = "ytm-request-count";
          el.style.display = "none";
          document.documentElement.appendChild(el);
        }
        el.textContent = String((r && r.requestCount) || 0);
      });
    } catch (e) {}
  }
  setInterval(publish, 500);
  publish();
})();
`
  );

  fs.writeFileSync(path.join(profileDir, "user.js"), [
    "user_pref('remote.active-protocols', 3);",
    "user_pref('xpinstall.signatures.required', false);"
  ].join("\n"));

  const firefox = spawn(firefoxPath, [
    "--profile", profileDir,
    "--no-remote",
    "--headless",
    "--remote-debugging-port", String(PORT),
    "about:blank"
  ], { stdio: ["ignore", "pipe", "pipe"] });

  let wsUrl = null;
  firefox.stderr.on("data", (d) => {
    const m = d.toString().match(/WebDriver BiDi listening on (ws:\/\/\S+)/);
    if (m) wsUrl = m[1];
  });
  for (let i = 0; i < 60 && !wsUrl; i++) await sleep(300);
  if (!wsUrl) {
    console.log("SKIP: Firefox did not start the BiDi server");
    firefox.kill();
    process.exit(0);
  }

  const client = await connectBidi(
    wsUrl.replace(/^ws:\/\/[^/]+/, "ws://127.0.0.1:" + PORT) + "/session"
  );
  const session = await client.send("session.new", { capabilities: {} });
  console.log("  " + session.capabilities.browserName + " " + session.capabilities.browserVersion);

  const install = await client.send("webExtension.install", {
    extensionData: { type: "path", path: extDir }
  });
  check("the extension installs in Firefox", Boolean(install && install.extension), install && install.extension);

  const tree = await client.send("browsingContext.getTree", {});
  const ctx = tree.contexts[0].context;
  await client.send("browsingContext.navigate", {
    context: ctx,
    url: "https://music.youtube.com/watch?v=" + TRACK,
    wait: "none"
  });

  let state = null;
  // YouTube Music reports a placeholder length first (6s, then 15s, then the
  // real one). The lookup is repeated once the real length is known, so the
  // check waits for that instead of looking at the first result.
  for (let i = 0; i < 40; i++) {
    await sleep(2000);
    const r = await client.eval(
      "JSON.stringify({title:document.title," +
      "host:!!document.getElementById('ytm-lyric-tab-host')," +
      "lines:document.querySelectorAll('#ytm-lyrics-track .ytm-lyric-line').length," +
      "track:(document.querySelector('ytmusic-player-bar .title')||{}).textContent," +
      "meta:(document.getElementById('ytm-meta-source')||{}).textContent," +
      "duration:(()=>{const v=document.querySelector('#song-video video');" +
      "return v&&isFinite(v.duration)?Math.round(v.duration):null;})()})",
      ctx
    );
    if (r && r.value) {
      state = JSON.parse(r.value);
      // The real length is well past the placeholder, and the lyrics are the
      // synced ones.
      if (state.lines > 5 && /Synced/.test(state.meta || "") && state.duration > 60) break;
    }
  }
  console.log("  page: " + JSON.stringify(state));

  check("the content script runs in Firefox", state && state.host);
  check("the lyric panel renders in Firefox", state && state.lines > 5, state ? state.lines + " lines" : "no lines");
  check("the lyrics come from LRCLIB", state && /LRCLIB/.test(state.meta || ""), state && state.meta);
  // YouTube Music reports a placeholder duration first. The lookup has to be
  // repeated once the real length is known, otherwise the plain fallback wins
  // and stays cached.
  check(
    "the lyrics are synced, not the plain fallback",
    state && /Synced/.test(state.meta || ""),
    state && state.meta
  );

  console.log("the lookup stops once the lyrics are there");
  const COUNT = "(()=>{var e=document.getElementById('ytm-request-count');return e?e.textContent:'-';})()";
  const before = await client.eval(COUNT, ctx);
  await sleep(45000);
  const after = await client.eval(COUNT, ctx);
  const added = Number(after.value) - Number(before.value);
  console.log("  requests: " + before.value + " -> " + after.value);
  check("the extension does not keep fetching", added <= 1, added + " extra requests in 45s");

  client.close();
  firefox.kill();
  await sleep(1500);
  try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* Firefox still holds the profile */ }

  console.log("");
  if (failures.length) {
    console.log("FAILED: " + failures.join(", "));
    process.exit(1);
  }
  console.log("all Firefox checks passed");
  process.exit(0);
})().catch((e) => { console.error("ERR", e && e.message); process.exit(1); });
