/**
 * Writes small Photoshop brush files (.abr) with made-up brushes, to test the reader (abr.ts) without using
 * anyone's brush files. Not used by the app itself. The layout is the one abr.ts reads (see there).
 */

export type TestBrush = { name: string; width: number; height: number; data: Uint8Array; spacing: number; diameter?: number; sizeJitter?: number; angleJitter?: number }

class Writer {
  parts: number[] = []
  u8(v: number) { this.parts.push(v & 255) }
  u16(v: number) { this.u8(v >> 8); this.u8(v) }
  u32(v: number) { this.u16(v >>> 16); this.u16(v & 0xffff) }
  i32(v: number) { this.u32(v >>> 0) }
  f64(v: number) { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, v); for (let i = 0; i < 8; i++) this.u8(b.getUint8(i)) }
  ascii(s: string) { for (const c of s) this.u8(c.charCodeAt(0)) }
  bytes(b: ArrayLike<number>) { for (let i = 0; i < b.length; i++) this.u8(b[i]) }
  ucs2(s: string) { this.u32(s.length + 1); for (const c of s) this.u16(c.charCodeAt(0)); this.u16(0) }
  id(s: string) { if (s.length === 4) { this.u32(0); this.ascii(s) } else { this.u32(s.length); this.ascii(s) } }
  get length() { return this.parts.length }
  out() { return new Uint8Array(this.parts) }
}

function packRow(row: Uint8Array) {
  const out: number[] = []
  let i = 0
  while (i < row.length) {
    let run = 1
    while (i + run < row.length && run < 128 && row[i + run] === row[i]) run++
    if (run > 2) { out.push(257 - run, row[i]); i += run; continue }
    let lit = 1
    while (i + lit < row.length && lit < 128 && !(i + lit + 2 < row.length && row[i + lit] === row[i + lit + 1] && row[i + lit] === row[i + lit + 2])) lit++
    out.push(lit - 1, ...row.subarray(i, i + lit))
    i += lit
  }
  return out
}

function sampleBody(w: Writer, b: TestBrush, rle: boolean) {
  w.i32(0); w.i32(0); w.i32(b.height); w.i32(b.width)
  w.u16(8)
  w.u8(rle ? 1 : 0)
  if (!rle) return w.bytes(b.data)
  const rows = Array.from({ length: b.height }, (_, y) => packRow(b.data.subarray(y * b.width, (y + 1) * b.width)))
  for (const r of rows) w.u16(r.length)
  for (const r of rows) w.bytes(r)
}

const uuid = (i: number) => `$${(i + 1).toString(16).padStart(8, '0')}-1111-2222-3333-444455556666`

/** Version 6 (subversion 2, as Photoshop 7–CS writes; or 1), with a 'samp' and a 'desc' section, plus a
 *  computed round preset and an empty 'patt' section to skip. Every other sample is RLE compressed. */
export function writeAbrV6(brushes: TestBrush[], { subversion = 2, version = 6 } = {}) {
  const w = new Writer()
  w.u16(version); w.u16(subversion)
  // samp
  const samp = new Writer()
  brushes.forEach((b, i) => {
    const body = new Writer()
    const key = uuid(i)
    body.u8(key.length); body.ascii(key)
    while (body.length < (subversion === 1 ? 47 : 301)) body.u8(0)
    sampleBody(body, b, i % 2 === 1)
    samp.u32(body.length)
    samp.bytes(body.out())
    while (samp.length % 4) samp.u8(0)
  })
  w.ascii('8BIM'); w.ascii('samp'); w.u32(samp.length); w.bytes(samp.out())
  w.ascii('8BIM'); w.ascii('patt'); w.u32(0)
  // desc
  const d = new Writer()
  d.u32(16)
  d.ucs2(''); d.id('null'); d.u32(1)
  d.id('Brsh'); d.ascii('VlLs'); d.u32(brushes.length + 1)
  const unit = (key: string, u: string, v: number) => { d.id(key); d.ascii('UntF'); d.ascii(u); d.f64(v) }
  brushes.forEach((b, i) => {
    d.ascii('Objc'); d.ucs2(''); d.id('brushPreset'); d.u32(5)
    d.id('Nm  '); d.ascii('TEXT'); d.ucs2(b.name)
    d.id('Brsh'); d.ascii('Objc'); d.ucs2(''); d.id('sampledBrush'); d.u32(6)
    unit('Dmtr', '#Pxl', b.diameter ?? Math.max(b.width, b.height))
    unit('Angl', '#Ang', 0)
    unit('Rndn', '#Prc', 100)
    unit('Spcn', '#Prc', b.spacing * 100)
    d.id('Intr'); d.ascii('bool'); d.u8(1)
    d.id('sampledData'); d.ascii('TEXT'); d.ucs2(uuid(i))
    d.id('useTipDynamics'); d.ascii('bool'); d.u8(1)
    d.id('szVr'); d.ascii('Objc'); d.ucs2(''); d.id('brVr'); d.u32(2)
    d.id('bVTy'); d.ascii('long'); d.i32(0)
    unit('jitter', '#Prc', (b.sizeJitter ?? 0) * 100)
    d.id('angleDynamics'); d.ascii('Objc'); d.ucs2(''); d.id('brVr'); d.u32(1)
    unit('jitter', '#Prc', (b.angleJitter ?? 0) * 100)
  })
  d.ascii('Objc'); d.ucs2(''); d.id('brushPreset'); d.u32(2)
  d.id('Nm  '); d.ascii('TEXT'); d.ucs2('Hard oval')
  d.id('Brsh'); d.ascii('Objc'); d.ucs2(''); d.id('computedBrush'); d.u32(5)
  unit('Dmtr', '#Pxl', 40); unit('Hrdn', '#Prc', 100); unit('Angl', '#Ang', 30); unit('Rndn', '#Prc', 40); unit('Spcn', '#Prc', 10)
  w.ascii('8BIM'); w.ascii('desc'); w.u32(d.length); w.bytes(d.out())
  return w.out()
}

/** Version 2 (or 1): sampled brushes, plus one computed round brush. */
export function writeAbrV2(brushes: TestBrush[], version: 1 | 2 = 2) {
  const w = new Writer()
  w.u16(version); w.u16(brushes.length + 1)
  const computed = new Writer()
  computed.u32(0); computed.u16(15); computed.u16(24); computed.u16(60); computed.u16(45); computed.u16(80)
  w.u16(1); w.u32(computed.length); w.bytes(computed.out())
  brushes.forEach((b, i) => {
    const body = new Writer()
    body.u32(0); body.u16(Math.round(b.spacing * 100))
    if (version === 2) body.ucs2(b.name)
    body.u8(1)
    body.u16(0); body.u16(0); body.u16(b.height); body.u16(b.width)
    sampleBody(body, b, i % 2 === 0)
    w.u16(2); w.u32(body.length); w.bytes(body.out())
  })
  return w.out()
}

// --- made-up brush shapes ----------------------------------------------------------------------------------
function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shape(name: string, w: number, h: number, f: (x: number, y: number, rnd: () => number) => number, spacing: number, extra: Partial<TestBrush> = {}): TestBrush {
  const rnd = rng(name.length * 977)
  const data = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = Math.max(0, Math.min(255, Math.round(255 * f((x + 0.5) / w * 2 - 1, (y + 0.5) / h * 2 - 1, rnd))))
  return { name, width: w, height: h, data, spacing, ...extra }
}

/** Four test brushes: a five-pointed star, a splatter, a dry bristle streak and a leaf. */
export function testBrushes(): TestBrush[] {
  return [
    shape('Test star', 96, 96, (x, y) => {
      const a = Math.atan2(y, x), r = Math.hypot(x, y)
      const edge = 0.55 + 0.4 * Math.cos(5 * a) ** 2 * (Math.cos(5 * a) > 0 ? 1 : 0.2)
      return Math.max(0, Math.min(1, (edge - r) * 30))
    }, 0.6, { angleJitter: 0.5 }),
    shape('Test splatter', 120, 100, (() => {
      const r = rng(7)
      const dots = Array.from({ length: 40 }, () => ({ x: (r() - 0.5) * 1.6, y: (r() - 0.5) * 1.6, s: 0.03 + r() * 0.12 }))
      return (x: number, y: number) => (dots.some((d) => Math.hypot(x - d.x, y - d.y) < d.s) ? 1 : 0)
    })(), 0.9, { sizeJitter: 0.4, angleJitter: 1 }),
    shape('Test bristles', 140, 40, (() => {
      const r = rng(11)
      const lines = Array.from({ length: 40 }, () => r())
      return (x: number, y: number, rnd: () => number) => {
        const row = Math.floor((y + 1) / 2 * 40)
        return Math.abs(x) < 0.95 && lines[Math.min(39, row)] > 0.3 ? (0.5 + 0.5 * rnd()) * (1 - Math.abs(y) ** 4) : 0
      }
    })(), 0.05),
    shape('Test leaf', 64, 128, (x, y) => (Math.abs(x) < (1 - y * y) * 0.6 ? 1 - 0.4 * Math.abs(x) : 0), 0.3),
  ]
}
