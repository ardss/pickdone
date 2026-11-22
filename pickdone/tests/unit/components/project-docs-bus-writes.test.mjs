/**
 * W78-F2: ProjectDocs live autosave must ride the command bus.
 *
 * Before the fix the debounced autosave called window.todoAPI.dbCall('setMeta', ...)
 * directly, while the categoryProjectMeta.js family (backup/clear/restore) routes the
 * same projectDocs: key through commit('meta', 'put', ...) — two write channels for one
 * key family, so bus stamping / the mirror pipeline never saw live edits.
 *
 * Behavioral assertion: persist() calls the injected commit helper with
 * ('meta', 'put', ['projectDocs:<id>', JSON.stringify(docs)]) and stamps the honest
 * saved/saved-failed states off the resulting promise — the same contract the restore
 * path already honors. A null-returning commit must not break the save stamp
 * (the `|| Promise.resolve()` degraded-host tolerance).
 *
 * Run: node --test tests/unit/components/project-docs-bus-writes.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const sfc = readFileSync(path.join(ROOT, 'renderer/js/components/ProjectDocs.vue'), 'utf8')

const keyOf = catId => 'projectDocs:' + catId

function extractMethod (name, injectedParams) {
  const m = sfc.match(new RegExp(`(?:async )?${name} \\([^)]*\\) \\{[\\s\\S]*?\\n {4}\\},`))
  assert.ok(m, `method ${name} found in ProjectDocs.vue`)
  let src = m[0].replace(/\},\s*$/, '}')
  src = src
    .replace(new RegExp(`^async\\s+${name}\\b(\\s*\\([^)]*\\))?`), `async function ${name}(${injectedParams || ''})`)
    .replace(new RegExp(`^${name}\\b(\\s*\\([^)]*\\))?`), `function ${name}(${injectedParams || ''})`)
  // eslint-disable-next-line no-new-func
  return new Function('return (' + src + ')')()
}

function makeCtx () {
  return {
    loadToken: 0,
    catId: 7,
    docs: [{ id: 'd1', title: 'T', body: 'B', updatedAt: 1 }],
    activeId: 'd1',
    savedAt: 0,
    _docsCatId: 7
  }
}

test('ProjectDocs autosave routes through the command bus (meta put) like the meta family', async () => {
  const persist = extractMethod('persist', 'window, keyOf, keyOverride, commit')
  const calls = []
  const fakeCommit = (entity, verb, payload) => {
    calls.push({ entity, verb, payload })
    return Promise.resolve()
  }
  const ctx = makeCtx()
  await persist.call(ctx, {}, keyOf, undefined, fakeCommit)
  assert.equal(calls.length, 1, 'exactly one bus commit per autosave')
  assert.equal(calls[0].entity, 'meta')
  assert.equal(calls[0].verb, 'put')
  assert.equal(calls[0].payload[0], 'projectDocs:7')
  assert.deepEqual(JSON.parse(calls[0].payload[1]), ctx.docs)
  assert.ok(ctx.savedAt > 0, 'successful commit stamps savedAt')
})

test('a rejected commit flips the honest save-failed state instead of stamping saved', async () => {
  const persist = extractMethod('persist', 'window, keyOf, keyOverride, commit')
  const ctx = makeCtx()
  await persist.call(ctx, {}, keyOf, undefined, () => Promise.reject(new Error('busy')))
  await ctx._saving
  assert.equal(ctx.savedAt, 0, 'failed write must NOT stamp savedAt')
  assert.equal(ctx.saveFailed, true, 'failed write must surface saveFailed')
})

test('a null-returning commit still resolves (degraded-host tolerance preserved)', async () => {
  const persist = extractMethod('persist', 'window, keyOf, keyOverride, commit')
  const ctx = makeCtx()
  await persist.call(ctx, {}, keyOf, undefined, () => null)
  await ctx._saving
  assert.ok(ctx.savedAt > 0, 'null bridge tolerance keeps the saved stamp')
  assert.ok(!ctx.saveFailed)
})

test('a synchronously throwing commit is caught into the save-failed state', () => {
  const persist = extractMethod('persist', 'window, keyOf, keyOverride, commit')
  const ctx = makeCtx()
  persist.call(ctx, {}, keyOf, undefined, () => { throw new Error('no bridge') })
  assert.equal(ctx.saveFailed, true)
})
