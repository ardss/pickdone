/**
 * Coverage of one test run, merged over every process that took part.
 *
 * The runner asks node for lcov records, one block per loaded script. A source file can be
 * loaded under several URLs in the same run (tests import a fresh copy of a module with a
 * query string), so one file arrives as several blocks. Every block of a file is unioned
 * into one record: a line, a function or a branch counts as covered when any block saw it
 * run. Coverage is reported for product code only; tests, fixtures and vendored code are
 * not part of the product.
 */

import path from 'node:path'

const RECORD = /^SF:(.+)$/
const FN = /^FN:(\d+),(.*)$/
const FNDA = /^FNDA:(\d+),(.*)$/
const DA = /^DA:(\d+),(\d+)$/
const BRDA = /^BRDA:(\d+),(\d+),(\d+),(\d+|-)$/

/** Product folders, relative to the app root. Anything else that gets loaded is not measured. */
const PRODUCT = ['src', 'renderer', 'cli', 'shared', 'server', 'extension', 'vscode-extension', 'mobile', 'web']

const max = (a, b) => Math.max(a || 0, b)
const pct = (covered, total) => (total ? Math.round((10000 * covered) / total) / 100 : 100)
const isProduct = file => PRODUCT.some(dir => file === dir || file.startsWith(dir + '/'))

/** One lcov block while it is being read; `FNDA` lines follow the order of the `FN` lines. */
function newBlock () {
  return { lines: new Map(), functions: [], counts: [], branches: new Map() }
}

function fold (file, block) {
  for (const [line, count] of block.lines) file.lines.set(line, max(file.lines.get(line), count))
  block.functions.forEach((fn, i) => {
    const prev = file.functions.get(fn) || 0
    file.functions.set(fn, max(prev, block.counts[i] || 0))
  })
  for (const [line, b] of block.branches) {
    const prev = file.branches.get(line) || { total: 0, covered: 0 }
    file.branches.set(line, { total: max(prev.total, b.total), covered: max(prev.covered, b.covered) })
  }
}

/** Parse lcov text into one merged record per source file; `base` is the cwd the paths are relative to. */
export function mergeLcov (text, base = process.cwd()) {
  const files = new Map()
  let cur = null
  let block = null
  for (const raw of text.split(/\r?\n/)) {
    let m
    if ((m = RECORD.exec(raw))) {
      if (cur) fold(cur, block)
      const abs = path.resolve(base, m[1]).split(path.sep).join('/')
      if (!files.has(abs)) files.set(abs, { abs, lines: new Map(), functions: new Map(), branches: new Map() })
      cur = files.get(abs)
      block = newBlock()
    } else if (!cur) {
      continue
    } else if ((m = FN.exec(raw))) {
      block.functions.push(`${m[1]}:${m[2]}`)
    } else if ((m = FNDA.exec(raw))) {
      block.counts.push(Number(m[1]))
    } else if ((m = DA.exec(raw))) {
      const line = Number(m[1])
      block.lines.set(line, max(block.lines.get(line), Number(m[2])))
    } else if ((m = BRDA.exec(raw))) {
      const line = Number(m[1])
      const b = block.branches.get(line) || { total: 0, covered: 0 }
      b.total += 1
      if (m[4] !== '-') b.covered += 1
      block.branches.set(line, b)
    }
  }
  if (cur) fold(cur, block)
  return files
}

/** Per-file and total percentages over the product files of a merged lcov result, least covered first. */
export function summarize (files, root) {
  const base = root.split(path.sep).join('/')
  const toRel = abs => (abs.startsWith(base + '/') ? abs.slice(base.length + 1) : abs)
  const out = { lines: 0, branches: 0, functions: 0, files: [] }
  let lc = 0; let lt = 0; let bc = 0; let bt = 0; let fc = 0; let ft = 0
  for (const f of files.values()) {
    const rel = toRel(f.abs)
    if (!isProduct(rel)) continue
    const lines = { covered: [...f.lines.values()].filter(n => n > 0).length, total: f.lines.size }
    const functions = { covered: [...f.functions.values()].filter(n => n > 0).length, total: f.functions.size }
    const branches = {
      covered: [...f.branches.values()].filter(b => b.covered > 0).length,
      total: f.branches.size
    }
    lc += lines.covered; lt += lines.total
    fc += functions.covered; ft += functions.total
    bc += branches.covered; bt += branches.total
    out.files.push({
      path: rel,
      lines: pct(lines.covered, lines.total),
      branches: pct(branches.covered, branches.total),
      functions: pct(functions.covered, functions.total)
    })
  }
  out.lines = pct(lc, lt)
  out.branches = pct(bc, bt)
  out.functions = pct(fc, ft)
  out.files.sort((a, b) => a.lines - b.lines)
  return out
}

export { isProduct }
