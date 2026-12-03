/**
 * SideNav.vue method/computed bodies, extracted verbatim (size-ratchet split; pure move).
 * Every function takes the component instance (`vm`) as its first argument and mutates it
 * exactly the way the original `this`-bound method did -- no logic was reordered or renamed.
 */
import { NAV_LABEL } from './navConfig.js'
import i18n from '../../i18n/index.js'

/* ===== computed bodies ===== */

/* Project warning badge: number of projects with an approaching deadline/milestone due (within 7 days, including overdue) — the template previously referenced a never-declared projectWarn so the badge was always empty (confirmed by the template identifier guard's first run) */
export function projectWarn (vm) {
  const meta = vm.$store.state.category.projectMeta || {}
  // [w30 P3] reactive clock: a bare Date.now() has NO reactive dependency, so the computed never
  // re-evaluated — a badge that appeared as "due within 7 days" stayed (or stayed absent) across
  // midnight until an unrelated projectMeta write. Read the store-owned todayTimestamp
  // (store/todo.js setTodayTs, refreshed on the day rollover timer) instead — same caliber the
  // habit domain uses for its day reads.
  const now = (vm.$store.state.todo && vm.$store.state.todo.todayTimestamp) || Date.now()
  const WEEK = 7 * 86400000
  let n = 0
  for (const id of Object.keys(meta)) {
    const m = meta[id] || {}
    if ((m.deadline && m.deadline - now < WEEK) || (m.nextMilestone && m.nextMilestone.date && m.nextMilestone.date - now < WEEK)) n++
  }
  return n
}

export function userNameMasked (vm) {
  const u = vm.user || {}
  // The default name is not persisted (otherwise the first-run language would be frozen); translated live in the current language
  if (u.userNameDefault) return vm.$t('statsA.core.offlineUser')
  return u.userName || vm.$t('statsE.SideNav.notSignedIn')
}

export function avatarChar (vm) { return (userNameMasked(vm) || '·').trim().charAt(0).toUpperCase() || '·' }

export function avatarStyle (vm) {
  // Hash the username into a fixed hue so the same user keeps a stable color, with no offline avatar file dependency
  let h = 0
  for (const ch of String(userNameMasked(vm))) h = (h * 31 + ch.charCodeAt(0)) % 360
  return { background: `linear-gradient(135deg, hsl(${h},62%,58%), hsl(${(h + 40) % 360},62%,46%))` }
}

/* ===== method bodies ===== */

export function navLabel (vm, n) {
  const v = NAV_LABEL[n] || ''
  return (v && v.i18n) ? i18n.global.t(v.i18n) : v
}

/* Experimental nav items carry their disclaimer (the string already written for the settings
   toggle) as a tooltip — label when collapsed, hint when expanded — and as aria text, so a
   developer hovering the bare "今日·实验" entry can tell what it is without opening settings.
   Returns '' for ordinary items: they keep the previous no-hint behavior. */
export function navHint (vm, n) {
  return n === 'todo-list-today-x' ? i18n.global.t('statsE.SettingsModal.sTodayX') : ''
}

/* Full aria-label: visible label plus the hint when one exists so screen readers announce both;
   null for ordinary items (falls back to the element's text content). */
export function navAria (vm, n) {
  const hint = navHint(vm, n)
  return hint ? `${navLabel(vm, n)} — ${hint}` : null
}

/* Clicking the search icon while collapsed: expand the sidebar and hand focus to the search input.
   In narrow windows (<920px) the expanded state uses the drawer overlay (CSS media query, absolutely positioned over the main column without squeezing the layout),
   so it can be expanded and focused directly at any width */
export function expandAndFocusSearch (vm) {
  if (!vm.collapsed) return
  vm.toggleCollapse()
  vm.$nextTick(() => {
    const input = vm.$refs.searchInput
    if (input) { input.focus(); input.select() }
  })
}

/* Whole search box click (user-finalized: clicking again collapses it) --
   clicking the input/clear button does not trigger; collapsed = expand + focus; expanded = collapse the sidebar */
export function onSearchClick (vm, e) {
  if (e.target.tagName === 'INPUT' || e.target.closest('.main-nav-search__clear')) return
  if (vm.collapsed) vm.expandAndFocusSearch()
  else vm.toggleCollapse()
}

/* Esc inside the input: clear text first if any; if empty (or already cleared) collapse the sidebar and dismiss the search box */
export function onSearchEsc (vm) {
  if (String(vm.$store.state.todo.search || '').trim()) { vm.clearSearch(); return }
  const input = vm.$refs.searchInput
  if (input) input.blur()
  if (!vm.collapsed) vm.toggleCollapse()
}

/* Reference MainNavSearch: typing writes to the store and navigates to the search page immediately; go back when cleared */
export function onSearchInput (vm, v) {
  vm.$store.commit('todo/setSearch', v)
  const w = String(v || '').trim()
  // Snapshot the view we are leaving when entering search, so clearing can navigate back deterministically ($router.back() is unreliable: empty history stack misfires)
  if (w && vm.$route.name !== 'todo-list-search') {
    vm._searchReturnRoute = { name: vm.$route.name, params: { ...vm.$route.params } }
    vm.go('todo-list-search')
  }
  if (!w && vm.$route.name === 'todo-list-search') vm._returnFromSearch()
}

export function clearSearch (vm) {
  vm.$store.commit('todo/setSearch', '')
  if (vm.$route.name === 'todo-list-search') vm._returnFromSearch()
}

export async function createCategory (vm) {
  const name = vm.$t('statsE.SideNav.newCategory')
  // D19-DOM2 (#9): addCategory now rejects duplicate live names (CATEGORY_EXISTS) — surface via
  // the existing $message.warning idiom instead of an unhandled throw from the click handler.
  // [W50 F1] awaited ACTION (w29 P2 shape): commit discards the persist boolean, and a failed
  // SQLite write used to read as a silent success the next DB read-back rolled back.
  try {
    const ok = await vm.$store.dispatch('category/addCategory', { categoryName: name })
    if (ok === false) { vm.$message.error(vm.$t('statsH.main.actionFailedMsg')); return }
  } catch (e) {
    if (e && e.code === 'CATEGORY_EXISTS') { vm.$message.warning(vm.$t('statsG.SideNav.catNameExistsWarn')); return }
    throw e
  }
  const list = vm.$store.state.category.list
  vm.catEditing = list[list.length - 1].categoryId
  vm.newCatName = name
  vm.$nextTick(() => {
    const inp = vm.$el.querySelector('.sn-cat-edit')
    if (inp) { inp.focus(); inp.select() }
  })
}

/** New tag: same position and interaction as "New Category"; the tag itself is still derived from #xxx in content, empty tags are stored in meta as placeholders.
 *  [D13 A4] the userTags meta put used to be fire-and-forget (.catch(() => {})): on a write
 *  failure the placeholder tag lived in memory only and silently disappeared after restart.
 *  The put is now awaited — on failure the in-memory setUserTags is rolled back and the failure
 *  is surfaced (same shape as the awaited-command R3 pattern). */
export async function createTag (vm) {
  try {
    const { value } = await vm.$prompt(vm.$t('statsE.SideNav.tagAutoCreateHint'), vm.$t('statsG.SideNav.newTagTitle'), {
      inputValue: '', inputPattern: /\S/, inputErrorMessage: vm.$t('statsE.SideNav.tagNameEmptyError')
    })
    const name = (value || '').trim().replace(/^#+/, '')
    if (!name) return
    const prev = vm.$store.state.ui.userTags.slice()
    const list = prev.slice()
    if (!list.includes(name) && !vm.tags.some(t => t.name === name)) list.push(name)
    // P3: a duplicate tag used to return silently — the prompt just vanished with no feedback.
    // F3 (2026-10-18): say "tag", not the borrowed "category with this name" text — dedicated
    // tagNameExistsWarn key, same warning idiom.
    if (list.length === prev.length) { vm.$message.warning(vm.$t('statsG.SideNav.tagNameExistsWarn')); return }
    // D15 single-writer (KV-USERTAGS-TRIPLE-WRITER): creation goes through the ONE owner action
    // ui/commitUserTags (same revert + surface policy as rename/remove); the toast here is just
    // this call site's surface for the rethrown failure.
    if (window.todoAPI && window.todoAPI.dbCall) {
      try {
        await vm.$store.dispatch('ui/commitUserTags', list)
      } catch (e) {
        vm.$message.error(vm.$t('statsG.SideNav.syncFailMsg') + ((e && e.message) ? `: ${e.message}` : ''))
      }
    }
  } catch { /* cancelled */ }
}

export async function addCategory (vm) {
  const name = vm.newCatName.trim() || (vm.$t('statsE.SideNav.categoriesLabel') + (vm.categories.length + 1))
  // D19-DOM2 (#9): duplicate live names are rejected by the store (CATEGORY_EXISTS) — surface
  // via the existing warning idiom and keep the editor open instead of an unhandled throw.
  // [W50 F1] awaited ACTION: a failed persist now surfaces (actionFailedMsg) instead of a
  // silent in-memory-only add that the next DB read-back silently reverted.
  try {
    const ok = await vm.$store.dispatch('category/addCategory', { categoryName: name })
    if (ok === false) { vm.$message.error(vm.$t('statsH.main.actionFailedMsg')); return }
  } catch (e) {
    if (e && e.code === 'CATEGORY_EXISTS') { vm.$message.warning(vm.$t('statsG.SideNav.catNameExistsWarn')); return }
    throw e
  }
  vm.newCatName = ''
}

// Empty name used to silently keep the old name; warn and keep editing so the user notices (see SideNav.saveCatEdit)
export async function saveCatEdit (vm, c) {
  if (vm.catEditing !== c.categoryId) return // blur fires after Esc-cancel: nothing left to save
  const n = vm.newCatName.trim()
  if (!n) {
    vm.$message.warning(vm.$t('statsG.SideNav.catNameEmptyWarn'))
    // [D13 A12] the warning kept catEditing set, but blur had already fired — the inline editor
    // sat unfocused (a zombie input the keyboard could not reach). Re-focus it so the user can
    // type immediately (same $nextTick refocus shape as startCatEdit/HabitView).
    vm.$nextTick(() => {
      const inp = vm.$el.querySelector('.sn-cat-edit')
      if (inp) inp.focus()
    })
    return
  }
  // Duplicate live names are rejected by the store (CATEGORY_EXISTS): the uncaught throw left
  // catEditing set while the blurred input became a zombie the keyboard could not reach.
  // Same contract as addCategory above: warn, keep the edit state, re-focus (same $nextTick
  // refocus patch as the empty-name branch).
  // [W50 F1] awaited ACTION (w29 P2 saveMgrEdit shape): the mutation's persist boolean was
  // discarded by commit — a failed SQLite rename now toasts actionFailedMsg and keeps the
  // editor open on the old name instead of silently closing as saved (and rolling back on the
  // next DB read-back).
  try {
    const ok = await vm.$store.dispatch('category/updateCategory', { categoryId: c.categoryId, categoryName: n })
    if (ok === false) {
      vm.$message.error(vm.$t('statsH.main.actionFailedMsg'))
      vm.newCatName = c.categoryName
      vm.$nextTick(() => {
        const inp = vm.$el.querySelector('.sn-cat-edit')
        if (inp) inp.focus()
      })
      return
    }
  } catch (e) {
    if (e && e.code === 'CATEGORY_EXISTS') {
      vm.$message.warning(vm.$t('statsG.SideNav.catNameExistsWarn'))
      vm.$nextTick(() => {
        const inp = vm.$el.querySelector('.sn-cat-edit')
        if (inp) inp.focus()
      })
      return
    }
    throw e
  }
  vm.catEditing = null
}

export function startCatEdit (vm, c) {
  vm.catEditing = c.categoryId
  vm.newCatName = c.categoryName
  vm.$nextTick(() => {
    const inp = vm.$el.querySelector('.sn-cat-edit')
    if (inp) { inp.focus(); inp.select() }
  })
}

/* ===== Sync: the icon spins for exactly the sync duration, then turns into a checkmark in place on completion;
   the result is clearly fed back via a top-right notification (success/failure); the checkmark is only an icon-state supplement ===== */
export async function syncNow (vm) {
  if (vm.spinning || vm.$store.state.todo.isSyncing) return
  vm.spinning = true
  try {
    // Check whether multi-device sync is enabled AND whether any devices are connected
    let anySyncOn = false
    let pairedCount = 0
    try {
      if (typeof window !== 'undefined' && window.crossPlatformAPI && typeof window.crossPlatformAPI.status === 'function') {
        const cp = await window.crossPlatformAPI.status()
        if (cp && (cp.running || cp.enabled)) anySyncOn = true
        if (cp && Array.isArray(cp.devices)) pairedCount += cp.devices.filter(d => d && !d.revokedAt).length
      }
    } catch { /* ignore */ }
    try {
      if (typeof window !== 'undefined' && window.todoAPI && typeof window.todoAPI.dbCall === 'function') {
        const ls = await window.todoAPI.dbCall('syncGetSettings', {})
        if (ls && ls.enabled) {
          anySyncOn = true
          const st = await window.todoAPI.dbCall('syncGetStatus', {}).catch(() => null)
          if (st && Array.isArray(st.peers)) pairedCount += st.peers.length
        }
      }
    } catch { /* ignore */ }
    await vm.$store.dispatch('todo/syncTodos')
    if (!anySyncOn) {
      vm.$notify({
        title: vm.$t('sync.tab'),
        message: vm.$t('sync.notEnabledHint'),
        type: 'info',
        duration: 3500,
        onClick: () => { try { vm.$store.commit('ui/openSettingsAt', 'sync') } catch { /* ignore */ } }
      })
      return
    }
    if (pairedCount === 0) {
      vm.$notify({
        title: vm.$t('sync.tab'),
        message: vm.$t('sync.savedWaitingDevices'),
        type: 'info',
        duration: 3000,
        onClick: () => { try { vm.$store.commit('ui/openSettingsAt', 'sync') } catch { /* ignore */ } }
      })
      return
    }
    vm.syncDone = true
    clearTimeout(vm._syncDoneTimer)
    vm._syncDoneTimer = setTimeout(() => { vm.syncDone = false }, 1400)
    vm.$notify({ title: vm.$t('statsE.SideNav.syncCompleteMsg'), message: vm.$t('statsG.SideNav.syncDoneMsg'), type: 'success', duration: 2000 })
  } catch (e) {
    vm.$notify({ title: vm.$t('statsE.SideNav.syncFailedMsg'), message: (e && e.message) || vm.$t('statsG.SideNav.syncFailMsg'), type: 'error', duration: 4000 })
  } finally { vm.spinning = false }
}

/* ===== Direct sidebar category operations (replacing the old "Manage Categories" modal) ===== */
export function dragStartCat (vm, o, e) {
  vm.catDragId = o.categoryId
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', String(o.categoryId))
}

export function dragOverCat (vm, o, e) {
  if (vm.catDragId == null || vm.catDragId === o.categoryId) return
  vm.dragOverId = o.categoryId
  // Decide whether to insert before or after the target based on the mouse being in the row's upper/lower half
  const rect = e.currentTarget.getBoundingClientRect()
  vm.dragPos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

export function dropOnCat (vm, o, e) {
  const from = vm.catDragId
  const pos = vm.dragPos || 'before'
  vm.catDragId = null
  vm.dragOverId = null
  vm.dragPos = null
  if (from == null || from === o.categoryId) return
  // [W57 F1] capture the pre-drop order FIRST: the awaited reorderCategories action returns
  // persist()'s boolean (commit discards it — W50 F1 commit-discard family), and on a failed
  // SQLite write the optimistic listSort is rolled back + toasted instead of silently
  // reverting on the next launch.
  const prevIds = vm.hierarchical.map(c => c.categoryId)
  const ids = vm.hierarchical.map(c => c.categoryId)
  const fi = ids.indexOf(from); const ti = ids.indexOf(o.categoryId)
  if (fi < 0 || ti < 0) return
  ids.splice(fi, 1)
  let insertAt = ids.indexOf(o.categoryId)
  if (pos === 'after') insertAt += 1
  ids.splice(insertAt, 0, from)
  reorderWithRollback(vm, ids, prevIds)
}

/** [W57 F1] shared reorder dispatch: awaited action + rollback/toast on a failed persist
 *  (same contract as saveCatEdit's ok === false branch). Exported for tests. */
export async function reorderWithRollback (vm, ids, prevIds) {
  const ok = await vm.$store.dispatch('category/reorderCategories', ids)
  if (ok === false) {
    vm.$store.commit('category/reorder', prevIds) // restore the previous listSort in memory (persist retries the failed rows)
    try { vm.$message.error(vm.$t('statsH.main.actionFailedMsg')) } catch { /* toast best-effort in tests */ }
  }
}

export function trashDragOver (vm, e) {
  if (vm.catDragId == null) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'move'
  vm.trashHot = true
}

export function dropOnTrash (vm) {
  const id = vm.catDragId
  vm.catDragId = null
  vm.dragOverId = null
  vm.trashHot = false
  const c = vm.$store.getters['category/byId'](id)
  if (c) vm.delCat(c)
}
