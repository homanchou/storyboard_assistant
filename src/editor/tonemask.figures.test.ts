// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { toneMask } from './tonemask'
import fx from './tonemask.figures.json'

/**
 * Figure drawings (made for the test, 640 px): hands on hips, outlines left open 10 to 30 px, sketchy doubled strokes,
 * and eyes, a mouth, a collar, a belt and folds. Each comes with the true fill and the space a hand on the hip closes
 * off. Judged away from the lines (within 4 px of a true edge is not counted).
 */
type Case = { ink: string; fill: string; hole: string }
const N = fx.w * fx.h
async function unpack(b64: string) {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const raw = new Uint8Array(await new Response(new Response(bytes).body!.pipeThrough(new DecompressionStream('deflate'))).arrayBuffer())
  const m = new Uint8Array(N)
  for (let i = 0; i < N; i++) m[i] = (raw[i >> 3] >> (7 - (i & 7))) & 1
  return m
}
/** Within r px (a square) of where `m` changes. */
function nearEdge(m: Uint8Array, r: number) {
  const { w, h } = fx, out = new Uint8Array(N)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    if ((x + 1 < w && m[i] !== m[i + 1]) || (y + 1 < h && m[i] !== m[i + w]))
      for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) out.fill(1, yy * w + Math.max(0, x - r), yy * w + Math.min(w, x + r + 1))
  }
  return out
}
async function judge(c: Case, close = true) {
  const [ink, fill, hole] = await Promise.all([unpack(c.ink), unpack(c.fill), unpack(c.hole)])
  const f = toneMask(ink, fx.w, fx.h, 4, undefined, close) ?? new Uint8Array(N)
  const e1 = nearEdge(fill, 4), e2 = nearEdge(hole, 4)
  let body = 0, bodyF = 0, gap = 0, gapF = 0, spill = 0
  for (let i = 0; i < N; i++) {
    if (e1[i] || e2[i]) continue
    if (fill[i]) { body++; bodyF += f[i] } else if (hole[i]) { gap++; gapF += f[i] } else spill += f[i]
  }
  return { body: bodyF / body, hole: gap ? gapF / gap : 0, spill: spill / body }
}
const cases = fx.cases as Record<string, Case>

describe('tone fill on figure drawings', () => {
  for (const [name, c] of Object.entries(cases)) {
    it(`${name}: tones the figure, leaves the hand-on-hip space and the outside empty`, async () => {
      const r = await judge(c)
      expect(r.body).toBeGreaterThan(name === 'sketchy_gaps2' ? 0.84 : 0.95)
      expect(r.hole).toBeLessThan(0.08)
      expect(r.spill).toBeLessThan(0.04)
    })
  }
  it('without closing gaps, an open outline loses parts of the figure (what the closing is for)', async () => {
    const r = await judge(cases.gaps_big, false)
    expect(r.body).toBeLessThan(0.7)
  })
})
