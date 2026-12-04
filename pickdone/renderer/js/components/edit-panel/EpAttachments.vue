<template>
  <!-- section="bar": content toolbar entries; section="list": thumbnails + file rows.
       One component in two slots keeps the original DOM order (bar sits under the
       description, the lists under the deadline row). -->
  <template v-if="section === 'bar'">
    <!-- Content toolbar: image/attachment entries unified on the description area (the standalone "upload image" row was merged in, Option B) -->
    <div class="ep-attach-bar">
      <span class="ep-attach-btn" role="button" tabindex="0" :aria-label="$t('statsJ.EditPanel.imagesLabel')"
            @click="$emit('pick', 'img')" @keydown="onPickKey('img', $event)">
        <app-icon name="pic" :size="16" class="ep-ico"/>{{ $t('statsJ.EditPanel.imagesLabel') }}<b v-if="imgList.length" class="ep-attach-n">{{ imgList.length }}</b>
      </span>
      <span class="ep-attach-btn" role="button" tabindex="0" :aria-label="$t('statsJ.EditPanel.attachmentsLabel')"
            @click="$emit('pick', 'file')" @keydown="onPickKey('file', $event)">
        <app-icon name="file" :size="12"/>{{ $t('statsJ.EditPanel.attachmentsLabel') }}<b v-if="fileList.length" class="ep-attach-n">{{ fileList.length }}</b>
      </span>
    </div>
  </template>
  <template v-else>
    <div class="ep-imgs" v-if="imgList.length" :key="'imgs' + arriveTick">
      <div v-for="(im,i) in imgList" :key="i" class="ep-img-cell">
        <!-- sec-synced-remote-img-beacon: only local:// urls render as <img>. A synced remote url
             gets an inert placeholder cell — no :src binding (no beacon on paint), no 'preview'
             emit. The entry STAYS in imgList (EditPanel persists the list verbatim; stripping it
             would delete the peer's attachment record on next save). -->
        <!-- w30 P1: the ok/missing/syncing decision now comes from utils/attachmentState.js
             (attachmentStateOf) — the same pure mapping the task-list thumbnail is specified to
             consume (TodoItem.vue is territory-frozen; it keeps its own logic until unlocked). -->
        <button v-if="imState(im) === 'ok'" type="button" class="ep-img-btn" :aria-label="$t('statsJ.EditPanel.zoomImage') + (Number(i)+1)" @click="$emit('preview', im.url)">
          <img :src="im.url" alt="" loading="lazy" @error="onImgErr($event, im)" @load="onImgLoad($event)">
        </button>
        <!-- W29 (2026-11-01) explicit-missing state: the startup migration (main/attachment-migrate.js)
             marks entries whose legacy host-form url could NOT be reverse-resolved to a real on-disk
             file with `missing: true`. Those render as a labeled placeholder (filename + the existing
             attachmentMissing i18n text) instead of a silently broken <img> — the fourth
             "裂图" report must be impossible to miss. -->
        <span v-else-if="imState(im) === 'missing'" class="ep-img-btn ep-img-remote ep-img-missing" role="img" :aria-label="remotePlaceholderName(im)">
          <span class="ep-img-remote__name">{{ remotePlaceholderName(im) }}</span>
          <span class="ep-img-remote__hint">{{ $t('statsJ.EditPanel.attachmentMissing') }}</span>
        </span>
        <!-- W23 (2026-10-31) dead-gray-cell fix: the placeholder used to be a featureless empty
             span — LAN-synced metadata rows (or any non-local url) showed as an unlabeled gray
             block. It now shows the attachment's filename on the first line plus the existing
             attachmentMissing hint, so "列图"-looking gray cells become identifiable rows.
             PULL CHAIN VERDICT (W23): no targeted "fetch this attachment" IPC exists for a
             non-local url — open-file with an https url routes to isSafeExternal/openExternalSafely
             (handlers/attachments.js:82), i.e. wiring a click here would fire an external browser
             open (the exact beacon/IP-leak class sec-synced-remote-img-beacon exists to prevent).
             So the cell stays inert-but-labeled. The REAL missing-file case (local:// key whose
             bytes are not pulled yet) already renders as <img> → ep-img-broken, and its pull chain
             exists: open-file kicks notifySyncChange('attachment-missing-open') and toasts the
             same attachmentMissing text. -->
        <span v-else class="ep-img-btn ep-img-remote" role="img" :aria-label="remotePlaceholderName(im)">
          <span class="ep-img-remote__name">{{ remotePlaceholderName(im) }}</span>
          <span class="ep-img-remote__hint">{{ $t('statsJ.EditPanel.attachmentMissing') }}</span>
        </span>
        <b class="x close-x close-x--sm" role="button" tabindex="0" :aria-label="$t('statsJ.EditPanel.removeImage')" @click.stop="$emit('remove', 'imgList', i)" @keydown="onRemoveKey('imgList', i, $event)"></b>
      </div>
    </div>
    <div v-for="(f,i) in fileList" :key="'f'+i" class="ep-file">
      <app-icon name="file" :size="12" style="opacity:.6"/> {{f.name}} <a role="button" tabindex="0" @click.prevent.stop="openFileUrl(f)" @keydown="onOpenFileKey(f, $event)">{{ $t('statsJ.EditPanel.openBtn') }}</a> <b class="x close-x close-x--sm" role="button" tabindex="0" :aria-label="$t('statsJ.EditPanel.removeFile')" @click.stop="$emit('remove', 'fileList', i)" @keydown="onRemoveKey('fileList', i, $event)"></b>
    </div>
  </template>
</template>

<script lang="ts">
/**
 * EditPanel attachments block (S4 split 2026-09-12): toolbar entries + thumbnails +
 * file rows. Uploads, removal (with the 5.5s disk-delete guard) and the preview mask
 * stay in EditPanel.vue because imgList/fileList are save-pipeline state owned by
 * the parent; this component emits pick/preview/remove.
 */
// [component-fixes] pure-start — keep pure & framework-free
/** P2e (2026-09-19 UX review round 2): 'attachments-arrived' carries the landed file's key — only
 *  bump the re-key tick when it belongs to THIS todo's attachments, otherwise unrelated arrivals
 *  (other todo / other peer) flicker the grid for nothing. Matches on the item `key` field or the
 *  url basename (older rows may lack `key`). An empty local list never matches; a key-less event
 *  keeps legacy behavior (always bump) since there is nothing to compare against. */
function arrivalTouchesCurrent (lists, key) {
  if (!key) return true
  const local = []
  for (const list of lists) {
    for (const it of (list || [])) {
      if (!it) continue
      if (it.key) local.push(String(it.key))
      if (it.url) local.push(String(it.url).split('/').pop())
    }
  }
  if (!local.length) return false
  if (local.includes(key)) return true
  let decoded = key
  try { decoded = decodeURIComponent(key) } catch (e) { /* keep raw */ }
  return decoded !== key && local.includes(decoded)
}
// [component-fixes] pure-end
import { logger } from '../../utils/logger.js'
import { isRenderableAttachmentUrl } from '../../utils/core.js'
import { roleButtonActivate } from '../../utils/roleButtonKey.js' // [D18-DOM3] Space+Enter button activation
import { attachmentStateOf, shouldKickPull } from '../../utils/attachmentState.js' // [w30 P1] shared state mapping

export default {
  name: 'EpAttachments',
  props: {
    section: { type: String as any, default: 'list' }, // 'bar' | 'list'
    imgList: { type: Array as any, default: () => [] },
    fileList: { type: Array as any, default: () => [] }
  },
  emits: ['pick', 'preview', 'remove'],
  data () {
    return {
      // P1-8 (2026-09-19 UX review): LAN-pulled attachment files land on disk AFTER the todo row
      // arrived; the main process emits 'attachments-arrived' per file. Bumping this counter
      // re-keys the image grid, forcing fresh <img> loads for previously-failed thumbnails.
      arriveTick: 0
    }
  },
  mounted () {
    if (typeof window !== 'undefined' && window.todoAPI && window.todoAPI.onSyncEvent) {
      const off = window.todoAPI.onSyncEvent(evt => {
        if (evt && evt.type !== 'attachments-arrived') return
        // P2e: only arrivals for THIS todo's attachment keys re-key the grid
        if (!arrivalTouchesCurrent([this.imgList, this.fileList], evt.key)) return
        this.arriveTick++
      })
      this._offArrive = typeof off === 'function' ? off : null
    }
  },
  beforeUnmount () {
    if (this._offArrive) { try { this._offArrive() } catch (e) { /* already gone */ } this._offArrive = null }
  },
  methods: {
    /* [D18-DOM3] ARIA button pattern: Space joins Enter on the pickers, image/file removes and open links */
    onPickKey (what, e) { roleButtonActivate(function () { this.$emit('pick', what) }).call(this, e) },
    onRemoveKey (list, i, e) { roleButtonActivate(function () { this.$emit('remove', list, i) }, { stop: true }).call(this, e) },
    onOpenFileKey (f, e) { roleButtonActivate(function () { this.openFileUrl(f) }, { stop: true }).call(this, e) },
    isRenderableAttachmentUrl,
    /* [w30 P1] the shared pure mapping (attachmentStateOf) — 'ok' | 'missing' | 'syncing'
       (the runtime 'broken' overlay is the ep-img-broken DOM class, see onImgErr). */
    imState (im) { return attachmentStateOf(im, null) },
    /* W23: label for a non-renderable synced row — prefer the stored name, fall back to the
       decoded url basename (same decode-or-raw fallback as attachmentPath in main/attachments.js) */
    remotePlaceholderName (im) {
      if (im && im.name) return String(im.name)
      let u = (im && im.url) ? String(im.url) : ''
      if (u.startsWith('local://')) u = u.slice(8)
      while (u.startsWith('/')) u = u.slice(1)
      try { u = decodeURIComponent(u) } catch (e) { /* malformed encoding: keep raw */ }
      return u.split('/').pop() || u
    },
    /* 粘贴/上传失败的兜底：不显示 Chromium 碎图图标，改用居中感叹号占位（视觉上与关闭✕可区分）
       W29 (2026-11-01) sync race repair: in the LAN-sync scenario the metadata row can arrive
       BEFORE the file's bytes are pulled — the <img> errors immediately ("先裂后好"). On the
       FIRST error for an entry we now kick the existing missing-file pull chain (open-file →
       main notifies 'attachment-missing-open' → the pull lands → 'attachments-arrived' fires →
       the arriveTick re-key above remounts this grid with fresh <img> elements = one automatic
       retry). Only if the retry ALSO fails does the ep-img-broken placeholder stay. The guard
       flag lives on the entry object (parent-owned list state), so each url pulls at most once
       per panel mount — no retry storm against a genuinely dead key. */
    onImgErr (e, im) {
      const img = (e && e.target) as HTMLElement
      if (img) img.classList.add('ep-img-broken')
      if (!im) return
      // [w30 P1] the pull-kick decision (local-only, one-shot guard) moved to the shared pure
      // mapping in utils/attachmentState.js — same semantics, one implementation for every
      // thumbnail surface.
      const url = String(im.url || '')
      if (!shouldKickPull(im)) {
        // w30 P1 observability: a SECOND error after the pull retry already fired = the key is
        // genuinely broken ('broken' state in attachmentState terms). Log the key so "which
        // layer failed first" is traceable against main/protocol.js's nf-* reason logs.
        if (im.__pullTried && url.startsWith('local://')) {
          console.warn('[ep-img-broken] key=' + url.slice('local://'.length))
        }
        return
      }
      try {
        // fire-and-forget: the result only matters via the attachments-arrived re-key; open-file's
        // own missing-toast already tells the user why the image is gray.
        Promise.resolve(window.todoAPI.openFile(url)).catch(() => { /* pull kick is best-effort */ })
      } catch (err) { logger.warn('attachment pull-kick failed: ' + ((err && err.message) || err)) }
    },
    // PR #221: a previous transient 404 must not leave a permanent broken-image marker after pixels load.
    onImgLoad (e) { (e.target as HTMLElement).classList.remove('ep-img-broken') },
    openFileUrl (f) {
      // Missing-file guard (LAN-synced attachments): the metadata row can arrive before the
      // file is pulled over sync — toast a friendly notice instead of a silent failure.
      Promise.resolve(window.todoAPI.openFile(f.url)).then((r) => {
        if (r && r.missing) {
          // Toasts ride the $message wrapper (installToastBelowChrome) so 6s notices drop
          // 64px below the quick-add/search chrome instead of covering it (W78-F2).
          const m = (this as any).$message
          if (m) m({ type: 'warning', message: (this as any).$t('statsJ.EditPanel.attachmentMissing'), duration: 6000, showClose: true })
        }
        // Fault-7 (D12): the main handler now maps shell.openPath's error-string resolution to a
        // structured { ok:false, error } instead of claiming success — surface it; the old code
        // silently did nothing when the OS refused the open.
        // [UX-audit row 11] the toast keeps the short human prefix only; the raw OS error string
        // stays in the renderer log above.
        if (r && r.error) {
          logger.error('open-file failed: ' + r.error)
          const m = (this as any).$message
          if (m) m({ type: 'error', message: (this as any).$t('statsJ.EditPanel.attachmentOpenFailed'), duration: 6000, showClose: true })
        }
      }).catch((err) => {
        // Invoke-level failure (e.g. the locked gate in main/handlers/attachments.js 'open-file',
        // or a dead IPC bridge). The old empty catch claimed these "keep their existing reporting
        // path", but an explicit catch prevents the global unhandledrejection capture
        // (utils/logger.js installGlobalErrorCapture) from ever firing — the failure was silent.
        // D14-A14: surface it to the user too (same friendly-toast shape as the missing-file case
        // above), not just the renderer log.
        // [UX-audit row 11] the raw exception text no longer rides the toast; it stays in the log.
        logger.error('open-file invoke failed: ' + ((err && (err.message || err)) || 'unknown'), err && err.stack)
        const m = (this as any).$message
        if (m) m({ type: 'error', message: (this as any).$t('statsJ.EditPanel.attachmentOpenFailed'), duration: 6000, showClose: true })
      })
    }
  }
}
</script>

<style>
/* EditPanel attachments block styles (S4 split: moved verbatim from EditPanel.vue; global, ep- prefixed) */
/* 内容工具条:图片/附件入口挂描述区(方案B统一入口) */
.ep-attach-bar { display: flex; align-items: center; gap: 14px; margin: 4px 0 6px; }
.ep-attach-btn { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-sm); color: var(--text-3); cursor: pointer; border-radius: var(--radius-sm); padding: 3px 6px; transition: background var(--dur-fast), color var(--dur-fast); }
.ep-attach-btn:hover { background: var(--hover-bg); color: var(--text-1); }
.ep-attach-btn:focus-visible { outline: 2px solid var(--brand); outline-offset: -1px; }
.ep-attach-n { font-size: var(--fs-2xs); font-weight: 600; color: var(--brand); background: var(--brand-light); border-radius: 8px; padding: 0 5px; line-height: 15px; }
/* 粘贴/拖入后缩略图入场反馈 */
.ep-img-cell { animation: ep-img-in .18s ease-out; }
.ep-img-cell { position: relative; aspect-ratio: 1; border-radius: var(--radius-md); overflow: hidden; background: var(--gray-bg); }
.ep-img-cell img { width: 100%; height: 100%; object-fit: cover; cursor: zoom-in; }
/* 粘贴/上传失败的兜底：不显示 Chromium 碎图图标，改用居中感叹号占位（视觉上与关闭✕可区分） */
.ep-img-cell img.ep-img-broken { object-fit: none; background: var(--gray-bg); }
.ep-img-cell img.ep-img-broken::after { content: '！'; display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; color: var(--text-3); font-size: 20px; }
.ep-img-cell .x, .ep-file .x { position: absolute; top: 3px; right: 5px; color: #fff; background: rgba(0,0,0,.4); border-radius: 50%; width: 16px; height: 16px; text-align: center; font-size: var(--fs-2xs); line-height: 16px; cursor: pointer; }
.ep-file { display: flex; gap: var(--space-2); align-items: center; font-size: var(--fs-sm); background: var(--gray-bg); padding: var(--space-2) 10px; border-radius: var(--radius-md); margin-bottom: var(--space-1); position: relative; }
.ep-file a { color: var(--brand); cursor: pointer; margin-right: 18px; }
/* 编辑栏图片格子改为可聚焦按钮：继承格子外观 */
.ep-img-btn {
  display: block; width: 100%; height: 100%; padding: 0;
  background: none; border: none; cursor: pointer;
}
.ep-img-btn img { width: 100%; height: 100%; object-fit: cover; display: block; cursor: zoom-in; }
/* W23: synced non-local metadata row — labeled placeholder instead of a featureless gray cell */
.ep-img-remote {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 2px; width: 100%; height: 100%; padding: 4px; box-sizing: border-box;
  cursor: default; background: var(--gray-bg);
}
.ep-img-remote__name {
  max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--fs-2xs); font-weight: 600; color: var(--text-2); text-align: center;
}
.ep-img-remote__hint {
  max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--fs-2xs); color: var(--text-3); text-align: center;
}
/* W29: migration-marked missing entry — same labeled cell, plus a warning tint so an
   unrecoverable attachment is visibly distinct from a merely not-yet-synced one */
.ep-img-remote.ep-img-missing { outline: 1px dashed var(--text-3); outline-offset: -4px; }
.ep-imgs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 8px 0; }
@keyframes ep-img-in { from { opacity: 0; transform: scale(.92); } to { opacity: 1; transform: scale(1); } }
</style>
