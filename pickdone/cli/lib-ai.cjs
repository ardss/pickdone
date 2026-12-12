/**
 * Unified AI integration helpers (skill targets, install/uninstall/status, user write policy,
 * and MCP client config generation). Single source shared by cli/pickdone.js, cli/mcp-server.mjs,
 * and src/main/handlers/settings.js so CLI, MCP, Installer and Settings UI never drift.
 */
const fs = require('fs')
const path = require('path')

const SKILL_TARGETS = [
  { id: 'claude', label: 'Claude Code', rel: ['.claude', 'skills', 'pickdone', 'SKILL.md'], detectDir: ['.claude'] },
  { id: 'codex', label: 'Codex CLI', rel: ['.codex', 'skills', 'pickdone', 'SKILL.md'], detectDir: ['.codex'] },
  { id: 'cursor', label: 'Cursor', rel: ['.cursor', 'skills', 'pickdone', 'SKILL.md'], detectDir: ['.cursor'] },
  { id: 'opencode', label: 'OpenCode', rel: ['.config', 'opencode', 'skills', 'pickdone', 'SKILL.md'], detectDir: ['.config', 'opencode'] },
  { id: 'zcode', label: 'ZCode', rel: ['.zcode', 'skills', 'pickdone', 'SKILL.md'], detectDir: ['.zcode'] },
  { id: 'agents', label: 'Universal (.agents)', rel: ['.agents', 'skills', 'pickdone', 'SKILL.md'], detectDir: ['.agents'] }
]

const LEGACY_SKILL_ROOTS = ['.zcode', '.claude']

function resolveHome (env = process.env) {
  const h = (env && (env.USERPROFILE || env.HOME)) || ''
  return String(h).trim() || null
}

function defaultSkillSrc () {
  return path.join(__dirname, 'SKILL.md')
}

function selectTargets (ids) {
  if (!ids || (Array.isArray(ids) && ids.length === 0)) return SKILL_TARGETS
  const list = Array.isArray(ids)
    ? ids.map(s => String(s).trim().toLowerCase()).filter(Boolean)
    : String(ids).split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  if (!list.length) return SKILL_TARGETS
  const byId = new Map(SKILL_TARGETS.map(t => [t.id, t]))
  const picked = []
  for (const id of list) {
    const t = byId.get(id)
    if (!t) {
      const valid = SKILL_TARGETS.map(x => x.id).join(', ')
      const err = new Error(`unknown skill target "${id}" (expected one of: ${valid})`)
      err.code = 'USAGE'
      throw err
    }
    if (!picked.includes(t)) picked.push(t)
  }
  return picked
}

function getSkillStatus ({ home = resolveHome(), skillSrc = defaultSkillSrc() } = {}) {
  const srcExists = fs.existsSync(skillSrc)
  const content = srcExists ? fs.readFileSync(skillSrc, 'utf8') : null
  const targets = SKILL_TARGETS.map(t => {
    const dest = home ? path.join(home, ...t.rel) : null
    const dir = home ? path.join(home, ...t.detectDir) : null
    const detected = !!(dir && fs.existsSync(dir))
    const installed = !!(dest && fs.existsSync(dest))
    let upToDate = false
    if (installed && content !== null) {
      try { upToDate = fs.readFileSync(dest, 'utf8') === content } catch { upToDate = false }
    }
    return { id: t.id, label: t.label, dest, detected, installed, upToDate }
  })
  return { source: skillSrc, sourceAvailable: srcExists, homeAvailable: !!home, targets }
}

function installSkills ({ targets, home = resolveHome(), skillSrc = defaultSkillSrc() } = {}) {
  if (!fs.existsSync(skillSrc)) {
    const err = new Error('SKILL.md not found next to pickdone.js')
    err.code = 'NOT_FOUND'
    throw err
  }
  if (!home) {
    const err = new Error('cannot determine the home directory (USERPROFILE and HOME are both unset) — set one of them and retry skill install')
    err.code = 'NO_HOME'
    throw err
  }
  const content = fs.readFileSync(skillSrc, 'utf8')
  const chosen = selectTargets(targets)
  const results = chosen.map(t => {
    const dest = path.join(home, ...t.rel)
    const upToDate = fs.existsSync(dest) && fs.readFileSync(dest, 'utf8') === content
    if (!upToDate) {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, content)
    }
    return { id: t.id, label: t.label, dest, installed: !upToDate }
  })
  // Clean up legacy skill directory name from earlier builds so agents never see duplicates.
  for (const root of LEGACY_SKILL_ROOTS) {
    try { fs.rmSync(path.join(home, root, 'skills', 'todo-cli'), { recursive: true, force: true }) } catch { /* ignore locked legacy dir */ }
  }
  return { source: skillSrc, results }
}

function uninstallSkills ({ targets, home = resolveHome() } = {}) {
  if (!home) {
    const err = new Error('cannot determine the home directory (USERPROFILE and HOME are both unset)')
    err.code = 'NO_HOME'
    throw err
  }
  const chosen = selectTargets(targets)
  const results = chosen.map(t => {
    const dest = path.join(home, ...t.rel)
    const dir = path.dirname(dest)
    const existed = fs.existsSync(dest) || fs.existsSync(dir)
    if (existed) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
    return { id: t.id, label: t.label, dest, removed: existed }
  })
  return { results }
}

/** Read user-authorized AI policy from config.json inside dataDir. Fails closed (false) on any error. */
function readAiPolicy (dataDir) {
  if (!dataDir) return { aiAllowWrite: false }
  try {
    const p = path.join(dataDir, 'config.json')
    if (!fs.existsSync(p)) return { aiAllowWrite: false }
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'))
    return { aiAllowWrite: raw && raw.aiAllowWrite === true }
  } catch {
    return { aiAllowWrite: false }
  }
}

/** Generate clean, copy-ready MCP configuration snippet for common AI clients.
 *  W93 F4: unrecognized clients USED to fall back silently to 'claude' — `mcp config
 *  --client windsurf` handed back a Claude Desktop snippet with no signal that the target
 *  was wrong. Known clients (claude/cursor/zcode/opencode/codex) behave as before; anything
 *  else fails closed with USAGE. */
const MCP_CLIENTS = ['claude', 'cursor', 'zcode', 'opencode', 'codex']
function buildMcpConfig ({ client = 'claude', serverPath = path.join(__dirname, 'mcp-server.mjs'), allowWrites = false } = {}) {
  const c = String(client || 'claude').trim().toLowerCase()
  if (!MCP_CLIENTS.includes(c)) {
    throw new (require('./lib.js').CliError)(`unknown MCP client "${client}" — supported: ${MCP_CLIENTS.join(', ')}`, 'USAGE')
  }
  const serverEntry = {
    command: 'node',
    args: [serverPath]
  }
  if (allowWrites) {
    serverEntry.env = { MCP_ALLOW_WRITES: '1' }
  }
  if (c === 'opencode') {
    const entry = {
      type: 'local',
      command: ['node', serverPath],
      enabled: true
    }
    if (allowWrites) entry.environment = { MCP_ALLOW_WRITES: '1' }
    return { client: 'opencode', fileHint: 'opencode.json', config: { mcp: { pickdone: entry } } }
  }
  if (c === 'codex') {
    return {
      client: 'codex',
      fileHint: '~/.codex/config.toml',
      toml: [
        '[mcp_servers.pickdone]',
        'command = "node"',
        `args = [${JSON.stringify(serverPath)}]`,
        ...(allowWrites ? ['[mcp_servers.pickdone.env]', 'MCP_ALLOW_WRITES = "1"'] : [])
      ].join('\n'),
      config: { mcpServers: { pickdone: serverEntry } }
    }
  }
  const hints = {
    claude: 'claude_desktop_config.json / ~/.claude.json',
    cursor: '~/.cursor/mcp.json',
    zcode: '~/.zcode/cli/config.json'
  }
  return {
    client: hints[c] ? c : 'claude',
    fileHint: hints[c] || hints.claude,
    config: { mcpServers: { pickdone: serverEntry } }
  }
}

module.exports = {
  SKILL_TARGETS,
  resolveHome,
  defaultSkillSrc,
  selectTargets,
  getSkillStatus,
  installSkills,
  uninstallSkills,
  readAiPolicy,
  buildMcpConfig
}
