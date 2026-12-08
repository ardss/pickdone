/**
 * Reads the counts and the failing tests out of the TAP report node writes for a test run.
 * Only top-level results are read: a failing subtest fails its file's top-level test too.
 */
const COUNTS = { tests: 'tests', pass: 'passed', fail: 'failed', cancelled: 'cancelled', skipped: 'skipped', todo: 'todo' }
const COUNT = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/
const FIELD = /^ {2}([A-Za-z_]+): (.*)$/

/** Split "file:line:column" into its parts; Windows paths keep their drive and separators. */
export function splitLocation (rawLocation) {
  const location = String(rawLocation || '').trim().replace(/^['"]|['"]$/g, '').replace(/\\\\/g, '\\')
  const m = /^(.*?):(\d+):(\d+)$/.exec(location || '')
  return m ? { file: m[1], line: Number(m[2]), column: Number(m[3]) } : { file: location || '', line: 0, column: 0 }
}

/**
 * Reads the counts and the failing tests out of the TAP reports node writes for a test run.
 * Only top-level results are read: a failing subtest fails its file's top-level test too.
 * The text holds one report per file (introduced by "# file: <path>") or per shared-process
 * batch ("# batch: <label>"); the counts add up, and a failure without a location is attributed
 * to its file (or its test name when a file failed at import time).
 * @returns {{ total: {tests,passed,failed,cancelled,skipped,todo}, failed: {name,file,line,error}[] }}
 */
export function parseTap (text) {
  const total = { tests: 0, passed: 0, failed: 0, cancelled: 0, skipped: 0, todo: 0 }
  const failed = []
  const lines = text.split(/\r?\n/)
  let file = ''
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    let m
    if (line.startsWith('# file: ')) { file = line.slice(8).trim(); continue }
    if (line.startsWith('# batch: ')) { file = ''; continue }
    if ((m = COUNT.exec(line))) {
      total[COUNTS[m[1]]] += Number(m[2])
      continue
    }
    if (!(m = /^(not ok) \d+ - (.*)$/.exec(line))) continue
    const item = { name: m[2].trim(), file: '', line: 0, error: '' }
    // The YAML block that follows holds the result's fields until a line of dots.
    let field = null
    const block = []
    for (i++; i < lines.length && lines[i] !== '  ...'; i++) {
      const f = FIELD.exec(lines[i])
      if (f) {
        field = f[1]
        if (f[1] === 'location') Object.assign(item, splitLocation(f[2]))
        if (f[1] === 'error') block.push(f[2])
      } else if (field === 'error') {
        block.push(lines[i].slice(4))
      }
    }
    if (block[0] === '|-') block.shift() // YAML block scalar marker, not part of the message
    item.error = block.join('\n').trim()
    if (!item.file) item.file = file || item.name.replace(/\\\\/g, '\\')
    failed.push(item)
  }
  return { total, failed }
}
