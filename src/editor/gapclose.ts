/**
 * Gaps in the lines closed, as drawing apps' "close gap" fill does, before the tone fill reads which shapes the lines
 * close: a quick sketch leaves outlines open (a neck, a side, a leg), and the fill would leak out through them.
 *
 * The lines are thinned to their middles; where a stroke ends, it heads somewhere. Two ends facing each other within
 * REACH px are joined (an outline left open). An end reaching the side of another line is joined only within TOUCH
 * px (a line that stops just short). Strokes that stop in the open (folds, a belt's end, a mouth) are left alone:
 * joined to whatever they point at, they would box off bits of the figure.
 */

/** Two stroke ends facing each other this near (px) are joined. */
export const REACH = 40
/** A stroke end this near the side of another line (px) is joined to it. */
export const TOUCH = 14
/** How far back along its stroke an end's heading is read (px). */
const HEADING = 10
/** An end heads at another point when it is within this angle of its heading. */
const CONE = Math.cos((55 * Math.PI) / 180)

/** The mask thinned to 1 px wide lines along its middle (Zhang–Suen). */
export function thin(m: Uint8Array, w: number, h: number) {
  const s = Uint8Array.from(m)
  for (let x = 0; x < w; x++) { s[x] = 0; s[(h - 1) * w + x] = 0 }
  for (let y = 0; y < h; y++) { s[y * w] = 0; s[y * w + w - 1] = 0 }
  const del: number[] = []
  for (let changed = true; changed;) {
    changed = false
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x
        if (!s[i]) continue
        // P2..P9, clockwise from north
        const p2 = s[i - w], p3 = s[i - w + 1], p4 = s[i + 1], p5 = s[i + w + 1], p6 = s[i + w], p7 = s[i + w - 1], p8 = s[i - 1], p9 = s[i - w - 1]
        const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9
        if (b < 2 || b > 6) continue
        const a = (+(!p2 && p3)) + (+(!p3 && p4)) + (+(!p4 && p5)) + (+(!p5 && p6)) + (+(!p6 && p7)) + (+(!p7 && p8)) + (+(!p8 && p9)) + (+(!p9 && p2))
        if (a !== 1) continue
        if (pass === 0 ? p2 * p4 * p6 || p4 * p6 * p8 : p2 * p4 * p8 || p2 * p6 * p8) continue
        del.push(i)
      }
      for (const i of del) s[i] = 0
      if (del.length) changed = true
    }
  }
  return s
}

const N8 = (w: number) => [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]

/** The bridges that close the lines' gaps (1: a bridge, 3 px wide), none where none is needed. Worked out in the box
 *  round the lines only (a figure is a small part of its frame). */
export function closeGaps(ink: Uint8Array, w: number, h: number, reach = REACH, touch = TOUCH): Uint8Array {
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ink[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  const out = new Uint8Array(w * h)
  if (x1 < 0) return out
  const m = 2 // (thinning wants a clear border)
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(w - 1, x1 + m); y1 = Math.min(h - 1, y1 + m)
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, box = new Uint8Array(bw * bh)
  for (let y = 0; y < bh; y++) box.set(ink.subarray((y + y0) * w + x0, (y + y0) * w + x0 + bw), y * bw)
  const b = closeGapsIn(box, bw, bh, reach, touch)
  for (let y = 0; y < bh; y++) out.set(b.subarray(y * bw, (y + 1) * bw), (y + y0) * w + x0)
  return out
}
function closeGapsIn(ink: Uint8Array, w: number, h: number, reach: number, touch: number): Uint8Array {
  const sk = thin(ink, w, h)
  const nb = N8(w)
  const bridges = new Uint8Array(w * h)
  // the stroke ends
  type End = { i: number; x: number; y: number; vx: number; vy: number; near: Set<number> }
  const ends: End[] = []
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x
    if (!sk[i]) continue
    let n = 0
    for (const d of nb) n += sk[i + d]
    if (n !== 1) continue
    // along its own stroke: what is near it (not somewhere to join to), and where it was HEADING px back
    const near = new Map<number, number>([[i, 0]]), q = [i]
    let back = i
    for (let k = 0; k < q.length; k++) {
      const p = q[k], dp = near.get(p)!
      if (dp === HEADING) back = p
      if (dp >= reach * 2) continue
      for (const d of nb) { const r = p + d; if (sk[r] && !near.has(r)) { near.set(r, dp + 1); q.push(r) } }
    }
    if (near.size < 8) continue // (a speck)
    const bx = back % w, by = (back - bx) / w, vx = x - bx, vy = y - by, l = Math.hypot(vx, vy)
    if (l < 3) continue
    ends.push({ i, x, y, vx: vx / l, vy: vy / l, near: new Set(near.keys()) })
  }
  const heads = (e: End, x: number, y: number, i: number) => {
    const dx = x - e.x, dy = y - e.y, d = Math.hypot(dx, dy)
    return d > 1 && !e.near.has(i) && (dx * e.vx + dy * e.vy) / d > CONE
  }
  const bridge = (x0: number, y0: number, x1: number, y1: number) => {
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0))
    for (let k = 0; k <= n; k++) {
      const x = Math.round(x0 + ((x1 - x0) * k) / Math.max(1, n)), y = Math.round(y0 + ((y1 - y0) * k) / Math.max(1, n))
      for (let yy = y - 1; yy <= y + 1; yy++) for (let xx = x - 1; xx <= x + 1; xx++)
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) bridges[yy * w + xx] = 1
    }
  }
  // 1. ends facing each other, the nearest pairs first
  const pairs: [number, End, End][] = []
  for (let a = 0; a < ends.length; a++) for (let b = a + 1; b < ends.length; b++) {
    const A = ends[a], B = ends[b], d = Math.hypot(A.x - B.x, A.y - B.y)
    if (d <= reach && heads(A, B.x, B.y, B.i) && heads(B, A.x, A.y, A.i)) pairs.push([d, A, B])
  }
  pairs.sort((p, q) => p[0] - q[0])
  const used = new Set<End>()
  for (const [, A, B] of pairs) {
    if (used.has(A) || used.has(B)) continue
    used.add(A); used.add(B)
    bridge(A.x, A.y, B.x, B.y)
  }
  // 2. an end just short of another line: to the nearest point of it ahead (straight ahead counting for more)
  for (const e of ends) {
    if (used.has(e)) continue
    let best = -1, bestScore = Infinity
    for (let y = Math.max(0, e.y - touch); y <= Math.min(h - 1, e.y + touch); y++)
      for (let x = Math.max(0, e.x - touch); x <= Math.min(w - 1, e.x + touch); x++) {
        const i = y * w + x
        if (!sk[i]) continue
        const dx = x - e.x, dy = y - e.y, d = Math.hypot(dx, dy)
        if (d > touch || !heads(e, x, y, i)) continue
        const score = d * (2 - (dx * e.vx + dy * e.vy) / d)
        if (score < bestScore) { bestScore = score; best = i }
      }
    if (best >= 0) bridge(e.x, e.y, best % w, Math.floor(best / w))
  }
  return bridges
}
