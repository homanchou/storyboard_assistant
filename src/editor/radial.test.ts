import { describe, expect, it } from 'vitest'
import { radial } from './filterOps'

const W = 41, H = 41
/** A picture: white, with a black spot at (x, y). */
const spot = (x: number, y: number) => {
  const d = new Uint8ClampedArray(W * H * 4).fill(255)
  const i = (y * W + x) * 4
  d[i] = d[i + 1] = d[i + 2] = 0
  return d
}
const grey = (d: Uint8ClampedArray, x: number, y: number) => d[(y * W + x) * 4]

describe('radial blur', () => {
  it('leaves the centre and flat colour alone', () => {
    const flat = new Uint8ClampedArray(W * H * 4).fill(200)
    expect([...radial(flat, W, H, 30, 40, 20, 20)].every((v) => Math.abs(v - 200) <= 1)).toBe(true)
    expect(grey(radial(spot(20, 20), W, H, 30, 0, 20, 20), 20, 20)).toBe(0)
  })
  it('spin smears a spot round the centre, not out from it', () => {
    const out = radial(spot(35, 20), W, H, 40, 0, 20, 20) // (15 px right of the centre)
    expect(grey(out, 35, 22)).toBeLessThan(250) // along the circle: darkened
    expect(grey(out, 39, 20)).toBeGreaterThan(253) // further out on the same line: untouched
  })
  it('zoom smears a spot out from the centre, not round it', () => {
    const out = radial(spot(35, 20), W, H, 0, 30, 20, 20)
    expect(grey(out, 37, 20)).toBeLessThan(250) // further out on the line: darkened
    expect(grey(out, 35, 24)).toBeGreaterThan(253) // round the circle: untouched
  })
})
