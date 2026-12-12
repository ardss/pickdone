/**
 * sideNavHandlers (the SideNav.vue extracted method/computed bodies) — the computed surface and
 * the method bodies no other test drives:
 *   - userNameMasked / avatarChar / avatarStyle: name masking and the stable-hue avatar gradient
 *   - navLabel / navHint / navAria: registry label resolution via i18n, hint stays '', aria null
 *   - expandAndFocusSearch / onSearchClick / onSearchEsc / onSearchInput / clearSearch:
 *     the collapsed-search interaction machine (snapshot-return route contract)
 *   - createCategory / addCategory / startCatEdit: awaited addCategory ACTION contract
 *     (persist-false error toast, CATEGORY_EXISTS warning, editor state)
 *   - syncNow: the spin + notify state machine (not-enabled / zero-peers / success / failure)
 *   - category drag & drop: dragStartCat / dragOverCat / dropOnCat / reorderWithRollback /
 *     trashDragOver / dropOnTrash (optimistic reorder + rollback on a failed persist)
 * Run: node --test tests/unit/renderer/sidenav-handlers-nav-search-category-sync.test.mjs
 */
import '../../support/shims.mjs'
import { test, afterEach } from 'vitest'
import assert from 'node:assert/strict'
import { trackPendingTimers } from '../../support/timers.mjs'

const timers = trackPendingTimers()
afterEach(() => timers.clearAll())

const handlers = await import('../../../renderer/js/components/side-nav/sideNavHandlers.js')

// zh copy for the two masking keys the handlers translate (same lexicon the i18n shim serves)
const zhT = k => ({ 'statsA.core.offlineUser': '离线用户', 'statsE.SideNav.notSignedIn': '未登录' }[k] || k)

/* ---------- computed: user name mask + avatar ---------- */

test('userNameMasked: default name stays translated-live, custom name wins, signed-out falls back', () => {
  assert.equal(handlers.userNameMasked({ $t: zhT, user: { userNameDefault: true, userName: 'alice' } }),
    '离线用户', 'the unpersisted default name is translated live, not the stale stored value')
  assert.equal(handlers.userNameMasked({ $t: zhT, user: { userName: 'alice' } }), 'alice')
  assert.equal(handlers.userNameMasked({ $t: zhT, user: {} }), '未登录', 'no name at all reads as signed-out')
})

test('avatarChar: first character uppercased; empty name collapses to the middle dot', () => {
  assert.equal(handlers.avatarChar({ $t: zhT, user: { userName: 'alice' } }), 'A')
  assert.equal(handlers.avatarChar({ $t: zhT, user: { userName: ' bob ' } }), 'B', 'the masked name is trimmed before the first char')
  assert.equal(handlers.avatarChar({ $t: zhT, user: {} }), '未', 'a signed-out user shows the first char of the localized fallback')
  assert.equal(handlers.avatarChar({ $t: () => '', user: {} }), '·', 'an empty everything falls back to the dot placeholder')
})

test('avatarStyle: deterministic two-stop gradient whose second hue is first+40', () => {
  const a = handlers.avatarStyle({ $t: zhT, user: { userName: 'alice' } })
  const b = handlers.avatarStyle({ $t: zhT, user: { userName: 'alice' } })
  assert.deepEqual(a, b, 'the same user keeps the same colors')
  const m = a.background.match(/^linear-gradient\(135deg, hsl\((\d+),62%,58%\), hsl\((\d+),62%,46%\)\)$/)
  assert.ok(m, 'gradient shape: two hsl stops at the documented lightness/saturation — got ' + a.background)
  const h1 = Number(m[1]); const h2 = Number(m[2])
  assert.ok(h1 >= 0 && h1 < 360, 'hue is a real hue value')
  assert.equal(h2, (h1 + 40) % 360, 'the second stop is +40deg on the hue wheel')
  const other = handlers.avatarStyle({ $t: zhT, user: { userName: 'bob' } })
  assert.notEqual(other.background, a.background, 'a different user hashes to a different gradient')
})

/* ---------- computed: nav labels ---------- */

test('navLabel resolves the registry label through i18n; unknown routes render empty', () => {
  assert.equal(handlers.navLabel({}, 'todo-list-today'), '今日待办', 'the Today entry uses the registry i18n key')
  assert.equal(handlers.navLabel({}, 'todo-list-completed'), '已达成')
  assert.equal(handlers.navLabel({}, 'not-a-route'), '', 'unknown nav keys render the empty fallback')
})

test('navHint is always empty and navAria is null (no experimental entries remain)', () => {
  assert.equal(handlers.navHint({}, 'todo-list-today'), '')
  assert.equal(handlers.navAria({}, 'todo-list-today'), null, 'no hint means no aria override (element text wins)')
})

/* ---------- methods: collapsed search interaction ---------- */

function searchVm (over = {}) {
  return {
    collapsed: false,
    toggles: 0,
    toggleCollapse () { this.toggles++; this.collapsed = !this.collapsed },
    expandAndFocusSearch () { this.expandCalls = (this.expandCalls || 0) + 1 },
    $refs: {},
    $nextTick: fn => fn(),
    $store: { state: { todo: { search: '' } }, commit () {} },
    $route: { name: 'todo-list-today', params: {} },
    go () {},
    _returnFromSearch () { this.returned = (this.returned || 0) + 1 },
    ...over
  }
}

test('expandAndFocusSearch expands first, then focuses+selects the search input', () => {
  const focus = []; const select = []
  const vm = searchVm({ collapsed: true, $refs: { searchInput: { focus: () => focus.push('f'), select: () => select.push('s') } } })
  vm.toggleCollapse = function () { this.toggles++; this.collapsed = false }
  handlers.expandAndFocusSearch(vm)
  assert.equal(vm.toggles, 1, 'a collapsed sidebar is expanded first')
  assert.deepEqual(focus, ['f'], 'the input is focused on the next tick')
  assert.deepEqual(select, ['s'], 'the stale query text is pre-selected for overwrite')
})

test('expandAndFocusSearch on an expanded sidebar does nothing', () => {
  const vm = searchVm({ collapsed: false })
  handlers.expandAndFocusSearch(vm)
  assert.equal(vm.toggles, 0, 'already expanded: no toggle')
})

test('onSearchClick: clicks on the input and the clear button never toggle the sidebar', () => {
  const vm = searchVm({ collapsed: true })
  handlers.onSearchClick(vm, { target: { tagName: 'INPUT', closest: () => null } })
  assert.equal(vm.expandCalls || 0, 0, 'a click inside the input is a caret placement, not a toggle')
  handlers.onSearchClick(vm, { target: { tagName: 'SPAN', closest: sel => sel === '.main-nav-search__clear' ? {} : null } })
  assert.equal(vm.expandCalls || 0, 0, 'the clear (✕) button click must not re-expand either')
})

test('onSearchClick: collapsed expands+focuses, expanded collapses', () => {
  const vm = searchVm({ collapsed: true })
  handlers.onSearchClick(vm, { target: { tagName: 'DIV', closest: () => null } })
  assert.equal(vm.expandCalls, 1, 'collapsed: delegated to expandAndFocusSearch')
  const vm2 = searchVm({ collapsed: false })
  handlers.onSearchClick(vm2, { target: { tagName: 'DIV', closest: () => null } })
  assert.equal(vm2.toggles, 1, 'expanded: clicking the whole box collapses it again')
})

test('onSearchEsc: a non-empty query is cleared first (Esc #1), the box only closes on empty', () => {
  const blurs = []
  const vm = searchVm({
    collapsed: false,
    $store: { state: { todo: { search: 'milk' } }, commit () {} },
    $refs: { searchInput: { blur: () => blurs.push('blur') } }
  })
  vm.clearSearch = () => { vm.cleared = (vm.cleared || 0) + 1 }
  handlers.onSearchEsc(vm)
  assert.equal(vm.cleared, 1, 'Esc #1 clears the query')
  assert.deepEqual(blurs, [], 'the first Esc neither blurs nor collapses')
  vm.$store.state.todo.search = ''
  handlers.onSearchEsc(vm)
  assert.deepEqual(blurs, ['blur'], 'Esc #2 (empty query) blurs the input')
  assert.equal(vm.toggles, 1, 'and collapses the sidebar')
  const collapsedVm = searchVm({ collapsed: true, $refs: { searchInput: { blur: () => {} } } })
  handlers.onSearchEsc(collapsedVm)
  assert.equal(collapsedVm.toggles, 0, 'already collapsed: Esc leaves the sidebar alone')
})

test('onSearchInput: typing snapshots the return route and navigates into search', () => {
  const commits = []; const goes = []
  const vm = searchVm({
    $route: { name: 'todo-list-today', params: { categoryId: 7 } },
    $store: { state: { todo: { search: '' } }, commit: (t, v) => commits.push([t, v]) },
    go: n => goes.push(n)
  })
  handlers.onSearchInput(vm, 'milk')
  assert.deepEqual(commits, [['todo/setSearch', 'milk']], 'the query lands in the store first')
  assert.deepEqual(vm._searchReturnRoute, { name: 'todo-list-today', params: { categoryId: 7 } }, 'the left view is snapshotted for a deterministic back')
  assert.deepEqual(goes, ['todo-list-search'], 'navigation goes straight to the search page')
})

test('onSearchInput: empty query on the search page returns; typing on the search page re-navigates nothing', () => {
  const commits = []; const goes = []
  const vm = searchVm({
    $route: { name: 'todo-list-search', params: {} },
    $store: { state: { todo: { search: 'q' } }, commit: (t, v) => commits.push([t, v]) },
    go: n => goes.push(n)
  })
  handlers.onSearchInput(vm, '')
  assert.deepEqual(commits, [['todo/setSearch', '']], 'clearing still writes the empty query')
  assert.equal(vm.returned, 1, 'empty query on the search page calls the snapshot return')
  handlers.onSearchInput(vm, 'q2')
  assert.deepEqual(goes, [], 'already on the search page: no second navigation, no route snapshot')
  assert.equal(vm._searchReturnRoute, undefined)
})

test('clearSearch resets the store query and only returns while on the search page', () => {
  const commits = []
  const onSearch = searchVm({
    $route: { name: 'todo-list-search', params: {} },
    $store: { state: { todo: { search: 'q' } }, commit: (t, v) => commits.push([t, v]) }
  })
  handlers.clearSearch(onSearch)
  assert.deepEqual(commits, [['todo/setSearch', '']])
  assert.equal(onSearch.returned, 1, 'the search page is left via the snapshot return')
  const elsewhere = searchVm({
    $route: { name: 'todo-list-today', params: {} },
    $store: { state: { todo: { search: 'q' } }, commit: (t, v) => commits.push([t, v]) }
  })
  handlers.clearSearch(elsewhere)
  assert.equal(elsewhere.returned, undefined, 'clearing from another view must not navigate back')
})

/* ---------- methods: category create / add / start edit ---------- */

function catVm (over = {}) {
  const errors = []; const warnings = []; const focuses = []
  return {
    errors, warnings, focuses,
    catEditing: null,
    newCatName: '',
    $t: k => k,
    $message: { error: m => errors.push(m), warning: m => warnings.push(m) },
    $el: { querySelector: sel => sel === '.sn-cat-edit' ? { focus: () => focuses.push('focus'), select: () => focuses.push('select') } : null },
    $nextTick: fn => fn(),
    $store: {
      state: { category: { list: [] } },
      dispatch: async () => true
    },
    categories: [],
    ...over
  }
}

test('createCategory: awaits the store action, then opens the inline editor on the new row', async () => {
  const calls = []
  const vm = catVm({
    $store: {
      state: { category: { list: [{ categoryId: 1 }, { categoryId: 2 }] } },
      dispatch: async (t, p) => { calls.push([t, p]); return true }
    }
  })
  await handlers.createCategory(vm)
  assert.deepEqual(calls, [['category/addCategory', { categoryName: 'statsE.SideNav.newCategory' }]], 'the awaited ACTION carries the localized default name')
  assert.equal(vm.catEditing, 2, 'the inline editor opens on the newly appended category')
  assert.equal(vm.newCatName, 'statsE.SideNav.newCategory', 'the editor is pre-filled with the default name')
  assert.deepEqual(vm.focuses, ['focus', 'select'], 'the editor input is focused and pre-selected')
})

test('createCategory: a failed persist toasts actionFailedMsg and never opens the editor', async () => {
  const vm = catVm({
    $store: { state: { category: { list: [{ categoryId: 1 }] } }, dispatch: async () => false }
  })
  await handlers.createCategory(vm)
  assert.deepEqual(vm.errors, ['statsH.main.actionFailedMsg'], 'W50 F1: the commit-discarded persist boolean surfaces here')
  assert.equal(vm.catEditing, null, 'no editor opened for a failed write')
})

test('createCategory: a duplicate live name warns (CATEGORY_EXISTS) instead of throwing', async () => {
  const vm = catVm({
    $store: {
      state: { category: { list: [] } },
      dispatch: async () => { const e = new Error('exists'); e.code = 'CATEGORY_EXISTS'; throw e }
    }
  })
  await handlers.createCategory(vm)
  assert.deepEqual(vm.warnings, ['statsG.SideNav.catNameExistsWarn'])
  assert.equal(vm.catEditing, null)
})

test('addCategory: a typed name is dispatched; a blank one falls back to "Categories N"', async () => {
  const calls = []
  const vm = catVm({
    newCatName: '  work  ',
    categories: [{ categoryId: 1 }],
    $store: { state: { category: { list: [] } }, dispatch: async (t, p) => { calls.push(p); return true } }
  })
  await handlers.addCategory(vm)
  assert.deepEqual(calls, [{ categoryName: 'work' }], 'the typed name goes to the store trimmed')
  assert.equal(vm.newCatName, '', 'the input is cleared after a successful add')

  const blank = catVm({
    newCatName: '   ',
    categories: [{ categoryId: 1 }, { categoryId: 2 }],
    $store: { state: { category: { list: [] } }, dispatch: async (t, p) => { calls.push(p); return true } }
  })
  await handlers.addCategory(blank)
  assert.deepEqual(calls[1], { categoryName: 'statsE.SideNav.categoriesLabel3' }, 'blank input falls back to the localized "Categories <n>" name')
})

test('addCategory: duplicate name warns and KEEPS the editor content; failed persist errors', async () => {
  const dup = catVm({
    newCatName: 'work',
    $store: { state: { category: { list: [] } }, dispatch: async () => { const e = new Error('exists'); e.code = 'CATEGORY_EXISTS'; throw e } }
  })
  await handlers.addCategory(dup)
  assert.deepEqual(dup.warnings, ['statsG.SideNav.catNameExistsWarn'])
  assert.equal(dup.newCatName, 'work', 'the editor stays open on the typed name for another try')

  const failed = catVm({ newCatName: 'work', $store: { state: { category: { list: [] } }, dispatch: async () => false } })
  await handlers.addCategory(failed)
  assert.deepEqual(failed.errors, ['statsH.main.actionFailedMsg'])
  assert.equal(failed.newCatName, 'work', 'a failed persist also keeps the input')
})

test('startCatEdit seeds the editor from the category and focuses it', () => {
  const vm = catVm()
  handlers.startCatEdit(vm, { categoryId: 5, categoryName: 'home' })
  assert.equal(vm.catEditing, 5)
  assert.equal(vm.newCatName, 'home')
  assert.deepEqual(vm.focuses, ['focus', 'select'])
})

/* ---------- methods: syncNow state machine ---------- */

function syncVm (over = {}) {
  const notifies = []; const commits = []
  return {
    notifies, commits,
    spinning: false,
    syncDone: false,
    $t: k => k,
    $store: {
      state: { todo: { isSyncing: false } },
      dispatch: async () => (over.dispatchImpl ? over.dispatchImpl() : true),
      commit: (t, v) => commits.push([t, v])
    },
    $notify: n => notifies.push(n),
    ...over
  }
}

const savedTodoAPI = globalThis.window.todoAPI
const savedCpAPI = globalThis.window.crossPlatformAPI
afterEach(() => {
  globalThis.window.todoAPI = savedTodoAPI
  if (savedCpAPI === undefined) delete globalThis.window.crossPlatformAPI
  else globalThis.window.crossPlatformAPI = savedCpAPI
})

test('syncNow: sync not enabled → info notification whose click opens settings on the sync tab', async () => {
  globalThis.window.todoAPI = { dbCall: async op => op === 'syncGetSettings' ? { enabled: false } : null }
  const vm = syncVm()
  await handlers.syncNow(vm)
  assert.deepEqual(vm.notifies.map(n => [n.type, n.message]), [['info', 'sync.notEnabledHint']], 'the not-enabled hint is the outcome')
  assert.equal(vm.spinning, false, 'the icon spin releases in every branch')
  vm.notifies[0].onClick()
  assert.deepEqual(vm.commits, [['ui/openSettingsAt', 'sync']], 'the notification click opens settings on the sync tab')
})

test('syncNow: enabled but zero un-revoked devices → "saved, waiting for devices" info', async () => {
  globalThis.window.crossPlatformAPI = { status: async () => ({ enabled: true, devices: [] }) }
  globalThis.window.todoAPI = {
    dbCall: async op => {
      if (op === 'syncGetSettings') return { enabled: true }
      if (op === 'syncGetStatus') throw new Error('status rpc down') // the .catch(() => null) branch
      return null
    }
  }
  const vm = syncVm()
  await handlers.syncNow(vm)
  assert.deepEqual(vm.notifies.map(n => [n.type, n.message]), [['info', 'sync.savedWaitingDevices']], 'no reachable peer → waiting hint')
  assert.equal(vm.syncDone, false, 'no success checkmark without a reachable peer')
})

test('syncNow: enabled with a reachable peer → success notify + checkmark that clears itself', async () => {
  globalThis.window.crossPlatformAPI = { status: async () => ({ running: true, devices: [{}, { revokedAt: 9 }] }) }
  globalThis.window.todoAPI = {
    dbCall: async op => op === 'syncGetSettings' ? { enabled: true } : op === 'syncGetStatus' ? { peers: [{ id: 'p1' }] } : null
  }
  const vm = syncVm()
  await handlers.syncNow(vm)
  assert.equal(vm.syncDone, true, 'the checkmark shows on a real completed sync')
  assert.deepEqual(vm.notifies.map(n => [n.type, n.title]), [['success', 'statsE.SideNav.syncCompleteMsg']])
  assert.equal(vm.spinning, false)
  assert.equal(timers.size > 0, true, 'a self-clear timer for the checkmark is armed')
})

test('syncNow: a failed sync dispatch surfaces an error notify carrying the reason', async () => {
  const vm = syncVm({ dispatchImpl: () => { throw new Error('lan down') } })
  await handlers.syncNow(vm)
  assert.deepEqual(vm.notifies.map(n => [n.type, n.message]), [['error', 'lan down']], 'the notify carries the failure reason')
  assert.equal(vm.spinning, false, 'spin released on the failure path too')
})

test('syncNow: re-entrancy guards — spinning or a store-sync in flight refuses to start', async () => {
  const dispatches = []
  const busy = syncVm({ $store: { state: { todo: { isSyncing: true } }, dispatch: async t => { dispatches.push(t); return true } } })
  await handlers.syncNow(busy)
  assert.deepEqual(dispatches, [], 'a store sync in flight blocks a second one')
  assert.equal(busy.spinning, false)
  const spinning = syncVm({ spinning: true, $store: { state: { todo: { isSyncing: false } }, dispatch: async t => { dispatches.push(t); return true } } })
  await handlers.syncNow(spinning)
  assert.deepEqual(dispatches, [], 'an in-flight sidebar spin blocks re-entry')
})

/* ---------- methods: category drag & drop + trash ---------- */

function dragVm (over = {}) {
  const commits = []; const errors = []; const deleted = []
  return {
    commits, errors, deleted,
    catDragId: null,
    dragOverId: null,
    dragPos: null,
    trashHot: false,
    $t: k => k,
    $store: {
      dispatch: async () => (over.reorderOk === undefined ? true : over.reorderOk),
      commit: (t, v) => commits.push([t, v]),
      getters: { 'category/byId': id => (over.byId && over.byId[id]) || null }
    },
    $message: { error: m => errors.push(m) },
    hierarchical: over.hierarchical || [],
    delCat: c => deleted.push(c),
    ...over
  }
}

const dragEvent = ({ clientY = 0, rect = { top: 100, height: 100 } } = {}) => ({
  clientY,
  preventDefault: () => (overPrevent.prevented = (overPrevent.prevented || 0) + 1),
  dataTransfer: { effectAllowed: '', dropEffect: '', setData: (t, v) => (overData.set = [t, v]) },
  currentTarget: { getBoundingClientRect: () => rect }
})
const overPrevent = {}
const overData = {}

test('dragStartCat records the dragged id on the vm and the drag payload', () => {
  const vm = dragVm()
  const e = dragEvent()
  handlers.dragStartCat(vm, { categoryId: 'c2' }, e)
  assert.equal(vm.catDragId, 'c2')
  assert.equal(e.dataTransfer.effectAllowed, 'move', 'only moves are allowed as a drop effect')
  assert.deepEqual(overData.set, ['text/plain', 'c2'], 'the id rides the data transfer as text')
})

test('dragOverCat: highlights the hovered row and picks before/after from the pointer half', () => {
  const vm = dragVm({ catDragId: 'c1' })
  handlers.dragOverCat(vm, { categoryId: 'c2' }, dragEvent({ clientY: 120 })) // upper half of 100..200
  assert.equal(vm.dragOverId, 'c2')
  assert.equal(vm.dragPos, 'before')
  handlers.dragOverCat(vm, { categoryId: 'c3' }, dragEvent({ clientY: 180 })) // lower half
  assert.equal(vm.dragOverId, 'c3')
  assert.equal(vm.dragPos, 'after')
  const idle = dragVm({ catDragId: null })
  handlers.dragOverCat(idle, { categoryId: 'c9' }, dragEvent({ clientY: 120 }))
  assert.equal(idle.dragOverId, null, 'no drag in flight: no highlight')
  const self = dragVm({ catDragId: 'c2' })
  handlers.dragOverCat(self, { categoryId: 'c2' }, dragEvent({ clientY: 120 }))
  assert.equal(self.dragOverId, null, 'hovering the dragged row itself: no highlight')
})

test('dropOnCat: reorder dispatches the new id order and clears the drag state', () => {
  const cats = [{ categoryId: 'c1' }, { categoryId: 'c2' }, { categoryId: 'c3' }]
  const seen = []
  const vm = dragVm({
    catDragId: 'c1', dragPos: 'after', hierarchical: cats,
    $store: { dispatch: async (t, ids) => { seen.push([t, ids]); return true }, commit: (t, v) => vm.commits.push([t, v]), getters: {} }
  })
  handlers.dropOnCat(vm, { categoryId: 'c3' }, dragEvent())
  assert.deepEqual(seen, [['category/reorderCategories', ['c2', 'c3', 'c1']]], 'the happy path only dispatches (optimistic listSort lives in the store)')
  assert.deepEqual(vm.commits, [])
  assert.equal(vm.catDragId, null, 'drag state is reset')
  assert.equal(vm.dragOverId, null)
  assert.equal(vm.dragPos, null)
})

test('dropOnCat dispatch payload: after → later index, before → earlier index', async () => {
  const cats = [{ categoryId: 'c1' }, { categoryId: 'c2' }, { categoryId: 'c3' }]
  const seen = []
  const mk = over => dragVm({
    hierarchical: cats.map(c => ({ ...c })),
    $store: { dispatch: async (t, ids) => { seen.push(ids); return true }, commit: () => {}, getters: {} },
    ...over
  })
  const after = mk({ catDragId: 'c1', dragPos: 'after' })
  handlers.dropOnCat(after, { categoryId: 'c3' }, dragEvent())
  assert.deepEqual(seen[0], ['c2', 'c3', 'c1'], 'dropping c1 AFTER c3 appends it last')
  const before = mk({ catDragId: 'c3', dragPos: 'before' })
  handlers.dropOnCat(before, { categoryId: 'c1' }, dragEvent())
  assert.deepEqual(seen[1], ['c3', 'c1', 'c2'], 'dropping c3 BEFORE c1 prepends it')
  // no-op drops
  const noDrag = mk({ catDragId: null })
  handlers.dropOnCat(noDrag, { categoryId: 'c1' }, dragEvent())
  const self = mk({ catDragId: 'c2' })
  handlers.dropOnCat(self, { categoryId: 'c2' }, dragEvent())
  assert.equal(seen.length, 2, 'a null drag and a self-drop dispatch nothing')
})

test('reorderWithRollback: a failed persist restores the previous order and toasts', async () => {
  const vm = dragVm({
    reorderOk: false,
    $store: {
      dispatch: async () => false,
      commit: (t, v) => vm.commits.push([t, v]),
      getters: {}
    }
  })
  await handlers.reorderWithRollback(vm, ['c2', 'c1'], ['c1', 'c2'])
  assert.deepEqual(vm.commits, [['category/reorder', ['c1', 'c2']]], 'the previous listSort is restored in memory')
  assert.deepEqual(vm.errors, ['statsH.main.actionFailedMsg'], 'the failure is surfaced, not silent')
  const ok = dragVm({ reorderOk: true })
  await handlers.reorderWithRollback(ok, ['c2', 'c1'], ['c1', 'c2'])
  assert.deepEqual(ok.commits, [], 'a successful reorder rolls nothing back')
})

test('trashDragOver: only a live drag hot-tracks the trash (preventDefault + move effect)', () => {
  overPrevent.prevented = 0
  const idle = dragVm({ catDragId: null })
  idle.trashDragOverEvent = dragEvent()
  handlers.trashDragOver(idle, idle.trashDragOverEvent)
  assert.equal(overPrevent.prevented, 0, 'no drag: the drop is not accepted')
  assert.equal(idle.trashHot, false)
  const vm = dragVm({ catDragId: 'c1' })
  const e = dragEvent()
  handlers.trashDragOver(vm, e)
  assert.equal(overPrevent.prevented, 1, 'the drop is accepted (preventDefault)')
  assert.equal(e.dataTransfer.dropEffect, 'move')
  assert.equal(vm.trashHot, true, 'the trash highlights while a category hovers it')
})

test('dropOnTrash: deletes the dragged category via delCat and clears the drag state', () => {
  const cat = { categoryId: 'c1', categoryName: 'work' }
  const vm = dragVm({ catDragId: 'c1', dragOverId: 'c2', byId: { c1: cat } })
  handlers.dropOnTrash(vm)
  assert.deepEqual(vm.deleted, [cat], 'the resolved category is handed to delCat')
  assert.equal(vm.catDragId, null)
  assert.equal(vm.dragOverId, null)
  assert.equal(vm.trashHot, false)
  const nothing = dragVm({ catDragId: 'ghost', byId: {} })
  handlers.dropOnTrash(nothing)
  assert.deepEqual(nothing.deleted, [], 'a category already gone (deleted elsewhere) is a no-op')
})
