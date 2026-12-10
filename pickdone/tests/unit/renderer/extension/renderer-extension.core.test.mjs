// Consolidated unit suite (renderer/extension, 7 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import { uriListFromDataTransfer as __u0_uriListFromDataTransfer, captureUrlPayload as __u0_captureUrlPayload, captureUrlThroughBus as __u0_captureUrlThroughBus } from "../../../../renderer/js/utils/captureDrop.js"
import { normalizeUrl as __u0_normalizeUrl, fingerprint as __u0_fingerprint } from "../../../../extension/shared/capture-url.js"
import { normalizeUrl as __u1_normalizeUrl, fingerprint as __u1_fingerprint } from "../../../../extension/shared/capture-url.js"
import { createDeliver as __u2_createDeliver, KEY_HEADER as __u2_KEY_HEADER, DEFAULT_DELIVER_ENDPOINT as __u2_DEFAULT_DELIVER_ENDPOINT } from "../../../../extension/shared/deliver.js"
import { DEFAULT_CAPTURE_ENDPOINT as __u2_DEFAULT_CAPTURE_ENDPOINT } from "../../../../extension/shared/endpoint-contract.js"
import { classifyDoorProbe as __u3_classifyDoorProbe, DOOR_HEADER as __u3_DOOR_HEADER, PORT_HEADER as __u3_PORT_HEADER } from "../../../../extension/shared/door-probe.js"
import { DEFAULT_CAPTURE_ENDPOINT as __u4_DEFAULT_CAPTURE_ENDPOINT, validateCaptureEndpoint as __u4_validateCaptureEndpoint } from "../../../../extension/shared/endpoint-contract.js"
import { createQueue as __u5_createQueue } from "../../../../extension/shared/queue.js"
import { createQueue as __u6_createQueue, BACKOFF_MS as __u6_BACKOFF_MS } from "../../../../extension/shared/queue.js"

describe("capture-drop", () => {
  const uriListFromDataTransfer = __u0_uriListFromDataTransfer
  const captureUrlPayload = __u0_captureUrlPayload
  const normalizeUrl = __u0_normalizeUrl
  const fingerprint = __u0_fingerprint
  test('uriListFromDataTransfer: picks the first URL line, skips comments, rejects non-http', () => {
    const get = k => k === 'text/uri-list' ? '# comment\nhttps://example.com/a?utm_source=x' : ''
    assert.equal(uriListFromDataTransfer(['text/uri-list'], get), 'https://example.com/a?utm_source=x')
    assert.equal(uriListFromDataTransfer(['text/plain'], () => 'https://example.com'), null)
    const file = ['text/uri-list', () => 'file:///C:/x.txt']
    assert.equal(uriListFromDataTransfer(file[0], file[1]), null)
  })

  test('captureUrlPayload mirrors the door grammar: content=canonical, sourceUrl, dedupeFingerprint in family', async () => {
    const p = await captureUrlPayload('https://www.youtube.com/watch?v=abc&utm_source=x&t=90')
    assert.equal(p.content, 'https://www.youtube.com/watch?v=abc&t=90')
    assert.equal(p.sourceUrl, p.content)
    assert.ok(/^[A-Za-z0-9._:\-/@+#]{1,256}$/.test(p.dedupeFingerprint), 'fingerprint must pass the door family regex')
    const expected = await fingerprint(normalizeUrl('https://www.youtube.com/watch?v=abc&utm_source=x&t=90').canonicalUri)
    assert.equal(p.dedupeFingerprint, expected, 'payload fingerprint must equal the shipped pure function output')
  })

  test('captureUrlPayload rejects garbage', async () => {
    await assert.rejects(() => captureUrlPayload('not a url'))
  })

  test('captureUrlThroughBus commits meta.put dedupe index (never internal capture.ingest) and dedupes repeat drops', async () => {
    const meta = new Map()
    const calls = []
    const commitCommand = async (entity, verb, payload) => {
      calls.push([entity, verb, payload])
      if (entity === 'source' && verb === 'put') return 'src_1'
      if (entity === 'meta' && verb === 'put') meta.set(payload[0], payload[1])
      return 'ok'
    }
    const getMeta = async k => meta.get(k) || null
    const payload = await captureUrlPayload('https://example.com/drop-test?utm_source=x')

    const r1 = await __u0_captureUrlThroughBus({ commitCommand, getMeta, payload })
    assert.equal(r1.duplicate, false)
    assert.ok(r1.taskId.startsWith('cap-'))
    assert.ok(!calls.some(([e, v]) => e === 'capture' && v === 'ingest'), 'renderer must not call internal capture.ingest')
    assert.ok(calls.some(([e, v]) => e === 'meta' && v === 'put'), 'dedupe index must persist via meta.put')

    const beforeCount = calls.length
    const r2 = await __u0_captureUrlThroughBus({ commitCommand, getMeta, payload })
    assert.equal(r2.duplicate, true)
    assert.equal(r2.taskId, r1.taskId)
    assert.equal(calls.length, beforeCount, 'repeat drop must short-circuit without re-writing')
  })
})

describe("capture-url", () => {
  const normalizeUrl = __u1_normalizeUrl
  const fingerprint = __u1_fingerprint
  test('strips fragments and utm_* tracking params', () => {
    const { canonicalUri } = normalizeUrl(
      'https://example.com/page?utm_source=x&utm_medium=y&id=7#section-2'
    );
    assert.equal(canonicalUri, 'https://example.com/page?id=7');
  });

  test('keeps non-tracking params and ordering', () => {
    const { canonicalUri } = normalizeUrl('https://example.com/a?b=2&a=1&utm_campaign=z');
    assert.equal(canonicalUri, 'https://example.com/a?a=1&b=2');
  });

  test('extracts YouTube video id from watch url, drops noise, keeps t', () => {
    const r = normalizeUrl(
      'https://www.youtube.com/watch?utm_source=share&v=dQw4w9WgXcQ&t=1m30s&list=PLxyz'
    );
    assert.equal(r.videoId, 'dQw4w9WgXcQ');
    assert.equal(r.tSeconds, 90);
    assert.equal(r.canonicalUri, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90');
  });

  test('extracts YouTube video id from youtu.be short link', () => {
    const r = normalizeUrl('https://youtu.be/dQw4w9WgXcQ?si=abc&t=45');
    assert.equal(r.videoId, 'dQw4w9WgXcQ');
    assert.equal(r.tSeconds, 45);
    assert.equal(r.canonicalUri, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=45');
  });

  test('parses t in seconds form and ignores empty t', () => {
    assert.equal(normalizeUrl('https://youtu.be/abc?t=200').tSeconds, 200);
    assert.equal(normalizeUrl('https://youtu.be/abc?t=').tSeconds, null);
  });

  test('non-youtube url passes through normalized only', () => {
    const r = normalizeUrl('https://docs.example.com/guide?utm_term=q#top');
    assert.equal(r.videoId, null);
    assert.equal(r.tSeconds, null);
    assert.equal(r.canonicalUri, 'https://docs.example.com/guide');
  });

  test('fingerprint is sha-256 hex of canonical uri (deterministic, differs per url)', async () => {
    const a = await fingerprint('https://example.com/page');
    const b = await fingerprint('https://example.com/page');
    const c = await fingerprint('https://example.com/other');
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.match(a, /^[0-9a-f]{64}$/);
    // Known SHA-256 of "https://example.com/page"
    assert.equal(
      a,
      '3641c5f2274c5471278ab5bf1df6d1858d8aa392d85c51301abed2122a3c634f'
    );
  });
})

describe("deliver", () => {
  const createDeliver = __u2_createDeliver
  const KEY_HEADER = __u2_KEY_HEADER
  const DEFAULT_DELIVER_ENDPOINT = __u2_DEFAULT_DELIVER_ENDPOINT
  const DEFAULT_CAPTURE_ENDPOINT = __u2_DEFAULT_CAPTURE_ENDPOINT
  function stubFetch (capture) {
    return async (url, init) => {
      capture.push({ url, init })
      return { ok: true, status: 201 }
    }
  }

  test('deliver: default endpoint is the desktop contract URL', () => {
    assert.equal(DEFAULT_DELIVER_ENDPOINT, 'http://127.0.0.1:7789/capture')
    assert.equal(DEFAULT_DELIVER_ENDPOINT, DEFAULT_CAPTURE_ENDPOINT)
  })

  test('deliver: posts JSON to the endpoint with the X-PickDone-Key header from storage', async () => {
    const calls = []
    const deliver = createDeliver({
      getEndpoint: async () => 'http://127.0.0.1:7789/capture',
      getKey: async () => 'secret-48-hex',
      fetchImpl: stubFetch(calls)
    })
    await deliver({ content: 'hello' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'http://127.0.0.1:7789/capture')
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.headers[KEY_HEADER], 'secret-48-hex')
    assert.deepEqual(JSON.parse(calls[0].init.body), { content: 'hello' })
  })

  test('deliver: no key stored → request still goes out WITHOUT the handshake header', async () => {
    const calls = []
    const deliver = createDeliver({
      getEndpoint: async () => DEFAULT_DELIVER_ENDPOINT,
      getKey: async () => '',
      fetchImpl: stubFetch(calls)
    })
    await deliver({ content: 'x' })
    assert.ok(!(KEY_HEADER in calls[0].init.headers))
  })

  test('deliver: non-ok response throws (queue records the failure and backs off)', async () => {
    const deliver = createDeliver({
      getEndpoint: async () => DEFAULT_DELIVER_ENDPOINT,
      getKey: async () => 'k',
      fetchImpl: async () => ({ ok: false, status: 503 })
    })
    await assert.rejects(() => deliver({ content: 'x' }), /HTTP 503/)
  })
})

describe("door-probe", () => {
  const classifyDoorProbe = __u3_classifyDoorProbe
  const DOOR_HEADER = __u3_DOOR_HEADER
  const PORT_HEADER = __u3_PORT_HEADER
  test('unreachable: connection refused/absent desktop is a visible error with start-PickDone guidance', () => {
    const r = classifyDoorProbe({ endpoint: 'http://127.0.0.1:7789/capture', error: new TypeError('fetch failed') })
    assert.equal(r.state, 'unreachable')
    assert.match(r.message, /not reachable/i)
    assert.match(r.message, /PickDone/i)
    assert.equal(r.bad, true)
  })

  test('foreign: an HTTP answer without the PickDone door header means the port is held by another program', () => {
    const r = classifyDoorProbe({ endpoint: 'http://127.0.0.1:7789/capture', status: 404, headers: {} })
    assert.equal(r.state, 'foreign')
    assert.match(r.message, /occupied by another program/i)
    assert.match(r.message, /7789/)
    assert.match(r.message, /Settings/i) // retry guidance points at the desktop settings
    assert.equal(r.bad, true)
  })

  test('port-moved: the real door answering on a different port is surfaced with the actual port', () => {
    const r = classifyDoorProbe({ endpoint: 'http://127.0.0.1:7789/capture', status: 401, headers: { [DOOR_HEADER]: '1', [PORT_HEADER]: '7791' } })
    assert.equal(r.state, 'port-moved')
    assert.match(r.message, /7791/)
    assert.match(r.message, /7789/)
    assert.equal(r.bad, true)
  })

  test('ok: the door header on the configured port means the delivery path is live', () => {
    const r = classifyDoorProbe({ endpoint: 'http://127.0.0.1:7789/capture', status: 401, headers: { [DOOR_HEADER]: '1', [PORT_HEADER]: '7789' } })
    assert.equal(r.state, 'ok')
    assert.equal(r.bad, false)
    assert.match(r.message, /connected/i)
  })

  test('ok even when the door header carries no port (older desktop): identity header alone is trusted', () => {
    const r = classifyDoorProbe({ endpoint: 'http://127.0.0.1:7789/capture', status: 401, headers: { [DOOR_HEADER]: '1' } })
    assert.equal(r.state, 'ok')
  })
})

describe("endpoint-config", () => {
  const DEFAULT_CAPTURE_ENDPOINT = __u4_DEFAULT_CAPTURE_ENDPOINT
  const validateCaptureEndpoint = __u4_validateCaptureEndpoint
  test('capture override only accepts explicit loopback endpoints and an exact /capture path', () => {
    assert.equal(DEFAULT_CAPTURE_ENDPOINT, 'http://127.0.0.1:7789/capture')
    assert.equal(validateCaptureEndpoint(DEFAULT_CAPTURE_ENDPOINT), DEFAULT_CAPTURE_ENDPOINT)
    assert.equal(validateCaptureEndpoint('http://localhost:7790/capture'), 'http://localhost:7790/capture')
    for (const unsafe of [
      '', 'http://127.0.0.1/capture', 'http://127.0.0.1:0/capture',
      'http://192.168.1.4:7790/capture', 'http://127.0.0.1.evil.example:7790/capture',
      'https://127.0.0.1:7790/capture', 'file:///capture',
      'http://127.0.0.1:7790/other', 'http://127.0.0.1:7790/capture?token=x',
      'http://user:pass@127.0.0.1:7790/capture',
      'http://[::1]:7790/capture'
    ]) {
      assert.throws(() => validateCaptureEndpoint(unsafe), undefined, unsafe)
    }
  })
})

describe("queue.manual-retry", () => {
  const createQueue = __u5_createQueue
  function fixture () {
    const values = {}
    const storage = {
      get: async key => ({ [key]: values[key] }),
      set: async obj => { Object.assign(values, obj) }
    }
    let fail = true
    const delivered = []
    const queue = createQueue({
      storage,
      alarms: null,
      now: () => 2000,
      deliver: async payload => {
        if (fail) throw new Error('desktop capture port is not available')
        delivered.push(payload)
      }
    })
    return { queue, delivered, makeHealthy: () => { fail = false } }
  }
  test('manual Retry bypasses backoff but an automatic retry stays deferred', async () => {
    const { queue, delivered, makeHealthy } = fixture()
    await queue.enqueue({ canonicalUri: 'https://example.org/one', payload: { title: 'one' } })
    let state = await queue.flush()
    assert.equal(state.pending, 1)
    assert.equal((await queue.load())[0].attempts, 1)
    makeHealthy()
    state = await queue.flush()
    assert.equal(state.pending, 1)
    assert.equal(delivered.length, 0, 'automatic retry must not bypass backoff')
    state = await queue.flush({ force: true })
    assert.equal(state.sent.length, 1)
    assert.equal(state.pending, 0)
    assert.equal((await queue.load()).length, 0)
  })
  test('manual Retry can recover a permanently failed item after endpoint repair', async () => {
    const { queue, delivered, makeHealthy } = fixture()
    await queue.enqueue({ canonicalUri: 'https://example.org/two', payload: { title: 'two' } })
    for (let i = 0; i < 4; i++) await queue.flush({ force: true })
    assert.equal((await queue.load())[0].status, 'failed')
    makeHealthy()
    const result = await queue.flush({ force: true })
    assert.equal(result.sent.length, 1)
    assert.equal(result.pending, 0)
    assert.equal(delivered.length, 1)
  })
})

describe("queue", () => {
  const createQueue = __u6_createQueue
  const BACKOFF_MS = __u6_BACKOFF_MS
  function makeStorage(initial = {}) {
    const data = { ...initial };
    return {
      data,
      async get(key) {
        return { [key]: data[key] };
      },
      async set(obj) {
        Object.assign(data, obj);
      },
    };
  }

  const ENTRY = { payload: { text: 'hello' }, canonicalUri: 'https://example.com/a' };

  test('constants: backoff is 1m / 5m / 30m', () => {
    assert.deepEqual(BACKOFF_MS, [60_000, 300_000, 1_800_000]);
  });

  test('enqueue stores a queued entry in chrome.storage.local', async () => {
    const storage = makeStorage();
    const q = createQueue({ storage, alarms: null, deliver: async () => {} });
    const entry = await q.enqueue(ENTRY);
    assert.equal(entry.status, 'queued');
    const stored = storage.data.pdCaptureQueue;
    assert.equal(stored.length, 1);
    assert.equal(stored[0].canonicalUri, ENTRY.canonicalUri);
  });

  test('failed delivery keeps the entry with status queued and never reports success', async () => {
    const storage = makeStorage();
    let calls = 0;
    const q = createQueue({
      storage,
      alarms: null,
      deliver: async () => {
        calls += 1;
        throw new Error('endpoint down');
      },
    });
    await q.enqueue(ENTRY);
    const result = await q.flush();
    assert.equal(calls, 1);
    assert.equal(result.sent.length, 0);
    const stored = storage.data.pdCaptureQueue;
    assert.equal(stored.length, 1, 'entry must be retained after failure');
    assert.equal(stored[0].status, 'queued');
    assert.equal(stored[0].attempts, 1);
  });

  test('successful delivery marks the entry sent and removes it from the queue', async () => {
    const storage = makeStorage();
    const delivered = [];
    const q = createQueue({
      storage,
      alarms: null,
      deliver: async (payload) => {
        delivered.push(payload);
      },
    });
    await q.enqueue(ENTRY);
    const result = await q.flush();
    assert.deepEqual(delivered, [ENTRY.payload]);
    assert.equal(result.sent.length, 1);
    assert.deepEqual(storage.data.pdCaptureQueue, []);
  });

  test('backoff schedule: nextAttemptAt advances 1m then 5m then 30m via injected alarms', async () => {
    const storage = makeStorage();
    const created = [];
    const alarms = { create: (name, info) => created.push(info) };
    const now = 1_000_000;
    let t = now;
    const q = createQueue({
      storage,
      alarms,
      now: () => t,
      deliver: async () => {
        throw new Error('down');
      },
    });
    await q.enqueue(ENTRY);
    await q.flush();
    let stored = storage.data.pdCaptureQueue;
    assert.equal(stored[0].attempts, 1);
    assert.equal(stored[0].nextAttemptAt, now + 60_000);
    assert.deepEqual(created, [{ delayInMinutes: 1 }]);

    t = now + 60_000;
    await q.flush();
    stored = storage.data.pdCaptureQueue;
    assert.equal(stored[0].attempts, 2);
    assert.equal(stored[0].nextAttemptAt, now + 60_000 + 300_000);
    assert.deepEqual(created[1], { delayInMinutes: 5 });

    t = now + 360_000;
    await q.flush();
    stored = storage.data.pdCaptureQueue;
    assert.equal(stored[0].attempts, 3);
    assert.equal(stored[0].nextAttemptAt, now + 360_000 + 1_800_000);
    assert.deepEqual(created[2], { delayInMinutes: 30 });
  });

  test('entry before its nextAttemptAt is not retried on an unrelated flush', async () => {
    const storage = makeStorage();
    let t = 0;
    let calls = 0;
    const q = createQueue({
      storage,
      alarms: null,
      now: () => t,
      deliver: async () => {
        calls += 1;
        throw new Error('down');
      },
    });
    await q.enqueue(ENTRY);
    await q.flush();
    t = 30_000; // still before 1m backoff
    await q.flush();
    assert.equal(calls, 1, 'must not retry before backoff elapses');
  });

  test('after exhausting backoff the entry is marked failed but retained, never deleted silently', async () => {
    const storage = makeStorage();
    let t = Number.MAX_SAFE_INTEGER / 2;
    const q = createQueue({
      storage,
      alarms: null,
      now: () => t,
      deliver: async () => {
        throw new Error('down');
      },
    });
    await q.enqueue(ENTRY);
    for (let i = 0; i < 4; i++) {
      await q.flush();
      t += 3_600_000; // advance past the backoff window each round
    }
    const stored = storage.data.pdCaptureQueue;
    assert.equal(stored.length, 1);
    assert.equal(stored[0].status, 'failed');
    assert.equal(stored[0].attempts, 4);
  });

  test('enqueue deduplicates by fingerprint', async () => {
    const storage = makeStorage();
    const q = createQueue({ storage, alarms: null, deliver: async () => {} });
    await q.enqueue(ENTRY);
    await q.enqueue({ ...ENTRY, payload: { text: 'same url, different text' } });
    assert.equal(storage.data.pdCaptureQueue.length, 1);
  });


  test('service worker restart preserves offline entries and reconnect delivers once', async () => {
    const storage = makeStorage();
    let now = 1_000_000;
    let online = false;
    let deliveries = 0;
    const makeQueue = () => createQueue({
      storage,
      alarms: null,
      now: () => now,
      deliver: async () => {
        if (!online) throw new Error('desktop offline');
        deliveries += 1;
      },
    });

    const firstWorker = makeQueue();
    await firstWorker.enqueue(ENTRY);
    await firstWorker.flush();
    assert.equal(storage.data.pdCaptureQueue[0].attempts, 1);

    // A new queue instance models an MV3 worker process restarted from persistent storage.
    const restartedWorker = makeQueue();
    assert.equal((await restartedWorker.load()).length, 1);
    await restartedWorker.enqueue(ENTRY);
    assert.equal((await restartedWorker.load()).length, 1, 'same fingerprint is not enqueued twice');

    online = true;
    now += BACKOFF_MS[0];
    const result = await restartedWorker.flush();
    assert.equal(result.sent.length, 1);
    assert.equal(deliveries, 1);
    assert.deepEqual(storage.data.pdCaptureQueue, []);
  });
})
