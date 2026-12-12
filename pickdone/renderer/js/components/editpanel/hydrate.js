/** EditPanel hydration snapshot prep — extracted from EditPanel.vue hydrate (structure-size
 *  ratchet). Pure object shaping: clones the edit snapshot, assigns stable subtask _keys and
 *  re-attaches the panel shell fields. Returns the panel task snapshot `e`. */
export function buildPanelSnapshot (src, s, subList, nextKeySeq) {
  let keySeq = nextKeySeq
  for (const sub of subList) { if (sub && sub._key == null) sub._key = ++keySeq }
  const snap = JSON.parse(JSON.stringify(src))
  snap.visible = s.visible; snap.collapsed = s.collapsed; snap.taskId = s.taskId
  return { snap, keySeq }
}
