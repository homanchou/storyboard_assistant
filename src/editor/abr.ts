/**
 * Reading Photoshop brush files (.abr) into brush tips: a greyscale shape (255 = full paint) and its spacing.
 *
 *   versions 1 and 2 (Photoshop up to 6): a list of brushes, each either computed (round: diameter, roundness,
 *     angle, hardness — drawn here) or sampled (an image); version 2 adds the brush's name.
 *   versions 6 to 10 (Photoshop 7 and later): tagged '8BIM' sections. 'samp' holds the sampled images, each
 *     with a key; 'desc' is an action descriptor with the brush presets in order: name, the tip ('sampledData'
 *     is the key of its image, or a computed round tip), diameter, angle, roundness, spacing, and the jitter of
 *     the tip dynamics. Patterns, textures, dual brushes and the other dynamics are ignored.
 * The layout follows GIMP's and Krita's .abr readers; the descriptor is Photoshop's documented action
 * descriptor format.
 */

export type AbrBrush = {
  name: string
  width: number
  height: number
  /** greyscale, row by row: 0 = no paint, 255 = full paint */
  data: Uint8Array
  /** distance between dabs, as a fraction of the diameter */
  spacing: number
  /** the preset's size in px, when the file has one (the sample's own size otherwise) */
  diameter?: number
  /** degrees, counter-clockwise as in Photoshop */
  angle?: number
  /** 0..1 */
  sizeJitter?: number
  /** 0..1 of a full turn */
  angleJitter?: number
  computed?: boolean
}
export type AbrFile = { version: number; subversion?: number; brushes: AbrBrush[] }

const MAX_COMPUTED = 512

class Reader {
  b: Uint8Array
  v: DataView
  p = 0
  constructor(b: Uint8Array, p = 0) {
    this.b = b
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength)
    this.p = p
  }
  get left() { return this.b.length - this.p }
  need(n: number) { if (n < 0 || this.p + n > this.b.length) throw new Error('The brush file ends early (damaged or not an .abr)') }
  u8() { this.need(1); return this.b[this.p++] }
  i8() { const v = this.u8(); return v > 127 ? v - 256 : v }
  u16() { this.need(2); const v = this.v.getUint16(this.p); this.p += 2; return v }
  i16() { this.need(2); const v = this.v.getInt16(this.p); this.p += 2; return v }
  u32() { this.need(4); const v = this.v.getUint32(this.p); this.p += 4; return v }
  i32() { this.need(4); const v = this.v.getInt32(this.p); this.p += 4; return v }
  f64() { this.need(8); const v = this.v.getFloat64(this.p); this.p += 8; return v }
  bytes(n: number) { this.need(n); const v = this.b.subarray(this.p, this.p + n); this.p += n; return v }
  ascii(n: number) { return String.fromCharCode(...this.bytes(n)) }
  /** u32 length (in characters), then UTF-16 big-endian characters; the trailing NUL is dropped */
  ucs2() {
    const n = this.u32()
    this.need(n * 2)
    let s = ''
    for (let i = 0; i < n; i++) s += String.fromCharCode(this.u16())
    return s.replace(/\0+$/, '')
  }
  pascal() { return this.ascii(this.u8()) }
  /** a descriptor key or class id: u32 length, or 0 for a 4-character id */
  id() { const n = this.u32(); return this.ascii(n || 4) }
}

/** PackBits rows: `rows` byte counts (u16), then each row compressed to `rowBytes` bytes. */
function unpackRows(r: Reader, rows: number, rowBytes: number) {
  const counts = Array.from({ length: rows }, () => r.u16())
  const out = new Uint8Array(rows * rowBytes)
  for (let y = 0; y < rows; y++) {
    const end = r.p + counts[y]
    let o = y * rowBytes
    const rowEnd = o + rowBytes
    while (r.p < end && o < rowEnd) {
      const n = r.i8()
      if (n >= 0) {
        const run = r.bytes(Math.min(n + 1, end - r.p))
        out.set(run.subarray(0, rowEnd - o), o)
        o += run.length
      } else if (n !== -128) {
        const v = r.u8()
        const k = Math.min(1 - n, rowEnd - o)
        out.fill(v, o, o + k)
        o += k
      }
    }
    r.p = end
  }
  return out
}

/** The image of a sampled brush: bounds, depth, compression, pixels. */
function readSample(r: Reader) {
  const top = r.i32(), left = r.i32(), bottom = r.i32(), right = r.i32()
  const depth = r.u16()
  const compressed = r.u8() !== 0
  const width = right - left, height = bottom - top
  if (width <= 0 || height <= 0 || width > 10000 || height > 10000) throw new Error(`A brush has an odd size (${width}×${height})`)
  if (depth !== 8 && depth !== 16) throw new Error(`A brush has ${depth}-bit pixels, which are not supported`)
  const bpp = depth / 8
  const raw = compressed ? unpackRows(r, height, width * bpp) : r.bytes(width * height * bpp)
  let data: Uint8Array
  if (bpp === 1) data = raw.slice()
  else { data = new Uint8Array(width * height); for (let i = 0; i < data.length; i++) data[i] = raw[i * 2] } // high byte
  return { width, height, data }
}

/** A computed (round) tip drawn as a sample: diameter px, roundness 0..1 (height / width), hardness 0..1. */
export function computedTip(diameter: number, roundness: number, hardness: number) {
  const w = Math.max(1, Math.min(MAX_COMPUTED, Math.round(diameter)))
  const h = Math.max(1, Math.round(w * Math.max(0.01, Math.min(1, roundness))))
  const data = new Uint8Array(w * h)
  const hard = Math.max(0, Math.min(0.999, hardness))
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - w / 2) / (w / 2), dy = (y + 0.5 - h / 2) / (h / 2)
      const d = Math.hypot(dx, dy)
      // full inside the hard core, then a smooth fall-off to the edge; 1px of anti-aliasing for hard tips
      const aa = 1 / Math.max(1, w / 2)
      let a = d <= hard ? 1 : d >= 1 ? 0 : 1 - (d - hard) / (1 - hard)
      if (hard > 0.95) a = Math.max(0, Math.min(1, (1 - d) / aa))
      data[y * w + x] = Math.round(255 * a * a * (3 - 2 * a))
    }
  }
  return { width: w, height: h, data }
}

// --- versions 1 and 2 ------------------------------------------------------------------------------------
function parseV12(r: Reader, version: number): AbrFile {
  const count = r.u16()
  const brushes: AbrBrush[] = []
  for (let i = 0; i < count && r.left >= 6; i++) {
    const type = r.u16()
    const size = r.u32()
    const next = r.p + size
    try {
      if (type === 1) {
        r.u32() // misc
        const spacing = r.u16(), diameter = r.u16(), roundness = r.u16(), angle = r.i16(), hardness = r.u16()
        brushes.push({
          name: `Round ${diameter}`, ...computedTip(diameter, roundness / 100, hardness / 100),
          spacing: (spacing || 25) / 100, diameter, angle, computed: true,
        })
      } else if (type === 2) {
        r.u32() // misc
        const spacing = r.u16()
        const name = version === 2 ? r.ucs2() : ''
        r.u8() // anti-aliasing
        r.bytes(8) // bounds as shorts (repeated as longs below)
        brushes.push({ name: name || `Brush ${i + 1}`, ...readSample(r), spacing: (spacing || 25) / 100 })
      }
    } catch (e) {
      if (!brushes.length && i === count - 1) throw e
    }
    r.p = next
  }
  return { version, brushes }
}

// --- versions 6 to 10 ------------------------------------------------------------------------------------
type DescValue = number | string | boolean | DescValue[] | Desc | { unit: string; value: number } | { type: string; value: string } | Uint8Array | null
type Desc = { _class: string; [key: string]: DescValue }

function descriptor(r: Reader): Desc {
  r.ucs2() // the class's display name
  const out: Desc = { _class: r.id() }
  const n = r.u32()
  for (let i = 0; i < n; i++) {
    const key = r.id()
    out[key] = descValue(r, r.ascii(4))
  }
  return out
}

function descValue(r: Reader, type: string): DescValue {
  switch (type) {
    case 'Objc': case 'GlbO': return descriptor(r)
    case 'VlLs': { const n = r.u32(); return Array.from({ length: n }, () => descValue(r, r.ascii(4))) }
    case 'doub': return r.f64()
    case 'UntF': { const unit = r.ascii(4); return { unit, value: r.f64() } }
    case 'UnFl': { const unit = r.ascii(4); const n = r.u32(); r.bytes(8 * n); return { unit, value: NaN } }
    case 'TEXT': return r.ucs2()
    case 'enum': return { type: r.id(), value: r.id() }
    case 'long': return r.i32()
    case 'comp': { const hi = r.i32(), lo = r.u32(); return hi * 2 ** 32 + lo }
    case 'bool': return r.u8() !== 0
    case 'type': case 'GlbC': r.ucs2(); return r.id()
    case 'alis': case 'Pth ': r.bytes(r.u32()); return null
    case 'tdta': return r.bytes(r.u32())
    case 'obj ': {
      const n = r.u32()
      for (let i = 0; i < n; i++) {
        const t = r.ascii(4)
        if (t === 'prop') { r.ucs2(); r.id(); r.id() }
        else if (t === 'Clss') { r.ucs2(); r.id() }
        else if (t === 'Enmr') { r.ucs2(); r.id(); r.id(); r.id() }
        else if (t === 'rele') { r.ucs2(); r.id(); r.u32() }
        else if (t === 'Idnt' || t === 'indx') r.u32()
        else if (t === 'name') { r.ucs2(); r.id(); r.ucs2() }
        else throw new Error(`Unknown reference type ${t}`)
      }
      return null
    }
    default: throw new Error(`Unknown descriptor type '${type}'`)
  }
}

const num = (v: DescValue | undefined): number | undefined => {
  if (typeof v === 'number') return v
  const u = v && typeof v === 'object' && 'unit' in v ? (v as { value: unknown }).value : undefined
  return typeof u === 'number' && Number.isFinite(u) ? u : undefined
}
const obj = (v: DescValue | undefined) => (v && typeof v === 'object' && '_class' in v ? (v as Desc) : undefined)
const keyOf = (s: string) => s.replace(/\0/g, '').replace(/^\$/, '').trim().toLowerCase()

type Sample = { key: string; width: number; height: number; data: Uint8Array }

function readSamp(r: Reader, end: number, subversion: number) {
  const out: Sample[] = []
  while (end - r.p > 4) {
    const len = r.u32()
    const start = r.p
    const next = start + Math.ceil(len / 4) * 4
    if (!len || next > end + 3) break
    try {
      const key = r.pascal()
      r.p = start + (subversion === 1 ? 47 : 301) // the key, then fields of unknown use
      out.push({ key: keyOf(key), ...readSample(r) })
    } catch { /* skip a brush we cannot read */ }
    r.p = Math.min(next, end)
  }
  return out
}

function parseV6(r: Reader, version: number): AbrFile {
  const subversion = r.u16()
  let samples: Sample[] = []
  let desc: Desc | null = null
  while (r.left >= 12) {
    const sig = r.ascii(4)
    if (sig !== '8BIM') {
      // sections are normally back to back; tolerate padding to 4 bytes
      const at = indexOf8BIM(r.b, r.p - 4)
      if (at < 0) break
      r.p = at
      continue
    }
    const tag = r.ascii(4)
    const size = r.u32()
    const start = r.p
    const end = Math.min(r.b.length, start + size)
    if (tag === 'samp') samples = readSamp(r, end, subversion)
    else if (tag === 'desc') {
      try { r.p = start; r.u32(); desc = descriptor(r) } catch { desc = null } // u32 descriptor version (16)
    }
    r.p = end
  }
  if (!samples.length && !desc) throw new Error('No brushes found in this file')

  const brushes: AbrBrush[] = []
  const used = new Set<Sample>()
  const presets = desc && Array.isArray(desc['Brsh']) ? (desc['Brsh'] as DescValue[]).map(obj).filter((o): o is Desc => !!o) : []
  // presets name their sample by key; old files may not, so fall back to the order of the samples
  let order = 0
  for (const p of presets) {
    const tip = obj(p['Brsh'])
    if (!tip) continue
    const dyn = p['useTipDynamics'] === true
    const common = {
      name: typeof p['Nm  '] === 'string' && p['Nm  '] ? (p['Nm  '] as string) : `Brush ${brushes.length + 1}`,
      spacing: (num(tip['Spcn']) ?? 25) / 100,
      angle: num(tip['Angl']) ?? 0,
      sizeJitter: dyn ? (num(obj(p['szVr'])?.['jitter']) ?? 0) / 100 : 0,
      angleJitter: dyn ? (num(obj(p['angleDynamics'])?.['jitter']) ?? 0) / 100 : 0,
    }
    const diameter = num(tip['Dmtr'])
    if (tip._class === 'computedBrush') {
      const d = diameter ?? 30
      brushes.push({ ...common, ...computedTip(d, (num(tip['Rndn']) ?? 100) / 100, (num(tip['Hrdn']) ?? 100) / 100), diameter: d, computed: true })
      continue
    }
    const key = typeof tip['sampledData'] === 'string' ? keyOf(tip['sampledData'] as string) : ''
    let s = key ? samples.find((x) => x.key === key) : undefined
    if (!s && !key) { while (order < samples.length && used.has(samples[order])) order++; s = samples[order] }
    if (!s) continue
    used.add(s)
    brushes.push({ ...common, width: s.width, height: s.height, data: s.data, diameter: diameter ?? Math.max(s.width, s.height) })
  }
  for (const s of samples) {
    if (used.has(s)) continue
    brushes.push({ name: `Brush ${brushes.length + 1}`, width: s.width, height: s.height, data: s.data, spacing: 0.25 })
  }
  if (!brushes.length) throw new Error('No brushes found in this file (only computed or unsupported brushes?)')
  return { version, subversion, brushes }
}

function indexOf8BIM(b: Uint8Array, from: number) {
  for (let i = Math.max(0, from); i + 4 <= b.length; i++) if (b[i] === 0x38 && b[i + 1] === 0x42 && b[i + 2] === 0x49 && b[i + 3] === 0x4d) return i
  return -1
}

/** Brushes in an .abr file. Throws with a message for the person when the file cannot be read. */
export function parseAbr(input: ArrayBuffer | Uint8Array): AbrFile {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (b.length < 4) throw new Error('This is not a Photoshop brush file')
  const r = new Reader(b)
  const version = r.u16()
  if (version === 1 || version === 2) return parseV12(r, version)
  if (version >= 6 && version <= 10) return parseV6(r, version)
  throw new Error(`Photoshop brush files of version ${version} are not supported (versions 1, 2 and 6–10 are)`)
}
