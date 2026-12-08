/**
 * Static classification of test files for tier enforcement and shared-process batching.
 *
 * Kept pure and dependency-free so both tests/run.mjs and its own self-tests can import it.
 */

/** Strip block and full-line comments without breaking string or regex literals. */
export function stripComments (src) {
  return String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/[^\n]*/gm, '')
}

const REGEX_PREV = new Set([
  '', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '\n',
  'return', 'case', 'typeof', 'void', 'delete', 'throw', 'in', 'of'
])

/**
 * Strip comments, string literals, template text, and regex literals so source-contract tests
 * that assert on strings like "window.todoAPI" or /localStorage/ are not mistaken for tests
 * that mutate globals. Module specifiers are scanned separately on comment-stripped source.
 */
export function stripNonCode (src) {
  let out = ''
  let i = 0
  const n = src.length
  let prevToken = ''
  while (i < n) {
    const c = src[i]
    const next = src[i + 1]
    if (c === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i++
      continue
    }
    if (c === '/' && next === '*') {
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n'
        i++
      }
      i += 2
      continue
    }
    if (c === "'" || c === '"') {
      const q = c
      i++
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') i++
        i++
      }
      i++
      out += '""'
      prevToken = '""'
      continue
    }
    if (c === '`') {
      i++
      let depth = 0
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue }
        if (depth === 0 && src[i] === '`') { i++; break }
        if (src[i] === '$' && src[i + 1] === '{') { depth++; out += ' '; i += 2; continue }
        if (depth > 0) {
          if (src[i] === '{') depth++
          else if (src[i] === '}') { depth--; out += ' '; i++; continue }
          out += src[i]
        } else if (src[i] === '\n') out += '\n'
        i++
      }
      out += '""'
      prevToken = '""'
      continue
    }
    if (c === '/' && REGEX_PREV.has(prevToken)) {
      i++
      let inClass = false
      while (i < n && src[i] !== '\n') {
        if (src[i] === '\\') { i += 2; continue }
        if (src[i] === '[') inClass = true
        else if (src[i] === ']') inClass = false
        else if (!inClass && src[i] === '/') {
          i++
          while (i < n && /[a-z]/i.test(src[i])) i++
          break
        }
        i++
      }
      out += '/x/'
      prevToken = '/x/'
      continue
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++
      const word = src.slice(i, j)
      out += word
      prevToken = word
      i = j
      continue
    }
    out += c
    if (!/[ \t\r]/.test(c)) prevToken = c
    i++
  }
  return out
}

const PROCESS_LIB = /\bchild_process\b|\/lib\/(?:runtime|lan-sync-pair)\.mjs/
const WORKER_LIB = /(?:from|require\s*\()\s*['"](?:node:)?worker_threads['"]/
const SOCKET_LIB = new RegExp([
  String.raw`(?:from|require\s*\()\s*['"](?:node:)?(?:net|dgram|https?|tls)['"]`,
  String.raw`\b(?:createLanServer|createLanSyncNode|startCaptureServer|createCaptureServer|startBillingServer|startRelayServer|startCrossPlatformBridge|createHttpBridge)\b`,
  String.raw`(?:from|import\s*\(|require\s*\()[^\n]*http-bridge\.mjs`
].join('|'))

/**
 * Return the reason a file does not belong in tests/unit, or null when it obeys the unit-tier
 * contract (no child processes, no worker threads, no real network sockets or servers).
 */
export function unitTierViolation (src) {
  const code = stripComments(src)
  if (PROCESS_LIB.test(code)) return 'starts child processes'
  if (WORKER_LIB.test(code)) return 'starts worker threads'
  if (SOCKET_LIB.test(code)) return 'binds real sockets or servers'
  return null
}

// Stateful module imports checked on comment-stripped raw source (string specifiers preserved).
// CJS modules (createRequire / src/main/*), Vuex stores, server stores, and runtime helpers often
// hold module-level singletons/caches that leak across files under isolation:'none'.
const STATEFUL_IMPORTS = new RegExp([
  String.raw`(?:from|import\s*\(|require_?\s*\()[^\n]*(?:src\/main\/|renderer\/js\/store\/|server\/|dragTask(?:\.js)?['"\x60]|tmp-dir(?:\.mjs)?['"\x60]|electron-log|window-ref|better-sqlite3)`,
  String.raw`\bcreateRequire\b`
].join('|'))
const USES_SETUP = /(?:import|require)[^\n]*setup\.mjs/

// Code-level mutations checked on literal-stripped source so string/regex assertions don't trip it.
const CODE_MUT = new RegExp([
  String.raw`process\.env(?:\.[A-Za-z0-9_]+|\[[^\]]+\])\s*=`,
  String.raw`delete\s+process\.env`,
  String.raw`process\.(?:chdir|exit|on|once|addListener|cwd\s*=|stdout\.write\s*=|stderr\.write\s*=)`,
  String.raw`(?:globalThis|global)\s*(?:\.[A-Za-z0-9_.]+\s*=|\[[^\]]+\]\s*=)`,
  String.raw`delete\s+(?:globalThis|global)\b`,
  String.raw`\bwindow(?:\.[A-Za-z0-9_.]+)?\s*=`,
  String.raw`\bdocument(?:\.[A-Za-z0-9_.]+)?\s*=`,
  String.raw`\blocalStorage(?:\.[A-Za-z0-9_.]+)?\s*=`,
  String.raw`localStorage\.(?:setItem|removeItem|clear)`,
  String.raw`\bsetLocale\s*\(`,
  String.raw`\bdayjs\.(?:locale|extend)\s*\(`,
  String.raw`Module\._load`,
  String.raw`require\.cache`,
  String.raw`module\.register`,
  String.raw`db\.init\s*\(`,
  String.raw`mock\.(?:timers|method|module)`,
  String.raw`\.__[A-Za-z]`,
  String.raw`\.prototype\b`,
  String.raw`Object\.(?:defineProperty|setPrototypeOf)`,
  String.raw`\bfs\.[A-Za-z0-9_]+\s*=`,
  String.raw`\bvm\.runIn`,
  String.raw`(?:console\.(?:log|warn|error|info)|Date\.now|setTimeout|setInterval|clearTimeout|fetch|Math\.random)\s*=`,
  String.raw`(?:^|\n)\s*(?:test\.)?(?:before|after|beforeEach|afterEach)\s*\(`
].join('|'))
const CODE_READS_GLOBAL = /\b(?:globalThis|global|window|document|localStorage)\b/

const ELECTRON_LIB = /\/lib\/(?:runtime|lan-sync-pair)\.mjs|(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]electron['"]/

/**
 * True when a live/integration test file boots one or more real Electron instances.
 * tests/run.mjs caps these separately so multiple Chromium/Electron processes do not thrash
 * CPU/GPU/disk when other Node-only live tests are running in parallel.
 */
export function spawnsElectron (src) {
  return ELECTRON_LIB.test(stripComments(src))
}

/**
 * Decide which execution pool a unit file belongs to:
 *   - 'pure'     stateless ESM unit test (no globals, no setup.mjs, no singletons) -> shared batch
 *   - 'setup'    stateless ESM test using tests/setup.mjs only -> shared setup-shim batch
 *   - 'isolated' mutates globals/env/db/modules/hooks, reads globals without setup, or CJS -> own process
 */
export function batchPoolOf (relPath, src) {
  if (relPath.endsWith('.cjs')) return 'isolated'
  const raw = stripComments(src)
  if (STATEFUL_IMPORTS.test(raw)) return 'isolated'
  const code = stripNonCode(raw)
  if (CODE_MUT.test(code)) return 'isolated'
  if (USES_SETUP.test(raw)) return 'setup'
  if (CODE_READS_GLOBAL.test(code)) return 'isolated'
  return 'pure'
}
