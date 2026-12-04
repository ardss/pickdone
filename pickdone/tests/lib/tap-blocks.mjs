/**
 * TAP stream splitting helpers for tests/run-all.mjs (extracted 2026-12 W93 F4 along the
 * real responsibility boundary "parse a node:test TAP stream into blocks"). Extracted so
 * the flake-absorption composition logic is unit-testable against REAL-shaped TAP samples
 * (with '# Subtest:' prologues) by direct import — run-all itself is an executable script.
 *
 * Split a TAP stream into { head, blocks, tail }: head = leading version line(s),
 * blocks = top-level `ok N`/`not ok N` test blocks (indented continuation lines and their
 * `# Subtest` prologue ride along), tail = the plan + summary comment lines.
 *
 * W93 F4 contract fix: real node:test blocks are `[ '# Subtest: <name>', 'ok N ...' , ...]`
 * — the prologue PRECEDES the result line, so block[0] is a COMMENT line, never the result.
 * Consumers must anchor the result line with resultLine()/isNotOkBlock() (non-indented
 * `(not )ok N` at ANY index) instead of block[0].
 */

export const splitTapBlocks = tap => {
  const lines = String(tap).split(/\r?\n/)
  const head = []; const blocks = []; const tail = []
  let cur = null
  let prologue = []
  for (const line of lines) {
    if (/^(?:not )?ok \d+/.test(line)) {
      if (cur) blocks.push(cur)
      cur = [...prologue, line]
      prologue = []
    } else if (/^# Subtest/.test(line) && !/^\s/.test(line)) {
      // W94 F4: APPEND, don't overwrite. A second consecutive top-level '# Subtest:' line
      // used to REPLACE the prologue array, silently dropping the first subtest's name from
      // the block's provenance. Consecutive prologue lines all ride into the next block.
      prologue.push(line)
    } else if (/^1\.\.\d+/.test(line) || (/^# (pass|fail|cancel|skip|tests|suites|cancelled|skipped|todo|duration_ms)/.test(line))) {
      if (cur) { blocks.push(cur); cur = null }
      prologue = []
      tail.push(line)
    } else if (cur && (/^\s/.test(line) || line === '')) {
      cur.push(line)
    } else if (cur) {
      cur.push(line)
    } else {
      head.push(line)
    }
  }
  if (cur) blocks.push(cur)
  return { head, blocks, tail }
}

/** The block's top-level TAP result line — non-indented `(not )ok N`, at ANY index
 *  (real node:test blocks carry a '# Subtest:' prologue at index 0). */
export const resultLine = block => (block || []).find(l => /^(?:not )?ok \d+/.test(l)) || null

/** True when the block's top-level result is a failure. */
export const isNotOkBlock = block => /^not ok \d+/.test(resultLine(block) || '')

/** Renumber every block's top-level result line to 1..N (indented nested test points and
 *  prologue comments ride along untouched). Rewrites the ACTUAL result line, wherever it
 *  sits in the block (W93 F4: block[0] is the '# Subtest:' prologue in real streams). */
export const renumber = blocks => blocks.map((b, i) => {
  const lines = [...b]
  const idx = lines.findIndex(l => /^(?:not )?ok \d+/.test(l))
  if (idx !== -1) lines[idx] = lines[idx].replace(/^(ok|not ok) \d+/, (m0, kw) => `${kw} ${i + 1}`)
  return lines
})
