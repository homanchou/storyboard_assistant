import { describe, expect, it } from 'vitest'
import { parseAbr } from './abr'
import { testBrushes, writeAbrV2, writeAbrV6 } from './abrWriter'

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

describe('parseAbr', () => {
  const src = testBrushes()

  for (const [version, subversion] of [[6, 2], [6, 1], [10, 2]]) {
    it(`reads version ${version}.${subversion}: samples, names, spacing, jitter and a computed tip`, () => {
      const f = parseAbr(writeAbrV6(src, { version, subversion }))
      expect(f.version).toBe(version)
      expect(f.brushes.map((b) => b.name)).toEqual([...src.map((b) => b.name), 'Hard oval'])
      src.forEach((b, i) => {
        const got = f.brushes[i]
        expect([got.width, got.height]).toEqual([b.width, b.height])
        expect(same(got.data, b.data)).toBe(true)
        expect(got.spacing).toBeCloseTo(b.spacing)
        expect(got.sizeJitter).toBeCloseTo(b.sizeJitter ?? 0)
        expect(got.angleJitter).toBeCloseTo(b.angleJitter ?? 0)
      })
      const oval = f.brushes[src.length]
      expect(oval.computed).toBe(true)
      expect([oval.width, oval.height]).toEqual([40, 16])
      expect(oval.angle).toBe(30)
      expect(oval.spacing).toBeCloseTo(0.1)
    })
  }

  for (const version of [1, 2] as const) {
    it(`reads version ${version}`, () => {
      const f = parseAbr(writeAbrV2(src, version))
      expect(f.brushes).toHaveLength(src.length + 1)
      expect(f.brushes[0].computed).toBe(true)
      expect([f.brushes[0].width, f.brushes[0].height]).toEqual([24, 14])
      src.forEach((b, i) => {
        const got = f.brushes[i + 1]
        if (version === 2) expect(got.name).toBe(b.name)
        expect(same(got.data, b.data)).toBe(true)
        expect(got.spacing).toBeCloseTo(b.spacing)
      })
    })
  }

  it('says why it cannot read other files', () => {
    expect(() => parseAbr(new Uint8Array([0, 5, 0, 0]))).toThrow(/version 5/)
    expect(() => parseAbr(new Uint8Array([1]))).toThrow(/not a Photoshop brush/)
  })
})
