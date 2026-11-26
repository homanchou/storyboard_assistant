/**
 * The open frame: layers with their own pixels (a canvas) and a 2D transform (frame px = matrix * layer px),
 * like a Photoshop layer after free transform, but the transform stays editable.
 */
import type { SceneSlice, SmartMeta } from './api'
export type Mat = [number, number, number, number, number, number]
export type Pt = { x: number; y: number }

export type Layer = {
  id: string
  name: string
  visible: boolean
  opacity: number
  matrix: Mat
  canvas: HTMLCanvasElement
  dirty: boolean // pixels changed since the last save
  note?: string // what made it
  smart?: SmartMeta // made from an asset in the asset window: a click reopens it there (a 3D camera, a picture's corners)
  depth?: number // metres from the frame's camera: where the virtual camera stands it as a card (VirtualCamera.tsx)
  scene?: SceneSlice // a slice of the frame's scene layer (scene.ts)
  bounds?: Box | null // cached content bounds, in layer px
}

export type FrameDoc = {
  id: string
  kind: 'frames' | 'assets' // a storyboard frame or a project asset: the same kind of document, different folders
  name: string
  width: number
  height: number
  layers: Layer[] // bottom first
  activeId: string | null
}

export type Box = { x: number; y: number; w: number; h: number }

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0]
export const dom = (m: Mat) => new DOMMatrix(m)
export const toMat = (d: DOMMatrix): Mat => [d.a, d.b, d.c, d.d, d.e, d.f]
export const apply = (m: Mat, p: Pt): Pt => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] })
export const invert = (m: Mat): Mat => toMat(dom(m).inverse())
export const mul = (a: Mat, b: Mat): Mat => toMat(dom(a).multiply(dom(b)))
export const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y]
export const scaleAbout = (sx: number, sy: number, a: Pt): Mat => [sx, 0, 0, sy, a.x - sx * a.x, a.y - sy * a.y]
export const rotateAbout = (ang: number, c: Pt): Mat => {
  const cos = Math.cos(ang), sin = Math.sin(ang)
  return [cos, sin, -sin, cos, c.x - cos * c.x + sin * c.y, c.y - sin * c.x - cos * c.y]
}
/** x' = x + kx*(y - a.y), y' = y + ky*(x - a.x) */
export const skewAbout = (kx: number, ky: number, a: Pt): Mat => [1, ky, kx, 1, -kx * a.y, -ky * a.x]

export const uid = () => Math.random().toString(36).slice(2, 10)

export function newCanvas(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w))
  c.height = Math.max(1, Math.round(h))
  return c
}

export const ctx2d = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: false })!

export function cloneCanvas(src: HTMLCanvasElement) {
  const c = newCanvas(src.width, src.height)
  ctx2d(c).drawImage(src, 0, 0)
  return c
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`Could not load ${url.slice(0, 60)}`))
    img.src = url
  })
}

export function newLayer(name: string, w: number, h: number, fill?: string): Layer {
  const canvas = newCanvas(w, h)
  if (fill) {
    const c = ctx2d(canvas)
    c.fillStyle = fill
    c.fillRect(0, 0, w, h)
  }
  return { id: uid(), name, visible: true, opacity: 1, matrix: [...IDENTITY], canvas, dirty: true }
}

export function cloneLayer(l: Layer): Layer {
  return { ...l, matrix: [...l.matrix], canvas: cloneCanvas(l.canvas) }
}

/** Visible layers (or one layer) drawn in frame space, optionally on a solid background. */
export function composite(doc: FrameDoc, opts: { only?: Layer; background?: string; scale?: number } = {}) {
  const s = opts.scale ?? 1
  const out = newCanvas(doc.width * s, doc.height * s)
  const c = ctx2d(out)
  if (opts.background) {
    c.fillStyle = opts.background
    c.fillRect(0, 0, out.width, out.height)
  }
  c.imageSmoothingQuality = 'high'
  for (const l of opts.only ? [opts.only] : doc.layers) {
    if (!opts.only && !l.visible) continue
    c.save()
    c.setTransform(s, 0, 0, s, 0, 0)
    c.transform(...l.matrix)
    c.globalAlpha = l.opacity
    c.drawImage(l.canvas, 0, 0)
    c.restore()
  }
  return out
}

/** Bounding box of a layer's non-transparent pixels, in layer px (whole canvas if it is empty). */
export function contentBounds(l: Layer): Box {
  if (l.bounds) return l.bounds
  l.bounds = alphaBox(l.canvas) ?? { x: 0, y: 0, w: l.canvas.width, h: l.canvas.height }
  return l.bounds
}

/** Bounding box of a canvas's non-transparent pixels, or null if it has none. */
export function alphaBox(c: HTMLCanvasElement): Box | null {
  const { width: w, height: h } = c
  const data = ctx2d(c).getImageData(0, 0, w, h).data
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

export function alphaAt(l: Layer, p: Pt) {
  const q = apply(invert(l.matrix), p)
  const x = Math.floor(q.x), y = Math.floor(q.y)
  if (x < 0 || y < 0 || x >= l.canvas.width || y >= l.canvas.height) return 0
  return ctx2d(l.canvas).getImageData(x, y, 1, 1).data[3]
}

export function polygonPath(c: CanvasRenderingContext2D, pts: Pt[]) {
  c.beginPath()
  pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)))
  c.closePath()
}

// --- masks for the AI actions (frame-size Float32Array, 0..1) ------------------------------------

function boxBlur(src: Float32Array, w: number, h: number, r: number) {
  if (r < 1) return src
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  const n = 2 * r + 1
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

/** Grow a 0..1 mask by about r px and soften its edge. */
export function growSoft(m: Float32Array, w: number, h: number, r: number) {
  const b = boxBlur(m, w, h, r)
  for (let i = 0; i < b.length; i++) b[i] = Math.min(1, b[i] * 4)
  return boxBlur(b, w, h, Math.max(1, Math.round(r / 2)))
}

/** Where b differs from a, ignoring the slight overall shift an image model leaves everywhere. */
export function changedMask(a: ImageData, b: ImageData, threshold = 40) {
  const { width: w, height: h } = a
  const d = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const k = i * 4
    d[i] = Math.max(Math.abs(a.data[k] - b.data[k]), Math.abs(a.data[k + 1] - b.data[k + 1]), Math.abs(a.data[k + 2] - b.data[k + 2]))
  }
  const s = boxBlur(d, w, h, 2)
  const m = new Float32Array(w * h)
  for (let i = 0; i < m.length; i++) m[i] = s[i] > threshold ? 1 : 0
  // drop specks: keep only where a neighbourhood is mostly changed
  const dense = boxBlur(m, w, h, 3)
  for (let i = 0; i < m.length; i++) m[i] = dense[i] > 0.35 ? 1 : 0
  // the model often redraws other things a little too: keep only the main changed areas
  return growSoft(mainBlobs(m, w, h, 0.15), w, h, 4)
}

/** Binary mask with only the connected areas at least `frac` the size of the largest (and not specks). */
export function mainBlobs(m: Float32Array, w: number, h: number, frac: number) {
  const label = new Int32Array(w * h).fill(-1)
  const sizes: number[] = []
  const stack: number[] = []
  for (let s = 0; s < m.length; s++) {
    if (m[s] < 0.5 || label[s] >= 0) continue
    const id = sizes.length
    let n = 0
    label[s] = id
    stack.push(s)
    while (stack.length) {
      const i = stack.pop()!
      n++
      const x = i % w, y = (i - x) / w
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]
      for (const j of nb) if (j >= 0 && label[j] < 0 && m[j] >= 0.5) { label[j] = id; stack.push(j) }
    }
    sizes.push(n)
  }
  const min = Math.max(frac * Math.max(0, ...sizes), w * h * 0.0004)
  const out = new Float32Array(w * h)
  for (let i = 0; i < out.length; i++) out[i] = label[i] >= 0 && sizes[label[i]] >= min ? 1 : 0
  return out
}

/** Filled shape of a drawing on white paper: everything not reachable from the border through paper.
 *  Small gaps in the outline are closed first. Returned soft-edged, 0..1. */
export function silhouette(img: ImageData, tol = 28) {
  const { width: w, height: h, data } = img
  const ink = new Float32Array(w * h)
  for (let i = 0; i < ink.length; i++) {
    const k = i * 4
    ink[i] = 255 - Math.min(data[k], data[k + 1], data[k + 2]) > tol ? 1 : 0
  }
  const wall = boxBlur(ink, w, h, 2) // close small gaps in the outline
  const outside = new Uint8Array(w * h)
  const stack: number[] = []
  const seed = (i: number) => { if (!outside[i] && wall[i] < 0.08) { outside[i] = 1; stack.push(i) } }
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x) }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1) }
  while (stack.length) {
    const i = stack.pop()!
    const x = i % w, y = (i - x) / w
    if (x > 0) seed(i - 1)
    if (x < w - 1) seed(i + 1)
    if (y > 0) seed(i - w)
    if (y < h - 1) seed(i + w)
  }
  const m = new Float32Array(w * h)
  for (let i = 0; i < m.length; i++) m[i] = outside[i] ? 0 : 1
  return boxBlur(mainBlobs(m, w, h, 0.05), w, h, 1)
}

export function selectionMask(pts: Pt[], w: number, h: number, feather = 3) {
  const c = newCanvas(w, h)
  const x = ctx2d(c)
  x.fillStyle = '#fff'
  polygonPath(x, pts)
  x.fill()
  const data = x.getImageData(0, 0, w, h).data
  const m = new Float32Array(w * h)
  for (let i = 0; i < m.length; i++) m[i] = data[i * 4 + 3] / 255
  return feather ? boxBlur(m, w, h, feather) : m
}

export function alphaMask(img: ImageData) {
  const m = new Float32Array(img.width * img.height)
  for (let i = 0; i < m.length; i++) m[i] = img.data[i * 4 + 3] / 255
  return m
}

export const imageData = (c: HTMLCanvasElement) => ctx2d(c).getImageData(0, 0, c.width, c.height)

/** An image (any size) drawn onto a frame-size canvas. */
export async function toFrameCanvas(url: string, w: number, h: number) {
  const img = await loadImage(url)
  const c = newCanvas(w, h)
  const x = ctx2d(c)
  x.imageSmoothingQuality = 'high'
  x.drawImage(img, 0, 0, w, h)
  return c
}
