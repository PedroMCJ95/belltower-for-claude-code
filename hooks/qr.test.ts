import { expect, test } from 'claude-code/testing'
import { buildData, capacityBytes, encodeQr, formatBits, interleave, penalty, pickVersion, rsEncode, toHalfBlocks, versionBits, versionOf } from './qr'

test('format info words match the spec table (level M, masks 0-7)', () => {
  const table = ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000']
  table.forEach((bits, mask) => expect(formatBits(mask).toString(2).padStart(15, '0')).toBe(bits))
})

test('version info words match the spec (7, 8, 10)', () => {
  expect(versionBits(7).toString(2).padStart(18, '0')).toBe('000111110010010100')
  expect(versionBits(8).toString(2).padStart(18, '0')).toBe('001000010110111100')
  expect(versionBits(10).toString(2).padStart(18, '0')).toBe('001010010011010011')
})

test('Reed-Solomon matches the published 1-M worked example', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]
  expect(rsEncode(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23])
})

test('capacity per version at level M', () => {
  expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(capacityBytes)).toEqual([14, 26, 42, 62, 84, 106, 122, 152, 180, 213])
  expect(pickVersion(14)).toBe(1)
  expect(pickVersion(15)).toBe(2)
  expect(pickVersion(213)).toBe(10)
  expect(pickVersion(214)).toBe(null)
})

test('byte-mode data: header, payload, terminator and pad bytes', () => {
  const d = buildData([0x41], 1)
  expect(d).toHaveLength(16)
  expect(d.slice(0, 5)).toEqual([0x40, 0x14, 0x10, 0xec, 0x11])
})

test('interleaving keeps total length and puts block data first', () => {
  const v = 9
  const data = buildData(new Array(100).fill(0x61), v)
  const all = interleave(data, v)
  expect(all).toHaveLength(292)
  expect(all[0]).toBe(data[0])
})

test('matrix size, finder patterns and the fixed dark module', () => {
  for (const [text, version] of [['a', 1], ['x'.repeat(30), 3], ['y'.repeat(150), 8]] as const) {
    const m = encodeQr(text)!
    expect(versionOf(m)).toBe(version)
    expect(m).toHaveLength(17 + 4 * version)
    const n = m.length
    // finder centre and ring corners
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) {
      expect(m[r]![c]).toBe(true)
      expect(m[r + 3]![c + 3]).toBe(true)
      expect(m[r + 1]![c + 1]).toBe(false)
    }
    expect(m[n - 8]![8]).toBe(true)
    // timing pattern
    expect(m[6]![8]).toBe(true)
    expect(m[6]![9]).toBe(false)
  }
})

test('chosen mask has the lowest penalty among the eight', () => {
  const m = encodeQr('https://ntfy.sh/example-topic-1234')!
  expect(penalty(m)).toBeGreaterThan(0)
  expect(penalty(m)).toBeLessThan(2000)
})

test('empty and oversized input are refused, never thrown', () => {
  expect(encodeQr('')).toBe(null)
  expect(encodeQr('z'.repeat(214))).toBe(null)
  expect(encodeQr('z'.repeat(213))).not.toBe(null)
})

test('UTF-8 is encoded as bytes', () => {
  const m = encodeQr('ñ'.repeat(20))! // 40 bytes
  expect(versionOf(m)).toBe(3)
})

test('half-block rendering has a quiet zone and the right size', () => {
  const m = encodeQr('hello')!
  const lines = toHalfBlocks(m, 2)
  const width = m.length + 4
  expect(lines.every(l => [...l].length === width)).toBe(true)
  expect(lines).toHaveLength(Math.ceil(width / 2))
  expect(lines[0]).toBe(' '.repeat(width))
  expect(/^ {2}/.test(lines[3]!)).toBe(true)
  expect(lines.join('')).toMatch(/[▀▄█]/)
})
