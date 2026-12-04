<template>

  <div v-if="visible" class="ob-mask" role="dialog" aria-modal="true" :aria-label="$t('onboarding.welcomeTitle')" @keydown.esc="onEsc">
    <!-- D6 (P3 2026-10-22): Esc no longer silently skips the WHOLE wizard — mid-wizard it steps
         back; on step 0 it confirms before finishing (see onEsc) -->
    <div class="ob-card">
      <h1 class="ob-title">{{ $t('onboarding.welcomeTitle') }}</h1>
      <p class="ob-sub">{{ $t('onboarding.welcomeSub') }}</p>

      <div v-show="step === 0" class="ob-step">
        <h2 class="ob-step__title">{{ $t('onboarding.stepLang') }}</h2>
        <p class="ob-step__sub">{{ $t('onboarding.langSub') }}</p>
        <div class="ob-opts" role="group" :aria-label="$t('onboarding.stepLang')">
          <button v-for="l in langs" :key="l[0]" type="button" class="ob-opt"
            :class="{ 'ob-opt--on': locale === l[0] }" :aria-pressed="locale === l[0]" @click="pickLocale(l[0])">{{ l[1] }}</button>
        </div>
      </div>

      <div v-show="step === 1" class="ob-step">
        <h2 class="ob-step__title">{{ $t('onboarding.stepTheme') }}</h2>
        <p class="ob-step__sub">{{ $t('onboarding.themeSub') }}</p>
        <div class="ob-opts" role="group" :aria-label="$t('onboarding.stepTheme')">
          <button v-for="m in [['light', $t('onboarding.themeLight')], ['dark', $t('onboarding.themeDark')], ['system', $t('onboarding.themeSystem')]]"
            :key="m[0]" type="button" class="ob-opt"
            :class="{ 'ob-opt--on': colorMode === m[0] }" :aria-pressed="colorMode === m[0]" @click="pickTheme(m[0])">{{ m[1] }}</button>
        </div>
      </div>

      <div v-show="step === 2" class="ob-step">
        <h2 class="ob-step__title">{{ $t('onboarding.stepCats') }}</h2>
        <p class="ob-step__sub">{{ $t('onboarding.catsSub') }}</p>
        <div v-if="seedCats" class="ob-cats" aria-hidden="true">
          <span class="ob-cat" style="--dot:var(--brand)">{{ $t('onboarding.catWork') }}</span>
          <span class="ob-cat" style="--dot:#f2a63b">{{ $t('onboarding.catStudy') }}</span>
          <span class="ob-cat" style="--dot:#7ac74f">{{ $t('onboarding.catLife') }}</span>
        </div>
        <div class="ob-opts" role="group" :aria-label="$t('onboarding.stepCats')">
          <button type="button" class="ob-opt" :class="{ 'ob-opt--on': seedCats }"
            :aria-pressed="!!seedCats" @click="seedCats = true">{{ $t('onboarding.catsKeep') }}</button>
          <button type="button" class="ob-opt" :class="{ 'ob-opt--on': !seedCats }"
            :aria-pressed="!seedCats" @click="seedCats = false">{{ $t('onboarding.catsSkip') }}</button>
        </div>
      </div>

      <div v-show="step === 3" class="ob-step">
        <h2 class="ob-step__title">{{ $t('onboarding.stepClose') }}</h2>
        <p class="ob-step__sub">{{ $t('onboarding.closeSub') }}</p>
        <div class="ob-opts" role="group" :aria-label="$t('onboarding.stepClose')">
          <button type="button" class="ob-opt" :class="{ 'ob-opt--on': closeAction === 'tray' }"
            :aria-pressed="closeAction === 'tray'" @click="pickClose('tray')">{{ $t('onboarding.closeTray') }}</button>
          <button type="button" class="ob-opt" :class="{ 'ob-opt--on': closeAction === 'exit' }"
            :aria-pressed="closeAction === 'exit'" @click="pickClose('exit')">{{ $t('onboarding.closeExit') }}</button>
        </div>
      </div>

      <div class="ob-foot">
        <button type="button" class="ob-link" @click="finish">{{ $t('onboarding.skip') }}</button>
        <div class="ob-foot__main">
          <button v-if="step > 0" type="button" class="ob-btn" @click="prev">{{ $t('onboarding.prev') }}</button>
          <button type="button" class="ob-btn ob-btn--primary" @click="next">
            {{ step < 3 ? $t('onboarding.next') : $t('onboarding.done') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import i18n, { setLocale, SUPPORTED } from '../i18n/index.js'
import dialogA11y from '../utils/dialogA11y.js'
import { commit as commitCommand } from "../utils/commandBus.js"
/** First-run setup wizard: language -> color mode -> default categories -> close-button behavior (triggered only on fresh installs; existing data silently skips and backfills the flag) */
const LS_ONBOARD = 'onboardingDone'
/* Kept disabled (2026-09-08 user call): the settings switch + a one-shot tray balloon on first
   close-to-tray cover the close-behavior discovery without a first-run wizard. The close-action
   step below stays as dead-until-enabled code so re-enabling is a one-line flip. */
const ONBOARDING_ENABLED = false

export default {
  name: 'OnboardingWizard',
  mixins: [dialogA11y],
  data: () => ({ visible: false, step: 0, locale: 'zh-CN', colorMode: 'light', seedCats: true, closeAction: 'tray', langs: SUPPORTED }),
  async mounted () {
    // D6 (P2 2026-10-22): reminder-notification click locate. This component mounts with the main
    // shell layout (and survives the ONBOARDING_ENABLED early return below), so it hosts the
    // 'reminder-open-task' subscription: route to the task's view (today for dated tasks, the
    // todo box for undated ones) and open the edit panel. Locked screens never reveal data.
    // [W72-F1] guard the todoAPI host itself first — the typeof check below still dereferences
    // window.todoAPI, which is undefined on the browser debug host (crash on every mount).
    if (window.todoAPI && typeof window.todoAPI.onReminderOpenTask === 'function') {
      window.todoAPI.onReminderOpenTask(p => this.locateFromNotification(p))
    }
    if (!ONBOARDING_ENABLED) { try { localStorage.setItem(LS_ONBOARD, '1') } catch (e) { /* ignore */ } return }
    // When partitioned storage/privacy mode disables LS, getItem throws: same try wrapper as SettingsModal so wizard mounting never crashes
    let onboarded = false
    let hasSettings = false
    try {
      onboarded = !!localStorage.getItem(LS_ONBOARD)
      hasSettings = !!localStorage.getItem('settingsState')
    } catch (e) { /* storage disabled -> treat as fresh */ }
    if (onboarded) return
    // Existing-user protection: never show the wizard if settings were saved or the DB already has tasks (backfill the flag to avoid future false triggers)
    if (hasSettings) { try { localStorage.setItem(LS_ONBOARD, '1') } catch (e) { /* ignore */ } return }
    // DB meta dual-write flag: recognizes existing users even after localStorage is cleared (partition reset / cache clear)
    try {
      const done = await window.todoAPI.dbCall('getMeta', 'onboardingDone')
      if (String(done) === '1') { localStorage.setItem(LS_ONBOARD, '1'); return }
    } catch (e) { /* Debug host fallback: treat as fresh install */ }
    try {
      const n = await window.todoAPI.dbCall('countAll')
      if (Number(n) > 0) { localStorage.setItem(LS_ONBOARD, '1'); this.markDoneInDb(); return }
    } catch (e) { /* Browser debug host fallback: treat as fresh install and continue the wizard */ }
    try { await this.$store.dispatch('category/init') } catch (e) { /* Load failure must not block the wizard */ }
    this.locale = i18n.global.locale
    this.colorMode = this.$store.state.settings.colorMode || 'light'
    this.closeAction = this.$store.state.settings.closeActionMinimize === false ? 'exit' : 'tray'
    this.visible = true
  },
  // [W45-F1] Same family as TaskAccountModal: this wizard is permanently mounted (layout.vue)
  // with a v-if root, but `visible` only flips true asynchronously inside init/mounted — the
  // mixin's mounted-time ensureDlgRoot() saw a comment node and trapped the wrong (shell) root,
  // leaving no focus trap and no initial focus. Re-resolve the root once the DOM actually exists.
  watch: {
    visible (v) { if (v) this.$nextTick(() => this.ensureDlgRoot()) }
  },
  methods: {
    // D6 (P2 2026-10-22): notification-click locate (see mounted). Minimal locate = switch to the
    // task's view and open the edit panel via the existing ui/openEdit channel.
    locateFromNotification (p) {
      const taskId = p && p.taskId
      if (!taskId || !this.$store) return
      const st = this.$store.state
      if (st.ui.isLocked) return // a locked app must not be revealed by a reminder click (D10 twin)
      const t = st.todo.todoList.find(x => x.taskId === taskId)
      if (!t) return
      const route = t.dayStart ? 'todo-list-today' : 'todo-list-todo-box'
      const open = () => this.$store.commit('ui/openEdit', t)
      if (this.$route && this.$route.name === route) open()
      else this.$router.push({ name: route }).then(open).catch(open)
    },
    // D6 (P3 2026-10-22): Esc = step back mid-wizard; on step 0 confirm before skipping
    onEsc () {
      if (this.step > 0) { this.prev(); return }
      this.$confirm(this.$t('onboarding.escSkipConfirm'), this.$t('onboarding.welcomeTitle'), {
        confirmButtonText: this.$t('onboarding.skip'),
        cancelButtonText: this.$t('onboarding.prev'),
        type: 'warning'
      }).then(() => this.finish()).catch(() => {})
    },
    pickLocale (l) { this.locale = l; setLocale(l) },
    pickTheme (m) { this.colorMode = m; this.$store.dispatch('settings/update', { colorMode: m }) },
    pickClose (v) { this.closeAction = v; this.$store.dispatch('settings/update', { closeActionMinimize: v === 'tray' }) },
    prev () { if (this.step > 0) this.step-- },
    next () { this.step < 3 ? this.step++ : this.finish() },
    finish () {
      this.visible = false
      // [W45-F1] Partitioned storage / privacy mode throws on LS writes: wrap like the other
      // three setItem sites in this file — the DB dual-write below remains the fallback record.
      try { localStorage.setItem(LS_ONBOARD, '1') } catch (e) { /* storage disabled */ }
      this.markDoneInDb()
      if (this.seedCats) this.renameSeedCats()
      // First-run journey: after the wizard exits, hand off to the full user journey (create task → start focus → switch view → drag schedule → completion page)
      // Delay = wait for ob-mask removal from the DOM so the spotlight mask doesn't stack with the wizard (the three-layer popup storm defense from dual-Persona testing)
      import('../utils/onboardingTours.js').then(m => { setTimeout(() => m.runJourney(true), 700) })
    },
    /** DB meta dual-write: prevents the wizard from popping up again after localStorage is lost (cache clear / partition reset) */
    markDoneInDb () {
      try { commitCommand("meta", "put", ['onboardingDone', '1']).catch(() => {}) } catch (e) { /* Debug host fallback */ }
    },
    /** Rename seed categories to the chosen language only when they still carry the initial Chinese default names (untouched by the user) */
    async renameSeedCats () {
      // Seed categories are named by the current locale on first creation; later upgrades only rename the "initial default names" (protects user-renamed categories from being overwritten)
      // Comparison strategy: backward compatible with older versions -- if the DB still holds the zh default name it also counts as initial (upgrade scenario)
      // [W51-F1] This used to go through the legacy mutation channel that DISCARDS the persist
      // boolean (W50 F1 / w29 P2 forbid it): a failed SQLite rename read as success and was
      // silently rolled back by the next DB read-back. Awaited action now; at wizard finish a
      // failure only warns (non-blocking), but it is never silent again.
      const seeds = [[100001, 'onboarding.catWork'], [100002, 'onboarding.catStudy'], [100003, 'onboarding.catLife']]
      for (const [id, key] of seeds) {
        const c = this.$store.state.category.list.find(x => x.categoryId === id)
        if (!c) continue
        // 兼容 en 首启(category.js 按语言播 'Work'/'Study'/'Life' 种子名),之后切回中文也能识别为初始名
        const initialNames = { 'onboarding.catWork': ['工作', 'Work'], 'onboarding.catStudy': ['学习', 'Study'], 'onboarding.catLife': ['生活', 'Life'] }[key]
        if (initialNames.includes(c.categoryName) || c.categoryName === this.$t(key)) {
          const ok = await this.$store.dispatch('category/updateCategory', { categoryId: id, categoryName: this.$t(key) })
          if (ok === false) console.warn('[onboarding] seed category rename failed to persist:', id)
        }
      }
    }
  },

  beforeUnmount () { /* No persistent listeners */ }
}
</script>
<style>
.ob-btn {
  height: var(--ctl-h-lg); padding: 0 16px; border: 1px solid var(--line-strong); border-radius: var(--radius-ctl);
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent; color: var(--text-1); font-size: var(--fs-md); cursor: pointer;
  transition: border-color var(--t-fast), background var(--t-fast), color var(--t-fast);
}
.ob-btn:hover { border-color: var(--brand); color: var(--brand); }
.ob-btn--primary:hover { color: #fff; }
/* Solid primary keeps white text on hover (hover-contrast gate) */
.ob-btn--primary { background: var(--brand); border-color: var(--brand); color: #fff; }
/* Hover darkens to the brand-dark tier, same grammar as .primary in base.css */
.ob-btn--primary:hover { background: var(--brand-dark); color: #fff; }
.td-item:hover .td-meta .td-ico, .td-item.selected .td-meta .td-ico { opacity: .75; }
.td-item:hover .td-meta .td-snow, .td-item.selected .td-meta .td-snow { opacity: 1; }
/* ==================== 预览模式（浏览器/主应用访问小组件路由） ====================
   桌面小组件窗口本体保持深色玻璃（贴桌面壁纸）；浏览器/主应用预览时套用项目 tokens。 */

/* ===== 首启配置向导（OnboardingWizard）===== */
.ob-mask {
  position: fixed; inset: 0; z-index: var(--z-overlay);
  display: flex; align-items: center; justify-content: center;
  background: rgba(0, 0, 0, .45);
}
.ob-card {
  width: 460px; max-width: calc(100vw - 48px);
  background: var(--panel, #fff); color: var(--text-1);
  border-radius: var(--radius-lg, 12px);
  padding: 32px 36px 24px;
  box-shadow: 0 16px 48px rgba(0, 0, 0, .24);
}
.ob-title { margin: 0; font-size: 22px; font-weight: 600; text-align: center; }
.ob-sub { margin: var(--space-2, 8px) 0 var(--space-5, 20px); font-size: var(--fs-md); color: var(--text-3); text-align: center; }
.ob-step__title { margin: 0 0 var(--space-1, 4px); font-size: var(--fs-lg); font-weight: 600; }
.ob-step__sub { margin: 0 0 var(--space-4, 16px); font-size: var(--fs-sm); color: var(--text-3); }
.ob-opts { display: flex; gap: var(--space-2, 8px); flex-wrap: wrap; }
.ob-opt {
  padding: 8px 18px; border: 1px solid var(--line-strong); border-radius: var(--radius-pill);
  background: transparent; color: var(--text-1); font-size: var(--fs-md); cursor: pointer;
  transition: border-color var(--t-fast), background var(--t-fast), color var(--t-fast);
}
.ob-opt:hover { border-color: var(--brand); }
.ob-opt--on { border-color: var(--brand); background: var(--brand-light); color: var(--brand-text); font-weight: 600; }
.ob-cats { display: flex; gap: var(--space-2, 8px); margin-bottom: var(--space-4, 16px); }
.ob-cat {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 12px; border-radius: var(--radius-pill);
  background: var(--gray-bg); font-size: var(--fs-sm); color: var(--text-2);
}
.ob-cat::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--dot, var(--brand)); }
.ob-foot { display: flex; align-items: center; justify-content: space-between; margin-top: 28px; }
.ob-foot__main { display: flex; gap: var(--space-2, 8px); }
.ob-link { border: 0; background: none; color: var(--text-3); font-size: var(--fs-sm); cursor: pointer; padding: 6px 4px; }
.ob-link:hover { color: var(--text-2); text-decoration: underline; }
/* 首旅旅程·拖拽阶段横幅(无遮罩:拖拽需要列表和时间轴两端都可交互) */
.tour-journey-banner {
  position: fixed; left: 50%; bottom: 84px; transform: translateX(-50%);
  z-index: var(--z-modal, 3000);
  display: inline-flex; align-items: center; gap: 12px;
  padding: 12px 18px; border-radius: var(--radius-md, 10px);
  background: var(--brand); color: #fff; font-size: var(--fs-md, 14px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, .18);
}
.tour-journey-skip {
  border: 1px solid rgba(255, 255, 255, .6); border-radius: var(--radius-pill, 999px);
  background: transparent; color: #fff; font-size: var(--fs-sm, 13px);
  padding: 4px 12px; cursor: pointer; white-space: nowrap;
}
.tour-journey-skip:hover { background: rgba(255, 255, 255, .15); }
</style>
