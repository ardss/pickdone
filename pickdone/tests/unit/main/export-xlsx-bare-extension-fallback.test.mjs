// sanitizeExportFileName: emptiness is re-checked AFTER the .xlsx strip.
//
// A bare '.xlsx' input passes the pre-strip emptiness guard (basename '.xlsx' is not
// ''/'.'/'..'); the extension strip must then fall back to the default name instead of
// producing the hidden dotfile '.xlsx' as the save-dialog defaultPath. Mixed-case strip
// emptiness falls back too.
//
// Run: node --test tests/unit/main/export-xlsx-bare-extension-fallback.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Module } from 'node:module'

// Neutralize the electron import (same pattern as the w20 filename-sanitize suite).
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => '.' }, dialog: {} }
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

const require = createRequire(import.meta.url)
const { sanitizeExportFileName } = require('../../../src/main/export-xlsx.js')

test('bare .xlsx falls back to the default name instead of the hidden dotfile .xlsx', () => {
  assert.equal(sanitizeExportFileName('.xlsx'), 'todos.xlsx')
  assert.equal(sanitizeExportFileName('.XLSX'), 'todos.xlsx')
})

test('mixed-case strip empties still fall back', () => {
  assert.equal(sanitizeExportFileName('name.Xlsx'), 'name.xlsx')
  assert.equal(sanitizeExportFileName('  .xlsx  '), 'todos.xlsx')
})

test('pre-existing behavior intact: normal / traversal / dotfile-other inputs', () => {
  assert.equal(sanitizeExportFileName('report.xlsx'), 'report.xlsx')
  assert.equal(sanitizeExportFileName('..\\..\\evil.xlsx'), 'evil.xlsx')
  assert.equal(sanitizeExportFileName(''), 'todos.xlsx')
  assert.equal(sanitizeExportFileName(null), 'todos.xlsx')
  // other dotfiles (not ending in .xlsx) keep their basename — untouched by this fix
  assert.equal(sanitizeExportFileName('.gitignore'), '.gitignore.xlsx')
})
