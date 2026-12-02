/* global chrome */
// PickDone Capture — MV3 service worker.
// Captures the active tab URL via the popup or context menu (activeTab), normalizes it,
// and queues it in chrome.storage.local. Delivery to the PickDone desktop app
// is retried with 1m/5m/30m backoff; entries are never dropped on failure.

import { normalizeUrl, fingerprint } from './shared/capture-url.js';
import { createQueue } from './shared/queue.js';
import { DEFAULT_CAPTURE_ENDPOINT, validateCaptureEndpoint } from './shared/endpoint-contract.js';
import { createDeliver } from './shared/deliver.js';

const deliver = createDeliver({
  getEndpoint: async () => {
    const got = await chrome.storage.local.get('pdCaptureEndpoint');
    return validateCaptureEndpoint(got.pdCaptureEndpoint || DEFAULT_CAPTURE_ENDPOINT);
  },
  // The access key the user pasted in the popup — sent as the X-PickDone-Key handshake.
  getKey: async () => {
    const got = await chrome.storage.local.get('pdCaptureKey');
    return got.pdCaptureKey || '';
  },
});

const queue = createQueue({
  storage: chrome.storage.local,
  alarms: chrome.alarms || null,
  deliver,
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'pd-capture-page',
      title: 'Capture page to PickDone',
      contexts: ['page', 'selection'],
    });
  });
  queue.flush().catch(() => {});
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === 'pd-ext-queue-retry') queue.flush().catch(() => {});
});

// Unified capture path: normalize -> fingerprint -> enqueue -> flush.
// Both the popup quick-capture form and the context menu (plus test messages) land here.
async function capturePageUrl (rawUrl, title = '', selection = '', note = '') {
  const parsed = new URL(rawUrl);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only http:// and https:// pages can be captured');
  const { canonicalUri } = normalizeUrl(rawUrl);
  const fp = await fingerprint(canonicalUri);
  const cleanTitle = String(title || '').trim();
  const cleanSelection = String(selection || '').trim();
  const cleanNote = String(note || '').trim();
  const baseContent = cleanSelection || cleanTitle || canonicalUri;
  const content = (cleanNote ? `${baseContent}\n${cleanNote}` : baseContent).slice(0, 5000);
  const sourceTitle = cleanTitle.slice(0, 500);

  // Server contract (capture-endpoint/server):
  // { content, dedupeFingerprint?, sourceUrl?, sourceTitle? }
  const entry = await queue.enqueue({
    payload: {
      content,
      dedupeFingerprint: fp,
      sourceUrl: canonicalUri,
      ...(sourceTitle ? { sourceTitle } : {}),
    },
    canonicalUri,
    fingerprint: fp,
    title: cleanTitle || baseContent,
  });
  const flushResult = await queue.flush();
  const delivered = flushResult.sent.includes(entry.id);
  return {
    canonicalUri,
    fp,
    delivered,
    pending: flushResult.pending,
    failedIds: flushResult.failedIds,
    lastStatus: flushResult.lastStatus,
    lastCode: flushResult.lastCode,
    lastError: flushResult.lastError,
    locked: flushResult.locked,
  };
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'pd-capture-page') return;
  try {
    await capturePageUrl(info.pageUrl, tab?.title || info.tab?.title || '', info.selectionText || '');
  } catch {
    // Non-http(s) pages (e.g. chrome://) are safely ignored on context-menu click.
  }
});

chrome.runtime.onStartup.addListener(() => {
  queue.flush().catch(() => {}); // drain entries queued while PickDone was closed
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'pd-capture-page') {
    capturePageUrl(msg.url, msg.title || '', msg.selection || '', msg.note || '')
      .then(sendResponse)
      .catch((e) => sendResponse({ error: String(e?.message || e) }));
    return true;
  }
  if (msg?.type === 'pd-queue-flush') {
    queue.flush({ force: msg.force === true })
      .then(sendResponse)
      .catch((e) => sendResponse({ error: String(e?.message || e) }));
    return true;
  }
  if (msg?.type === 'pd-queue-list') {
    queue.load()
      .then((entries) => sendResponse({ entries }))
      .catch((e) => sendResponse({ entries: [], error: String(e?.message || e) }));
    return true;
  }
  return false;
});
