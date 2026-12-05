/**
 * Filters and adjustments on a layer's pixels (Image > Filters…): plain functions over RGBA bytes, so they run the
 * same in the filter worker (filters.worker.ts) and, if a worker cannot start, on the page.
 *
 * Blur and sharpen work on premultiplied colour, so a cut-out layer's transparent surroundings do not bleed a dark
 * fringe into its edges.
 */

export type FilterKind = 'blur' | 'radial' | 'sharpen' | 'hsl' | 'desaturate' | 'levels' | 'edges'
export type Params = Record<string, number> // a checkbox is 0 or 1

export type Control = {
  key: string; label: string; def: number
  min?: number; max?: number; step?: number; unit?: string
  check?: boolean // a checkbox instead of a slider
  px?: boolean // a length in the layer's pixels (scaled down with the preview)
  when?: (p: Params) => boolean // only shown when this holds
  hidden?: boolean // set another way (the radial blur's centre: a click on the preview)
  title?: string
}

export const FILTERS: { kind: FilterKind; label: string; hint: string; controls: Control[] }[] = [
  { kind: 'blur', label: 'Gaussian blur', hint: 'Softens the layer evenly.', controls: [
    { key: 'radius', label: 'Radius', def: 0, min: 0, max: 100, step: 0.5, unit: 'px', px: true },
  ] },
  { kind: 'radial', label: 'Radial blur (spin / zoom)', hint: 'Blurs round a centre, as Photoshop’s Radial Blur: Spin smears along circles round it (a wheel, a twirl), Zoom along lines out from it (rushing in). Use either or both. Click the picture to put the centre.', controls: [
    { key: 'spin', label: 'Spin', def: 0, min: 0, max: 90, unit: '°', title: 'How far round the centre each point is smeared (Photoshop’s Spin)' },
    { key: 'zoom', label: 'Zoom', def: 0, min: 0, max: 100, unit: '%', title: 'How far in and out from the centre each point is smeared (Photoshop’s Zoom)' },
    { key: 'cx', label: 'Centre across', def: -1, hidden: true }, // (frame: 0..1; -1: the selection's middle, else the frame's)
    { key: 'cy', label: 'Centre down', def: -1, hidden: true },
  ] },
  { kind: 'sharpen', label: 'Sharpen (unsharp mask)', hint: 'Crisper edges: each pixel pushed away from its blurred surroundings.', controls: [
    { key: 'amount', label: 'Amount', def: 0, min: 0, max: 500, unit: '%' },
    { key: 'radius', label: 'Radius', def: 2, min: 0.5, max: 50, step: 0.5, unit: 'px', px: true },
    { key: 'threshold', label: 'Threshold', def: 0, min: 0, max: 64, title: 'Leave differences smaller than this alone (keeps flat areas and paper grain smooth)' },
  ] },
  { kind: 'hsl', label: 'Hue / Saturation / Lightness', hint: 'Shift the colours round the colour wheel, and make them richer or greyer, lighter or darker.', controls: [
    { key: 'hue', label: 'Hue', def: 0, min: -180, max: 180, unit: '°' },
    { key: 'sat', label: 'Saturation', def: 0, min: -100, max: 100 },
    { key: 'light', label: 'Lightness', def: 0, min: -100, max: 100 },
  ] },
  { kind: 'desaturate', label: 'Desaturate', hint: 'Grey, by each colour\'s brightness.', controls: [
    { key: 'amount', label: 'Amount', def: 0, min: 0, max: 100, unit: '%' },
  ] },
  { kind: 'levels', label: 'Brightness / Contrast', hint: 'Lighter or darker; more or less contrast.', controls: [
    { key: 'brightness', label: 'Brightness', def: 0, min: -100, max: 100 },
    { key: 'contrast', label: 'Contrast', def: 0, min: -100, max: 100 },
  ] },
  { kind: 'edges', label: 'Find edges', hint: 'The picture\'s outlines as lines (Sobel): a start for tracing, or a hand-drawn look.', controls: [
    { key: 'strength', label: 'Line strength', def: 0, min: 0, max: 1000, unit: '%', title: 'How dark (or bright) a line gets for the same edge' },
    { key: 'smooth', label: 'Smoothing', def: 1, min: 0, max: 8, step: 0.5, unit: 'px', px: true, title: 'Blur before finding edges: fewer, softer lines from noise and texture' },
    { key: 'clean', label: 'Clean up', def: 8, min: 0, max: 60, unit: '%', title: 'Drop the faintest lines' },
    { key: 'invert', label: 'Dark lines on white (hand drawn)', def: 1, check: true },
    { key: 'lines', label: 'Lines only (transparent paper)', def: 0, check: true,
      title: 'Only the lines, on a transparent layer: put it over the picture or another layer' },
  ] },
]

export const filterLabel = (k: FilterKind) => FILTERS.find((f) => f.kind === k)!.label
export const defaults = (k: FilterKind): Params =>
  Object.fromEntries(FILTERS.find((f) => f.kind === k)!.controls.map((c) => [c.key, c.def]))
/** Do these settings change anything? */
export function changes(k: FilterKind, p: Params) {
  switch (k) {
    case 'blur': return p.radius > 0
    case 'radial': return p.spin > 0 || p.zoom > 0
    case 'sharpen': return p.amount > 0
    case 'hsl': return !!(p.hue || p.sat || p.light)
    case 'desaturate': return p.amount > 0
    case 'levels': return !!(p.brightness || p.contrast)
    case 'edges': return p.strength > 0
  }
}
/** A short description for undo and the status line: "Gaussian blur 4 px". */
export function describe(k: FilterKind, p: Params) {
  switch (k) {
    case 'blur': return `Gaussian blur ${p.radius} px`
    case 'radial': return `Radial blur${p.spin ? `, spin ${p.spin}°` : ''}${p.zoom ? `, zoom ${p.zoom}%` : ''}`
    case 'sharpen': return `Sharpen ${p.amount}%, ${p.radius} px`
    case 'hsl': return `Hue ${p.hue}°, saturation ${p.sat}, lightness ${p.light}`
    case 'desaturate': return `Desaturate${p.amount < 100 ? ` ${p.amount}%` : ''}`
    case 'levels': return `Brightness ${p.brightness}, contrast ${p.contrast}`
    case 'edges': return `Find edges${p.lines ? ' (lines only)' : ''}`
  }
}

/** The filtered pixels (a new array; `data` is left as it was). */
export function runFilter(kind: FilterKind, data: Uint8ClampedArray, w: number, h: number, p: Params): Uint8ClampedArray {
  switch (kind) {
    case 'blur': return blur(data, w, h, p.radius)
    case 'radial': return radial(data, w, h, p.spin, p.zoom, p.px, p.py)
    case 'sharpen': return sharpen(data, w, h, p.amount / 100, p.radius, p.threshold)
    case 'hsl': return hsl(data, p.hue, p.sat / 100, p.light / 100)
    case 'desaturate': return desaturate(data, p.amount / 100)
    case 'levels': return levels(data, p.brightness / 100, p.contrast / 100)
    case 'edges': return edges(data, w, h, p)
  }
}

// --- Gaussian blur: three box blurs (close to a true Gaussian, and the same speed at any radius) ---------------------

function boxSizes(sigma: number, n = 3) {
  const ideal = Math.sqrt((12 * sigma * sigma) / n + 1)
  let wl = Math.floor(ideal)
  if (wl % 2 === 0) wl--
  const wu = wl + 2
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4))
  return Array.from({ length: n }, (_, i) => ((i < m ? wl : wu) - 1) / 2)
}

/** One box pass along rows (stride 1) or columns (stride w), edges clamped. */
function boxPass(src: Float32Array, dst: Float32Array, w: number, h: number, r: number, vertical: boolean) {
  const len = vertical ? h : w, lines = vertical ? w : h
  const step = vertical ? w : 1, next = vertical ? 1 : w
  const inv = 1 / (2 * r + 1)
  const last = len - 1
  for (let line = 0; line < lines; line++) {
    const base = line * next
    const first = src[base]
    let acc = (r + 1) * first
    for (let i = 0; i < r; i++) acc += src[base + Math.min(i, last) * step]
    for (let i = 0; i < len; i++) {
      acc += src[base + Math.min(i + r, last) * step] - src[base + Math.max(i - r - 1, 0) * step]
      dst[base + i * step] = acc * inv
    }
  }
}

/** A Gaussian blur of one plane, in place. */
function gaussPlane(plane: Float32Array, w: number, h: number, sigma: number, tmp = new Float32Array(plane.length)) {
  if (sigma < 0.3) return plane
  for (const r of boxSizes(sigma)) {
    if (r < 1) continue
    boxPass(plane, tmp, w, h, r, false)
    boxPass(tmp, plane, w, h, r, true)
  }
  return plane
}

/** Premultiplied planes: r·a, g·a, b·a, a (0–255). */
function planes(data: Uint8ClampedArray, n: number) {
  const out = [0, 1, 2, 3].map(() => new Float32Array(n))
  for (let i = 0; i < n; i++) {
    const k = i * 4, a = data[k + 3] / 255
    out[0][i] = data[k] * a
    out[1][i] = data[k + 1] * a
    out[2][i] = data[k + 2] * a
    out[3][i] = data[k + 3]
  }
  return out
}

function blur(data: Uint8ClampedArray, w: number, h: number, radius: number) {
  const n = w * h
  const ps = planes(data, n)
  const tmp = new Float32Array(n)
  for (const p of ps) gaussPlane(p, w, h, radius, tmp)
  const out = new Uint8ClampedArray(data.length)
  for (let i = 0; i < n; i++) {
    const k = i * 4, a = ps[3][i]
    if (a <= 0.01) continue
    const s = 255 / a
    out[k] = ps[0][i] * s
    out[k + 1] = ps[1][i] * s
    out[k + 2] = ps[2][i] * s
    out[k + 3] = a
  }
  return out
}

// --- radial blur: each pixel the average of the picture along its circle round the centre (spin) and its line out from
// it (zoom), both at once when both are set; bilinear samples, more of them the longer the path (up to RADIAL_MAX)
const RADIAL_MAX = 96
/** spin: degrees round; zoom: % in and out; (cx, cy): the centre, in these pixels. */
export function radial(data: Uint8ClampedArray, w: number, h: number, spin: number, zoom: number, cx: number, cy: number) {
  const n = w * h, ps = planes(data, n)
  const out = new Uint8ClampedArray(data.length)
  const a = (spin * Math.PI) / 180, z = zoom / 100
  const tables = new Map<number, { c: Float64Array; s: Float64Array; k: Float64Array }>()
  const table = (m: number) => {
    let t = tables.get(m)
    if (!t) {
      t = { c: new Float64Array(m), s: new Float64Array(m), k: new Float64Array(m) }
      for (let i = 0; i < m; i++) { const u = m > 1 ? i / (m - 1) - 0.5 : 0; t.c[i] = Math.cos(u * a); t.s[i] = Math.sin(u * a); t.k[i] = 1 + u * z }
      tables.set(m, t)
    }
    return t
  }
  const [P0, P1, P2, P3] = ps, W1 = w - 1, H1 = h - 1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 4
      const dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy)
      const m = Math.min(RADIAL_MAX, Math.ceil((r * (a + z)) / 1.2))
      if (m < 2) { out[o] = data[o]; out[o + 1] = data[o + 1]; out[o + 2] = data[o + 2]; out[o + 3] = data[o + 3]; continue }
      const t = table(m)
      let r0 = 0, g0 = 0, b0 = 0, a0 = 0
      for (let j = 0; j < m; j++) {
        const k = t.k[j]
        let sx = cx + (dx * t.c[j] - dy * t.s[j]) * k, sy = cy + (dx * t.s[j] + dy * t.c[j]) * k
        sx = sx < 0 ? 0 : sx > W1 ? W1 : sx
        sy = sy < 0 ? 0 : sy > H1 ? H1 : sy
        const x0 = sx | 0, y0 = sy | 0, x1 = x0 < W1 ? x0 + 1 : x0, y1 = y0 < H1 ? y0 + 1 : y0
        const fx = sx - x0, fy = sy - y0
        const i00 = y0 * w + x0, i10 = y0 * w + x1, i01 = y1 * w + x0, i11 = y1 * w + x1
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy
        r0 += P0[i00] * w00 + P0[i10] * w10 + P0[i01] * w01 + P0[i11] * w11
        g0 += P1[i00] * w00 + P1[i10] * w10 + P1[i01] * w01 + P1[i11] * w11
        b0 += P2[i00] * w00 + P2[i10] * w10 + P2[i01] * w01 + P2[i11] * w11
        a0 += P3[i00] * w00 + P3[i10] * w10 + P3[i01] * w01 + P3[i11] * w11
      }
      const al = a0 / m
      if (al <= 0.01) continue
      const s = 255 / al / m
      out[o] = r0 * s; out[o + 1] = g0 * s; out[o + 2] = b0 * s; out[o + 3] = al
    }
  }
  return out
}

function sharpen(data: Uint8ClampedArray, w: number, h: number, amount: number, radius: number, threshold: number) {
  const n = w * h
  const orig = planes(data, n)
  const blurred = orig.slice(0, 3).map((p) => Float32Array.from(p))
  const tmp = new Float32Array(n)
  for (const p of blurred) gaussPlane(p, w, h, radius, tmp)
  const out = new Uint8ClampedArray(data.length)
  for (let i = 0; i < n; i++) {
    const k = i * 4, a = orig[3][i]
    out[k + 3] = data[k + 3]
    if (a <= 0.01) continue
    for (let c = 0; c < 3; c++) {
      const d = orig[c][i] - blurred[c][i]
      const v = Math.abs(d) < threshold ? orig[c][i] : orig[c][i] + amount * d
      out[k + c] = (Math.min(a, Math.max(0, v)) * 255) / a
    }
  }
  return out
}

// --- colour -------------------------------------------------------------------------------------------------------

function hsl(data: Uint8ClampedArray, hue: number, sat: number, light: number) {
  const out = new Uint8ClampedArray(data.length)
  const dh = hue / 360
  for (let k = 0; k < data.length; k += 4) {
    out[k + 3] = data[k + 3]
    const r = data[k] / 255, g = data[k + 1] / 255, b = data[k + 2] / 255
    const max = Math.max(r, g, b), min = Math.min(r, g, b)
    let l = (max + min) / 2, s = 0, hh = 0
    const d = max - min
    if (d > 1e-6) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
      hh = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
      hh /= 6
    }
    hh = (hh + dh + 1) % 1
    s = Math.min(1, Math.max(0, sat < 0 ? s * (1 + sat) : s + (1 - s) * sat * s * 2))
    l = light < 0 ? l * (1 + light) : l + (1 - l) * light
    if (s === 0) { out[k] = out[k + 1] = out[k + 2] = l * 255; continue }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q
    out[k] = hue2rgb(p, q, hh + 1 / 3) * 255
    out[k + 1] = hue2rgb(p, q, hh) * 255
    out[k + 2] = hue2rgb(p, q, hh - 1 / 3) * 255
  }
  return out
}
function hue2rgb(p: number, q: number, t: number) {
  if (t < 0) t += 1
  if (t > 1) t -= 1
  if (t < 1 / 6) return p + (q - p) * 6 * t
  if (t < 1 / 2) return q
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
  return p
}

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b

function desaturate(data: Uint8ClampedArray, amount: number) {
  const out = new Uint8ClampedArray(data.length)
  for (let k = 0; k < data.length; k += 4) {
    const y = luma(data[k], data[k + 1], data[k + 2])
    for (let c = 0; c < 3; c++) out[k + c] = data[k + c] + (y - data[k + c]) * amount
    out[k + 3] = data[k + 3]
  }
  return out
}

/** As the CSS filters brightness(1 + b) contrast(1 + c) (what Image > Brightness / Contrast does). */
function levels(data: Uint8ClampedArray, b: number, c: number) {
  const lut = new Uint8ClampedArray(256)
  for (let v = 0; v < 256; v++) lut[v] = ((v / 255) * (1 + b) - 0.5) * (1 + c) * 255 + 127.5
  const out = new Uint8ClampedArray(data.length)
  for (let k = 0; k < data.length; k += 4) {
    out[k] = lut[data[k]]
    out[k + 1] = lut[data[k + 1]]
    out[k + 2] = lut[data[k + 2]]
    out[k + 3] = data[k + 3]
  }
  return out
}

// --- find edges -----------------------------------------------------------------------------------------------------

/** Sobel on each colour channel of the layer as it looks on white paper (the strongest of the three, so an edge
 *  between two colours of the same brightness still shows). */
function edges(data: Uint8ClampedArray, w: number, h: number, p: Params) {
  const n = w * h
  const ch = [0, 1, 2].map(() => new Float32Array(n))
  for (let i = 0; i < n; i++) {
    const k = i * 4, a = data[k + 3] / 255
    for (let c = 0; c < 3; c++) ch[c][i] = data[k + c] * a + 255 * (1 - a)
  }
  const tmp = new Float32Array(n)
  for (const y of ch) gaussPlane(y, w, h, p.smooth, tmp)
  const gain = p.strength / 100 / 1020 // 1020: the strongest Sobel response on 0–255
  const clean = p.clean / 100
  const out = new Uint8ClampedArray(data.length)
  for (let yy = 0; yy < h; yy++) {
    const up = (yy > 0 ? yy - 1 : 0) * w, mid = yy * w, dn = (yy < h - 1 ? yy + 1 : yy) * w
    for (let x = 0; x < w; x++) {
      const l = x > 0 ? x - 1 : 0, r = x < w - 1 ? x + 1 : x
      let m2 = 0
      for (const y of ch) {
        const gx = y[up + r] + 2 * y[mid + r] + y[dn + r] - y[up + l] - 2 * y[mid + l] - y[dn + l]
        const gy = y[dn + l] + 2 * y[dn + x] + y[dn + r] - y[up + l] - 2 * y[up + x] - y[up + r]
        m2 = Math.max(m2, gx * gx + gy * gy)
      }
      let e = Math.min(1, Math.sqrt(m2) * gain)
      e = clean >= 1 ? 0 : Math.max(0, e - clean) / (1 - clean)
      const k = (mid + x) * 4
      if (p.lines) { // ink only: black (or white) lines, the rest transparent
        out[k] = out[k + 1] = out[k + 2] = p.invert ? 0 : 255
        out[k + 3] = e * 255
      } else {
        out[k] = out[k + 1] = out[k + 2] = (p.invert ? 1 - e : e) * 255
        out[k + 3] = data[k + 3]
      }
    }
  }
  return out
}
