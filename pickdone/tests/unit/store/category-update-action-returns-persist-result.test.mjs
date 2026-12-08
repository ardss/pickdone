/*
 * category/updateCategory must reach its callers with the persist result: Vuex store.commit()
 * DISCARDS a mutation's return value, so an awaited `commit('category/updateCategory')` always reads
 * `undefined` and a FAILED SQLite write is indistinguishable from success. Rule: a namespaced ACTION
 * `category/updateCategory` forwards the patch to the mutation and returns its Promise<boolean>
 * verbatim (true = SQLite write confirmed, false = persist failed, throw = CATEGORY_EXISTS), and the
 * user-facing call sites (project rename/color, the categories modal) dispatch instead of commit.
 * Drives the REAL category store module for the boolean contract the toast branches depend on, plus
 * source wiring of the call sites.
 * Run: node --test tests/unit/store/category-update-action-returns-persist-result.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
// window must exist BEFORE the module import: utils/core.js pulls the i18n index, which reads window at top level
globalThis.window = { location: { hash: '' }, todoAPI: { dbCall: async () => ({ ok: true }) }, VueI18n: undefined }

const mod = await import('../../../renderer/js/store/category.js')
const categoryModule = mod.default

// Vuex via CJS require (same pattern as the component tests)
const { createRequire } = await import('node:module')
const require = createRequire(import.meta.url)
const VuexLib = require('vuex')

function makeStore (dbCallImpl) {
  globalThis.window = { location: { hash: '' }, todoAPI: { dbCall: dbCallImpl } }
  const store = VuexLib.createStore({
    modules: { category: { ...categoryModule } }
  })
  return store
}

test('dispatch(category/updateCategory) resolves TRUE when the SQLite write lands', async () => {
  const store = makeStore(async () => ({ ok: true }))
  store.commit('category/addCategory', { categoryName: 'Alpha' })
  const cat = store.state.category.list[0]
  const ok = await store.dispatch('category/updateCategory', { categoryId: cat.categoryId, categoryName: 'Beta' })
  assert.equal(ok, true, 'confirmed write must resolve true (success toast branch)')
  assert.equal(store.state.category.list[0].categoryName, 'Beta')
})

test('dispatch(category/updateCategory) resolves FALSE when persist fails', async () => {
  const store = makeStore(async () => { throw new Error('sqlite locked') })
  store.commit('category/addCategory', { categoryName: 'Alpha' })
  const cat = store.state.category.list[0]
  const ok = await store.dispatch('category/updateCategory', { categoryId: cat.categoryId, categoryName: 'Beta' })
  assert.equal(ok, false, 'failed persist must resolve false — caller shows the failure toast instead of success')
  // in-memory rename still happened (LS-cache-first contract) but the boolean is what the view branches on
  assert.equal(store.state.category.list[0].categoryName, 'Beta')
})

test('duplicate-name rename rejects with CATEGORY_EXISTS (warning-toast branch)', async () => {
  const store = makeStore(async () => ({ ok: true }))
  store.commit('category/addCategory', { categoryName: 'Alpha' })
  store.commit('category/addCategory', { categoryName: 'Gamma' })
  const gamma = store.state.category.list[1]
  await assert.rejects(
    () => store.dispatch('category/updateCategory', { categoryId: gamma.categoryId, categoryName: 'alpha' }),
    e => e.code === 'CATEGORY_EXISTS'
  )
})

test('store.commit still swallows the return (a commit cannot carry the result)', async () => {
  const store = makeStore(async () => ({ ok: true }))
  store.commit('category/addCategory', { categoryName: 'Alpha' })
  const cat = store.state.category.list[0]
  const viaCommit = await store.commit('category/updateCategory', { categoryId: cat.categoryId, categoryName: 'Beta2' })
  assert.equal(viaCommit, undefined, 'commit() must return undefined — the boolean only survives through dispatch')
})

test('category edits and project edits both await their authoritative actions', () => {
  const pv = fs.readFileSync(path.join(ROOT, 'renderer/js/views/ProjectView.vue'), 'utf8')
  const sn = fs.readFileSync(path.join(ROOT, 'renderer/js/components/side-nav/SnManageCategoriesModal.vue'), 'utf8')
  assert.ok(!pv.includes("$store.commit('category/updateCategory'"))
  assert.ok(!sn.includes("$store.commit('category/updateCategory'"))
  assert.match(pv, /await this\.\$store\.dispatch\('projectV2\/update'/, 'projects persist independently of categories')
  assert.match(sn, /await this\.\$store\.dispatch\('category\/updateCategory'/, 'category name/color retain their own durable action')
  assert.match(sn, /await this\.\$store\.dispatch\('projectV2\/fromCategory'/, 'explicit conversion to project is still an awaited action')
})
