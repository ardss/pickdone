/** Todo list Excel export — moved from index.js with dependency injection */
const path = require('path')
const { app, dialog } = require('electron')

/** Expected data-column count for the export sheet (A..Q). Exported for tests. */
const EXPECTED_EXPORT_COLS = 17

/** D6 P2 (2026-09-22) hardened header parse: the previous inline `split(',')` + length throw ran
 *  AFTER the save dialog and produced a bare "exportCols must have 17 columns" on any translator
 *  comma. Now: cells are trimmed, the count is validated with a translator-actionable error, and
 *  empty cell names (a stray comma makes one) are rejected too. Pure — exported for unit tests.
 *  The caller must run this BEFORE showing the save dialog so a broken translation never pops UI. */
function parseExportColumns (raw, expected = EXPECTED_EXPORT_COLS) {
  const head = String(raw == null ? '' : raw).split(',').map(s => s.trim())
  if (head.length !== expected) {
    throw new Error('export column header must have ' + expected + ' columns, got ' + head.length +
      ' (the exportCols translation likely contains an unescaped comma)')
  }
  const empty = head.findIndex(h => !h)
  if (empty !== -1) {
    throw new Error('export column header has an empty name at position ' + (empty + 1) +
      ' (the exportCols translation likely contains a stray comma)')
  }
  return head
}

/** W20 (P3) renderer-controlled fileName hardening: fileName comes from the renderer (IPC arg) and
 *  used to be path.join-ed straight into the save dialog defaultPath, so a value like
 *  '..\\..\\evil' could plant the dialog outside Downloads. Pure — exported for unit tests.
 *  Takes the basename, strips Windows-forbidden characters, falls back to a default name and
 *  forces the .xlsx suffix (same shape as the backup.js read-whitelist precedent). */
function sanitizeExportFileName (raw) {
  const DEFAULT = 'todos'
  // normalize backslashes before basename: POSIX basename does not treat '\' as a separator, and
  // fileName arrives over IPC from the renderer (untrusted) so the traversal cut must hold cross-platform
  let name = path.basename(String(raw == null ? '' : raw).replace(/\\/g, '/')).replace(/[\\/:*?"<>|]/g, '_').trim()
  if (!name || name === '.' || name === '..') name = DEFAULT
  if (name.toLowerCase().endsWith('.xlsx')) name = name.slice(0, -5)
  // W88 F3 (P3): re-check emptiness AFTER the extension strip — a bare '.xlsx' input passed the
  // pre-strip guard, then stripped to '' and came back as the hidden dotfile '.xlsx'.
  if (!name) name = DEFAULT
  return name + '.xlsx'
}

function createExporter ({ getMainWindow, i18n, log }) {
  async function exportTodosToXlsx ({ fileName, rows }) {
    // Header validation FIRST: a translator comma used to surface only after the user had already
    // been shown a save dialog (and the failure landed as a generic { error } result).
    const head = parseExportColumns(i18n.mt('exportCols'))
    const win = getMainWindow()
    // D22 (P3) renderer-less invocation guard: getMainWindow() can legitimately be falsy (or a
    // destroyed stub) — export was invocable before the main window exists or after it was torn
    // down. dialog.showSaveDialog(undefined, opts) used to throw a bare Electron argument
    // TypeError. Fall back to the parentless dialog form.
    const opts = {
      title: i18n.mt('exportTitle'),
      defaultPath: path.join(app.getPath('downloads'), sanitizeExportFileName(fileName)),
      filters: [{ name: 'Excel', extensions: ['xlsx'] }]
    }
    const dialogResult = (win && typeof win.isDestroyed === 'function' && !win.isDestroyed())
      ? await dialog.showSaveDialog(win, opts)
      : await dialog.showSaveDialog(opts)
    const { canceled, filePath } = dialogResult
    if (canceled || !filePath) return { canceled: true }
    try {
      const ExcelJS = require('exceljs')
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('Sheet1')
      const c1 = ws.getCell('A1'); c1.value = i18n.mt('exportSheetTitle'); c1.font = { size: 15 }; c1.alignment = { horizontal: 'center' }
      ws.mergeCells('A1:Q1')
      ws.addRow(head)
      // Formula-injection escaping: strings starting with =+-@ or tab/CR are treated as formulas by Sheets/LibreOffice (DDE data exfiltration); a leading ' neutralizes them.
      // Leading whitespace is consumed first (" =" bypass). (Never put raw control characters into a source-level regex: it once caused an Unterminated regex that crashed startup)
      const safeCell = v => (typeof v === 'string' && /^\s*[=+\-@\t\r]/.test(v)) ? "'" + v : v
      rows.forEach(r => ws.addRow(r.map(safeCell)))
      ws.getColumn(1).width = 30.7109375
      await wb.xlsx.writeFile(filePath)
      log.info('[Export] done:', filePath, rows.length + ' rows')
      return { canceled: false, filePath }
    } catch (e) {
      log.error('[Export] failed:', e)
      return { canceled: false, error: e.message }
    }
  }
  return { exportTodosToXlsx }
}

module.exports = { createExporter, parseExportColumns, sanitizeExportFileName, EXPECTED_EXPORT_COLS }
