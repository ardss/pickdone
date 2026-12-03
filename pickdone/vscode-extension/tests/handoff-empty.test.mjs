// "Show Task Handoff" empty/off branch: Work episodes are DEFAULT-OFF in the desktop
// app, so GET /handoff legitimately answers with an empty episode list. The command must
// fail honestly with a clear message (interpretHandoff -> ok:false) instead of opening an
// empty document or throwing.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { interpretHandoff } = require('../lib.js')

describe('interpretHandoff — empty/off WorkEpisode branch', () => {
  it('reports an honest empty state when the desktop answers zero episodes (feature off or none recorded)', () => {
    const h = {
      text: '# Handoff\nTask: my task [cap-123]\nEpisodes: no episodes recorded.',
      json: { task: { id: 'cap-123', title: 'my task' }, episodes: [], sources: [] }
    }
    const r = interpretHandoff(h, 'cap-123')
    assert.equal(r.ok, false)
    assert.match(r.message, /no work episodes recorded/i)
    assert.match(r.message, /cap-123/)
    assert.match(r.message, /off by default/i)
    assert.match(r.message, /enable work episodes/i)
  })

  it('treats a response without json.episodes as empty (older desktop shapes never pass silently)', () => {
    const r = interpretHandoff({ text: '# Handoff\nEpisodes: no episodes recorded.' }, 'task-9')
    assert.equal(r.ok, false)
    assert.match(r.message, /no work episodes recorded/i)
  })

  it('reports unavailable (not empty) when the desktop answers nothing useful', () => {
    for (const bad of [null, undefined, 42, {}, { text: 123 }]) {
      const r = interpretHandoff(bad, 'cap-x')
      assert.equal(r.ok, false, `expected ok:false for ${JSON.stringify(bad)}`)
      assert.match(r.message, /handoff unavailable/i)
    }
  })

  it('passes the handoff text through unchanged when episodes exist', () => {
    const h = {
      text: '# Handoff\nTask: real work [t1]\nEpisodes:\n- [2026-12-01T10:00:00Z] (human)',
      json: {
        task: { id: 't1', title: 'real work' },
        episodes: [{ startedAt: '2026-12-01T10:00:00Z', role: 'human', goal: 'g', outcome: 'o', nextAction: 'n' }],
        sources: []
      }
    }
    const r = interpretHandoff(h, 't1')
    assert.deepEqual(r, { ok: true, text: h.text })
  })

  it('does not throw for any input shape', () => {
    assert.doesNotThrow(() => interpretHandoff(null))
    assert.doesNotThrow(() => interpretHandoff(undefined, ''))
    assert.doesNotThrow(() => interpretHandoff({ json: { episodes: 'nope' } }, 't'))
  })
})
