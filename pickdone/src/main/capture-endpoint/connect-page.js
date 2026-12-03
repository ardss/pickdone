/**
 * capture-endpoint/connect-page — the GET /connect handshake page (2026-12-04 redesign,
 * fixed extension id + loopback handshake; replaces the native-messaging bridge).
 *
 * Flow: the desktop button mints a one-time nonce in memory and opens
 * GET /connect?n=<nonce> in the default browser. The page (self-contained HTML, no
 * external assets, NO secrets in the payload) fetches GET /connect/token on the SAME
 * loopback origin — echoing the nonce back in the X-PickDone-Connect-Nonce header —
 * and hands the returned endpoint + key to the PickDone browser extension via
 * chrome.runtime.sendMessage('<EXTENSION_ID>', { type:'pd-capture-connect', ... }).
 * The extension id is FIXED by the manifest `key` field, so the desktop can address it
 * regardless of how the extension was installed (unpacked or store).
 *
 * Threat model notes baked into the server (not this file): /connect/token is same-origin
 * only (no CORS headers, no preflight answer, Sec-Fetch-Site must be none|same-origin)
 * and the nonce is single-use with a short TTL — a random web page or local process
 * without the nonce never learns the capture key.
 *
 * Pure Node: a string builder + constants, unit-testable without electron.
 */

'use strict'

/** The fixed extension id — sha256[:32] (0-15 → a-p) of the manifest `key` DER pubkey. */
const EXTENSION_ID = 'hkddfoofkbeamikengmnfpalffdkdpcd'

/** Header the /connect page uses to echo the one-time nonce back to /connect/token. */
const TOKEN_NONCE_HEADER = 'X-PickDone-Connect-Nonce'

/** Nonce lifetime. Short on purpose: the page is opened seconds after the button click. */
const NONCE_TTL_MS = 10 * 60 * 1000

/** Upper bound on simultaneously live nonces (a stuck desktop UI cannot grow the map). */
const MAX_LIVE_NONCES = 20

const CSS = 'body{font-family:system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 16px;' +
  'color:#1c1c1c;line-height:1.6;background:#fff}' +
  'code{background:#f2f2f2;padding:2px 6px;border-radius:4px}' +
  '#st{padding:4px 10px;border-radius:999px;background:#eee;display:inline-block}' +
  '#st.ok{background:#c9f2dd}#st.wait{background:#fdecc8}#st.bad{background:#f8d3d0}' +
  '.muted{color:#666;font-size:14px}a{color:#0f9d8f}'

/**
 * Build the /connect page. `n` (the nonce) is read from the URL by the page script —
 * the HTML itself carries no secrets (the token endpoint holds them until asked).
 * Text is zh-CN with an en fallback chosen by navigator.language.
 */
function connectPageHtml ({ extensionId = EXTENSION_ID } = {}) {
  const idJson = JSON.stringify(String(extensionId))
  return '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>PickDone - 连接浏览器扩展 / connect your browser extension</title>\n' +
    '<style>' + CSS + '</style></head><body>\n' +
    '<h1 id="h">PickDone</h1>\n' +
    '<p id="lead"></p>\n' +
    '<p><span id="st" class="wait"></span></p>\n' +
    '<div id="detail" class="muted"></div>\n' +
    '<script>\n' +
    '// Web Store listing URL — left empty until the extension is published; the install\n' +
    '// guidance below renders it as plain link text only when non-empty.\n' +
    'var STORE_URL = "";\n' +
    'var EXTENSION_ID = ' + idJson + ';\n' +
    'var zh = (navigator.language || "").toLowerCase().indexOf("zh") === 0;\n' +
    'var T = zh ? {\n' +
    '  lead: "正在将 PickDone 桌面端连接到浏览器扩展……",\n' +
    '  checking: "正在连接……",\n' +
    '  connected: "已连接",\n' +
    '  liveOk: "已连接 — 扩展正在与 PickDone 通信。",\n' +
    '  liveWait: "等待扩展首次握手（在浏览器工具栏点击 PickDone 图标即可）……",\n' +
    '  doorDisabled: "捕获门未启用 — 请在 PickDone 设置的「连接」页开启。",\n' +
    '  desktopGone: "无法连接桌面端，请确认 PickDone 正在运行。",\n' +
    '  badLink: "连接链接无效或已过期 — 请在 PickDone 桌面端重新点「一键连接浏览器扩展」。",\n' +
    '  installTitle: "尚未检测到 PickDone Capture 扩展。",\n' +
    '  installStep: "请先安装扩展，然后重新点桌面端的「一键连接浏览器扩展」。",\n' +
    '  storeLink: "打开应用商店安装页",\n' +
    '  storePending: "（应用商店链接即将提供，当前请以解压方式加载 extension/ 目录）",\n' +
    '  genericErr: "连接失败："\n' +
    '} : {\n' +
    '  lead: "Connecting the PickDone desktop app to your browser extension...",\n' +
    '  checking: "Connecting...",\n' +
    '  connected: "Connected",\n' +
    '  liveOk: "Connected - the extension is talking to PickDone.",\n' +
    '  liveWait: "Waiting for the extension to shake hands (click the PickDone toolbar icon)...",\n' +
    '  doorDisabled: "The capture door is disabled - enable it in PickDone Settings, Connections.",\n' +
    '  desktopGone: "The desktop app is unreachable - make sure PickDone is running.",\n' +
    '  badLink: "This connect link is invalid or expired - click the one-click connect button in the PickDone desktop app again.",\n' +
    '  installTitle: "The PickDone Capture extension was not detected.",\n' +
    '  installStep: "Install the extension first, then click one-click connect in the PickDone desktop app again.",\n' +
    '  storeLink: "Open the store listing to install",\n' +
    '  storePending: "(store link coming soon - for now, load the extension/ folder unpacked)",\n' +
    '  genericErr: "Connect failed: "\n' +
    '};\n' +
    'function setSt (text, cls) { var el = document.getElementById("st"); el.textContent = text; el.className = cls || "wait"; }\n' +
    'function setDetail (nodes) { var el = document.getElementById("detail"); el.textContent = ""; for (var i = 0; i < nodes.length; i++) el.appendChild(nodes[i]); }\n' +
    'function txt (t) { return document.createTextNode(t); }\n' +
    'function showInstall () {\n' +
    '  document.getElementById("lead").textContent = T.installTitle;\n' +
    '  setSt(T.checking, "bad");\n' +
    '  var nodes = [txt(T.installStep)];\n' +
    '  if (STORE_URL) { var a = document.createElement("a"); a.href = STORE_URL; a.textContent = T.storeLink; nodes.push(document.createElement("br")); nodes.push(a); }\n' +
    '  else { nodes.push(document.createElement("br")); nodes.push(txt(T.storePending)); }\n' +
    '  setDetail(nodes);\n' +
    '}\n' +
    'function tickStatus () {\n' +
    '  fetch("/connect/status").then(function (r) { return r.json(); }).then(function (s) {\n' +
    '    if (!s.enabled) { setSt(T.doorDisabled, "bad"); return; }\n' +
    '    var fresh = s.lastAuthAt && (Date.now() - s.lastAuthAt) < 60000;\n' +
    '    setSt(fresh ? T.liveOk : T.liveWait, fresh ? "ok" : "wait");\n' +
    '  }).catch(function () { setSt(T.desktopGone, "bad"); });\n' +
    '}\n' +
    '(function run () {\n' +
    '  document.getElementById("lead").textContent = T.lead;\n' +
    '  setSt(T.checking, "wait");\n' +
    '  var n = "";\n' +
    '  try { n = new URLSearchParams(location.search).get("n") || ""; } catch (e) {}\n' +
    '  if (!n) { setSt(T.badLink, "bad"); return; }\n' +
    '  var headers = {};\n' +
    '  headers["x-pickdone-connect-nonce"] = n;\n' +
    '  fetch("/connect/token", { headers: headers }).then(function (r) {\n' +
    '    if (r.status === 403) throw new Error("nonce");\n' +
    '    if (r.status === 503) throw new Error("disabled");\n' +
    '    if (!r.ok) throw new Error("http " + r.status);\n' +
    '    return r.json();\n' +
    '  }).then(function (tok) {\n' +
    '    return new Promise(function (resolve) {\n' +
    '      try {\n' +
    '        if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {\n' +
    '          // the browser injected no chrome.runtime here: externally_connectable only\n' +
    '          // exists once the PickDone extension is installed — same surface as a missing\n' +
    '          // receiving end, so reuse its canonical message for the install guidance.\n' +
    '          resolve({ ok: false, error: "Could not establish connection. Receiving end does not exist." });\n' +
    '          return;\n' +
    '        }\n' +
    '        chrome.runtime.sendMessage(EXTENSION_ID, { type: "pd-capture-connect", endpoint: tok.endpoint, key: tok.key }, function (reply) {\n' +
    '          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });\n' +
    '          else resolve(reply);\n' +
    '        });\n' +
    '      } catch (e) { resolve({ ok: false, error: String(e && e.message || e) }); }\n' +
    '    });\n' +
    '  }).then(function (reply) {\n' +
    '    if (reply && reply.ok) {\n' +
    '      document.getElementById("lead").textContent = zh ? "配对完成。" : "Pairing complete.";\n' +
    '      setSt(T.connected, "ok");\n' +
    '      tickStatus(); setInterval(tickStatus, 2000);\n' +
    '      return;\n' +
    '    }\n' +
    '    var msg = reply && reply.error ? String(reply.error) : "";\n' +
    '    if (/Could not establish connection|Receiving end does not exist/i.test(msg)) showInstall();\n' +
    '    else { setSt(T.genericErr + (msg || (zh ? "未知错误" : "unknown error")), "bad"); }\n' +
    '  }).catch(function (e) {\n' +
    '    var m = String(e && e.message || e);\n' +
    '    if (m === "nonce") setSt(T.badLink, "bad");\n' +
    '    else if (m === "disabled") setSt(T.doorDisabled, "bad");\n' +
    '    else if (/Failed to fetch|NetworkError/i.test(m)) setSt(T.desktopGone, "bad");\n' +
    '    else setSt(T.genericErr + m, "bad");\n' +
    '  });\n' +
    '})();\n' +
    '</script>\n</body></html>'
}

module.exports = { EXTENSION_ID, TOKEN_NONCE_HEADER, NONCE_TTL_MS, MAX_LIVE_NONCES, connectPageHtml }
