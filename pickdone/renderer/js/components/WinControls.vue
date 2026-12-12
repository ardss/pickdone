<template>

  <div class="ui-titlebar" @dblclick="onDblClick">
    <div class="ui-titlecontrols">
      <button class="ui-btn minimize" :title="$t('statsD.WinControls.minimize')" :aria-label="$t('statsD.WinControls.minimize')" @click="minimize">
        <svg viewBox="0 0 10.2 10.2"><path d="M0.6,5.1h9" stroke="var(--text-1, #333)" stroke-width="1" fill="none"/></svg>
      </button>
      <button v-if="!maxed" class="ui-btn maximize" :title="$t('statsD.WinControls.maximize')" :aria-label="$t('statsD.WinControls.maximize')" @click="toggleMax">
        <svg viewBox="0 0 10 10"><path d="M0,0v10h10V0H0z M9,9H1V1h8V9z"/></svg>
      </button>
      <button v-else class="ui-btn maximize" :title="$t('statsD.WinControls.restore')" :aria-label="$t('statsD.WinControls.restore')" @click="toggleMax">
        <svg viewBox="0 0 10.2 10.1"><path d="M2.1,0v2H0v8.1h8.2v-2h2V0H2.1z M7.2,9.2H1.1V3h6.1V9.2z M9.2,7.1h-1V2H3.1V1h6.1V7.1z"/></svg>
      </button>
      <button class="ui-btn close" :title="$t('statsD.WinControls.close')" :aria-label="$t('statsD.WinControls.close')" @click="close">
        <svg viewBox="0 0 10 10"><polygon points="10.2,0.7 9.5,0 5.1,4.4 0.7,0 0,0.7 4.4,5.1 0,9.5 0.7,10.2 5.1,5.8 9.5,10.2 10.2,9.5 5.8,5.1"/></svg>
      </button>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * Custom-drawn title bar controls (implemented item by item, referencing ui-titlebar / ui-titlecontrols)
 * Owner decision 2026-12-05: the strip merges with the sidebar's top (brand) row into one full-width
 * var(--titlebar-h) (32px) bar; the brand mark itself is rendered by SideNav inside this strip.
 * Windows 11 caption geometry: buttons 46x32, 10px glyphs; double-click the drag strip to maximize;
 * the three button SVG paths come from the project baseline.
 */
export default {
  name: 'WinControls',
  data () { return { maxed: false } },
  methods: {
    minimize () { window.todoAPI.minimize() },
    async toggleMax () {
      await window.todoAPI.maximize()
      window.todoAPI.isMaximized().then(v => { this.maxed = !!v }).catch(() => {})
    },
    close () { window.todoAPI.closeRequest() },
    /* Whole-strip drag area: double-click toggles maximize, but a double click landing on a
       caption button must stay a no-op (Windows caption-button behaviour) */
    onDblClick (e) { if (e.target && e.target.closest && e.target.closest('.ui-btn')) return; this.toggleMax() },
    /* Coalesce resize bursts: window dragging/resizing fires `resize` dozens of times per second and
       each one used to cost a full async isMaximized IPC round-trip just to toggle a cosmetic
       max/restore icon. One trailing poll per ~150ms burst is visually indistinguishable. */
    scheduleMaxPoll () {
      if (this._maxTimer) return
      this._maxTimer = setTimeout(() => {
        this._maxTimer = null
        window.todoAPI.isMaximized().then(v => { this.maxed = !!v }).catch(() => {})
      }, 150)
    }
  },
  mounted () {
    window.todoAPI.isMaximized().then(v => { this.maxed = !!v }).catch(() => {})
    this._onMax = () => this.scheduleMaxPoll()
    window.addEventListener('resize', this._onMax)
    // focus-visible 恢复:启动首帧初始焦点常落在最小化钮上,直接开 outline 会在标题栏凭空亮一个框。
    // 规避:默认抑制;用户一旦用键盘(Tab/方向键等)切换焦点即进入 key 模式启用 outline,mouse 活动则回到抑制。
    this._onFirstKey = (e) => {
      if (e.key === 'Tab' || e.key.startsWith('Arrow')) {
        this.$el.setAttribute('data-focus-mode', 'key')
        window.removeEventListener('keydown', this._onFirstKey, true)
      }
    }
    this._onMouse = () => {
      if (this.$el.getAttribute('data-focus-mode') === 'key') this.$el.setAttribute('data-focus-mode', 'mouse')
    }
    window.addEventListener('keydown', this._onFirstKey, true)
    window.addEventListener('pointerdown', this._onMouse, true)
  },
  beforeUnmount () {
    if (this._maxTimer) { clearTimeout(this._maxTimer); this._maxTimer = null }
    window.removeEventListener('resize', this._onMax)
    window.removeEventListener('keydown', this._onFirstKey, true)
    window.removeEventListener('pointerdown', this._onMouse, true)
  },

}
</script>
<style>/* ============ 无边框窗口自绘标题栏（设计稿 ui-titlebar/ui-titlecontrols） ============ */
/* Owner decision 2026-12-05: one full-width var(--titlebar-h) strip merged with the sidebar's
   brand row — the brand mark is drawn by SideNav on top of this strip's left section, so the
   left area here stays free (flex spacer). Whole strip is a drag region; buttons opt out. */
.ui-titlebar {
  position: fixed; top: 0; right: 0; left: 0; z-index: var(--z-titlebar);
  display: flex; align-items: center; height: var(--titlebar-h);
  background: var(--panel, #fff); border-bottom: 1px solid var(--line);
  -webkit-app-region: drag; cursor: default;
}
.ui-titlecontrols { display: flex; flex-shrink: 0; height: 100%; margin-left: auto; -webkit-app-region: no-drag; }
.ui-btn {
  width: 46px; height: 32px; margin: 0; padding: 0; background: transparent;
  border: 0; outline: 0; display: flex; align-items: center; justify-content: center;
}
/* Windows 11 caption glyph metrics: 10px in a 46x32 button */
.ui-btn svg { width: 10px; height: 10px; }
/* 跟随主题变量：深色模式下标题栏常悬浮在深色表面上，固定 #333 会不可见 */
.ui-btn svg path, .ui-btn svg polygon, .ui-btn svg rect { fill: var(--text-1, #333); }
/* 最小化为直线描边（fill 画不出零面积直线的轮廓），跟随主题色 */
.ui-btn svg path[stroke] { fill: none; stroke: var(--text-1, #333); }
.ui-btn:hover { background: rgba(0,0,0,.08); }
/* [W69-F1] dark theme: the titlebar floats on the near-black --bg, so the black hover film is
   invisible (same failure the .sn-account-gear dark override fixed). White film in dark; the
   close button keeps its #c42b1c hover regardless of theme. */
html[data-theme="dark"] .ui-btn:hover { background: rgba(255,255,255,.08); }
/* 窗口镶边按钮的键盘焦点指示:默认抑制(启动首帧初始焦点常落在最小化钮上,凭空亮框),
   键盘输入(Tab/方向键)把根节点切到 data-focus-mode="key" 后给品牌色 1px 替代 outline */
.ui-btn:focus-visible { outline: none; }
.ui-titlebar[data-focus-mode="key"] .ui-btn:focus-visible { outline: 1px solid var(--brand, #0f9d8f); outline-offset: -1px; }
.ui-btn.close:hover { background: #c42b1c; }
.ui-btn.close:hover svg path, .ui-btn.close:hover svg polygon, .ui-btn.close:hover svg rect { fill: #fff; }
</style>
