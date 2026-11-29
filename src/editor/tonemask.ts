/**
 * The tone fill's shape, from the drawn lines alone (a mask, so it is tested without a canvas).
 *
 * The lines, thickened to bridge small gaps, split the frame into regions. Each region's depth is how few lines are
 * crossed to reach it from the outside (the regions at the frame's edge): an arm or a torso is 1 deep, the space a hand
 * on the hip closes off between the arm and the body is 2 (in through the arm's outer line, out through its inner
 * one). A region an even number of lines deep that is big next to the figure is such a gap: it is left empty, like the
 * outside. Small ones (eyes, a mouth, a collar, a button) are details and are filled with the rest.
 *
 * First the lines' gaps are closed (gapclose.ts): an outline left open would let the outside in. A region whose rim is
 * mostly those bridges is not a gap the drawing closes off, and is filled.
 */
import { closeGaps } from './gapclose'

/** Any of `m` within r px (a square), as a new mask. */
export function dilate(m: Uint8Array, w: number, h: number, r: number) {
  const tmp = new Uint8Array(m.length), out = new Uint8Array(m.length)
  for (let y = 0; y < h; y++) { // rows: a running count of set pixels in the window
    let n = 0
    const row = y * w
    for (let x = 0; x < Math.min(w, r); x++) n += m[row + x]
    for (let x = 0; x < w; x++) {
      if (x + r < w) n += m[row + x + r]
      if (x - r - 1 >= 0) n -= m[row + x - r - 1]
      tmp[row + x] = n > 0 ? 1 : 0
    }
  }
  for (let x = 0; x < w; x++) {
    let n = 0
    for (let y = 0; y < Math.min(h, r); y++) n += tmp[y * w + x]
    for (let y = 0; y < h; y++) {
      if (y + r < h) n += tmp[(y + r) * w + x]
      if (y - r - 1 >= 0) n -= tmp[(y - r - 1) * w + x]
      out[y * w + x] = n > 0 ? 1 : 0
    }
  }
  return out
}

/** A gap between parts is left empty when it is at least this share of the figure's area (details are smaller). */
export const MIN_GAP_SHARE = 0.02
/** ...and when no more than this share of its rim is bridges over the lines' gaps. */
const MAX_BRIDGED_RIM = 0.15

/** Where the tone goes (1) for lines `ink` (1: drawn), `gap` px gaps bridged; null when the lines close no shape. */
export function toneMask(drawn: Uint8Array, w: number, h: number, gap = 4, minGap = MIN_GAP_SHARE, close = true): Uint8Array | null {
  const N = w * h
  let inked = 0
  for (let i = 0; i < N; i++) inked += drawn[i]
  if (!inked) return null
  const bridge = close ? closeGaps(drawn, w, h) : null
  const ink = bridge ? Uint8Array.from(drawn, (v, i) => v | bridge[i]) : drawn
  const wall = dilate(ink, w, h, gap)

  // the regions between the (thickened) lines
  const lab = new Int32Array(N).fill(-1)
  const area: number[] = [], edge: boolean[] = []
  const stack = new Int32Array(N)
  for (let s = 0; s < N; s++) {
    if (wall[s] || lab[s] >= 0) continue
    const id = area.length
    let a = 0, e = false, sp = 0
    lab[s] = id
    stack[sp++] = s
    while (sp) {
      const i = stack[--sp], x = i % w, y = (i - x) / w
      a++
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) e = true
      if (x > 0 && !wall[i - 1] && lab[i - 1] < 0) { lab[i - 1] = id; stack[sp++] = i - 1 }
      if (x < w - 1 && !wall[i + 1] && lab[i + 1] < 0) { lab[i + 1] = id; stack[sp++] = i + 1 }
      if (y > 0 && !wall[i - w] && lab[i - w] < 0) { lab[i - w] = id; stack[sp++] = i - w }
      if (y < h - 1 && !wall[i + w] && lab[i + w] < 0) { lab[i + w] = id; stack[sp++] = i + w }
    }
    area.push(a)
    edge.push(e)
  }
  const n = area.length
  if (!n) return null

  // each line pixel goes to its nearest region; two regions one line apart meet along that line (where lines only
  // touch at a point, the regions round it meet for a few px only: not counted)
  const own = Int32Array.from(lab)
  let qh = 0, qt = 0
  for (let i = 0; i < N; i++) if (own[i] >= 0) stack[qt++] = i
  while (qh < qt) {
    const i = stack[qh++], x = i % w, o = own[i]
    if (x > 0 && own[i - 1] < 0) { own[i - 1] = o; stack[qt++] = i - 1 }
    if (x < w - 1 && own[i + 1] < 0) { own[i + 1] = o; stack[qt++] = i + 1 }
    if (i >= w && own[i - w] < 0) { own[i - w] = o; stack[qt++] = i - w }
    if (i < N - w && own[i + w] < 0) { own[i + w] = o; stack[qt++] = i + w }
  }
  const touch = new Map<number, number>()
  const meet = (a: number, b: number) => {
    if (a < 0 || b < 0 || a === b) return
    const k = a < b ? a * n + b : b * n + a
    touch.set(k, (touch.get(k) ?? 0) + 1)
  }
  for (let i = 0; i < N; i++) {
    const x = i % w
    if (x < w - 1) meet(own[i], own[i + 1])
    if (i < N - w) meet(own[i], own[i + w])
  }
  const along = 3 * (2 * gap + 1)
  const next: number[][] = Array.from({ length: n }, () => [])
  for (const [k, c] of touch) {
    if (c < along) continue
    const a = Math.floor(k / n), b = k % n
    next[a].push(b)
    next[b].push(a)
  }

  // how many lines in each region is (the fewest crossed from the outside)
  const depth = new Int32Array(n).fill(-1)
  const q: number[] = []
  for (let r = 0; r < n; r++) if (edge[r]) { depth[r] = 0; q.push(r) }
  for (let k = 0; k < q.length; k++) for (const b of next[q[k]]) if (depth[b] < 0) { depth[b] = depth[q[k]] + 1; q.push(b) }
  let figure = 0
  for (let r = 0; r < n; r++) if (depth[r] !== 0) figure += area[r]
  // how much of each region's rim is bridges (gaps closed), not drawn lines
  const rim = new Float64Array(n), rimB = new Float64Array(n)
  if (bridge) for (let i = 0; i < N; i++) if (lab[i] < 0 && own[i] >= 0) { rim[own[i]]++; if (bridge[i] && !drawn[i]) rimB[own[i]]++ }
  const empty = new Uint8Array(n)
  for (let r = 0; r < n; r++)
    empty[r] = depth[r] === 0 || (depth[r] > 0 && depth[r] % 2 === 0 && area[r] >= Math.max(150, figure * minGap) && rimB[r] <= MAX_BRIDGED_RIM * rim[r]) ? 1 : 0

  // the tone: everything but the empty regions, shrunk back by the gap (the thickening grew them past the lines)
  const out = new Uint8Array(N)
  for (let i = 0; i < N; i++) if (lab[i] >= 0 && empty[lab[i]]) out[i] = 1
  const fill = dilate(out, w, h, gap)
  let shapes = 0 // (filled, and not under a line: what the lines enclose)
  for (let i = 0; i < N; i++) { fill[i] = fill[i] ? 0 : 1; if (fill[i] && !ink[i]) shapes++ }
  if (shapes < Math.max(150, N * 0.0002)) return null // (nothing closed: only the lines themselves)
  return fill
}
