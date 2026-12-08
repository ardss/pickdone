/**
 * Registry of the child processes a test run starts, so that a run killed from the outside
 * does not leave them behind.
 *
 * A runner records each child at spawn time (one file per pid under the registry dir) and
 * removes it when the child exits. A pid is only ever killed when the live command line of
 * that pid still contains the fragments recorded at spawn time; otherwise the pid has been
 * reused by an unrelated process and is left alone.
 *
 * The registry dir is tests/.artifacts/runner-children unless PICKDONE_CHILD_REGISTRY_DIR
 * points elsewhere. A run that is itself started by a test sets it to a private dir.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const DEFAULT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.artifacts', 'runner-children')
export function registryPath () {
  return process.env.PICKDONE_CHILD_REGISTRY_DIR ? path.resolve(process.env.PICKDONE_CHILD_REGISTRY_DIR) : DEFAULT_DIR
}
const entryFile = pid => path.join(registryPath(), `${pid}.json`)

function readAll () {
  const list = []
  let names = []
  try { names = fs.readdirSync(registryPath()) } catch { return list }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    try {
      const e = JSON.parse(fs.readFileSync(path.join(registryPath(), name), 'utf8'))
      for (const entry of (Array.isArray(e) ? e : [e])) if (entry?.pid) list.push(entry)
    } catch { /* unreadable entry: nothing to reap from it */ }
  }
  return list
}

/** Record one child. `meta.match` lists the fragments its command line must contain to be killed later. */
export function registerChild (pid, meta = {}) {
  if (!pid) return
  const entry = { pid, match: meta.match || [], purpose: meta.purpose || '', owner: process.pid }
  try {
    fs.mkdirSync(registryPath(), { recursive: true })
    fs.writeFileSync(entryFile(pid), JSON.stringify(entry, null, 2) + '\n')
  } catch { /* the registry is best-effort; the run itself must not depend on it */ }
}

/** Forget one child that has exited on its own. */
export function unregisterChild (pid) {
  if (!pid) return
  try { fs.rmSync(entryFile(pid), { force: true }) } catch { /* already removed */ }
}

const norm = s => String(s || '').replace(/^"|"$/g, '').replace(/\\/g, '/').toLowerCase()

/** Live command lines for a batch of pids: Map<pid, commandLine|null>. */
function liveCmdlines (pids) {
  const out = new Map(pids.map(p => [p, null]))
  if (!pids.length) return out
  if (process.platform === 'win32') {
    const sel = pids.map(p => `$_.ProcessId -eq ${p}`).join(' -or ')
    const ps = `Get-CimInstance Win32_Process | Where-Object { ${sel} } | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`
    const r = spawnSync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 30000 })
    let rows = []
    try { rows = JSON.parse(r.stdout || '[]'); if (!Array.isArray(rows)) rows = [rows] } catch { /* none alive */ }
    for (const row of rows) out.set(Number(row.ProcessId), row.CommandLine || '')
  } else {
    for (const p of pids) {
      try {
        out.set(p, fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').replace(/\0/g, ' '))
      } catch { /* gone */ }
    }
  }
  return out
}

const matches = (cmdline, fragments) => (fragments || []).every(f => norm(cmdline).includes(norm(f)))

function treeKill (pid) {
  if (process.platform === 'win32') return spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { encoding: 'utf8', timeout: 30000 }).status === 0
  try { process.kill(pid, 'SIGKILL'); return true } catch { return false }
}

/**
 * Stop one recorded child. Returns 'killed', 'gone', 'foreign' (alive but not the recorded
 * process) or 'survivor' (matched and the kill failed).
 */
export function reapEntry (entry, cmdline) {
  const cmd = cmdline !== undefined ? cmdline : liveCmdlines([entry.pid]).get(entry.pid)
  if (cmd === null || cmd === undefined) return 'gone'
  if (!matches(cmd, entry.match)) return 'foreign'
  return treeKill(entry.pid) ? 'killed' : 'survivor'
}

/** Stop every child in the registry dir. Returns { killed, gone, foreign, survivors }. */
export function cleanupRegisteredChildren () {
  const list = readAll()
  const lines = liveCmdlines(list.map(e => e.pid))
  const res = { killed: [], gone: [], foreign: [], survivors: [] }
  for (const e of list) {
    const v = reapEntry(e, lines.get(e.pid))
    res[v === 'killed' ? 'killed' : v === 'gone' ? 'gone' : v === 'foreign' ? 'foreign' : 'survivors'].push(e)
    try { fs.rmSync(entryFile(e.pid), { force: true }) } catch { /* raced */ }
  }
  return res
}

/** Exit-handler variant: stops only the children this process registered. Must stay synchronous. */
export function reapAllRegisteredSync () {
  const mine = readAll().filter(e => e.owner === process.pid)
  if (!mine.length) return
  const lines = liveCmdlines(mine.map(e => e.pid))
  for (const e of mine) {
    try { reapEntry(e, lines.get(e.pid)) } catch { /* best effort */ }
    try { fs.rmSync(entryFile(e.pid), { force: true }) } catch { /* best effort */ }
  }
}
