/**
 * i18n-main: bilingual-page — every string below exists in a zh table and an en table in this
 * file; the page picks one by navigator.language (it is served to a browser, so the renderer
 * i18n runtime is not available here).
 * capture-endpoint/connect-page — the GET /connect handshake page (2026-12-04 redesign,
 * fixed extension id + loopback handshake; replaces the native-messaging bridge) plus the
 * GET /capture|/ explainer page for browser navigation (P1-1: a user opening
 * http://127.0.0.1:7790/capture in a browser used to get a bare 404 JSON).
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
 * only (no CORS headers, no preflight answer, Sec-Fetch-Site must be none|same-origin or
 * missing) and the nonce is single-use with a short TTL — a random web page or local
 * process without the nonce never learns the capture key.
 *
 * Pure Node: string builders + constants, unit-testable without electron.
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
  '#st.ok{background:#c9f2dd}#st.wait{background:#fdecc8}#st.warn{background:#fdecc8;color:#8a5a00}' +
  '#st.bad{background:#f8d3d0}' +
  '.muted{color:#666;font-size:14px}a{color:#0f9d8f}'

/** Shared zh/en detection used by both pages: Accept-Language (server side) or
 *  navigator.language (page script builds its own expression; kept here for reference). */
function isZhLang (lang) {
  return String(lang || '').toLowerCase().indexOf('zh') === 0
}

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
    '  doorDisabled: "插件连接服务未开启 — 请在 PickDone 设置的「连接」页开启。",\n' +
    '  desktopGone: "无法连接桌面端，请确认 PickDone 正在运行。",\n' +
    '  badLink: "连接链接无效或已过期 — 请在 PickDone 桌面端重新点「一键连接浏览器扩展」。",\n' +
    '  notDetected: "扩展未检测到",\n' +
    '  installTitle: "尚未检测到 PickDone 浏览器扩展。",\n' +
    '  installStep: "请先安装 PickDone 浏览器扩展，然后在 PickDone「设置 → 连接」重新点击「一键连接浏览器扩展」。",\n' +
    '  installManual: "（开发版可在浏览器扩展管理页开启开发者模式后加载 PickDone 扩展目录）",\n' +
    '  storeLink: "打开应用商店安装页",\n' +
    '  genericErr: "连接失败，请稍后重试或在桌面端重新发起连接。"\n' +
    '} : {\n' +
    '  lead: "Connecting the PickDone desktop app to your browser extension...",\n' +
    '  checking: "Connecting...",\n' +
    '  connected: "Connected",\n' +
    '  liveOk: "Connected - the extension is talking to PickDone.",\n' +
    '  liveWait: "Waiting for the extension to shake hands (click the PickDone toolbar icon)...",\n' +
    '  doorDisabled: "The extension service is off - enable it in PickDone Settings, Connections.",\n' +
    '  desktopGone: "The desktop app is unreachable - make sure PickDone is running.",\n' +
    '  badLink: "This connect link is invalid or expired - click the one-click connect button in the PickDone desktop app again.",\n' +
    '  notDetected: "Extension not detected",\n' +
    '  installTitle: "The PickDone browser extension was not detected.",\n' +
    '  installStep: "Install the PickDone browser extension first, then click one-click connect again in PickDone Settings, Connections.",\n' +
    '  installManual: "(For development builds, load the PickDone extension folder in developer mode via the browser extension page.)",\n' +
    '  storeLink: "Open the store listing to install",\n' +
    '  genericErr: "Connect failed. Please try again, or start the connection from the desktop app."\n' +
    '};\n' +
    'function setSt (text, cls) { var el = document.getElementById("st"); el.textContent = text; el.className = cls || "wait"; }\n' +
    'function setDetail (nodes) { var el = document.getElementById("detail"); el.textContent = ""; for (var i = 0; i < nodes.length; i++) el.appendChild(nodes[i]); }\n' +
    'function txt (t) { return document.createTextNode(t); }\n' +
    'function showInstall () {\n' +
    '  document.getElementById("lead").textContent = T.installTitle;\n' +
    '  // Not an error state: the extension simply is not installed yet — use the amber\n' +
    '  // "Extension not detected" chip instead of a red "Connecting..." one.\n' +
    '  setSt(T.notDetected, "warn");\n' +
    '  var nodes = [txt(T.installStep)];\n' +
    '  if (STORE_URL) { var a = document.createElement("a"); a.href = STORE_URL; a.textContent = T.storeLink; nodes.push(document.createElement("br")); nodes.push(a); }\n' +
    '  else { nodes.push(document.createElement("br")); nodes.push(txt(T.installManual)); }\n' +
    '  setDetail(nodes);\n' +
    '}\n' +
    '// Once the pairing message was accepted by the extension, the state is LATCHED:\n' +
    '// the live poll never degrades the chip back to "waiting for first handshake" after\n' +
    '// 60s of idling (lastAuthAt simply means "a key-authenticated request ran recently").\n' +
    'var connected = false;\n' +
    'function tickStatus () {\n' +
    '  fetch("/connect/status").then(function (r) { return r.json(); }).then(function (s) {\n' +
    '    if (!s.enabled) { setSt(T.doorDisabled, "bad"); return; }\n' +
    '    if (connected) { setSt(T.connected, "ok"); return; }\n' +
    '    var fresh = s.lastAuthAt && (Date.now() - s.lastAuthAt) < 60000;\n' +
    '    setSt(fresh ? T.liveOk : T.liveWait, fresh ? "ok" : "wait");\n' +
    '  }).catch(function () { if (!connected) setSt(T.desktopGone, "bad"); });\n' +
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
    '          resolve({ ok: false, error: "receiving-end-missing" });\n' +
    '          return;\n' +
    '        }\n' +
    '        chrome.runtime.sendMessage(EXTENSION_ID, { type: "pd-capture-connect", endpoint: tok.endpoint, key: tok.key }, function (reply) {\n' +
    '          if (chrome.runtime.lastError) resolve({ ok: false, error: "receiving-end-missing" });\n' +
    '          else resolve(reply);\n' +
    '        });\n' +
    '      } catch (e) { resolve({ ok: false, error: "receiving-end-missing" }); }\n' +
    '    });\n' +
    '  }).then(function (reply) {\n' +
    '    if (reply && reply.ok) {\n' +
    '      connected = true; // latch: never fall back to "waiting" later\n' +
    '      document.getElementById("lead").textContent = zh ? "配对完成。" : "Pairing complete.";\n' +
    '      setSt(T.connected, "ok");\n' +
    '      tickStatus(); setInterval(tickStatus, 2000);\n' +
    '      return;\n' +
    '    }\n' +
    '    // Never surface raw browser-internal exception strings: every non-ok reply is\n' +
    '    // either the known "extension missing" surface or a generic failure.\n' +
    '    var msg = reply && reply.error ? String(reply.error) : "";\n' +
    '    if (/receiving-end-missing|Could not establish connection|Receiving end does not exist/i.test(msg)) showInstall();\n' +
    '    else setSt(T.genericErr, "bad");\n' +
    '  }).catch(function (e) {\n' +
    '    var m = String(e && e.message || e);\n' +
    '    if (m === "nonce") setSt(T.badLink, "bad");\n' +
    '    else if (m === "disabled") setSt(T.doorDisabled, "bad");\n' +
    '    else if (/Failed to fetch|NetworkError/i.test(m)) setSt(T.desktopGone, "bad");\n' +
    '    else setSt(T.genericErr, "bad");\n' +
    '  });\n' +
    '})();\n' +
    '</script>\n</body></html>'
}

/**
 * Build the explainer page served for BROWSER NAVIGATION on GET /capture and GET /
 * (Accept header includes text/html). Says what this local endpoint is, points users at
 * the one-click connect button, and shows a live enabled/disabled badge (polled from
 * /connect/status — never any secret). Non-HTML clients keep the original JSON answers.
 */
function captureInfoPageHtml ({ enabled = false, port = null } = {}) {
  const zh = {
    pageTitle: 'PickDone 本地插件接口',
    h1: 'PickDone 本地插件接口',
    body: '这是 PickDone 桌面端的本地插件接口，仅供浏览器扩展和 VS Code 插件使用。如需连接浏览器扩展，请在 PickDone「设置 → 连接」点击「一键连接浏览器扩展」。',
    enabledLabel: '服务已开启',
    disabledLabel: '服务未开启',
    gone: '无法连接桌面端，请确认 PickDone 正在运行。'
  }
  const en = {
    pageTitle: 'PickDone local extension endpoint',
    h1: 'PickDone local extension endpoint',
    body: 'This is the local extension endpoint of the PickDone desktop app, reserved for the browser extension and the VS Code extension. To connect the browser extension, open PickDone Settings -> Connections and click "One-click connect browser extension".',
    enabledLabel: 'Service on',
    disabledLabel: 'Service off',
    gone: 'The desktop app is unreachable - make sure PickDone is running.'
  }
  const initial = enabled ? zh.enabledLabel : zh.disabledLabel
  const initialCls = enabled ? 'ok' : 'warn'
  return '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + zh.pageTitle + ' / ' + en.pageTitle + '</title>\n' +
    '<style>' + CSS + '</style></head><body>\n' +
    '<h1>' + zh.h1 + '</h1>\n' +
    '<p>' + zh.body + '</p>\n' +
    '<p>' + en.body + '</p>\n' +
    '<p><span id="st" class="' + initialCls + '">' + initial + '</span></p>\n' +
    '<script>\n' +
    'var port = ' + JSON.stringify(port == null ? null : Number(port)) + ';\n' +
    'var zh = ' + JSON.stringify(zh) + ';\n' +
    'var en = ' + JSON.stringify(en) + ';\n' +
    'var T = (navigator.language || "").toLowerCase().indexOf("zh") === 0 ? zh : en;\n' +
    'function setSt (text, cls) { var el = document.getElementById("st"); el.textContent = text; el.className = cls; }\n' +
    'function tick () {\n' +
    '  fetch("/connect/status").then(function (r) { return r.json(); }).then(function (s) {\n' +
    '    setSt(s.enabled ? T.enabledLabel : T.disabledLabel, s.enabled ? "ok" : "warn");\n' +
    '  }).catch(function () { setSt(T.gone, "bad"); });\n' +
    '}\n' +
    'tick(); setInterval(tick, 2000);\n' +
    '</script>\n</body></html>'
}

module.exports = { EXTENSION_ID, TOKEN_NONCE_HEADER, NONCE_TTL_MS, MAX_LIVE_NONCES, connectPageHtml, captureInfoPageHtml, isZhLang }
