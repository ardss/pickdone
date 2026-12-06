/**
 * Minimal zero-dependency QR Code (Byte mode, ECC Level L, Versions 1..10) SVG renderer.
 * Used by Desktop Settings -> Sync & Devices to render a scannable pairing QR code
 * locally with zero external network calls or third-party dependencies.
 */

const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
}

function gfMul (a, b) {
  return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]]
}

function rsGenerator (deg) {
  let poly = [1]
  for (let i = 0; i < deg; i++) {
    const next = new Array(poly.length + 1).fill(0)
    const root = EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function rsRemainder (data, ecCount) {
  const gen = rsGenerator(ecCount)
  const buf = data.concat(new Array(ecCount).fill(0))
  for (let i = 0; i < data.length; i++) {
    const coef = buf[i]
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        buf[i + j] ^= gfMul(gen[j], coef)
      }
    }
  }
  return buf.slice(data.length)
}

// Version table for ECC Level L: [totalCodewords, ecPerBlock, numBlocksGroup1, dataPerBlock1, numBlocksGroup2, dataPerBlock2, alignPositions]
const VERSIONS_L = [
  null,
  [26, 7, 1, 19, 0, 0, []],
  [44, 10, 1, 34, 0, 0, [6, 18]],
  [70, 15, 1, 55, 0, 0, [6, 22]],
  [100, 20, 1, 80, 0, 0, [6, 26]],
  [134, 26, 1, 108, 0, 0, [6, 30]],
  [172, 18, 2, 68, 0, 0, [6, 34]],
  [196, 20, 2, 78, 0, 0, [6, 22, 38]],
  [242, 24, 2, 97, 0, 0, [6, 24, 42]],
  [292, 30, 2, 116, 0, 0, [6, 26, 46]],
  [346, 18, 2, 68, 2, 69, [6, 28, 50]]
]

function utf8Bytes (str) {
  if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(str))
  const out = []
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f))
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
  }
  return out
}

function chooseVersion (byteLen) {
  for (let v = 1; v < VERSIONS_L.length; v++) {
    const [, , b1, d1, b2, d2] = VERSIONS_L[v]
    const totalData = b1 * d1 + b2 * d2
    const overhead = v <= 9 ? 2 : 3 // 4-bit mode + 8/16-bit length
    if (byteLen + overhead <= totalData) return v
  }
  return -1
}

function encodeCodewords (bytes, v) {
  const [, ecPerBlock, b1, d1, b2, d2] = VERSIONS_L[v]
  const totalData = b1 * d1 + b2 * d2
  const bits = []
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1)
  }
  pushBits(0b0100, 4) // Byte mode
  pushBits(bytes.length, v <= 9 ? 8 : 16)
  for (const b of bytes) pushBits(b, 8)
  const capBits = totalData * 8
  for (let i = 0; i < 4 && bits.length < capBits; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)
  const codewords = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]
    codewords.push(byte)
  }
  const pad = [0xec, 0x11]
  let pi = 0
  while (codewords.length < totalData) codewords.push(pad[pi++ & 1])

  // Split into blocks + compute RS ECC + interleave
  const dataBlocks = []
  const ecBlocks = []
  let offset = 0
  for (let i = 0; i < b1; i++) {
    const blk = codewords.slice(offset, offset + d1)
    offset += d1
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecPerBlock))
  }
  for (let i = 0; i < b2; i++) {
    const blk = codewords.slice(offset, offset + d2)
    offset += d2
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecPerBlock))
  }
  const final = []
  const maxD = Math.max(d1, d2)
  for (let i = 0; i < maxD; i++) {
    for (const blk of dataBlocks) if (i < blk.length) final.push(blk[i])
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) final.push(blk[i])
  }
  return final
}

function formatBits (eccBits, mask) {
  const data = (eccBits << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537)
  return ((data << 10) | rem) ^ 0x5412
}

function versionBits (v) {
  let rem = v
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25)
  return (v << 12) | rem
}

export function encodeQrMatrix (text) {
  const bytes = utf8Bytes(String(text || ''))
  const v = chooseVersion(bytes.length)
  if (v < 0) return null
  const size = v * 4 + 17
  const grid = Array.from({ length: size }, () => new Int8Array(size))
  const reserved = Array.from({ length: size }, () => new Uint8Array(size))

  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return
    grid[r][c] = dark ? 1 : 0
    reserved[r][c] = 1
  }

  // Finder patterns + separators
  const placeFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr
        const c = c0 + dc
        if (r < 0 || c < 0 || r >= size || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark = inOuter && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        )
        setFunc(r, c, dark)
      }
    }
  }
  placeFinder(0, 0)
  placeFinder(0, size - 7)
  placeFinder(size - 7, 0)

  // Alignment patterns
  const align = VERSIONS_L[v][6]
  for (const r of align) {
    for (const c of align) {
      if (reserved[r][c]) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFunc(r + dr, c + dc, dark)
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  // Dark module + reserve format info
  setFunc(size - 8, 8, true)
  for (let i = 0; i < 9; i++) {
    if (i !== 6) { reserved[8][i] = 1; reserved[i][8] = 1 }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1
    reserved[size - 1 - i][8] = 1
  }

  // Version info (v >= 7)
  if (v >= 7) {
    const vb = versionBits(v)
    for (let i = 0; i < 18; i++) {
      const bit = ((vb >> i) & 1) === 1
      const r = Math.floor(i / 3)
      const c = size - 11 + (i % 3)
      setFunc(r, c, bit)
      setFunc(c, r, bit)
    }
  }

  // Place data bits (mask 0: (r + c) % 2 === 0)
  const cw = encodeCodewords(bytes, v)
  const mask = 0
  let bitIdx = 0
  let up = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let i = 0; i < size; i++) {
      const r = up ? (size - 1 - i) : i
      for (let j = 0; j < 2; j++) {
        const c = right - j
        if (reserved[r][c]) continue
        let dark = false
        if (bitIdx < cw.length * 8) {
          dark = ((cw[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1
        }
        bitIdx++
        if ((r + c) % 2 === 0) dark = !dark
        grid[r][c] = dark ? 1 : 0
      }
    }
    up = !up
  }

  // Write format bits (ECC L = 0b01)
  const fb = formatBits(0b01, mask)
  for (let i = 0; i <= 5; i++) setFunc(8, i, ((fb >> (14 - i)) & 1) === 1)
  setFunc(8, 7, ((fb >> 8) & 1) === 1)
  setFunc(8, 8, ((fb >> 7) & 1) === 1)
  setFunc(7, 8, ((fb >> 6) & 1) === 1)
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, ((fb >> (14 - i)) & 1) === 1)
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, ((fb >> i) & 1) === 1)
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, ((fb >> i) & 1) === 1)

  return grid
}

export function qrToSvg (text, px = 184) {
  const m = encodeQrMatrix(text)
  if (!m) return ''
  const n = m.length
  const quiet = 4
  const dim = n + quiet * 2
  const paths = []
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (m[r][c]) paths.push(`M${c + quiet},${r + quiet}h1v1h-1z`)
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${dim}" height="${dim}" fill="#ffffff"/><path d="${paths.join('')}" fill="#111827"/></svg>`
}
