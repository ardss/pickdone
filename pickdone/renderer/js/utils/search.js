/**
 * Global search — pinyin + token-approximation + fuzzy matching (threshold 0.6), aligned with the project baseline semantics
 */
import { toPinyinLower, hasChinese, parseSubtasks } from './core.js'

function levenshtein (a, b) {
  const m = a.length; const n = b.length
  if (!m) return n; if (!n) return m
  let prev = Array.from({ length: n + 1 }, (_, i) => i)
  for (let i = 1; i <= m; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[n]
}
function similarity (a, b) {
  if (!a && !b) return 0
  const d = levenshtein(a, b)
  return 1 - d / Math.max(a.length, b.length)
}

/** Single-field match: contains / pinyin contains / fuzzy ≥ threshold */
export function matchText (target, query, opt = {}) {
  const { enablePinyin = true, enableFuzzy = true, fuzzyThreshold = 0.6 } = opt
  if (!target || !query) return false
  const g = String(target).normalize('NFKC').toLowerCase().trim()
  const q = String(query).normalize('NFKC').toLowerCase().trim()
  if (!q) return false
  if (g.includes(q)) return true
  if (enablePinyin && hasChinese(g)) {
    // Hit: the pinyin of every character of the query (or the whole string) appears in the target's pinyin string
    const pyTarget = toPinyinLower(g)
    const pyQuery = hasChinese(q) ? toPinyinLower(q) : q.replace(/\s+/g, '')
    if (pyQuery && pyTarget.includes(pyQuery)) return true
  }
  if (enableFuzzy && q.length >= 2) {
    // W80-F2 P3: window floor raised 6 -> 24 so tokens up to 24 chars are fully covered and a
    // typo past the old ~prefix window can still match; threshold stays 0.6. Note the window
    // never exceeds the token itself (slice clamps), and the 0.6 threshold still requires the
    // query length to be comparable to the window (Levenshtein on unequal lengths is >= the gap),
    // so short queries against long tokens keep failing by design.
    if (similarity(g.slice(0, Math.min(g.length, Math.max(q.length * 2, 24))), q) >= fuzzyThreshold) return true
  }
  return false
}

/** [W73 F1] Shared query tokenizer for matchTodo AND highlightHTML (they must see the SAME terms,
 *  otherwise a term that matches is never highlighted). A quoted phrase like "buy milk" used to
 *  be whitespace-split into quote-bearing fragments ("buy / milk") that literally never occur in
 *  any task text = guaranteed zero results and zero highlights. Quote-aware now: a fully quoted
 *  span is kept as ONE term with the quotes stripped; bare tokens are split on whitespace as
 *  before, with stray wrapping quote chars stripped. Straight and curly pairs are both accepted. */
export function splitQueryTerms (query) {
  const q = String(query || '').trim()
  if (!q) return []
  const terms = []
  const re = /"([^"]*)"|'([^']*)'|“([^”]*)”|(\S+)/g
  let m
  while ((m = re.exec(q))) {
    const raw = m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]))
    const t = raw.replace(/^["'“”]+|["'“”]+$/g, '').trim()
    if (t) terms.push(t)
  }
  return terms
}

export function matchTodo (todo, query, opt) {
  if (!query) return true
  // Multiple keywords split on whitespace, AND per term (previously whole-string matching: "milk buy" couldn't find "buy milk"); single-term behavior unchanged
  const terms = splitQueryTerms(query)
  if (!terms.length) return true
  return terms.every(term => {
    const fields = [todo.taskContent, todo.taskDescribe]
    const subs = parseSubtasks(todo.subtasks)
    if (subs.length) fields.push(subs.map(s => s.text).join(' '))
    return fields.some(f => f && matchText(f, term, opt))
  })
}

/** Highlight: safely escape per the project baseline, then wrap in <span class="search-highlight">.
 *  Input is plain-text user content: escape the whole string before highlighting (the old "HTML-tag segmented passthrough" branch let text resembling <img onerror> through,
 *  and this function is designed to feed v-html — a planted bug; passthrough removed 2026-09-02)
 *  D6 (2026-09-21): multi-term queries (whitespace-split, same split as matchTodo) highlight EACH
 *  term — the old whole-query regex could only match the raw "milk bread" string, so nothing was
 *  ever highlighted on a two-term search. Single-term behavior is unchanged.
 *  W80-F2 P2 (documented limit): matchText can match via NFKC normalization, pinyin, or fuzzy
 *  similarity, none of which correspond to a literal occurrence of the query in the text. This
 *  function highlights ONLY literal (escaped) occurrences. A row matched via pinyin/fuzzy may
 *  therefore show NO highlight — that is honest, not a bug: we do not fabricate spans around
 *  text that does not contain the query. An offset-mapped NFKC path was considered and rejected:
 *  NFKC can change character counts AND escapeHtml shifts offsets (the string is escaped before
 *  matching, feeding v-html), so index mapping is neither cheap nor safe here. */
export function highlightHTML (text, query, cls = 'search-highlight') {
  const s = escapeHtml(String(text == null ? '' : text))
  const terms = splitQueryTerms(query) // [W73 F1] same tokenizer as matchTodo (strips wrapping quotes)
  if (!terms.length) return s
  const esc = t => t.replace(/[.*+?${}()|[\]\\]/g, '\\$&')
  // Terms are regex-escaped AND html-escaped (`s` is already escaped, so term occurrences only
  // exist there in escaped form) — alternated into one pass
  const re = new RegExp(`(${terms.map(t => esc(escapeHtml(t))).join('|')})`, 'gi')
  return s.replace(re, `<span class="${cls}">$1</span>`)
}
export function escapeHtml (s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/* Tag extraction #xxx */
const TAG_RE = /#([^\s#,，。.!?！？]+)/g
export function extractTags (...texts) {
  const set = new Set()
  texts.forEach(t => {
    if (!t) return
    let m; TAG_RE.lastIndex = 0
    while ((m = TAG_RE.exec(String(t)))) set.add(m[1])
  })
  return [...set]
}

/** [J4 2026-10-22] Display-title dedup: the row already renders #tag chips from extractTags, so
 *  the title repeating the same tokens shows every tag twice on one row. Strip with the SAME
 *  TAG_RE contract as extractTags (identical match set — a token stripped here is exactly a chip
 *  shown there), collapse the leftover whitespace, and return '' when nothing survives so the
 *  caller can fall back to the raw content (an only-tag title must not blank the row). */
export function stripTagTokens (text) {
  if (!text) return ''
  return String(text).replace(TAG_RE, ' ').replace(/\s+/g, ' ').trim()
}

/** Wave-5 dedup: tag-count aggregation shared by SideNav / SnTagPanel / SnManageTagsModal via
 *  getters['todo/tagCounts'] — counts #tags across the todo list, backfills empty "New Tag"
 *  placeholder names (count 0), sorted count-desc, ties stable by first sight (Map insertion
 *  order). (Relocated verbatim from store/todo.js — structural size ratchet; no behavior change.)
 *  [W62 F1] per-row extraction memo: the regex extraction (the expensive part at thousands of
 *  rows) re-ran for EVERY row on EVERY getter evaluation (any row mutation touches the reactive
 *  todoList). Extraction is deterministic per (taskContent, taskDescribe), so it is memoized on
 *  the row object; an in-place row edit changes those string fields and invalidates just that
 *  row's memo — output is identical to the unmemoized version for any input. */
const _tagExtractMemo = new WeakMap() // row -> { c: taskContent, d: taskDescribe, tags: string[] }
export function countTags (todos, userTags) {
  const set = new Map()
  for (const t of (todos || [])) {
    let m = _tagExtractMemo.get(t)
    if (!m || m.c !== t.taskContent || m.d !== t.taskDescribe) {
      m = { c: t.taskContent, d: t.taskDescribe, tags: extractTags(t.taskContent, t.taskDescribe) }
      _tagExtractMemo.set(t, m)
    }
    for (const tag of m.tags) {
      set.set(tag, (set.get(tag) || 0) + 1)
    }
  }
  // Empty tags created via "New Tag" also enter the list (count 0), otherwise they disappear right after creation
  for (const name of (userTags || [])) {
    if (!set.has(name)) set.set(name, 0)
  }
  return [...set.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
}
