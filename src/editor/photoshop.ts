/**
 * Edit in Photoshop: a frame goes out as a PSD and comes back, as often as the artist likes.
 *
 * Out (toPsd): one PSD layer per frame layer, bottom first, each the frame's size with the layer drawn where it is
 * (its transform baked in). Each gets a PSD layer id (Photoshop keeps it through saves) and the link keeps, for each
 * id, the app layer it was and a fingerprint of its pixels then (the base). The 3D scene and the stand-ins go as
 * locked pictures, to draw against.
 *
 * Back (fromPsd + mergePsd): each PSD layer is matched to its app layer by its id (else by name). What changed in
 * Photoshop comes in: names, eyes and opacity; pixels when the fingerprint differs from the base (the app keeps its
 * own layer, transform and all, when Photoshop left it alone); the order of the free drawn layers. A layer new in
 * Photoshop becomes a drawn layer; one deleted there is hidden here, never erased. A layer changed on both sides
 * keeps the app's and gets Photoshop's beside it, as "… (Photoshop)": nothing is overwritten. Smart layers keep
 * their pictures (Photoshop can't move a stand-in): only their eyes and opacity come back.
 */
import { readPsd, writePsd, type Layer as PsdLayer } from 'ag-psd'
import { composite, ctx2d, IDENTITY, isGroup, newCanvas, shown, uid, type FrameDoc, type Layer } from './doc'

/** PSD layer id -> the app layer it was, as last in step: the PSD layer's name and pixels' fingerprint, and the app
 *  layer's (its pixels as the frame draws them: a canvas doesn't keep soft edges to the bit, so each side is compared
 *  with its own). */
export type PsdBase = Record<string, { id: string; hash: string; app?: string; name?: string }>

/** A layer drawn into the frame's whole size, as the PSD has it. */
function placed(d: FrameDoc, l: Layer) {
  const c = newCanvas(d.width, d.height)
  const x = ctx2d(c)
  x.setTransform(...l.matrix)
  x.drawImage(l.canvas, 0, 0)
  return x.getImageData(0, 0, d.width, d.height)
}

/** A fingerprint of an RGBA picture: the colour under clear pixels doesn't count (Photoshop doesn't keep it). */
export function hashPixels(data: Uint8ClampedArray | Uint8Array) {
  let a = 0x811c9dc5, b = 0x01000193
  for (let i = 0; i < data.length; i += 4) {
    const al = data[i + 3]
    const v = al === 0 ? 0 : (data[i] | (data[i + 1] << 8) | (data[i + 2] << 16)) ^ (al << 24)
    a = Math.imul(a ^ v, 0x01000193)
    b = Math.imul(b ^ (v >>> 7), 0x85ebca6b) ^ (a >>> 13)
  }
  return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`
}

/** Not drawn here: its picture comes from the scene, a stand-in, a set or an asset's settings (locked in the PSD). */
export const isMade = (l: Layer) => !!l.scene || isGroup(l) || !!l.smart

/** The frame as a PSD, and the base to keep with the link. */
export function toPsd(d: FrameDoc): { psd: ArrayBuffer; base: PsdBase } {
  const base: PsdBase = {}
  const children: PsdLayer[] = d.layers.map((l, j) => {
    const img = placed(d, l)
    const id = j + 1
    const hash = hashPixels(img.data)
    base[id] = { id: l.id, hash, app: hash, name: l.name }
    return { id, name: l.name, imageData: img, top: 0, left: 0, opacity: l.opacity, hidden: !shown(l, d.layers),
      ...(isMade(l) ? { protected: { transparency: true, composite: true, position: true } } : {}) }
  })
  const psd = writePsd({ width: d.width, height: d.height, canvas: composite(d, { background: '#ffffff' }), children })
  return { psd, base }
}

/** A PSD layer as read: where it stands among the PSD's layers (bottom first), and its pixels at the frame's size. */
export type PsdIn = { psdId: number | undefined; name: string; hidden: boolean; opacity: number; pixels: ImageData; hash: string }

/** The PSD's layers, bottom first (Photoshop's groups opened up into their layers). */
export function fromPsd(buf: ArrayBuffer, width: number, height: number): PsdIn[] {
  const psd = readPsd(buf, { useImageData: true, skipCompositeImageData: true, skipThumbnail: true })
  const out: PsdIn[] = []
  const walk = (ls: PsdLayer[] | undefined, hiddenUp: boolean) => {
    for (const l of ls ?? []) {
      if (l.children) { walk(l.children, hiddenUp || !!l.hidden); continue }
      const pixels = new ImageData(width, height)
      const src = l.imageData
      if (src) { // (Photoshop keeps only the layer's box: put it back where it was)
        const x0 = l.left ?? 0, y0 = l.top ?? 0
        for (let y = 0; y < src.height; y++) {
          const ty = y + y0
          if (ty < 0 || ty >= height) continue
          for (let x = 0; x < src.width; x++) {
            const tx = x + x0
            if (tx < 0 || tx >= width) continue
            const s = (y * src.width + x) * 4, t = (ty * width + tx) * 4
            pixels.data[t] = src.data[s]; pixels.data[t + 1] = src.data[s + 1]; pixels.data[t + 2] = src.data[s + 2]; pixels.data[t + 3] = src.data[s + 3]
          }
        }
      }
      out.push({ psdId: l.id, name: l.name || 'Layer', hidden: hiddenUp || !!l.hidden, opacity: l.opacity ?? 1, pixels, hash: hashPixels(pixels.data) })
    }
  }
  walk(psd.children, false)
  return out
}

export type MergeResult = { base: PsdBase; changed: Layer[]; added: number; updated: number; hidden: number; both: number; kept: number }

/** Photoshop's edits into the frame (see the top). `d` changes in place; the result says what changed and gives the
 *  new base (the PSD's layers as they now stand for the app's). */
export function mergePsd(d: FrameDoc, ins: PsdIn[], base: PsdBase): MergeResult {
  const r: MergeResult = { base: {}, changed: [], added: 0, updated: 0, hidden: 0, both: 0, kept: 0 }
  const byId = new Map(d.layers.map((l) => [l.id, l]))
  const used = new Set<string>()
  // match each PSD layer to its app layer: by its PSD id, else by its name (one app layer of that name, unmatched)
  const match = ins.map((p) => {
    const b = p.psdId !== undefined ? base[p.psdId] : undefined
    let l = b ? byId.get(b.id) : undefined
    if (!l || used.has(l.id)) {
      const named = d.layers.filter((x) => x.name === p.name && !used.has(x.id))
      l = named.length === 1 ? named[0] : undefined
    }
    if (l) used.add(l.id)
    return l
  })
  const canvasOf = (img: ImageData) => { const c = newCanvas(img.width, img.height); ctx2d(c).putImageData(img, 0, 0); return c }
  const touch = (l: Layer) => { if (!r.changed.includes(l)) r.changed.push(l) }
  const added: Layer[] = []
  ins.forEach((p, i) => {
    const l = match[i]
    const was = p.psdId !== undefined ? base[p.psdId] : undefined
    if (l) {
      // (the PSD's eye is whether it shows here, folders and all: only a change to it sets the layer's own eye)
      const eye = p.hidden !== !shown(l, d.layers)
      const named = l.name !== p.name && !isMade(l) && (!was || was.id !== l.id || was.name !== p.name), opacity = Math.abs(l.opacity - p.opacity) > 0.004
      if (named || eye || opacity) {
        if (named) l.name = p.name
        if (eye) l.visible = !p.hidden
        if (opacity) l.opacity = p.opacity
        touch(l)
      }
      const appNow = hashPixels(placed(d, l).data)
      const psdChanged = !was || was.id !== l.id ? p.hash !== appNow : p.hash !== was.hash
      if (psdChanged && !isMade(l)) {
        const appChanged = !!was && was.id === l.id && appNow !== (was.app ?? was.hash)
        if (appChanged) { // changed on both sides: Photoshop's beside the app's
          const n: Layer = { ...l, id: uid(), name: `${p.name} (Photoshop)`, canvas: canvasOf(p.pixels), matrix: [...IDENTITY], dirty: true, bounds: null }
          d.layers.splice(d.layers.indexOf(l) + 1, 0, n)
          added.push(n); touch(n); r.both++
          if (p.psdId !== undefined) r.base[p.psdId] = { id: n.id, hash: p.hash, app: hashPixels(placed(d, n).data), name: p.name }
          return
        }
        l.canvas = canvasOf(p.pixels)
        l.matrix = [...IDENTITY]
        l.bounds = null
        l.dirty = true
        touch(l); r.updated++
      } else if (!psdChanged) r.kept++
      if (p.psdId !== undefined) r.base[p.psdId] = { id: l.id, hash: p.hash, app: isMade(l) ? undefined : hashPixels(placed(d, l).data), name: p.name }
      return
    }
    // new in Photoshop: a drawn layer, above the app layer the PSD has under it
    const under = match.slice(0, i).reverse().find((x) => x) ?? added.slice().reverse()[0]
    const sc = d.layers.find((x) => x.scene)
    // (beside a drawn layer: inside what that is in, at its depth; else a free layer in front of the scene)
    const n: Layer = { id: uid(), name: p.name, visible: !p.hidden, opacity: p.opacity, matrix: [...IDENTITY], canvas: canvasOf(p.pixels), dirty: true,
      ...(under && !isMade(under) ? { parent: under.parent, depth: under.depth, plane: under.plane } : {}) }
    const at = under ? d.layers.indexOf(under) + 1 : sc ? d.layers.indexOf(sc) + 1 : 0
    d.layers.splice(at, 0, n)
    added.push(n); touch(n); r.added++
    match[i] = n
    if (p.psdId !== undefined) r.base[p.psdId] = { id: n.id, hash: p.hash, app: hashPixels(placed(d, n).data), name: p.name }
  })
  // deleted in Photoshop: hidden here (a drawn layer; smart ones stay as they are)
  for (const [, b] of Object.entries(base)) {
    const l = byId.get(b.id)
    if (!l || used.has(l.id) || isMade(l) || !l.visible) continue
    l.visible = false
    l.note = l.note ? l.note : 'deleted in Photoshop'
    touch(l); r.hidden++
  }
  // the free drawn layers (none inside a character, no tone fills) take Photoshop's order, in their own places
  const free = (l: Layer) => !isMade(l) && !l.parent && !l.of
  const order = new Map(match.map((l, i) => [l?.id ?? '', i]))
  const slots = d.layers.map((l, i) => (free(l) && order.has(l.id) ? i : -1)).filter((i) => i >= 0)
  const sorted = slots.map((i) => d.layers[i]).sort((a, b) => order.get(a.id)! - order.get(b.id)!)
  if (sorted.some((l, k) => d.layers[slots[k]] !== l)) {
    slots.forEach((s, k) => { d.layers[s] = sorted[k] })
    sorted.forEach(touch)
  }
  return r
}
