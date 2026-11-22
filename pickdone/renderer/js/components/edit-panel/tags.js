/** EditPanel title-tag (#tag token) pure helpers — extracted from EditPanel.vue (structure-size
 *  ratchet). [maint-0925 A6] undo re-derives from the CURRENT title (the prevTitle snapshot
 *  clobbered edits made during the toast): re-insert at the original offset unless re-typed. */
import { removeWithUndo } from '../../utils/confirm.js'

const TOKEN_TAIL = '(?=[\\s#,，。.!?！？]|$)'

/** Append '#name' to the title (single space separation; trims trailing whitespace first). */
export function titleWithTag (title, name) {
  const base = (title || '').replace(/\s+$/, '')
  return base ? base + ' #' + name : '#' + name
}

/** Remove '#name' from the task's title with a 5s undo window. `ctx` is the component:
 *  reads ctx.e.title, writes via ctx.fieldPatch('title', ...). */
export function removeTagWithUndo (ctx, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tokenRe = new RegExp('\\s*#' + esc + TOKEN_TAIL)
  const m = (ctx.e.title || '').match(new RegExp('#' + esc + TOKEN_TAIL))
  const removedAt = m ? m.index : null
  removeWithUndo(ctx,
    () => ctx.fieldPatch('title', (ctx.e.title || '').replace(tokenRe, '')),
    () => {
      const cur = ctx.e ? (ctx.e.title || '') : ''
      if (new RegExp('(^|\\s)#' + esc + TOKEN_TAIL).test(cur)) return // re-added during the toast: nothing to restore
      const at = Math.min(removedAt == null ? cur.length : removedAt, cur.length)
      const before = cur.slice(0, at).replace(/\s+$/, '')
      ctx.fieldPatch('title', (before ? before + ' ' : '') + '#' + name + cur.slice(before.length))
    })
}
