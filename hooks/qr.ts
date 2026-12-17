// Pure TypeScript QR encoder: byte mode, error correction level M, versions
// 1-10, mask chosen by penalty score. No dependencies. Used by the settings pane
// to draw the phone subscription link.

export type QrMatrix = boolean[][] // [row][col], true = dark module

// Per version (index 1..10) for level M: ecc codewords per block and the blocks
// as [count, dataCodewords] groups.
const M_TABLE: Record<number, { ecc: number; blocks: [number, number][] }> = {
  1: { ecc: 10, blocks: [[1, 16]] },
  2: { ecc: 16, blocks: [[1, 28]] },
  3: { ecc: 26, blocks: [[1, 44]] },
  4: { ecc: 18, blocks: [[2, 32]] },
  5: { ecc: 24, blocks: [[2, 43]] },
  6: { ecc: 16, blocks: [[4, 27]] },
  7: { ecc: 18, blocks: [[4, 31]] },
  8: { ecc: 22, blocks: [[2, 38], [2, 39]] },
  9: { ecc: 22, blocks: [[3, 36], [2, 37]] },
  10: { ecc: 26, blocks: [[4, 43], [1, 44]] },
}
const ALIGN: Record<number, number[]> = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
}
export const MAX_VERSION = 10

const dataCodewords = (v: number): number => M_TABLE[v]!.blocks.reduce((n, [c, d]) => n + c * d, 0)

// Largest payload (bytes) a version holds at level M.
export const capacityBytes = (v: number): number => Math.floor((dataCodewords(v) * 8 - 4 - (v >= 10 ? 16 : 8)) / 8)

// ---- Reed-Solomon over GF(256), primitive polynomial 0x11d ------------------
const EXP = new Array<number>(512)
const LOG = new Array<number>(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!
}
const gmul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!)

export function rsEncode(data: readonly number[], eccLen: number): number[] {
  let gen = [1]
  for (let i = 0; i < eccLen; i++) {
    const next = new Array<number>(gen.length + 1).fill(0)
    for (let j = 0; j < gen.length; j++) {
      next[j] = next[j]! ^ gen[j]!
      next[j + 1] = next[j + 1]! ^ gmul(gen[j]!, EXP[i]!)
    }
    gen = next
  }
  const rem = new Array<number>(eccLen).fill(0)
  for (const b of data) {
    const f = b ^ rem[0]!
    rem.shift()
    rem.push(0)
    for (let i = 0; i < eccLen; i++) rem[i] = rem[i]! ^ gmul(gen[i + 1]!, f)
  }
  return rem
}

// ---- BCH-protected info words ------------------------------------------------
// Format info for level M (bits 00) and a mask: 15 bits, already xor-masked.
export function formatBits(mask: number): number {
  const data = (0b00 << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  return ((data << 10) | (rem & 0x3ff)) ^ 0x5412
}
export function versionBits(v: number): number {
  let rem = v
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  return (v << 12) | (rem & 0xfff)
}

// ---- Data -------------------------------------------------------------------
export function utf8(text: string): number[] {
  return Array.from(new TextEncoder().encode(text))
}

export function pickVersion(len: number): number | null {
  for (let v = 1; v <= MAX_VERSION; v++) if (len <= capacityBytes(v)) return v
  return null
}

// The padded data codewords (mode, count, bytes, terminator, pad bytes).
export function buildData(bytes: readonly number[], v: number): number[] {
  const bits: number[] = []
  const put = (value: number, n: number): void => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }
  put(0b0100, 4)
  put(bytes.length, v >= 10 ? 16 : 8)
  for (const b of bytes) put(b, 8)
  const total = dataCodewords(v) * 8
  put(0, Math.min(4, total - bits.length))
  while (bits.length % 8 !== 0) bits.push(0)
  const out: number[] = []
  for (let i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).join(''), 2))
  for (let pad = 0xec; out.length < dataCodewords(v); pad ^= 0xec ^ 0x11) out.push(pad)
  return out
}

// Split into blocks, add ECC and interleave.
export function interleave(data: readonly number[], v: number): number[] {
  const { ecc, blocks } = M_TABLE[v]!
  const dataBlocks: number[][] = []
  let pos = 0
  for (const [count, size] of blocks) {
    for (let i = 0; i < count; i++) {
      dataBlocks.push(data.slice(pos, pos + size))
      pos += size
    }
  }
  const eccBlocks = dataBlocks.map(b => rsEncode(b, ecc))
  const out: number[] = []
  const longest = Math.max(...dataBlocks.map(b => b.length))
  for (let i = 0; i < longest; i++) for (const b of dataBlocks) if (i < b.length) out.push(b[i]!)
  for (let i = 0; i < ecc; i++) for (const b of eccBlocks) out.push(b[i]!)
  return out
}

// ---- Matrix -----------------------------------------------------------------
type Grid = { size: number; dark: boolean[][]; fn: boolean[][] }

function newGrid(v: number): Grid {
  const size = 17 + 4 * v
  const mk = (): boolean[][] => Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  return { size, dark: mk(), fn: mk() }
}
function setFn(g: Grid, r: number, c: number, dark: boolean): void {
  if (r < 0 || c < 0 || r >= g.size || c >= g.size) return
  g.dark[r]![c] = dark
  g.fn[r]![c] = true
}

function drawFunctionPatterns(g: Grid, v: number): void {
  const n = g.size
  for (let i = 0; i < n; i++) {
    setFn(g, 6, i, i % 2 === 0)
    setFn(g, i, 6, i % 2 === 0)
  }
  for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const d = Math.max(Math.abs(dr - 3), Math.abs(dc - 3))
        setFn(g, r0 + dr, c0 + dc, d !== 2 && d !== 4)
      }
    }
  }
  const pos = ALIGN[v]!
  for (const r of pos) {
    for (const c of pos) {
      const finder = (r === 6 && c === 6) || (r === 6 && c === pos[pos.length - 1]) || (r === pos[pos.length - 1] && c === 6)
      if (finder) continue
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) setFn(g, r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1)
    }
  }
  drawFormat(g, 0) // reserves the cells; rewritten once the mask is known
  if (v >= 7) {
    const bits = versionBits(v)
    for (let i = 0; i < 18; i++) {
      const bit = ((bits >>> i) & 1) === 1
      const a = n - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFn(g, a, b, bit)
      setFn(g, b, a, bit)
    }
  }
}

function drawFormat(g: Grid, mask: number): void {
  const n = g.size
  const bits = formatBits(mask)
  const bit = (i: number): boolean => ((bits >>> i) & 1) === 1
  for (let i = 0; i <= 5; i++) setFn(g, i, 8, bit(i))
  setFn(g, 7, 8, bit(6))
  setFn(g, 8, 8, bit(7))
  setFn(g, 8, 7, bit(8))
  for (let i = 9; i < 15; i++) setFn(g, 8, 14 - i, bit(i))
  for (let i = 0; i < 8; i++) setFn(g, 8, n - 1 - i, bit(i))
  for (let i = 8; i < 15; i++) setFn(g, n - 15 + i, 8, bit(i))
  setFn(g, n - 8, 8, true) // the always-dark module
}

function placeCodewords(g: Grid, codewords: readonly number[]): void {
  let i = 0
  const total = codewords.length * 8
  for (let right = g.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < g.size; vert++) {
      for (let j = 0; j < 2; j++) {
        const c = right - j
        const upward = ((right + 1) & 2) === 0
        const r = upward ? g.size - 1 - vert : vert
        if (!g.fn[r]![c] && i < total) {
          g.dark[r]![c] = ((codewords[i >>> 3]! >>> (7 - (i & 7))) & 1) === 1
          i++
        }
      }
    }
  }
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  r => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
]

function applyMask(g: Grid, mask: number): void {
  for (let r = 0; r < g.size; r++) for (let c = 0; c < g.size; c++) if (!g.fn[r]![c] && MASKS[mask]!(r, c)) g.dark[r]![c] = !g.dark[r]![c]
}

export function penalty(m: QrMatrix): number {
  const n = m.length
  let score = 0
  const runs = (line: boolean[]): void => {
    let run = 1
    for (let i = 1; i <= line.length; i++) {
      if (i < line.length && line[i] === line[i - 1]) run++
      else {
        if (run >= 5) score += 3 + (run - 5)
        run = 1
      }
    }
    // finder-like 1:1:3:1:1 with 4 light modules on a side
    const pat = [true, false, true, true, true, false, true]
    for (let i = 0; i + 7 <= line.length; i++) {
      if (!pat.every((p, k) => line[i + k] === p)) continue
      const lightBefore = i >= 4 && [1, 2, 3, 4].every(k => line[i - k] === false)
      const lightAfter = i + 11 <= line.length && [7, 8, 9, 10].every(k => line[i + k] === false)
      if (lightBefore) score += 40
      if (lightAfter) score += 40
    }
  }
  for (let r = 0; r < n; r++) runs(m[r]!)
  for (let c = 0; c < n; c++) runs(m.map(row => row[c]!))
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const x = m[r]![c]
      if (x === m[r]![c + 1] && x === m[r + 1]![c] && x === m[r + 1]![c + 1]) score += 3
    }
  }
  let dark = 0
  for (const row of m) for (const x of row) if (x) dark++
  const pct = (dark * 100) / (n * n)
  score += Math.floor(Math.abs(pct - 50) / 5) * 10
  return score
}

// Encodes text (UTF-8, byte mode, level M). Returns null when it does not fit
// version 10 (213 bytes) or `text` is empty.
export function encodeQr(text: string): QrMatrix | null {
  const bytes = utf8(text)
  if (bytes.length === 0) return null
  const v = pickVersion(bytes.length)
  if (v === null) return null
  const words = interleave(buildData(bytes, v), v)
  let best: QrMatrix | null = null
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const g = newGrid(v)
    drawFunctionPatterns(g, v)
    placeCodewords(g, words)
    applyMask(g, mask)
    drawFormat(g, mask)
    const score = penalty(g.dark)
    if (score < bestScore) {
      bestScore = score
      best = g.dark
    }
  }
  return best
}

export function versionOf(m: QrMatrix): number {
  return (m.length - 17) / 4
}

// Rows of text for the terminal: two module rows per text row, using half
// blocks. `dark` modules are drawn in the foreground colour, so the caller sets
// black on white (a light code on a dark theme is not read by every phone).
export function toHalfBlocks(m: QrMatrix, quiet = 2): string[] {
  const n = m.length
  const total = n + quiet * 2
  const at = (r: number, c: number): boolean => {
    const rr = r - quiet
    const cc = c - quiet
    return rr >= 0 && cc >= 0 && rr < n && cc < n ? m[rr]![cc]! : false
  }
  const lines: string[] = []
  for (let r = 0; r < total; r += 2) {
    let line = ''
    for (let c = 0; c < total; c++) {
      const top = at(r, c)
      const bottom = at(r + 1, c)
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' '
    }
    lines.push(line)
  }
  return lines
}
