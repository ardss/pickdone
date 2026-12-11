/**
 * [capture-endpoint] The pure HTML builders in capture-endpoint/connect-page.js.
 *
 * Both pages are self-contained string builders served by the capture door; the server
 * tests (tests/integration/main/extension-bridge/connect-door-routes.test.mjs) exercise
 * them over real HTTP, but only reach captureInfoPageHtml with enabled=true and a live
 * port. Everything here is pure: the full /connect handshake page builder, the zh/en
 * language sniff, the disabled-door and null-port sides of the explainer page, and the
 * exported constants (the extension id is FIXED by the manifest key — a changed id would
 * silently break chrome.runtime.sendMessage addressing).
 *
 * Run: node --test tests/unit/main/capture-endpoint/connect-page.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'

import {
  EXTENSION_ID,
  TOKEN_NONCE_HEADER,
  NONCE_TTL_MS,
  MAX_LIVE_NONCES,
  connectPageHtml,
  captureInfoPageHtml,
  isZhLang
} from '../../../../src/main/capture-endpoint/connect-page.js'

test('exported constants pin the handshake surface (fixed extension id, header name, short nonce TTL, bounded nonce map)', () => {
  // sha256[:32] mapped 0-15 -> a-p: 32 chars, hex-decimal letters only
  assert.match(EXTENSION_ID, /^[a-p]{32}$/, 'the extension id is the manifest-key derived a-p form')
  assert.equal(TOKEN_NONCE_HEADER, 'X-PickDone-Connect-Nonce')
  assert.equal(NONCE_TTL_MS, 10 * 60 * 1000, 'the nonce lives minutes, not hours')
  assert.equal(MAX_LIVE_NONCES, 20, 'a stuck desktop UI cannot grow the live-nonce map unbounded')
})

test('isZhLang: zh-prefixed tags are zh, everything else (including empty/null) is en', () => {
  assert.equal(isZhLang('zh'), true)
  assert.equal(isZhLang('zh-CN'), true)
  assert.equal(isZhLang('ZH-tw'), true, 'case-insensitive: server Accept-Language may arrive capitalized')
  assert.equal(isZhLang('en-US'), false)
  assert.equal(isZhLang('en'), false)
  assert.equal(isZhLang('fr-FR'), false)
  assert.equal(isZhLang(''), false)
  assert.equal(isZhLang(null), false)
  assert.equal(isZhLang(undefined), false)
  // a language merely containing "zh" (e.g. "en-zh-locale") must not flip to zh
  assert.equal(isZhLang('en-zh-x'), false)
})

test('connectPageHtml: self-contained bilingual handshake page with the fixed extension id', () => {
  const html = connectPageHtml()
  // bilingual by construction: both tables ship in every page, navigator.language picks one
  assert.ok(html.includes('一键连接浏览器扩展'), 'the zh table is embedded')
  assert.ok(html.includes('one-click connect'), 'the en table is embedded')
  assert.ok(html.includes('<!doctype html>'))
  assert.ok(html.includes('<html lang="zh-CN">'))
  assert.ok(html.includes(EXTENSION_ID), 'the fixed extension id is embedded for chrome.runtime.sendMessage')
  assert.ok(html.includes('"hkddfoofkbeamikengmnfpalffdkdpcd"'), 'the id travels as a JSON string literal')
  // the handshake flow: nonce echo header (lowercased in the page script), token fetch, status poll
  assert.ok(html.includes('"x-pickdone-connect-nonce"'), 'the page echoes the nonce in the header /connect/token gates on')
  assert.ok(html.includes('/connect/token'))
  assert.ok(html.includes('/connect/status'))
  assert.ok(html.includes('pd-capture-connect'), 'the message type the extension listens for')
  assert.ok(html.includes('403') && html.includes('503'), 'the page maps nonce-expiry (403) and kill-switch (503) to their own copy')
  // no external assets: the page must render offline without any third-party fetch
  assert.doesNotMatch(html, /(src|href)=["']https?:\/\//, 'no external script/link assets')
  assert.ok(html.includes('var STORE_URL = "";'), 'the store listing stays empty until the extension is published')
  // latched connected state: the 60s idle poll never degrades the chip back to waiting
  assert.ok(html.includes('var connected = false;'))
  assert.ok(html.includes('connected = true;'))
  assert.ok(html.includes('setInterval(tickStatus, 2000)'))
})

test('connectPageHtml({ extensionId }) swaps the embedded id without touching the flow', () => {
  const custom = 'abcdefghijklmnopabcdefghijklmnop'
  const html = connectPageHtml({ extensionId: custom })
  assert.ok(html.includes('"' + custom + '"'), 'the custom id is embedded as JSON')
  assert.ok(!html.includes(EXTENSION_ID), 'the default id is fully replaced')
  assert.ok(html.includes('/connect/token'), 'the flow markup is unchanged')
})

test('captureInfoPageHtml: enabled door renders the on-badge with a live port', () => {
  const html = captureInfoPageHtml({ enabled: true, port: 7790 })
  assert.ok(html.includes('<span id="st" class="ok">服务已开启</span>'), 'enabled badge: zh label in the ok chip')
  assert.ok(html.includes('服务未开启'), 'the disabled label is still embedded for the poll to flip to')
  assert.ok(html.includes('Service on'), 'the en table ships too')
  assert.ok(html.includes('var port = 7790;'), 'the live port is embedded as a number')
  assert.ok(html.includes('/connect/status'), 'the badge polls the status endpoint')
})

test('captureInfoPageHtml: disabled door renders the warn badge and never a port', () => {
  const html = captureInfoPageHtml({ enabled: false, port: null })
  assert.ok(html.includes('<span id="st" class="warn">服务未开启</span>'), 'disabled badge: warn chip')
  assert.ok(html.includes('var port = null;'), 'a null port is embedded as null, not 0 or NaN')
  assert.ok(html.includes('Service off'))
})

test('captureInfoPageHtml coerces a stringy port to Number (JSON.stringify(port == null ? null : Number(port)))', () => {
  const html = captureInfoPageHtml({ port: '7791' })
  assert.ok(html.includes('var port = 7791;'), 'a string port arrives as a number literal')
  assert.ok(!html.includes('var port = "7791"'), 'never as a string literal')
})

test('both pages share the inline stylesheet and the status-chip contract (#st classes)', () => {
  for (const html of [connectPageHtml(), captureInfoPageHtml({ enabled: true })]) {
    assert.ok(html.includes('#st.ok'), 'the ok chip class exists')
    assert.ok(html.includes('#st.warn'), 'the warn chip class exists')
    assert.ok(html.includes('#st.bad'), 'the bad chip class exists')
    assert.ok(html.includes('function setSt'), 'the chip setter is embedded')
  }
})
