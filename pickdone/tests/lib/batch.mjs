/**
 * Shared-process worker for stateless unit test files (run by tests/run.mjs).
 *
 * Runs a batch of verified pure unit files inside one Node process via node:test's
 * `run({ files, isolation: 'none', concurrency: false })`, eliminating per-file Node cold
 * boot and repeated shim loading. Emits an unbuffered `@@file <path>` marker on stderr
 * right before each file's tests start so the parent runner can enforce per-file time
 * budgets and attribute a blocking hang (e.g. Atomics.wait) to the exact file.
 *
 * All TAP and LCOV output goes to scratch files specified in the spec JSON, so a test's own
 * console output stays on stdout and never corrupts reports.
 */
import fs from 'node:fs'
import { PassThrough } from 'node:stream'
import { run } from 'node:test'
import { lcov, tap } from 'node:test/reporters'

const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const { files, coverage, tapFile, lcovFile, timesFile } = spec

const stream = run({
  files,
  isolation: 'none',
  concurrency: false,
  forceExit: true,
  coverage: Boolean(coverage),
  coverageExcludeGlobs: ['**/node_modules/**']
})

let activeFile = ''
const enqueued = []
const fileMs = Object.create(null)
let hasFailure = false

const noteFile = file => {
  if (!file || file === activeFile) return
  activeFile = file
  try { fs.writeSync(2, `@@file ${file}\n`) } catch { /* stderr closed */ }
}

const advanceQueue = e => {
  if (e.nesting !== 0) return
  if (e.file) fileMs[e.file] = (fileMs[e.file] || 0) + (e.details?.duration_ms || 0)
  // Pop the completed test and announce the next queued file BEFORE node:test enters it
  // synchronously (so a blocking test like Atomics.wait is already attributed to its own file).
  if (enqueued.length) enqueued.shift()
  if (enqueued.length) noteFile(enqueued[0])
}

stream.on('test:enqueue', e => {
  if (e.nesting === 0 && e.file) {
    enqueued.push(e.file)
    if (!activeFile) noteFile(e.file)
  }
})
stream.on('test:start', e => { if (e.nesting === 0) noteFile(e.file) })
stream.on('test:pass', advanceQueue)
stream.on('test:fail', e => {
  hasFailure = true
  advanceQueue(e)
})

const tapIn = new PassThrough({ objectMode: true })
const lcovIn = coverage ? new PassThrough({ objectMode: true }) : null
stream.on('data', item => {
  tapIn.write(item)
  if (lcovIn) lcovIn.write(item)
})
stream.on('end', () => {
  tapIn.end()
  if (lcovIn) lcovIn.end()
})

const collect = async readable => {
  const chunks = []
  for await (const chunk of readable) chunks.push(chunk)
  return chunks.join('')
}

const [tapText, lcovText] = await Promise.all([
  collect(tapIn.compose(tap)),
  lcovIn ? collect(lcovIn.compose(lcov)) : Promise.resolve('')
])

fs.writeFileSync(tapFile, tapText)
if (coverage && lcovFile) fs.writeFileSync(lcovFile, lcovText)
if (timesFile) fs.writeFileSync(timesFile, JSON.stringify(fileMs))

process.exit(hasFailure ? 1 : 0)
