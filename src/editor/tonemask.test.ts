import { describe, expect, it } from 'vitest'
import { toneMask } from './tonemask'

const W = 400, H = 400
type P = [number, number]
/** Lines drawn 3 px wide into a W × H mask. */
function draw(...paths: { pts: P[]; closed?: boolean }[]) {
  const m = new Uint8Array(W * H)
  const dot = (cx: number, cy: number) => {
    for (let y = Math.floor(cy - 2); y <= cy + 2; y++) for (let x = Math.floor(cx - 2); x <= cx + 2; x++)
      if (x >= 0 && y >= 0 && x < W && y < H && (x - cx) ** 2 + (y - cy) ** 2 <= 2.25) m[y * W + x] = 1
  }
  for (const { pts, closed } of paths) {
    const list = closed ? [...pts, pts[0]] : pts
    for (let k = 0; k + 1 < list.length; k++) {
      const [x0, y0] = list[k], [x1, y1] = list[k + 1], s = Math.ceil(Math.hypot(x1 - x0, y1 - y0))
      for (let i = 0; i <= s; i++) dot(x0 + ((x1 - x0) * i) / s, y0 + ((y1 - y0) * i) / s)
    }
  }
  return m
}
const ring = (cx: number, cy: number, rx: number, ry: number): { pts: P[]; closed: boolean } =>
  ({ pts: Array.from({ length: 48 }, (_, i) => [cx + rx * Math.cos((i / 48) * 2 * Math.PI), cy + ry * Math.sin((i / 48) * 2 * Math.PI)] as P), closed: true })
const at = (f: Uint8Array | null, x: number, y: number) => (f ? f[y * W + x] : -1)

// a torso with an arm out to the side, its hand back on the hip: the arm's outer and inner lines, and the torso's side
const torso = { pts: [[160, 70], [100, 70], [100, 300], [160, 300], [160, 220]] as P[] }
const armOut = { pts: [[160, 70], [240, 150], [160, 220]] as P[] }
const armIn = { pts: [[160, 95], [212, 150], [160, 195]] as P[] }

describe('tone fill', () => {
  it('fills a closed shape', () => {
    const f = toneMask(draw(ring(200, 200, 80, 120)), W, H)
    expect(at(f, 200, 200)).toBe(1)
    expect(at(f, 20, 20)).toBe(0)
  })
  it('fills nothing when the lines close nothing', () => {
    expect(toneMask(draw({ pts: [[50, 50], [300, 300]] }), W, H)).toBeNull()
  })
  it('leaves the gap a hand on the hip closes off empty (the arm and the torso apart)', () => {
    const f = toneMask(draw(torso, armOut, armIn, { pts: [[160, 70], [160, 220]] }), W, H)
    expect(at(f, 130, 180)).toBe(1) // torso
    expect(at(f, 226, 150)).toBe(1) // arm
    expect(at(f, 180, 150)).toBe(0) // the gap
    expect(at(f, 300, 150)).toBe(0) // outside
  })
  it('leaves it empty when the arm is drawn joined to the torso (no line at the shoulder or the hip)', () => {
    const f = toneMask(draw(torso, armOut, armIn, { pts: [[160, 95], [160, 195]] }), W, H)
    expect(at(f, 130, 180)).toBe(1)
    expect(at(f, 226, 150)).toBe(1)
    expect(at(f, 180, 150)).toBe(0)
  })
  it('leaves an open hand-on-hip gap empty too (the hand off the hip)', () => {
    const f = toneMask(draw(torso, { pts: [[160, 70], [240, 150], [190, 212]] }, { pts: [[160, 95], [212, 150], [185, 188]] }, { pts: [[160, 70], [160, 220]] }), W, H)
    expect(at(f, 180, 150)).toBe(0) // (open: outside)
    expect(at(f, 130, 180)).toBe(1)
  })
  it('fills that gap when no gap may be left empty (the old fill: the test sees the difference)', () => {
    const f = toneMask(draw(torso, armOut, armIn, { pts: [[160, 70], [160, 220]] }), W, H, 4, Infinity)
    expect(at(f, 180, 150)).toBe(1)
  })
  it('leaves the gap empty when the hand is drawn over the hip (its lines cross the torso lines)', () => {
    const f = toneMask(draw(torso, { pts: [[160, 70], [240, 150], [145, 228]] }, { pts: [[160, 95], [212, 150], [145, 200]] }, { pts: [[160, 70], [160, 220]] }), W, H)
    expect(at(f, 180, 150)).toBe(0)
    expect(at(f, 226, 150)).toBe(1)
    expect(at(f, 152, 212)).toBe(1) // (the hand, over the hip)
    expect(at(f, 130, 260)).toBe(1)
  })
  it('fills eyes, a mouth and a collar (small details)', () => {
    const f = toneMask(draw(
      ring(200, 110, 50, 60), ring(182, 100, 7, 5), ring(218, 100, 7, 5), ring(200, 135, 12, 4), // head, eyes, mouth
      { pts: [[120, 170], [280, 170], [280, 380], [120, 380]], closed: true }, // body
      { pts: [[175, 170], [200, 195], [225, 170]] }, // collar
    ), W, H)
    expect(at(f, 182, 100)).toBe(1)
    expect(at(f, 218, 100)).toBe(1)
    expect(at(f, 200, 135)).toBe(1)
    expect(at(f, 200, 180)).toBe(1)
    expect(at(f, 200, 300)).toBe(1)
  })
})
