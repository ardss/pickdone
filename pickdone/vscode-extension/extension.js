/**
 * PickDone VS Code extension.
 *
 * Security contract (mirrors the browser extension's door, NEVER bypassed):
 *   - loopback endpoint only: the configured endpoint host must be 127.0.0.1/localhost;
 *     anything else is refused before a single request is built.
 *   - the access key lives in VS Code SecretStorage (never settings.json, never disk);
 *     every request carries it as the X-PickDone-Key handshake header (fail closed: a
 *     missing key refuses the command instead of firing an anonymous request).
 *   - door verification & port-fallback probing: before sending X-PickDone-Key to an
 *     unverified endpoint, the client probes loopback ports 7789..7798 with unauthenticated
 *     OPTIONS /capture checking `X-PickDone-Door: 1`.
 *   - no private code collection: SourceRef payloads carry ONLY a repo-relative path and
 *     a git commit sha (plus bounded diagnostic counts/sources/line numbers for context
 *     capture) — never file contents or diagnostic message text.
 *   - revocation: 'PickDone: Revoke Access Key' deletes the stored key and ends every
 *     capability on this machine.
 */
const vscode = require('vscode')
const {
  DEFAULT_ENDPOINT,
  MAX_CAPTURE_CONTENT,
  diagnosticsSummary,
  buildContextTitle,
  buildDeepLink,
  isLoopback,
  normalizeEndpoint,
  buildQuickCapturePrefill,
  buildQuickCapturePayload,
  formatQuickCaptureResult,
  formatProjectList,
  filterTasksForProject,
  interpretHandoff,
  performDoorRequest
} = require('./lib.js')
const { defaultDoorFilePath, readDoorInfo } = require('./door-file.js')
const { execFile } = require('child_process')
const path = require('path')

const SECRET_KEY = 'pickdone.captureKey'
const MAX_TASKS_SHOWN = 200

function endpointBase () {
  const cfg = vscode.workspace.getConfiguration('pickdone').get('endpoint') || DEFAULT_ENDPOINT
  return normalizeEndpoint(cfg)
}

/** The door-file path: the `pickdone.doorFile` setting wins, else the conventional
 *  per-user location the desktop app writes while its capture door is enabled. */
function doorFilePath () {
  const override = String(vscode.workspace.getConfiguration('pickdone').get('doorFile') || '').trim()
  if (override) return override
  return defaultDoorFilePath({ platform: process.platform, env: process.env })
}

function git (cwd, args) {
  return new Promise(resolve => {
    execFile('git', args, { cwd, timeout: 5000, windowsHide: true }, (err, stdout) => {
      resolve(err ? null : String(stdout).trim())
    })
  })
}

function activate (context) {
  let cachedFromConfigured = null
  let cachedEndpoint = null
  let notifiedMovedPort = null

  const showDoorError = async (err) => {
    const msg = String((err && err.message) || err)
    if (err && err.action === 'setKey') {
      const picked = await vscode.window.showErrorMessage(msg, 'Set Key')
      if (picked === 'Set Key') await vscode.commands.executeCommand('pickdone.setKey')
      return
    }
    vscode.window.showErrorMessage(msg)
  }

  const requireKey = async () => {
    let key = await context.secrets.get(SECRET_KEY)
    if (!key) {
      // Zero-copy fallback: the desktop may have published the door file — import silently
      // (same contract as the explicit "Connect to Desktop" command) before prompting.
      const auto = await connectFromDoorFile({ notify: false })
      if (auto && auto.ok) key = auto.key
    }
    if (!key) {
      const picked = await vscode.window.showErrorMessage('PickDone is not paired: no access key stored.', 'Set Key', 'Connect to Desktop')
      if (picked === 'Set Key') await vscode.commands.executeCommand('pickdone.setKey')
      if (picked === 'Connect to Desktop') await vscode.commands.executeCommand('pickdone.connectDesktop')
      return null
    }
    return key
  }

  /**
   * Zero-copy connect (Part A): read the desktop's door file, store the key in
   * SecretStorage and point `pickdone.endpoint` at the live door. The key NEVER lands in
   * settings.json, logs, or messages.
   * @param {{notify?: boolean}} [opts] notify=false keeps the flow silent (requireKey fallback)
   * @returns {{ok:true, endpoint:string, key:string, updated: boolean} | {ok:false, error:string} | null}
   */
  async function connectFromDoorFile ({ notify = true } = {}) {
    const info = readDoorInfo(doorFilePath())
    if (!info.ok) {
      if (notify) vscode.window.showErrorMessage('PickDone: ' + info.error)
      return info
    }
    await context.secrets.store(SECRET_KEY, info.key)
    // the setting's grammar is a pathless base (http://127.0.0.1:<port>); the door file
    // carries the full /capture endpoint
    const endpointBase = info.endpoint.replace(/\/capture$/, '')
    let updated = false
    try {
      await vscode.workspace.getConfiguration('pickdone').update(
        'endpoint', endpointBase, vscode.ConfigurationTarget.Global
      )
      updated = true
    } catch { /* endpoint update is best-effort: the key is what matters */ }
    cachedFromConfigured = null // re-probe against the imported endpoint on the next request
    if (notify) {
      vscode.window.showInformationMessage(
        'PickDone: connected to the desktop app at ' + info.endpoint + ' — access key imported from the door file (kept in SecretStorage).'
      )
    }
    return { ok: true, endpoint: endpointBase, key: info.key, updated }
  }

  context.subscriptions.push(vscode.commands.registerCommand('pickdone.connectDesktop', async () => {
    await connectFromDoorFile({ notify: true })
  }))


  const request = async (method, reqPath, body = null) => {
    const key = await context.secrets.get(SECRET_KEY)
    const configured = endpointBase()
    if (cachedFromConfigured !== configured) {
      cachedFromConfigured = configured
      cachedEndpoint = null
      notifiedMovedPort = null
    }
    const result = await performDoorRequest({
      endpoint: configured,
      cachedEndpoint,
      key,
      method,
      path: reqPath,
      body
    })
    cachedEndpoint = result.endpoint
    if (result.probeResult && result.probeResult.portMoved && notifiedMovedPort !== result.probeResult.port) {
      notifiedMovedPort = result.probeResult.port
      const moved = result.probeResult
      vscode.window.showInformationMessage(
        'PickDone capture door moved to port ' + moved.port + ' (port ' + moved.configuredPort + ' was occupied). Connected automatically.',
        'Update Endpoint Setting'
      ).then(async pick => {
        if (pick === 'Update Endpoint Setting') {
          await vscode.workspace.getConfiguration('pickdone').update(
            'endpoint',
            moved.endpoint,
            vscode.ConfigurationTarget.Global
          )
        }
      })
    }
    return result.data
  }

  context.subscriptions.push(vscode.commands.registerCommand('pickdone.setKey', async () => {
    const key = await vscode.window.showInputBox({
      prompt: 'Paste the PickDone capture access key (Settings -> Connections). Stored in VS Code SecretStorage only.',
      password: true,
      ignoreFocusOut: true
    })
    if (key && key.trim()) {
      await context.secrets.store(SECRET_KEY, key.trim())
      vscode.window.showInformationMessage('PickDone access key saved in SecretStorage.')
    }
  }))

  context.subscriptions.push(vscode.commands.registerCommand('pickdone.revokeKey', async () => {
    await context.secrets.delete(SECRET_KEY)
    cachedEndpoint = null
    notifiedMovedPort = null
    vscode.window.showInformationMessage('PickDone access key revoked from this machine.')
  }))

  context.subscriptions.push(vscode.commands.registerCommand('pickdone.quickCapture', async () => {
    if (!await requireKey()) return
    const editor = vscode.window.activeTextEditor
    let selectedText = ''
    let fileName = ''
    let sourceTitle = 'vscode'
    if (editor && editor.document) {
      if (editor.selection && !editor.selection.isEmpty) {
        selectedText = editor.document.getText(editor.selection)
      }
      const fsPath = (editor.document.uri && editor.document.uri.fsPath) || editor.document.fileName || ''
      fileName = fsPath ? path.basename(fsPath) : ''
      const workspaceFolder = editor.document.uri ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : null
      if (workspaceFolder && fsPath) {
        const relPath = path.relative(workspaceFolder.uri.fsPath, fsPath).replace(/\\/g, '/')
        sourceTitle = 'vscode: ' + relPath
      } else if (fileName) {
        sourceTitle = 'vscode: ' + fileName
      }
    }

    const prefill = buildQuickCapturePrefill({ selectedText, fileName })
    const input = await vscode.window.showInputBox({
      title: 'PickDone: Quick Capture Task',
      prompt: 'Enter a task title to capture into PickDone Inbox',
      placeHolder: 'e.g. Follow up on capture endpoint retries',
      value: prefill,
      ignoreFocusOut: true,
      validateInput: v => {
        if (!v || !v.trim()) return 'Task title cannot be empty.'
        if (v.trim().length > MAX_CAPTURE_CONTENT) {
          return 'Task title is too long (max ' + MAX_CAPTURE_CONTENT + ' chars).'
        }
        return null
      }
    })
    if (input === undefined) return

    try {
      const payload = buildQuickCapturePayload({ content: input, sourceTitle })
      const res = await request('POST', '/capture', payload)
      const msg = formatQuickCaptureResult(res)
      if (res && res.taskId) {
        vscode.window.showInformationMessage(msg, 'Open task').then(pick => {
          if (pick === 'Open task') vscode.commands.executeCommand('pickdone.openTask', res.taskId)
        })
      } else {
        vscode.window.showInformationMessage(msg)
      }
    } catch (e) {
      await showDoorError(e)
    }
  }))

  context.subscriptions.push(vscode.commands.registerCommand('pickdone.listTasks', async () => {
    if (!await requireKey()) return
    try {
      const tasks = await request('GET', '/tasks')
      if (!Array.isArray(tasks) || !tasks.length) {
        vscode.window.showInformationMessage('PickDone: no open tasks.')
        return
      }
      const picked = await vscode.window.showQuickPick(tasks.slice(0, MAX_TASKS_SHOWN).map(t => ({
        label: t.content.length > 90 ? t.content.slice(0, 90) + '…' : t.content,
        description: t.complete ? 'done' : '',
        detail: 'task ' + t.taskId,
        taskId: t.taskId
      })), { placeHolder: 'PickDone open tasks' })
      if (picked) await vscode.commands.executeCommand('pickdone.showHandoff', picked.taskId)
    } catch (e) {
      await showDoorError(e)
    }
  }))

  context.subscriptions.push(vscode.commands.registerCommand('pickdone.listProjects', async () => {
    if (!await requireKey()) return
    try {
      const projects = await request('GET', '/projects')
      const items = formatProjectList(projects)
      if (!items.length) {
        vscode.window.showInformationMessage('PickDone: no projects or lists.')
        return
      }
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'PickDone projects ([Project]) and lists ([List])'
      })
      if (!picked) return

      const tasks = await request('GET', '/tasks')
      const inProject = filterTasksForProject(tasks, picked)
      if (!inProject.length) {
        vscode.window.showInformationMessage('PickDone: ' + picked.label + ' — no matching open tasks.')
        return
      }
      const pickedTask = await vscode.window.showQuickPick(inProject.slice(0, MAX_TASKS_SHOWN).map(t => ({
        label: t.content.length > 90 ? t.content.slice(0, 90) + '…' : t.content,
        description: t.complete ? 'done' : '',
        detail: 'task ' + t.taskId,
        taskId: t.taskId
      })), { placeHolder: picked.label + ': ' + inProject.length + ' open task(s)' })
      if (pickedTask) await vscode.commands.executeCommand('pickdone.showHandoff', pickedTask.taskId)
    } catch (e) {
      await showDoorError(e)
    }
  }))

  context.subscriptions.push(vscode.commands.registerCommand('pickdone.linkSource', async () => {
    if (!await requireKey()) return
    const editor = vscode.window.activeTextEditor
    if (!editor) { vscode.window.showErrorMessage('PickDone: open a file first.'); return }
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(editor.document.uri)
    if (!workspaceFolder) { vscode.window.showErrorMessage('PickDone: the file is not inside a workspace folder.'); return }
    try {
      const tasks = await request('GET', '/tasks')
      if (!Array.isArray(tasks) || !tasks.length) {
        vscode.window.showInformationMessage('PickDone: no open tasks to link to.')
        return
      }
      const picked = await vscode.window.showQuickPick(tasks.slice(0, MAX_TASKS_SHOWN).map(t => ({
        label: t.content.length > 90 ? t.content.slice(0, 90) + '…' : t.content,
        taskId: t.taskId
      })), { placeHolder: 'Link this file/commit to which PickDone task?' })
      if (!picked) return
      // privacy: repo-relative path + commit sha ONLY — never the file content
      const relPath = path.relative(workspaceFolder.uri.fsPath, editor.document.uri.fsPath).replace(/\\/g, '/')
      const commit = await git(workspaceFolder.uri.fsPath, ['rev-parse', 'HEAD'])
      const payload = {
        taskId: picked.taskId,
        canonicalUri: 'file:///' + relPath,
        sourceTitle: relPath,
        externalId: commit ? 'git:' + relPath + ':' + commit.slice(0, 12) : 'file:///' + relPath
      }
      await request('POST', '/link-source', payload)
      vscode.window.showInformationMessage('PickDone: linked ' + relPath + (commit ? ' @ ' + commit.slice(0, 8) : '') + ' -> ' + picked.label)
    } catch (e) {
      await showDoorError(e)
    }
  }))

  // Capture the CURRENT editor context (file + selection + diagnostics + git branch/sha)
  // as a reference-shaped SourceRef on an existing task. Diagnostics are summarized to
  // counts + source names + line numbers — diagnostic MESSAGE text never leaves the editor.
  context.subscriptions.push(vscode.commands.registerCommand('pickdone.captureContext', async () => {
    if (!await requireKey()) return
    const editor = vscode.window.activeTextEditor
    if (!editor) { vscode.window.showErrorMessage('PickDone: open a file first.'); return }
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(editor.document.uri)
    if (!workspaceFolder) { vscode.window.showErrorMessage('PickDone: the file is not inside a workspace folder.'); return }
    try {
      const tasks = await request('GET', '/tasks')
      if (!Array.isArray(tasks) || !tasks.length) {
        vscode.window.showInformationMessage('PickDone: no open tasks to link to.')
        return
      }
      const picked = await vscode.window.showQuickPick(tasks.slice(0, MAX_TASKS_SHOWN).map(t => ({
        label: t.content.length > 90 ? t.content.slice(0, 90) + '…' : t.content,
        taskId: t.taskId
      })), { placeHolder: 'Capture current file/selection/diagnostics into which task?' })
      if (!picked) return
      const relPath = path.relative(workspaceFolder.uri.fsPath, editor.document.uri.fsPath).replace(/\\/g, '/')
      const selStart = editor.selection.start.line + 1
      const selEnd = editor.selection.end.line + 1
      const allDiags = vscode.languages.getDiagnostics(editor.document.uri)
      const diagSummary = diagnosticsSummary(allDiags)
      const branch = await git(workspaceFolder.uri.fsPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
      const commit = await git(workspaceFolder.uri.fsPath, ['rev-parse', 'HEAD'])
      const title = buildContextTitle({ relPath, sel: { start: selStart, end: selEnd }, diagSummary, branch, sha: commit })
      const payload = {
        taskId: picked.taskId,
        canonicalUri: 'file:///' + relPath,
        sourceTitle: title,
        externalId: commit ? 'git:' + relPath + ':' + commit.slice(0, 12) : 'file:///' + relPath
      }
      await request('POST', '/link-source', payload)
      vscode.window.showInformationMessage('PickDone: captured ' + title + ' -> ' + picked.label,
        'Open task').then(pick => { if (pick === 'Open task') vscode.commands.executeCommand('pickdone.openTask', picked.taskId) })
    } catch (e) {
      await showDoorError(e)
    }
  }))

  context.subscriptions.push(vscode.commands.registerCommand('pickdone.showHandoff', async (taskIdArg) => {
    if (!await requireKey()) return
    try {
      let taskId = taskIdArg
      if (!taskId) {
        const tasks = await request('GET', '/tasks')
        if (!Array.isArray(tasks) || !tasks.length) {
          vscode.window.showInformationMessage('PickDone: no open tasks.')
          return
        }
        const picked = await vscode.window.showQuickPick(tasks.slice(0, MAX_TASKS_SHOWN).map(t => ({
          label: t.content.length > 90 ? t.content.slice(0, 90) + '…' : t.content,
          taskId: t.taskId
        })), { placeHolder: 'Show handoff for which task?' })
        if (!picked) return
        taskId = picked.taskId
      }
      const h = await request('GET', '/handoff?taskId=' + encodeURIComponent(taskId))
      // Work episodes are ON by default on the desktop (pd20 promotion): an empty episode list is
      // an honest empty state — tell the user what to record instead of opening an empty document.
      const handoff = interpretHandoff(h, taskId)
      if (!handoff.ok) {
        vscode.window.showInformationMessage(handoff.message)
        return
      }
      const doc = await vscode.workspace.openTextDocument({ content: handoff.text, language: 'markdown' })
      await vscode.window.showTextDocument(doc, { preview: true })
      const open = await vscode.window.showInformationMessage('Handoff ' + taskId + ' shown.', 'Open task in PickDone')
      if (open) await vscode.commands.executeCommand('pickdone.openTask', taskId)
    } catch (e) {
      await showDoorError(e)
    }
  }))

  // Deep link: the renderer ships ONE hash route for a task (router.js /todo-list/task/:id) —
  // desktop and web builds share the grammar. Opens the configured web base when present and
  // otherwise copies the hash link to the clipboard.
  context.subscriptions.push(vscode.commands.registerCommand('pickdone.openTask', async (taskIdArg) => {
    if (!await requireKey()) return
    try {
      let taskId = taskIdArg
      if (!taskId) {
        const tasks = await request('GET', '/tasks')
        if (!Array.isArray(tasks) || !tasks.length) {
          vscode.window.showInformationMessage('PickDone: no open tasks.')
          return
        }
        const picked = await vscode.window.showQuickPick(tasks.slice(0, MAX_TASKS_SHOWN).map(t => ({
          label: t.content.length > 90 ? t.content.slice(0, 90) + '…' : t.content,
          taskId: t.taskId
        })), { placeHolder: 'Open which task in PickDone?' })
        if (!picked) return
        taskId = picked.taskId
      }
      const webBase = String(vscode.workspace.getConfiguration('pickdone').get('webBase') || '').trim()
      if (!webBase) {
        // No web base configured: never copy a broken literal "<pickdone-web-base>#/..." URL.
        // Copy only the USEFUL part (the hash route) and tell the user how to finish setup.
        await vscode.env.clipboard.writeText('#/todo-list/task/' + encodeURIComponent(String(taskId)))
        vscode.window.showInformationMessage('Set "pickdone.webBase" (web/PWA base URL) to open tasks in the browser; hash link copied: #/todo-list/task/' + taskId)
        return
      }
      const uri = vscode.Uri.parse(buildDeepLink(webBase, taskId))
      await vscode.env.openExternal(uri)
      vscode.window.showInformationMessage('PickDone: opening task ' + taskId + ' in the browser.')
    } catch (e) {
      await showDoorError(e)
    }
  }))
}

function deactivate () {}

module.exports = { activate, deactivate, isLoopback }
