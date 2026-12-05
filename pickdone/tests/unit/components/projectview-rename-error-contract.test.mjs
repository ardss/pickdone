/**
 * ProjectView.renameProject contract regression:
 * projectV2/update returns the updated entity on success and THROWS on failure — the view must
 * treat rejection as the only failure signal (toast) and a fulfilled dispatch as success. The
 * old code additionally checked `ok === false`, a dead branch written against the old
 * category-store boolean contract, which cited the wrong store. The real renameProject method
 * is extracted from the SFC and executed here against stubbed collaborators — the guard
 * behavior (not the source text) is what is asserted.
 * Run: node --test tests/unit/components/projectview-rename-error-contract.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const src = readFileSync(join(ROOT, 'renderer/js/views/ProjectView.vue'), 'utf8')

// Extract the real renameProject method body between its neighbors in the SFC script.
const startMarker = 'async renameProject () {'
const endMarker = 'async setColor (color) {'
const start = src.indexOf(startMarker)
const end = src.indexOf(endMarker)
assert.ok(start > 0 && end > start, 'renameProject method located in the SFC script')
const methodSource = src.slice(start, end).trim().replace(/,\s*$/, '').replace(startMarker, 'async function renameProject () {')
const renameProject = eval('(' + methodSource + ')')

function makeSelf ({ dispatchResult, dispatchError } = {}) {
  const calls = { toasts: [], dispatches: [], prompts: 0 }
  const toast = level => msg => calls.toasts.push({ level, msg })
  return {
    calls,
    self: {
      cat: { categoryName: 'Old Name' },
      projectId: 'prj_abc',
      $t: k => k, // i18n key passthrough: toasts are asserted by key
      $prompt: () => { calls.prompts++; return Promise.resolve({ value: '  Renamed  ' }) },
      $store: { dispatch: (action, payload) => {
        calls.dispatches.push({ action, payload })
        if (dispatchError) return Promise.reject(dispatchError)
        return Promise.resolve(dispatchResult)
      } },
      $message: { success: toast('success'), error: toast('error'), warning: toast('warning') }
    }
  }
}

test('successful rename dispatch (entity returned) toasts success and passes the trimmed patch', async () => {
  const { self, calls } = makeSelf({ dispatchResult: { projectId: 'prj_abc', name: 'Renamed' } })
  await renameProject.call(self)
  assert.deepEqual(calls.dispatches, [{ action: 'projectV2/update', payload: { projectId: 'prj_abc', patch: { name: 'Renamed' } } }])
  assert.deepEqual(calls.toasts, [{ level: 'success', msg: 'statsB.ProjectView.renamed' }], 'exactly one success toast; no dead false-guard interference')
})

test('a duplicate-name rejection surfaces as the duplicate warning, not a success or generic error', async () => {
  const { self, calls } = makeSelf({ dispatchError: Error('PROJECT_V2_DUPLICATE_NAME') })
  await renameProject.call(self)
  assert.deepEqual(calls.toasts, [{ level: 'warning', msg: 'statsG.SideNav.catNameExistsWarn' }])
})

test('a generic persistence rejection surfaces as the action-failed error toast', async () => {
  const { self, calls } = makeSelf({ dispatchError: Error('PROJECT_V2_WRITE_NOT_VERIFIED:pd.project.v2:prj_abc') })
  await renameProject.call(self)
  assert.deepEqual(calls.toasts, [{ level: 'error', msg: 'statsH.main.actionFailedMsg' }])
})

test('cancelling the prompt dialog dispatches nothing and stays silent', async () => {
  const { self, calls } = makeSelf()
  self.$prompt = () => Promise.reject(new Error('cancelled'))
  await renameProject.call(self)
  assert.equal(calls.dispatches.length, 0, 'no store write after cancel')
  assert.deepEqual(calls.toasts, [], 'cancel is swallowed honestly (no failure toast)')
})
