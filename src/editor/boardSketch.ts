/**
 * Board style, traced: a reference picture (a photo, a colour background) built up the way the artist draws a background
 * over one, in passes, each its own layer. No AI image generation: the same picture and settings always give the
 * same drawing. The depth model and the object finder (when the AI service is on) find the room's planes and things.
 *
 *   0 base     the whole layer a light grey tone (10-20%), never white paper or transparent.
 *   1 floor    the vanishing point and the horizon through it; below it the floor, its own grey, with a light
 *              perspective grid. Not cut to the floor's outline: the walls and objects drawn over it cover it.
 *   2 walls    the ceiling and the walls as planes (found from depth), each a slightly different grey. Their lines are
 *              the picture's own strong lines that already run along a plane's perspective (towards the vanishing
 *              point, upright, or level), drawn exactly along it, steady: no taper, pinch or slant.
 *   3 objects  tables, chairs, lights, windows, doorways… as their silhouettes from the object finder, filled; a few
 *              quiet strokes on their strong edges, again only those true to the perspective, a little darker than
 *              the fill, to give it definition.
 *
 * Everything is worked out on a small copy (WORK px on the long side) and drawn at the frame's size.
 */
import type { DepthMap } from '../lab/CameraLab'

export type SketchOptions = {
  base: number // base tone, % grey (10..20)
  grid: number // floor grid cells across the bottom of the picture (0 = no grid)
  shapes: number // objects filled, at most, the biggest first
  simplify: number // smoother object outlines (1..10)
  wallLines: number // lines on the walls and ceiling, at most
  lines: number // strokes on the objects, at most
  weight: number // stroke width, px at 1280 px wide (1..6)
  lift: number // how much darker a line is than the grey under it, % (2..20)
}
export const SKETCH_DEFAULTS: SketchOptions = { base: 15, grid: 8, shapes: 30, simplify: 3, wallLines: 24, lines: 40, weight: 2, lift: 6 }

export type SketchResult = {
  layers: { name: string; canvas: HTMLCanvasElement }[] // bottom first: base, floor, walls, objects
  info: string
}

const WORK = 640
const FILL_MAX = 35 // % grey: no fill darker than this
type Pt = { x: number; y: number }
type Seg = { x0: number; y0: number; x1: number; y1: number; len: number; t: number } // t: line normal, degrees 0..179

const grey = (pct: number) => Math.round(255 * (1 - pct / 100))
const rgb = (pct: number) => { const v = grey(pct); return `rgb(${v},${v},${v})` }
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

/** A deterministic random generator, so the same settings always draw the same strokes. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function boxBlur(src: Float32Array, w: number, h: number, r: number) {
  if (r < 1) return src
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), n = 2 * r + 1
  for (let y = 0; y < h; y++) {
    let acc = 0
    for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))]
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / n
      acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)]
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]
    }
  }
  return out
}

function canvas(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/** Luminance 0..255 of a picture at w x h (transparent counts as white). */
function luminance(src: HTMLCanvasElement, w: number, h: number) {
  const c = canvas(w, h)
  const x = c.getContext('2d', { willReadFrequently: true })!
  x.fillStyle = '#fff'
  x.fillRect(0, 0, w, h)
  x.imageSmoothingQuality = 'high'
  x.drawImage(src, 0, 0, w, h)
  const d = x.getImageData(0, 0, w, h).data
  const lum = new Float32Array(w * h)
  for (let i = 0; i < lum.length; i++) lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]
  return lum
}

/** The depth map at w x h (bilinear). */
function depthAt(d: DepthMap, w: number, h: number) {
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const fy = ((y + 0.5) * d.height) / h - 0.5, y0 = Math.max(0, Math.floor(fy)), y1 = Math.min(d.height - 1, y0 + 1), ty = Math.max(0, fy - y0)
    for (let x = 0; x < w; x++) {
      const fx = ((x + 0.5) * d.width) / w - 0.5, x0 = Math.max(0, Math.floor(fx)), x1 = Math.min(d.width - 1, x0 + 1), tx = Math.max(0, fx - x0)
      const a = d.data[y0 * d.width + x0], b = d.data[y0 * d.width + x1], c = d.data[y1 * d.width + x0], e = d.data[y1 * d.width + x1]
      out[y * w + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty
    }
  }
  return out
}

// --- straight edges ----------------------------------------------------------------------------------------------

/** Thin edges: Sobel magnitude, kept where it is the strongest across the edge and in the top share. */
function edges(lum: Float32Array, w: number, h: number) {
  const mag = new Float32Array(w * h), dir = new Uint8Array(w * h)
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x
    const gx = lum[i - w + 1] + 2 * lum[i + 1] + lum[i + w + 1] - lum[i - w - 1] - 2 * lum[i - 1] - lum[i + w - 1]
    const gy = lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1] - lum[i - w - 1] - 2 * lum[i - w] - lum[i - w + 1]
    mag[i] = Math.hypot(gx, gy)
    const a = ((Math.atan2(gy, gx) * 180) / Math.PI + 180) % 180
    dir[i] = a < 22.5 || a >= 157.5 ? 0 : a < 67.5 ? 1 : a < 112.5 ? 2 : 3
  }
  const sorted = Float32Array.from(mag).sort()
  const thr = Math.max(40, sorted[Math.floor(sorted.length * 0.88)])
  const off = [[1, 0], [1, 1], [0, 1], [-1, 1]]
  const mask = new Uint8Array(w * h)
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, m = mag[i]
    if (m < thr) continue
    const [dx, dy] = off[dir[i]]
    if (m >= mag[i + dy * w + dx] && m >= mag[i - dy * w - dx]) mask[i] = 1
  }
  return mask
}

const T = 180
/** Line segments along straight edges: Hough transform peaks walked along the edge pixels. Longest first. */
function houghSegments(mask: Uint8Array, w: number, h: number, minLen: number): Seg[] {
  const D = Math.ceil(Math.hypot(w, h)), R = 2 * D + 1
  const cos = new Float32Array(T), sin = new Float32Array(T)
  for (let t = 0; t < T; t++) { cos[t] = Math.cos((t * Math.PI) / T); sin[t] = Math.sin((t * Math.PI) / T) }
  const acc = new Int32Array(T * R)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[y * w + x]) continue
    for (let t = 0; t < T; t++) acc[t * R + Math.round(x * cos[t] + y * sin[t]) + D]++
  }
  const peaks: number[] = []
  for (let t = 0; t < T; t++) for (let r = 0; r < R; r++) {
    const v = acc[t * R + r]
    if (v < minLen * 0.6) continue
    let top = true
    for (let dt = -2; dt <= 2 && top; dt++) for (let dr = -4; dr <= 4; dr++) {
      const tt = (t + dt + T) % T, rr = r + dr
      if (rr < 0 || rr >= R || (dt === 0 && dr === 0)) continue
      if (acc[tt * R + rr] > v) { top = false; break }
    }
    if (top) peaks.push(t * R + r)
  }
  peaks.sort((a, b) => acc[b] - acc[a])
  const GAP = 6
  const out: Seg[] = []
  for (const pk of peaks.slice(0, 800)) {
    const t = Math.floor(pk / R), rho = (pk % R) - D
    const c = cos[t], s = sin[t]
    const x0 = rho * c, y0 = rho * s
    let run: [number, number] | null = null, gap = 0
    const close = (a: number, b: number) => {
      if (b - a >= minLen) out.push({ x0: x0 - a * s, y0: y0 + a * c, x1: x0 - b * s, y1: y0 + b * c, len: b - a, t })
    }
    for (let u = -D; u <= D + GAP + 1; u++) {
      const x = x0 - u * s, y = y0 + u * c
      let hit = false
      if (x >= 0 && y >= 0 && x < w && y < h) {
        for (let o = -1; o <= 1 && !hit; o++) {
          const xx = Math.round(x + o * c), yy = Math.round(y + o * s)
          if (xx >= 0 && yy >= 0 && xx < w && yy < h && mask[yy * w + xx]) hit = true
        }
      }
      if (hit) { if (!run) run = [u, u]; else run[1] = u; gap = 0 }
      else if (run && ++gap > GAP) { close(run[0], run[1]); run = null; gap = 0 }
    }
    if (run) close(run[0], run[1])
  }
  return out.sort((a, b) => b.len - a.len)
}

function distToSeg(p: Pt, q: Seg) {
  const dx = q.x1 - q.x0, dy = q.y1 - q.y0, l2 = dx * dx + dy * dy || 1
  const k = Math.max(0, Math.min(1, ((p.x - q.x0) * dx + (p.y - q.y0) * dy) / l2))
  return Math.hypot(p.x - (q.x0 + k * dx), p.y - (q.y0 + k * dy))
}
/** Distance from p to the infinite line through q. */
function distToLine(p: Pt, q: Seg) {
  const dx = q.x1 - q.x0, dy = q.y1 - q.y0, L = Math.hypot(dx, dy) || 1
  return Math.abs((p.x - q.x0) * dy - (p.y - q.y0) * dx) / L
}
/** The longest segments, economically: pieces of one line become one, and lines that run close beside one already
 *  taken (hair) are left out. */
function pickSegments(cands: Seg[], max: number, diag: number, hairFrac = 0.045) {
  const out: Seg[] = []
  const hair = Math.max(5, diag * hairFrac), reach = diag * 0.12
  for (const c of [...cands].sort((a, b) => b.len - a.len)) {
    const a = { x: c.x0, y: c.y0 }, b = { x: c.x1, y: c.y1 }, mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    let used = false
    for (const q of out) {
      const dt = Math.min(Math.abs(q.t - c.t), T - Math.abs(q.t - c.t))
      if (dt > 6) continue
      if (distToLine(a, q) < 3 && distToLine(b, q) < 3) { // on the same line: extend it if the gap is small
        const dx = q.x1 - q.x0, dy = q.y1 - q.y0, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L
        const pa = (a.x - q.x0) * ux + (a.y - q.y0) * uy, pb = (b.x - q.x0) * ux + (b.y - q.y0) * uy
        const lo = Math.min(pa, pb), hi = Math.max(pa, pb)
        if (lo > L + reach || hi < -reach) continue
        const n0 = Math.min(0, lo), n1 = Math.max(L, hi)
        const x0 = q.x0 + ux * n0, y0 = q.y0 + uy * n0
        q.x1 = q.x0 + ux * n1; q.y1 = q.y0 + uy * n1; q.x0 = x0; q.y0 = y0; q.len = n1 - n0
        used = true
        break
      }
      if (distToSeg(mid, q) < hair || (distToSeg(a, q) < hair && distToSeg(b, q) < hair)) { used = true; break } // hair
    }
    if (!used && out.length < max) out.push({ ...c })
  }
  return out
}

/** The vanishing point: where most receding edges (neither level nor upright), extended, meet. Null when the
 *  picture has too few of them to say. */
function vanishingPoint(segs: Seg[], w: number, h: number): Pt | null {
  const rec = segs.filter((s) => {
    const a = (Math.atan2(s.y1 - s.y0, s.x1 - s.x0) * 180) / Math.PI
    const f = Math.abs(((a % 180) + 180) % 180)
    const tilt = Math.min(f, 180 - f) // 0 = level, 90 = upright
    return tilt > 8 && tilt < 82
  }).slice(0, 60)
  if (rec.length < 3) return null
  const total = rec.reduce((s, r) => s + r.len, 0)
  let best: Pt | null = null, bestScore = 0
  const support = (p: Pt) => {
    let score = 0
    for (const s of rec) {
      const mx = (s.x0 + s.x1) / 2, my = (s.y0 + s.y1) / 2
      const a1 = Math.atan2(s.y1 - s.y0, s.x1 - s.x0), a2 = Math.atan2(p.y - my, p.x - mx)
      let d = Math.abs(a1 - a2) % Math.PI
      d = Math.min(d, Math.PI - d)
      if (d < (2.5 * Math.PI) / 180) score += s.len
    }
    return score
  }
  for (let i = 0; i < rec.length; i++) for (let j = i + 1; j < rec.length; j++) {
    const a = rec[i], b = rec[j]
    const d1x = a.x1 - a.x0, d1y = a.y1 - a.y0, d2x = b.x1 - b.x0, d2y = b.y1 - b.y0
    const den = d1x * d2y - d1y * d2x
    if (Math.abs(den) < 1e-6 * a.len * b.len) continue
    const k = ((b.x0 - a.x0) * d2y - (b.y0 - a.y0) * d2x) / den
    const p = { x: a.x0 + k * d1x, y: a.y0 + k * d1y }
    if (Math.abs(p.x - w / 2) > 1.5 * w || Math.abs(p.y - h / 2) > 1.5 * h) continue
    const sc = support(p)
    if (sc > bestScore) { bestScore = sc; best = p }
  }
  return best && bestScore > total * 0.25 ? best : null
}

function segOf(a: Pt, b: Pt): Seg {
  const len = Math.hypot(b.x - a.x, b.y - a.y), dirDeg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
  return { x0: a.x, y0: a.y, x1: b.x, y1: b.y, len, t: Math.round((((dirDeg - 90) % 180) + 180) % 180) }
}

/** Which way a line may run on a surface, in a one-point perspective room. */
type Family = 'vp' | 'up' | 'level'
/** The segment laid exactly along the perspective, when it already runs within a degree or two of one of the
 *  families: towards the vanishing point, upright, or level. Null when it agrees with none (it would fight the
 *  perspective). */
function alongPerspective(s: Seg, kinds: Family[], vp: Pt | null): Seg | null {
  const dx = s.x1 - s.x0, dy = s.y1 - s.y0
  const tilt = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI // 0 level, 90 upright
  const mid = { x: (s.x0 + s.x1) / 2, y: (s.y0 + s.y1) / 2 }
  if (kinds.includes('up') && tilt > 87.5) return segOf({ x: mid.x, y: s.y0 }, { x: mid.x, y: s.y1 })
  if (kinds.includes('level') && tilt < 2) return segOf({ x: s.x0, y: mid.y }, { x: s.x1, y: mid.y })
  if (kinds.includes('vp') && vp && tilt > 3 && tilt < 87) {
    const ex = mid.x - vp.x, ey = mid.y - vp.y, el = Math.hypot(ex, ey)
    if (el < s.len * 0.6) return null
    const ux = ex / el, uy = ey / el
    const sin = Math.abs(dx * uy - dy * ux) / (s.len || 1)
    if (sin > Math.sin((2 * Math.PI) / 180)) return null
    const ta = (s.x0 - vp.x) * ux + (s.y0 - vp.y) * uy, tb = (s.x1 - vp.x) * ux + (s.y1 - vp.y) * uy
    return segOf({ x: vp.x + ux * ta, y: vp.y + uy * ta }, { x: vp.x + ux * tb, y: vp.y + uy * tb })
  }
  return null
}

// --- areas ----------------------------------------------------------------------------------------------------------

/** Pieces of a mask (4-connected), each as its pixel indices, the biggest first. */
function maskPieces(mask: Uint8Array, bw: number, bh: number, minPx: number) {
  const seen = new Uint8Array(mask.length)
  const out: number[][] = []
  const stack: number[] = []
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue
    const px: number[] = []
    seen[s] = 1; stack.push(s)
    while (stack.length) {
      const i = stack.pop()!
      px.push(i)
      const x = i % bw
      for (const j of [x > 0 ? i - 1 : -1, x < bw - 1 ? i + 1 : -1, i - bw, i + bw]) {
        if (j >= 0 && j < mask.length && mask[j] && !seen[j]) { seen[j] = 1; stack.push(j) }
      }
    }
    if (px.length >= minPx) out.push(px)
  }
  return out.sort((a, b) => b.length - a.length)
}

const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]
/** The outline of the shape in a binary mask (Moore neighbour tracing from its first pixel). */
function trace(m: Uint8Array, w: number, h: number): Pt[] {
  let s = -1
  for (let i = 0; i < m.length; i++) if (m[i]) { s = i; break }
  if (s < 0) return []
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] === 1
  let px = s % w, py = (s - px) / w, b = 4 // came from the west (scanning left to right)
  const sx = px, sy = py
  const pts: Pt[] = [{ x: px, y: py }]
  for (let steps = 0; steps < 4 * (w + h) * 8; steps++) {
    let moved = false
    for (let k = 1; k <= 8; k++) {
      const d = (b + k) % 8
      const qx = px + DIRS[d][0], qy = py + DIRS[d][1]
      if (!at(qx, qy)) continue
      const pd = (b + k - 1) % 8 // the empty neighbour checked just before: the new backtrack
      const cx = px + DIRS[pd][0] - qx, cy = py + DIRS[pd][1] - qy
      b = DIRS.findIndex(([dx, dy]) => dx === cx && dy === cy)
      if (b < 0) b = (d + 4) % 8
      px = qx; py = qy
      moved = true
      break
    }
    if (!moved || (px === sx && py === sy)) break
    pts.push({ x: px, y: py })
  }
  return pts
}

/** Douglas-Peucker. */
function simplifyPath(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack: [number, number][] = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const A = pts[a], B = pts[b]
    const dx = B.x - A.x, dy = B.y - A.y, L = Math.hypot(dx, dy) || 1
    let far = -1, fd = eps
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i].x - A.x) * dy - (pts[i].y - A.y) * dx) / L
      if (d > fd) { fd = d; far = i }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]) }
  }
  return pts.filter((_, i) => keep[i])
}
function closedSimplify(pts: Pt[], eps: number) {
  if (pts.length < 8) return pts
  let far = 0, fd = -1
  for (let i = 0; i < pts.length; i++) { const d = Math.hypot(pts[i].x - pts[0].x, pts[i].y - pts[0].y); if (d > fd) { fd = d; far = i } }
  const a = simplifyPath(pts.slice(0, far + 1), eps), b = simplifyPath([...pts.slice(far), pts[0]], eps)
  return [...a.slice(0, -1), ...b.slice(0, -1)]
}

/** A thing the AI found, at the work size (see workSize): its box [x0, y0, x1, y1) and a mask over the box,
 *  row by row, 1 inside. */
export type SceneObject = { label: string; score: number; box: [number, number, number, number]; mask: Uint8Array }

/** The size the trace works at for a frame (the object masks must come at this size). */
export function workSize(fw: number, fh: number) {
  const sc = Math.min(1, WORK / Math.max(fw, fh))
  return { w: Math.max(16, Math.round(fw * sc)), h: Math.max(16, Math.round(fh * sc)) }
}

// --- strokes --------------------------------------------------------------------------------------------------------

/** How a stroke's width runs along it: where it is widest (0..1), how thin the tips are, and a slow swell. */
type Profile = { peak: number; tip: number; swell: number; phase: number }
/** A steady line: hardly thinner at its ends, no swell. */
const STEADY: Profile = { peak: 0.5, tip: 0.6, swell: 0, phase: 0 }

/** A brush stroke from a to b, its width by the profile, bowed by `bow` px. */
function brush(x: CanvasRenderingContext2D, a: Pt, b: Pt, width: number, bow: number, pr: Profile = STEADY) {
  const pw = Math.log(0.5) / Math.log(Math.min(0.85, Math.max(0.15, pr.peak))) // sin(pi * t^pw) peaks at t = peak
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1
  const nx = -dy / len, ny = dx / len
  const mx = (a.x + b.x) / 2 + nx * bow, my = (a.y + b.y) / 2 + ny * bow
  const n = Math.max(6, Math.min(40, Math.round(len / 12)))
  const left: Pt[] = [], right: Pt[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t
    const px = u * u * a.x + 2 * u * t * mx + t * t * b.x, py = u * u * a.y + 2 * u * t * my + t * t * b.y
    const tx = 2 * u * (mx - a.x) + 2 * t * (b.x - mx), ty = 2 * u * (my - a.y) + 2 * t * (b.y - my)
    const tl = Math.hypot(tx, ty) || 1
    const hw = (width / 2) * (pr.tip + (1 - pr.tip) * Math.sin(Math.PI * Math.pow(t, pw))) *
      (1 + pr.swell * Math.sin(2 * Math.PI * (1.3 * t + pr.phase)))
    left.push({ x: px - (ty / tl) * hw, y: py + (tx / tl) * hw })
    right.push({ x: px + (ty / tl) * hw, y: py - (tx / tl) * hw })
  }
  x.beginPath()
  left.forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y)))
  for (let i = right.length - 1; i >= 0; i--) x.lineTo(right[i].x, right[i].y)
  x.closePath()
  x.fill()
}
/** A line along a segment (work px), straight, running a hair past both ends. */
function steadyLine(x: CanvasRenderingContext2D, s: Seg, k: number, width: number) {
  const dx = s.x1 - s.x0, dy = s.y1 - s.y0, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len
  const o = Math.min(4, len * 0.03)
  brush(x, { x: (s.x0 - ux * o) * k, y: (s.y0 - uy * o) * k }, { x: (s.x1 + ux * o) * k, y: (s.y1 + uy * o) * k }, width, 0)
}
function fillPoly(x: CanvasRenderingContext2D, p: Pt[], k: number) {
  x.beginPath()
  p.forEach((q, i) => (i ? x.lineTo(q.x * k, q.y * k) : x.moveTo(q.x * k, q.y * k)))
  x.closePath()
  x.fill()
}

// --- the room's planes ----------------------------------------------------------------------------------------------

type PlaneKey = 'floor' | 'ceiling' | 'left' | 'right' | 'back'
const PLANES: PlaneKey[] = ['floor', 'ceiling', 'left', 'right', 'back']
const PLANE_NAMES: Record<PlaneKey, string> = { floor: 'floor', ceiling: 'ceiling', left: 'left wall', right: 'right wall', back: 'back wall' }
/** Lines that belong on each plane (one-point perspective): receding ones run to the vanishing point. */
const PLANE_LINES: Record<PlaneKey, Family[]> = { floor: ['vp', 'level'], ceiling: ['vp', 'level'], left: ['vp', 'up'], right: ['vp', 'up'], back: ['up', 'level'] }
/** Each plane's own grey (%), a little apart from the others. */
const PLANE_TONE: Record<PlaneKey, number> = { floor: 19, ceiling: 13, left: 21, right: 23, back: 16 }

/**
 * Where the floor, ceiling and walls are, from depth: in a one-point perspective room each plane keeps a constant
 * along it (the floor: height below the horizon x depth; a side wall: distance from the vanishing point's column x
 * depth; the back wall: depth itself). Each plane's constant is read where it most likely shows (the floor at the
 * bottom middle, a side wall at the picture's side), and kept only if most of that sample agrees.
 */
function findPlanes(dep: Float32Array, w: number, h: number, vx: number, hz: number) {
  const value = (k: PlaneKey, x: number, y: number, d: number) =>
    k === 'floor' ? (y - hz) * d : k === 'ceiling' ? (hz - y) * d : k === 'left' ? (vx - x) * d : k === 'right' ? (x - vx) * d : d
  const valid = (k: PlaneKey, x: number, y: number) =>
    k === 'floor' ? y > hz + 2 : k === 'ceiling' ? y < hz - 2 : k === 'left' ? x < vx - 2 : k === 'right' ? x > vx + 2 : true
  const region: Record<PlaneKey, [number, number, number, number]> = { // x0, x1, y0, y1
    floor: [0.3 * w, 0.7 * w, 0.9 * h, h],
    ceiling: [0.25 * w, 0.75 * w, 0, 0.08 * h],
    left: [0, 0.05 * w, hz - 0.3 * h, hz],
    right: [0.95 * w, w, hz - 0.3 * h, hz],
    back: [vx - 0.2 * w, vx + 0.2 * w, hz - 0.2 * h, hz + 0.05 * h],
  }
  const consts = new Map<PlaneKey, number>()
  for (const k of PLANES) {
    const [x0, x1, y0, y1] = region[k]
    const vals: number[] = []
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, y1); y++) for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, x1); x++) {
      if (!valid(k, x, y)) continue
      const v = value(k, x, y, dep[y * w + x])
      if (v > 0) vals.push(Math.log(v))
    }
    if (vals.length < 40) continue
    // the most common value (a histogram's peak): the plane, not what stands in front of it
    vals.sort((a, b) => a - b)
    const lo = vals[0], hi = vals[vals.length - 1], B = 40, hist = new Int32Array(B)
    for (const v of vals) hist[Math.min(B - 1, Math.floor(((v - lo) / (hi - lo || 1)) * B))]++
    let bi = 0
    for (let i = 1; i < B; i++) if (hist[i] > hist[bi]) bi = i
    const c = lo + ((bi + 0.5) / B) * (hi - lo)
    const agree = vals.filter((v) => Math.abs(v - c) < 0.18).length / vals.length
    if (agree > 0.35) consts.set(k, Math.exp(c))
  }
  return roomBox(consts, dep, w, h, vx, hz)
}

/**
 * The room as a box seen from inside: the back wall a rectangle around the vanishing point, the ceiling, walls and
 * floor running from its edges out to the picture's, their corners exactly on lines through the vanishing point. A
 * plane that was not found lies out of the picture (its neighbours run to the picture's edge instead).
 */
function roomBox(consts: Map<PlaneKey, number>, dep: Float32Array, w: number, h: number, vx: number, hz: number) {
  const sorted = Float32Array.from(dep).sort()
  const dB = consts.get('back') ?? sorted[Math.floor(sorted.length * 0.95)]
  const cL = consts.get('left') ?? (vx + 3 * w) * dB, cR = consts.get('right') ?? (4 * w - vx) * dB
  const cC = consts.get('ceiling') ?? (hz + 3 * h) * dB, cF = consts.get('floor') ?? (4 * h - hz) * dB
  /** A corner of the room at depth d: where the side (left / right) meets the top (ceiling) or bottom (floor). */
  const corner = (side: 'left' | 'right', top: 'ceiling' | 'floor', d: number): Pt =>
    ({ x: side === 'left' ? vx - cL / d : vx + cR / d, y: top === 'ceiling' ? hz - cC / d : hz + cF / d })
  /** The surface nearest along the ray through a pixel: the plane seen there. */
  const at = (x: number, y: number): PlaneKey => {
    let best: PlaneKey = 'back', bd = dB
    const test = (k: PlaneKey, c: number, along: number) => { if (along > 0.5 && c / along < bd) { bd = c / along; best = k } }
    test('ceiling', cC, hz - y); test('floor', cF, y - hz); test('left', cL, vx - x); test('right', cR, x - vx)
    return best
  }
  const near = dB / 60 // a depth close to the camera: corners from there run off the picture
  const B = { tl: corner('left', 'ceiling', dB), tr: corner('right', 'ceiling', dB), bl: corner('left', 'floor', dB), br: corner('right', 'floor', dB) }
  const F = { tl: corner('left', 'ceiling', near), tr: corner('right', 'ceiling', near), bl: corner('left', 'floor', near), br: corner('right', 'floor', near) }
  const polys: Record<PlaneKey, Pt[]> = {
    back: [B.tl, B.tr, B.br, B.bl],
    ceiling: [B.tl, B.tr, F.tr, F.tl],
    left: [B.tl, F.tl, F.bl, B.bl],
    right: [B.tr, F.tr, F.br, B.br],
    floor: [B.bl, B.br, F.br, F.bl],
  }
  // the room's edges: each between two planes, kept for drawing only when both were found
  const edgesOf: { a: Pt; b: Pt; planes: [PlaneKey, PlaneKey] }[] = [
    { a: B.tl, b: F.tl, planes: ['ceiling', 'left'] }, { a: B.tr, b: F.tr, planes: ['ceiling', 'right'] },
    { a: B.bl, b: F.bl, planes: ['floor', 'left'] }, { a: B.br, b: F.br, planes: ['floor', 'right'] },
    { a: B.tl, b: B.tr, planes: ['back', 'ceiling'] }, { a: B.bl, b: B.br, planes: ['back', 'floor'] },
    { a: B.tl, b: B.bl, planes: ['back', 'left'] }, { a: B.tr, b: B.br, planes: ['back', 'right'] },
  ]
  return { found: new Set(consts.keys()), at, polys, edges: edgesOf.filter((e) => e.planes.every((p) => consts.has(p))) }
}

/** The part of segment a-b inside the w x h picture (Liang-Barsky), or null. */
function clipSeg(a: Pt, b: Pt, w: number, h: number): Seg | null {
  let t0 = 0, t1 = 1
  const dx = b.x - a.x, dy = b.y - a.y
  for (const [p, q] of [[-dx, a.x], [dx, w - 1 - a.x], [-dy, a.y], [dy, h - 1 - a.y]]) {
    if (p === 0) { if (q < 0) return null; continue }
    const r = q / p
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r } else { if (r < t0) return null; if (r < t1) t1 = r }
  }
  const s = segOf({ x: a.x + dx * t0, y: a.y + dy * t0 }, { x: a.x + dx * t1, y: a.y + dy * t1 })
  return s.len > 2 ? s : null
}

// --- the drawing ---------------------------------------------------------------------------------------------------

const STRUCT = /\bwall|\bceiling\b(?! beam)|building|fence|\bfloor/ // the walls pass draws these, not the objects pass

/** The four layers for a picture, at fw x fh. `depth` (metres, any size) finds the planes and near / far. */
export function boardSketch(src: HTMLCanvasElement, fw: number, fh: number, o: SketchOptions, depth: DepthMap | null,
  objects: SceneObject[] | null = null): SketchResult {
  const t0 = performance.now()
  const { w, h } = workSize(fw, fh)
  const k = fw / w // work px -> frame px
  const diag = Math.hypot(w, h)
  const lum = luminance(src, w, h)
  const dep = depth ? depthAt(depth, w, h) : null
  const rand = rng(Math.round(w * 31 + h * 17 + o.grid))
  const wide = Math.max(1, (o.weight * fw) / 1280)

  // straight edges, the vanishing point and the horizon
  const edgeMask = edges(boxBlur(boxBlur(lum, w, h, 2), w, h, 1), w, h)
  const segs = houghSegments(edgeMask, w, h, Math.max(10, Math.round(diag * 0.025)))
  const vp = vanishingPoint(segs.filter((s) => s.len >= Math.max(16, diag * 0.05)), w, h)
  const hz = vp ? vp.y : h * 0.45
  const vx = vp ? vp.x : w / 2
  /** How much of a segment runs along an edge in the picture (0..1): a strong, real line. */
  const support = (s: Seg) => {
    const n = Math.max(2, Math.round(s.len / 2))
    let hit = 0
    for (let i = 0; i <= n; i++) {
      const x = Math.round(s.x0 + ((s.x1 - s.x0) * i) / n), y = Math.round(s.y0 + ((s.y1 - s.y0) * i) / n)
      let near = false
      for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy
        if (X >= 0 && Y >= 0 && X < w && Y < h && edgeMask[Y * w + X]) { near = true; break }
      }
      if (near) hit++
    }
    return hit / (n + 1)
  }
  /** The mean brightness (0..1) over some pixels. */
  const meanLum = (px: ArrayLike<number>) => { let s = 0; for (let j = 0; j < px.length; j++) s += lum[px[j]]; return px.length ? s / px.length / 255 : 0.5 }

  // light: from the brighter side of the picture (fills darken away from it)
  let lx = 0, ly = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = lum[y * w + x] - 128; lx += v * (x / w - 0.5); ly += v * (y / h - 0.5) }
  const ll = Math.hypot(lx, ly)
  const light = ll > w * h * 2 ? { x: lx / ll, y: ly / ll } : { x: -0.6, y: -0.8 }
  const gradient = (x: CanvasRenderingContext2D, box: { x0: number; y0: number; x1: number; y1: number }, tone: number) => {
    const cx = ((box.x0 + box.x1) / 2) * k, cy = ((box.y0 + box.y1) / 2) * k, r = (Math.hypot(box.x1 - box.x0, box.y1 - box.y0) / 2) * k
    const g = x.createLinearGradient(cx + light.x * r, cy + light.y * r, cx - light.x * r, cy - light.y * r)
    g.addColorStop(0, rgb(clamp(tone - 2, 10, FILL_MAX)))
    g.addColorStop(1, rgb(clamp(tone + 2, 10, FILL_MAX)))
    return g
  }

  const room = dep ? findPlanes(dep, w, h, vx, hz) : null
  const planePx = new Map<PlaneKey, number[]>()
  if (room) for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const p = room.at(x, y)
    if (!planePx.has(p)) planePx.set(p, [])
    planePx.get(p)!.push(y * w + x)
  }
  const planeTone = (p: PlaneKey) => { // its own grey, nudged by how bright it is in the picture
    const px = planePx.get(p)
    return clamp(0.6 * PLANE_TONE[p] + 0.4 * (12 + (1 - (px ? meanLum(px) : 0.6)) * 16), 11, 28)
  }

  // --- 0: base ---
  const base = canvas(fw, fh), bx = base.getContext('2d')!
  bx.fillStyle = rgb(o.base)
  bx.fillRect(0, 0, fw, fh)

  // --- 1: floor: its grey below the horizon, the grid over it (the walls and objects cover what is not floor) ---
  const floor = canvas(fw, fh), fl = floor.getContext('2d')!
  const floorTone = planeTone('floor')
  if (hz < h) {
    fl.fillStyle = rgb(floorTone)
    fl.fillRect(0, Math.max(0, hz) * k, fw, fh)
  }
  const thin = Math.max(1, (1.4 * fw) / 1280)
  fl.fillStyle = rgb(Math.min(floorTone + o.lift + 4, FILL_MAX + 6))
  if (hz > 0 && hz < h) brush(fl, { x: -0.02 * fw, y: hz * k }, { x: 1.02 * fw, y: hz * k }, thin * 1.3, 0)
  let gridLines = 0
  if (o.grid > 0 && hz < h * 0.95) {
    const H = h, s = w / o.grid, f = w // focal length ~ the picture's width (about a 53 degree lens)
    const a = s / f // one cell's depth, with the bottom row at depth 1
    // the lines stop where the cells get too thin to read, before they bunch into a smear at the horizon
    let far = hz + 0.03 * h
    for (let n = 0; n < 200; n++) {
      const y = hz + (H - hz) / (1 + n * a), next = hz + (H - hz) / (1 + (n + 1) * a)
      if (y - next < 0.007 * h || (s * (y - hz)) / (H - hz) < 0.012 * w) { far = Math.max(far, y); break }
    }
    fl.fillStyle = rgb(Math.min(floorTone + o.lift, FILL_MAX))
    for (let i = -3 * o.grid; i <= 4 * o.grid; i++) { // towards the vanishing point
      const bxp = w / 2 + (i - 0.5) * s
      const tt = (far - hz) / (H - hz)
      const ax = vx + (bxp - vx) * tt
      if ((ax < -w && bxp < -w) || (ax > 2 * w && bxp > 2 * w)) continue
      brush(fl, { x: ax * k, y: far * k }, { x: (vx + (bxp - vx) * 1.04) * k, y: (hz + (H - hz) * 1.04) * k }, thin, 0); gridLines++
    }
    for (let n = 0; n < 200; n++) { // across: closer together towards the horizon
      const y = hz + (H - hz) / (1 + n * a)
      if (y < far - 0.5) break
      brush(fl, { x: -0.02 * fw, y: y * k }, { x: 1.02 * fw, y: y * k }, thin, 0); gridLines++
    }
  }

  // --- 3 (worked out before 2, which leaves out the objects' own edges): objects as silhouettes ---
  type Obj = { label: string; px: number[]; far: number; box: { x0: number; y0: number; x1: number; y1: number }; polys: Pt[][]; tone: number; lines: Seg[] }
  const objs: Obj[] = []
  for (const ob of (objects ?? []).filter((x) => !STRUCT.test(x.label)).slice(0, o.shapes)) {
    const [bx0, by0, bx1, by1] = ob.box
    const bw = bx1 - bx0, bh = by1 - by0
    const px: number[] = [], ds: number[] = []
    for (let y = Math.max(0, by0); y < Math.min(h, by1); y++) for (let x = Math.max(0, bx0); x < Math.min(w, bx1); x++) {
      if (!ob.mask[(y - by0) * bw + (x - bx0)]) continue
      px.push(y * w + x)
      if (dep) ds.push(dep[y * w + x])
    }
    if (px.length < w * h * 0.0015) continue
    ds.sort((a, b) => a - b)
    const polys: Pt[][] = []
    for (const piece of maskPieces(ob.mask, bw, bh, Math.max(12, px.length * 0.04))) {
      const pad = 2, pw = bw + 2 * pad, ph = bh + 2 * pad
      const bin = new Uint8Array(pw * ph)
      for (const i of piece) { const x = i % bw, y = (i - x) / bw; bin[(y + pad) * pw + x + pad] = 1 }
      const outline = trace(bin, pw, ph).map((p) => ({ x: p.x + bx0 - pad + 0.5, y: p.y + by0 - pad + 0.5 }))
      if (outline.length >= 4) polys.push(closedSimplify(outline, 0.4 + 0.25 * o.simplify))
    }
    if (!polys.length) continue
    objs.push({
      label: ob.label, px, far: dep ? ds[Math.floor(ds.length / 2)] : -by1, polys, tone: 0, lines: [],
      box: { x0: Math.max(0, bx0), y0: Math.max(0, by0), x1: Math.min(w - 1, bx1 - 1), y1: Math.min(h - 1, by1 - 1) },
    })
  }
  // tone: nearer darker (24..33), nudged by the thing's own brightness (a window light, a doorway dark)
  const fars = objs.map((s) => Math.log(Math.max(0.05, s.far))).sort((a, b) => a - b)
  for (const s of objs) {
    const t = dep && fars.length > 1 && fars[fars.length - 1] > fars[0]
      ? (Math.log(Math.max(0.05, s.far)) - fars[0]) / (fars[fars.length - 1] - fars[0]) : 0.5 // 0 near .. 1 far
    const byDepth = 33 - 9 * t, byLum = 14 + (1 - meanLum(s.px)) * 20
    s.tone = clamp(0.55 * byDepth + 0.45 * byLum, 12, FILL_MAX)
  }
  // who is in front where: for each pixel, the nearest object covering it
  const owner = new Int32Array(w * h).fill(-1)
  objs.forEach((s, j) => { for (const i of s.px) { const cur = owner[i]; if (cur < 0 || objs[cur].far > s.far) owner[i] = j } })
  /** The nearest object that a segment runs along or inside of (most of its length within 2 px of it), or -1. */
  const objectOf = (s: Seg) => {
    const n = 11, count = new Map<number, number>()
    for (let i = 0; i < n; i++) {
      const x = s.x0 + ((s.x1 - s.x0) * i) / (n - 1), y = s.y0 + ((s.y1 - s.y0) * i) / (n - 1)
      const hit = new Set<number>()
      for (const [dx, dy] of [[0, 0], [2, 2], [-2, 2], [2, -2], [-2, -2]]) {
        const X = Math.round(x + dx), Y = Math.round(y + dy)
        if (X >= 0 && Y >= 0 && X < w && Y < h && owner[Y * w + X] >= 0) hit.add(owner[Y * w + X])
      }
      for (const j of hit) count.set(j, (count.get(j) ?? 0) + 1)
    }
    let best = -1
    for (const [j, c] of count) if (c >= 9 && (best < 0 || objs[j].far < objs[best].far)) best = j
    return best
  }
  const objMask = (x: number, y: number) => { const X = Math.round(x), Y = Math.round(y); return X >= 0 && Y >= 0 && X < w && Y < h && owner[Y * w + X] >= 0 }

  // the strong lines, each to an object or a plane, kept only when true to the perspective
  const strong = segs.filter((s) => support(s) >= 0.6)
  const wallCands: { s: Seg; p: PlaneKey }[] = []
  for (const s of strong) {
    const j = objectOf(s)
    if (j >= 0) {
      // a hanging light is upright: only its upright edges (its lattice's slants would fight the perspective)
      const kinds: Family[] = /lamp|lantern|light/.test(objs[j].label) ? ['up'] : ['vp', 'up', 'level']
      const a = alongPerspective(s, kinds, vp)
      if (a && s.len >= diag * 0.025) objs[j].lines.push(a)
      continue
    }
    if (s.len < diag * 0.05 || !room) continue
    // a wall or ceiling line: the plane on either side of it (an edge between two planes belongs to both)
    const votes = new Map<PlaneKey, number>()
    let onObj = 0
    const n = 9, L = s.len || 1, nx = -(s.y1 - s.y0) / L, ny = (s.x1 - s.x0) / L
    for (let i = 0; i < n; i++) {
      const x = s.x0 + ((s.x1 - s.x0) * i) / (n - 1), y = s.y0 + ((s.y1 - s.y0) * i) / (n - 1)
      if (objMask(x, y)) onObj++
      for (const sg of [-3, 3]) {
        const q = room.at(x + nx * sg, y + ny * sg)
        if (q !== 'floor' && room.found.has(q)) votes.set(q, (votes.get(q) ?? 0) + 1) // the floor: the grid is its lines
      }
    }
    if (onObj > n * 0.4) continue
    let p: PlaneKey | null = null, bv = 5
    for (const [q, v] of votes) if (v >= bv) { bv = v; p = q }
    if (!p) continue
    const a = alongPerspective(s, PLANE_LINES[p], vp)
    if (a) wallCands.push({ s: a, p })
  }

  // --- 2: walls and ceiling: each plane its grey, then its lines ---
  const walls = canvas(fw, fh), wx = walls.getContext('2d')!
  const drawnPlanes: PlaneKey[] = []
  const cornerCands: { s: Seg; p: PlaneKey }[] = []
  if (room) {
    for (const p of ['back', 'left', 'right', 'ceiling'] as PlaneKey[]) { // far first
      if (!room.found.has(p)) continue
      drawnPlanes.push(p)
      wx.fillStyle = rgb(planeTone(p))
      fillPoly(wx, room.polys[p], k)
    }
    // the room's own corners, where the picture has the edge (measured where no object stands in front of it)
    for (const e of room.edges) {
      const s = clipSeg(e.a, e.b, w, h)
      if (!s || s.len < diag * 0.04) continue
      const n = Math.max(4, Math.round(s.len / 3))
      let seen = 0, hit = 0
      for (let i = 0; i <= n; i++) {
        const x = s.x0 + ((s.x1 - s.x0) * i) / n, y = s.y0 + ((s.y1 - s.y0) * i) / n
        if (objMask(x, y)) continue
        seen++
        let near = false
        for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2; dx++) {
          const X = Math.round(x) + dx, Y = Math.round(y) + dy
          if (X >= 0 && Y >= 0 && X < w && Y < h && edgeMask[Y * w + X]) { near = true; break }
        }
        if (near) hit++
      }
      if (seen > n * 0.25 && hit / seen >= 0.3) cornerCands.push({ s, p: e.planes.find((q) => q !== 'floor')! })
    }
  }
  const allWall = [...cornerCands, ...wallCands]
  const wallLines = pickSegments(allWall.map((c) => c.s), o.wallLines, diag, 0.012)
  for (const s of wallLines) {
    const mid = { x: (s.x0 + s.x1) / 2, y: (s.y0 + s.y1) / 2 }
    const c = allWall.find((q) => distToSeg(mid, q.s) < 3) ?? allWall[0]
    wx.fillStyle = rgb(Math.min(planeTone(c.p) + o.lift * 1.3, FILL_MAX + 8))
    steadyLine(wx, s, k, wide)
  }

  // --- 3: objects: far first, near on top; each its silhouette, then its few strokes ---
  const objLayer = canvas(fw, fh), ox = objLayer.getContext('2d')!
  let budget = o.lines, objStrokes = 0
  const strokesOf = new Map<Obj, Seg[]>()
  for (const s of [...objs].sort((a, b) => b.px.length - a.px.length)) { // the biggest get their strokes first
    const picked = pickSegments(s.lines, Math.min(6, budget), diag, 0.012)
    budget -= picked.length
    strokesOf.set(s, picked)
  }
  for (const s of [...objs].sort((a, b) => b.far - a.far || b.px.length - a.px.length)) {
    ox.fillStyle = gradient(ox, s.box, s.tone)
    for (const p of s.polys) fillPoly(ox, p, k)
    ox.fillStyle = rgb(Math.min(s.tone + o.lift, FILL_MAX + 8))
    for (const l of strokesOf.get(s) ?? []) { steadyLine(ox, l, k, wide * 0.9); objStrokes++ }
  }

  const planeList = drawnPlanes.map((p) => PLANE_NAMES[p])
  return {
    layers: [{ name: 'base tone', canvas: base }, { name: 'floor', canvas: floor }, { name: 'walls', canvas: walls }, { name: 'objects', canvas: objLayer }],
    info: `${vp ? 'vanishing point found' : 'no vanishing point: horizon guessed'}, ` +
      `${dep ? (planeList.length ? planeList.join(', ') : 'no walls found') : 'no depth (AI off): no walls'}, ${wallLines.length} wall lines, ` +
      `${objects ? `${objs.length} objects, ${objStrokes} strokes` : 'no object finder'}, ${gridLines} grid lines · ${Math.round(performance.now() - t0)} ms`,
  }
}
