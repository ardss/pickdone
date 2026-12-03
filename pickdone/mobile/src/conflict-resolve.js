// G10 conflict-sheet decision planner (pure, no Vue/transport/DB).
// Input: one mergePull conflict ({entity, id, verdict, local, incoming}) — `local` is the raw
// stored row, `incoming` the decoded peer row — plus the user's choice from the sheet:
//   keep-local    the local edit wins: it is restamped to NOW (desktop dto-service resolves by
//                 updatedAt, so the pushed row wins the next adjudication round) and pushed.
//   keep-incoming the peer row wins: it is applied verbatim (peer stamps preserved — it is
//                 already the LWW winner, nothing to push).
//   keep-both     incoming stays on conflict.id (matching mergePull) and the local edit is saved
//                 under a NEW id as a copy and pushed so both versions co-exist on both devices
//                 without overwriting or losing local edits.
// Output: { apply: [{entity, row}], push: [{entity, row}], resolution } — the caller persists
// `apply` through repository.applyPulled and sends `push` through the existing push channel.
// Timestamps handed in via `now` keep this function deterministic and testable.

export const CONFLICT_CHOICES = Object.freeze(['keep-local', 'keep-incoming', 'keep-both'])

const titleOf = row => String(row?.content ?? row?.title ?? row?.name ?? row?.note ?? '')

export function resolveConflict(conflict, choice, { now = Date.now(), mintId = defaultMintId } = {}) {
  if (!conflict || !conflict.entity || conflict.id == null) throw new TypeError('conflict with entity and id required')
  if (!CONFLICT_CHOICES.includes(choice)) throw new TypeError('choice must be one of ' + CONFLICT_CHOICES.join(', '))
  const local = conflict.local
  const incoming = conflict.incoming
  if (!local && !incoming) throw new TypeError('conflict carries no sides')

  if (choice === 'keep-local') {
    if (!local) throw new TypeError('keep-local: conflict has no local side')
    const winner = {
      ...local,
      updatedAt: Math.max(now, Number(local.updatedAt || 0) + 1, Number(incoming?.updatedAt || 0) + 1)
    }
    return { apply: [{ entity: conflict.entity, row: winner }], push: [{ entity: conflict.entity, row: winner }], resolution: 'kept-local' }
  }

  if (choice === 'keep-incoming') {
    if (!incoming) throw new TypeError('keep-incoming: conflict has no incoming side')
    return { apply: [{ entity: conflict.entity, row: incoming }], push: [], resolution: 'kept-incoming' }
  }

  // keep-both: preserve BOTH sides without losing the local edit (mergePull already applied
  // `incoming` onto conflict.id, so we keep `incoming` on conflict.id and save `local` as a
  // brand-new copy row that is applied locally and pushed to desktop).
  if (!incoming && !local) throw new TypeError('keep-both: conflict has no sides')
  const sourceRow = local || incoming
  const existingCategories = Array.isArray(arguments[2]?.existingCategories) ? arguments[2].existingCategories : []
  let copyId
  if (conflict.entity === 'categories' && mintId === defaultMintId) {
    const maxId = existingCategories.reduce((m, c) => Math.max(m, Number(c?.id) || 0), Math.max(Number(local?.id) || 0, Number(incoming?.id) || 0))
    copyId = maxId + 1
  } else {
    copyId = mintId()
  }
  const copy = { ...sourceRow, id: copyId, updatedAt: Math.max(now, Number(sourceRow.updatedAt || 0) + 1), deleted: 0, deletedAt: 0 }
  if (conflict.entity === 'todos') {
    copy.content = titleOf(sourceRow) ? titleOf(sourceRow) + '（副本）' : '副本'
  } else if (conflict.entity === 'categories') {
    copy.name = titleOf(sourceRow) ? titleOf(sourceRow) + '（副本）' : '副本'
    delete copy.content
  } else {
    copy.note = String(sourceRow?.note || '') + '（副本）'
  }
  const apply = []
  if (incoming) apply.push({ entity: conflict.entity, row: incoming })
  apply.push({ entity: conflict.entity, row: copy })
  return {
    apply,
    push: [{ entity: conflict.entity, row: copy }],
    resolution: 'kept-both'
  }
}

function defaultMintId() {
  return 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
}

/** Sheet view model: both versions side by side with their timestamps (ux-contract conflict spec). */
export function conflictSides(conflict) {
  const local = conflict?.local
  const incoming = conflict?.incoming
  return {
    local: local ? { text: titleOf(local), updatedAt: Number(local.updatedAt || 0), deleted: Boolean(local.deleted || local.delete) } : null,
    incoming: incoming ? { text: titleOf(incoming), updatedAt: Number(incoming.updatedAt || 0), deleted: Boolean(incoming.deleted || incoming.delete) } : null,
  }
}
