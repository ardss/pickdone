#!/usr/bin/env node
// Zero-dependency PickDone browser extension packager.
// Validates manifest.json & referenced assets, then writes dist/pickdone-extension.zip
// using Node's built-in zlib (standard ZIP with CRC-32 + raw deflate).

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const EXT_DIR = path.resolve(__dirname, '..')
const DIST_DIR = path.join(EXT_DIR, 'dist')
const OUT_ZIP = path.join(DIST_DIR, 'pickdone-extension.zip')

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function assert (cond, msg) {
  if (!cond) throw new Error(`[pack] ${msg}`)
}

function validateManifest () {
  const manifestPath = path.join(EXT_DIR, 'manifest.json')
  assert(fs.existsSync(manifestPath), 'manifest.json is missing')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))

  assert(manifest.manifest_version === 3, 'manifest_version must be 3')
  assert(typeof manifest.name === 'string' && manifest.name.trim().length > 0, 'manifest.name is required')
  assert(typeof manifest.version === 'string' && /^\d+\.\d+\.\d+/.test(manifest.version), 'manifest.version must be semver-like')
  assert(manifest.background?.service_worker, 'manifest.background.service_worker is required')
  assert(manifest.action?.default_popup, 'manifest.action.default_popup is required')
  assert(manifest.icons && typeof manifest.icons === 'object', 'manifest.icons is required')
  assert(manifest.action?.default_icon && typeof manifest.action.default_icon === 'object', 'manifest.action.default_icon is required')

  const requiredFiles = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon)
  ]
  for (const rel of new Set(requiredFiles)) {
    const abs = path.join(EXT_DIR, rel)
    assert(fs.existsSync(abs), `Referenced asset not found: ${rel}`)
    if (rel.toLowerCase().endsWith('.png')) {
      const head = fs.readFileSync(abs).subarray(0, 8)
      assert(head.equals(PNG_MAGIC), `Invalid PNG signature in ${rel}`)
    }
  }
  return manifest
}

function collectFiles () {
  const topLevel = ['manifest.json', 'popup.html', 'popup.css', 'popup.js', 'sw.js']
  const dirs = ['icons', 'shared']
  const entries = []

  for (const f of topLevel) {
    const abs = path.join(EXT_DIR, f)
    assert(fs.existsSync(abs), `Required runtime file missing: ${f}`)
    entries.push({ rel: f, abs })
  }

  for (const dir of dirs) {
    const absDir = path.join(EXT_DIR, dir)
    assert(fs.existsSync(absDir) && fs.statSync(absDir).isDirectory(), `Required directory missing: ${dir}`)
    const walk = (curAbs, curRel) => {
      for (const name of fs.readdirSync(curAbs).sort()) {
        if (name.startsWith('.')) continue
        const nextAbs = path.join(curAbs, name)
        const nextRel = `${curRel}/${name}`
        const st = fs.statSync(nextAbs)
        if (st.isDirectory()) walk(nextAbs, nextRel)
        else if (st.isFile()) entries.push({ rel: nextRel, abs: nextAbs })
      }
    }
    walk(absDir, dir)
  }
  return entries
}

// Standard IEEE 802.3 CRC-32 table
const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  CRC_TABLE[i] = c >>> 0
}
function crc32 (buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function toDosTimeDate (mtime) {
  const d = new Date(mtime)
  const year = Math.max(1980, d.getFullYear()) - 1980
  const dosDate = (year << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)
  return { dosTime, dosDate }
}

function buildZip (fileEntries) {
  const localChunks = []
  const centralChunks = []
  let offset = 0

  for (const { rel, abs } of fileEntries) {
    const nameBuf = Buffer.from(rel.replace(/\\/g, '/'), 'utf8')
    const raw = fs.readFileSync(abs)
    const deflated = zlib.deflateRawSync(raw, { level: 9 })
    const useDeflate = deflated.length < raw.length
    const data = useDeflate ? deflated : raw
    const method = useDeflate ? 8 : 0
    const crc = crc32(raw)
    const { dosTime, dosDate } = toDosTimeDate(fs.statSync(abs).mtimeMs)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // local file header signature
    localHeader.writeUInt16LE(20, 4)         // version needed to extract
    localHeader.writeUInt16LE(0x0800, 6)     // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(data.length, 18)
    localHeader.writeUInt32LE(raw.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localChunks.push(localHeader, nameBuf, data)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // central file header signature
    centralHeader.writeUInt16LE(20, 4)         // version made by
    centralHeader.writeUInt16LE(20, 6)         // version needed
    centralHeader.writeUInt16LE(0x0800, 8)     // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(data.length, 20)
    centralHeader.writeUInt32LE(raw.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(offset, 42)

    centralChunks.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + data.length
  }

  const centralSize = centralChunks.reduce((sum, b) => sum + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0) // end of central dir signature
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(fileEntries.length, 8)
  eocd.writeUInt16LE(fileEntries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localChunks, ...centralChunks, eocd])
}

const manifest = validateManifest()
const files = collectFiles()
fs.mkdirSync(DIST_DIR, { recursive: true })
const zipBuf = buildZip(files)
fs.writeFileSync(OUT_ZIP, zipBuf)

console.log(`Packed ${manifest.name} v${manifest.version} -> ${path.relative(EXT_DIR, OUT_ZIP)}`)
console.log(`Included ${files.length} files (${zipBuf.length} bytes):`)
for (const f of files) console.log(`  - ${f.rel}`)
