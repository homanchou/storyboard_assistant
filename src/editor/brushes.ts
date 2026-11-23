/**
 * Brush tips and the stroke engine of the painting tools (brush, eraser, dodge, burn).
 *
 * A tip is a shape (white, the shape in its alpha) stamped along the stroke every `spacing` × its size, like a
 * Photoshop brush tip. Each dab can vary: size and angle jitter, the angle following the stroke, and pen
 * pressure on size and opacity. The round tips are drawn from the brush's softness; the others are textures
 * made here (pencil, charcoal, marker, ink) or imported from Photoshop .abr files (BrushPanel.tsx).
 *
 * Dodge and burn stamp the same dabs into a mask and then lighten or darken the layer's pixels under it, by
 * the exposure (the brush's flow), weighted to the shadows, midtones or highlights.
 */
import { ctx2d, invert, polygonPath, type Mat, type Pt } from './doc'

export type Range = 'shadows' | 'midtones' | 'highlights'
export type Brush = {
  size: number // px: the tip's longest side
  softness: number // round tips only
  flow: number // opacity of one dab (Photoshop's flow); dodge / burn: the exposure
  tip?: string // a tip id (TIPS or an imported one); round hard when missing
  spacing?: number // between dabs, a fraction of the size
  sizeJitter?: number // 0..1
  angle?: number // degrees, counter-clockwise
  angleJitter?: number // 0..1 of a full turn
  follow?: boolean // the tip turns with the stroke's direction
  pressureSize?: boolean // pen pressure changes the size (on unless false)
  pressureOpacity?: boolean // pen pressure changes the opacity
  taper?: number // the stroke starts thin, reaching full size after this many sizes of travel (0 = off)
  range?: Range // dodge / burn
}
export type StrokeMode = 'paint' | 'erase' | 'dodge' | 'burn'

export type Tip = {
  id: string
  name: string
  /** the shape: white, in the alpha. null = a round tip drawn from the brush's softness */
  image: HTMLCanvasElement | null
  /** brush settings that come with the tip when it is picked */
  preset: Partial<Brush>
  /** imported tips: the brush set (file) it came from */
  set?: string
}

/** Dynamics every tip starts from, so picking a tip does not keep the last one's jitter. */
const PLAIN: Partial<Brush> = { spacing: 0.1, sizeJitter: 0, angle: 0, angleJitter: 0, follow: false, pressureSize: true, pressureOpacity: false, taper: 0 }

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A white canvas whose alpha is f(x, y) in 0..1 (x, y from -1 to 1 across the canvas). */
export function alphaCanvas(w: number, h: number, f: (x: number, y: number) => number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const x = ctx2d(c)
  const img = x.createImageData(w, h)
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const o = (j * w + i) * 4
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 255
      img.data[o + 3] = Math.round(255 * Math.max(0, Math.min(1, f(((i + 0.5) / w) * 2 - 1, ((j + 0.5) / h) * 2 - 1))))
    }
  }
  x.putImageData(img, 0, 0)
  return c
}

/** A tip from greyscale data (255 = full paint), e.g. an imported .abr brush. */
export function tipCanvas(w: number, h: number, data: Uint8Array) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const x = ctx2d(c)
  const img = x.createImageData(w, h)
  for (let i = 0; i < w * h; i++) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255
    img.data[i * 4 + 3] = data[i]
  }
  x.putImageData(img, 0, 0)
  return c
}

const smooth = (e0: number, e1: number, v: number) => { const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

function pencilTip() {
  const r = rng(3)
  return alphaCanvas(48, 48, (x, y) => {
    const d = Math.hypot(x, y)
    const grain = r() < 0.6 ? 0.45 + 0.55 * r() : 0.15 * r()
    return (1 - smooth(0.55, 1, d)) * grain
  })
}

function charcoalTip() {
  const W = 128, H = 128
  const r = rng(5)
  const acc = new Float32Array(W * H)
  const gauss = () => (r() + r() + r() - 1.5) / 1.5
  for (let k = 0; k < 900; k++) {
    const cx = W / 2 + gauss() * W * 0.42, cy = H / 2 + gauss() * H * 0.28
    const s = 1 + r() * 3.5, v = 0.15 + r() * 0.45
    for (let y = Math.max(0, Math.floor(cy - s)); y < Math.min(H, Math.ceil(cy + s)); y++) {
      for (let x = Math.max(0, Math.floor(cx - s)); x < Math.min(W, Math.ceil(cx + s)); x++) {
        const d = Math.hypot(x - cx, y - cy) / s
        if (d < 1) acc[y * W + x] += v * (1 - d * d)
      }
    }
  }
  return alphaCanvas(W, H, (x, y) => {
    const i = Math.min(H - 1, Math.floor(((y + 1) / 2) * H)) * W + Math.min(W - 1, Math.floor(((x + 1) / 2) * W))
    return Math.min(1, acc[i]) * (0.7 + 0.3 * r())
  })
}

function markerTip() {
  const r = rng(9)
  const streak = Array.from({ length: 48 }, () => 0.82 + 0.18 * r())
  return alphaCanvas(128, 48, (x, y) => {
    const edge = Math.min(smooth(1, 0.9, Math.abs(x)), smooth(1, 0.82, Math.abs(y)))
    return edge * streak[Math.min(47, Math.floor(((y + 1) / 2) * 48))]
  })
}

function inkTip() {
  return alphaCanvas(96, 84, (x, y) => smooth(1, 0.94, Math.hypot(x, y)))
}

/** The built-in tips, in the picker's order. */
export const TIPS: Tip[] = [
  { id: 'round-hard', name: 'Round hard', image: null, preset: { ...PLAIN, softness: 0.05 } },
  { id: 'round-soft', name: 'Round soft', image: null, preset: { ...PLAIN, softness: 0.85 } },
  { id: 'pencil', name: 'Pencil (grainy)', image: null, preset: { ...PLAIN, size: 4, flow: 0.9, spacing: 0.15, sizeJitter: 0.1, angleJitter: 1, pressureOpacity: true } },
  { id: 'charcoal', name: 'Charcoal', image: null, preset: { ...PLAIN, size: 28, flow: 0.5, spacing: 0.12, sizeJitter: 0.3, angleJitter: 1, pressureOpacity: true } },
  { id: 'marker', name: 'Marker (flat chisel)', image: null, preset: { ...PLAIN, size: 20, flow: 0.45, spacing: 0.04, angle: 35, pressureSize: false, pressureOpacity: true } },
  { id: 'ink', name: 'Ink (tapering)', image: null, preset: { ...PLAIN, size: 6, flow: 1, spacing: 0.04, follow: true, taper: 4 } },
]
const MAKERS: Record<string, () => HTMLCanvasElement> = { pencil: pencilTip, charcoal: charcoalTip, marker: markerTip, ink: inkTip }

// --- registry: built-ins (drawn on first use) and imported tips --------------------------------------------
const registry = new Map<string, Tip>(TIPS.map((t) => [t.id, t]))
export const registerTip = (t: Tip) => { registry.set(t.id, t); stamps.clear() }
export const unregisterTip = (id: string) => { if (!TIPS.some((t) => t.id === id)) registry.delete(id) }
export function getTip(id?: string): Tip {
  const t = registry.get(id || '') ?? TIPS[0]
  if (!t.image && MAKERS[t.id]) t.image = MAKERS[t.id]()
  return t
}
export const isRound = (t: Tip) => !t.image && !MAKERS[t.id]

const rounds = new Map<number, HTMLCanvasElement>()
function roundImage(softness: number) {
  const q = Math.round(Math.max(0, Math.min(1, softness)) * 20) / 20
  let c = rounds.get(q)
  if (!c) {
    const hard = Math.min(0.98, 1 - q)
    c = alphaCanvas(128, 128, (x, y) => { const d = Math.hypot(x, y); return d >= 1 ? 0 : d <= hard ? 1 : 1 - (d - hard) / (1 - hard) })
    rounds.set(q, c)
  }
  return c
}

/** The tip's shape (white in alpha) as drawn for a brush with this softness. */
export const tipImage = (t: Tip, softness: number) => (isRound(t) ? roundImage(softness) : getTip(t.id).image!)

/** Tinted tips, kept at power-of-two sizes so a dab never shrinks a big image a lot (which looks rough). */
const stamps = new Map<string, HTMLCanvasElement>()
function stampFor(t: Tip, softness: number, color: string, px: number) {
  const src = tipImage(t, softness)
  const max = Math.max(src.width, src.height)
  let level = 8
  while (level < px && level < max) level *= 2
  level = Math.min(level, max)
  const key = `${t.id}|${isRound(t) ? Math.round(softness * 20) : ''}|${color}|${level}`
  let c = stamps.get(key)
  if (c) return c
  if (stamps.size > 300) stamps.clear()
  c = document.createElement('canvas')
  c.width = Math.max(1, Math.round((src.width * level) / max))
  c.height = Math.max(1, Math.round((src.height * level) / max))
  const x = ctx2d(c)
  x.imageSmoothingQuality = 'high'
  // halve big sources step by step: one large drawImage reduction skips pixels and looks grainy
  let from: HTMLCanvasElement = src
  while (from.width / 2 > c.width && from.height / 2 > c.height) {
    const half = document.createElement('canvas')
    half.width = Math.ceil(from.width / 2)
    half.height = Math.ceil(from.height / 2)
    const hx = ctx2d(half)
    hx.imageSmoothingQuality = 'high'
    hx.drawImage(from, 0, 0, half.width, half.height)
    from = half
  }
  x.drawImage(from, 0, 0, c.width, c.height)
  x.globalCompositeOperation = 'source-in'
  x.fillStyle = color
  x.fillRect(0, 0, c.width, c.height)
  stamps.set(key, c)
  return c
}

/** Opacity of one dab. Flow works like Photoshop's: the opacity of one dab at its default spacing (25% of the
 *  size). Closer dabs each get proportionally less, so a pass builds up the same whatever the spacing. */
export const dabAlpha = (flow: number, spacing: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, flow)), Math.min(1, Math.max(0.005, spacing) / 0.25))

/** Range weights for dodge and burn, by luminance 0..1. */
const rangeWeight = (range: Range, l: number) =>
  range === 'shadows' ? (1 - l) * (1 - l) : range === 'highlights' ? l * l : Math.sqrt(Math.max(0, 4 * l * (1 - l)))

type Target = { canvas: HTMLCanvasElement; matrix: Mat }

/**
 * One stroke on a layer: `down`, then `move` for each pointer position, `flush` after a batch of moves (dodge
 * and burn apply their mask there), `end` when the pointer lifts. Points are in frame px; pressure is the
 * pen's 0..1 (1 for a mouse).
 */
export class Stroke {
  private target: Target
  private brush: Brush
  private mode: StrokeMode
  private color: string
  private selection: Pt[] | null
  private tip: Tip
  private base: DOMMatrix
  private scale: number // layer px per frame px
  private last: Pt = { x: 0, y: 0 }
  private rest = 0 // distance since the last dab
  private travelled = 0
  private heading = 0
  private mask: HTMLCanvasElement | null = null
  private dirty: { x0: number; y0: number; x1: number; y1: number } | null = null

  constructor(target: Target, brush: Brush, mode: StrokeMode, color: string, selection: Pt[] | null) {
    this.target = target
    this.brush = brush
    this.mode = mode
    this.color = mode === 'paint' ? color : '#000000'
    this.selection = selection
    this.tip = getTip(brush.tip)
    const inv = invert(target.matrix)
    this.base = new DOMMatrix(inv)
    this.scale = Math.sqrt(Math.abs(inv[0] * inv[3] - inv[1] * inv[2])) || 1
    if (mode === 'dodge' || mode === 'burn') {
      this.mask = document.createElement('canvas')
      this.mask.width = target.canvas.width
      this.mask.height = target.canvas.height
    }
  }

  private get spacing() { return Math.max(0.01, this.brush.spacing ?? 0.1) }
  private sizeAt(pressure: number) {
    const b = this.brush
    const pf = b.pressureSize === false ? 1 : 0.15 + 0.85 * pressure
    const taper = b.taper ? Math.min(1, 0.1 + (0.9 * this.travelled) / (b.taper * b.size)) : 1
    return Math.max(0.5, b.size * pf * taper)
  }

  private begin() {
    const x = this.mask ? this.mask.getContext('2d', { willReadFrequently: true })! : ctx2d(this.target.canvas)
    x.save()
    x.setTransform(this.base)
    if (this.selection) { polygonPath(x, this.selection); x.clip() }
    x.globalCompositeOperation = this.mode === 'erase' ? 'destination-out' : 'source-over'
    x.imageSmoothingQuality = 'high'
    return x
  }

  private dab(x: CanvasRenderingContext2D, q: Pt, pressure: number) {
    const b = this.brush
    let d = this.sizeAt(pressure)
    if (b.sizeJitter) d *= 1 - b.sizeJitter * Math.random()
    d = Math.max(0.5, d)
    let angle = (-(b.angle ?? 0) * Math.PI) / 180
    if (b.follow) angle += this.heading
    if (b.angleJitter) angle += (Math.random() - 0.5) * 2 * Math.PI * b.angleJitter
    const st = stampFor(this.tip, b.softness, this.color, d * this.scale)
    const m = Math.max(st.width, st.height)
    const w = (d * st.width) / m, h = (d * st.height) / m
    x.globalAlpha = dabAlpha(b.flow, this.spacing) * (b.pressureOpacity ? 0.1 + 0.9 * pressure : 1)
    x.setTransform(this.base.translate(q.x, q.y).rotate((angle * 180) / Math.PI))
    x.drawImage(st, -w / 2, -h / 2, w, h)
    if (this.mask) {
      const c = this.base.transformPoint(new DOMPoint(q.x, q.y))
      const r = d * this.scale * 0.75 + 2
      const box = this.dirty ?? { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }
      box.x0 = Math.min(box.x0, c.x - r); box.y0 = Math.min(box.y0, c.y - r)
      box.x1 = Math.max(box.x1, c.x + r); box.y1 = Math.max(box.y1, c.y + r)
      this.dirty = box
    }
  }

  down(p: Pt, pressure: number) {
    this.last = p
    this.rest = 0
    this.travelled = 0
    const x = this.begin()
    this.dab(x, p, pressure)
    x.restore()
  }

  move(p: Pt, pressure: number) {
    const a = this.last
    const dist = Math.hypot(p.x - a.x, p.y - a.y)
    if (dist < 1e-6) return
    this.heading = Math.atan2(p.y - a.y, p.x - a.x)
    const x = this.begin()
    let t = 0
    // the next dab is one step (at the current size) after the last one
    for (;;) {
      const step = Math.max(0.5, this.spacing * this.sizeAt(pressure))
      if (t + step - this.rest > dist) break
      t += step - this.rest
      this.rest = 0
      this.travelled += step
      this.dab(x, { x: a.x + ((p.x - a.x) * t) / dist, y: a.y + ((p.y - a.y) * t) / dist }, pressure)
    }
    this.rest += dist - t
    x.restore()
    this.last = p
  }

  /** Dodge and burn: lighten or darken the layer under the dabs placed since the last flush. */
  flush() {
    if (!this.mask || !this.dirty) return
    const c = this.target.canvas
    const x0 = Math.max(0, Math.floor(this.dirty.x0)), y0 = Math.max(0, Math.floor(this.dirty.y0))
    const x1 = Math.min(c.width, Math.ceil(this.dirty.x1)), y1 = Math.min(c.height, Math.ceil(this.dirty.y1))
    this.dirty = null
    if (x1 <= x0 || y1 <= y0) return
    const mx = this.mask.getContext('2d', { willReadFrequently: true })!
    const m = mx.getImageData(x0, y0, x1 - x0, y1 - y0).data
    const lx = ctx2d(c)
    const img = lx.getImageData(x0, y0, x1 - x0, y1 - y0)
    const L = img.data
    const range = this.brush.range ?? 'midtones'
    const dodge = this.mode === 'dodge'
    for (let i = 0; i < L.length; i += 4) {
      const k = m[i + 3]
      if (!k || !L[i + 3]) continue
      const lum = (0.299 * L[i] + 0.587 * L[i + 1] + 0.114 * L[i + 2]) / 255
      const s = (k / 255) * rangeWeight(range, lum)
      for (let j = 0; j < 3; j++) L[i + j] = dodge ? L[i + j] + (255 - L[i + j]) * s : L[i + j] * (1 - s)
    }
    lx.putImageData(img, x0, y0)
    mx.clearRect(x0, y0, x1 - x0, y1 - y0)
  }

  end() { this.flush() }
}
