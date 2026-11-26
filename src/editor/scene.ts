/**
 * A frame's scene layer: its 3D shot cut into depth slices of whole objects (far: the walls, the floor; nearer: what
 * stands in front), each an ordinary layer, so drawn layers can stand between them: a figure under the "near" slice
 * is hidden by the pot hanging there, above it in front of it. One scene per frame.
 *
 * A drawn layer's place among the slices and its depth (metres from the frame's camera, the virtual camera's card)
 * say the same thing: a layer is above a slice when it is nearer than all of that slice's objects. Moving a layer in
 * the list sets its depth; the virtual camera's new depths put the slices back between the layers (restack).
 */
import type { FrameDoc, Layer } from './doc'
import type { SceneSlice } from './api'

export const isScene = (l: Layer | undefined | null): boolean => !!l?.scene

/** The frame's scene slices, far (k 0, the one with the 3D meta) first. */
export function sceneOf(d: FrameDoc): Layer[] {
  return d.layers.filter((l) => l.scene).sort((a, b) => a.scene!.k - b.scene!.k)
}

/** The slice's name in the list: "Scene · near — pot, chains". */
export function sliceName(s: Omit<SceneSlice, 'id'>) {
  const where = s.n === 1 ? '' : s.n === 2 ? (s.k ? 'near' : 'far') : s.k === 0 ? 'far' : s.k === s.n - 1 ? 'near' : s.n === 3 ? 'middle' : `middle ${s.k}`
  return `Scene${where ? ` · ${where}` : ''}${s.names.length ? ` — ${s.names.join(', ')}` : ''}`
}

// a slice's nearest object (m): a layer nearer than this is in front of the whole slice (none: in front of nothing)
const nearOf = (s: SceneSlice) => (s.near > 0 ? s.near : Infinity)

/** Whether a drawn layer at this depth stands in front of the slice (undefined depth: in front of everything). */
export const inFront = (depth: number | undefined, s: SceneSlice) => depth === undefined || depth < nearOf(s)

/** A depth for a layer standing just above slice `below` and under slice `above` (null: in front of all). */
export function depthBetween(below: SceneSlice, above: SceneSlice | null): number | undefined {
  const hi = nearOf(below)
  if (!above) return Number.isFinite(hi) ? Math.round(hi * 0.8 * 1000) / 1000 : undefined
  const lo = Math.max(above.far, above.near)
  const d = Number.isFinite(hi) ? (lo < hi ? (lo + hi) / 2 : hi * 0.97) : lo * 1.25
  return Math.round(d * 1000) / 1000
}

/** After a drawn layer moved in the list: a depth that matches its place among the slices (kept when it already does).
 *  Returns whether it changed. */
export function syncDepth(d: FrameDoc, l: Layer): boolean {
  if (l.scene) return false
  const sc = sceneOf(d)
  if (!sc.length) return false
  const i = d.layers.indexOf(l)
  const below = [...sc].reverse().find((s) => d.layers.indexOf(s) < i)
  if (!below) return false // (under the whole scene: nothing to say)
  const above = sc.find((s) => d.layers.indexOf(s) > i) ?? null
  const fits = l.depth !== undefined && inFront(l.depth, below.scene!) && (!above || !inFront(l.depth, above.scene!))
  if (fits) return false
  const nd = depthBetween(below.scene!, above?.scene ?? null)
  if (nd === l.depth) return false
  l.depth = nd
  return true
}

/** Put the near slices (k ≥ 1) back between the drawn layers by depth: each goes just above the highest drawn layer
 *  that is not in front of it (and above the slice before it). The far slice stays where it is. */
export function restack(d: FrameDoc) {
  const sc = sceneOf(d)
  if (sc.length < 2) return
  const rest = sc.slice(1)
  d.layers = d.layers.filter((l) => !rest.includes(l))
  let floor = d.layers.indexOf(sc[0])
  for (const s of rest) {
    let at = floor + 1
    for (let i = floor + 1; i < d.layers.length; i++) {
      const l = d.layers[i]
      if (!l.scene && !inFront(l.depth, s.scene!)) at = i + 1
    }
    d.layers.splice(at, 0, s)
    floor = at
  }
}

/** Replace the frame's scene with new slices (far first): the far one where the old far slice was (or `at`), the rest
 *  between the drawn layers by their depths. */
export function placeScene(d: FrameDoc, slices: Layer[], at: number) {
  const old = sceneOf(d)
  const oldAt = old.length ? d.layers.indexOf(old[0]) : -1
  // (the old far slice's place, counted without the old slices)
  const base = oldAt >= 0 ? d.layers.slice(0, oldAt).filter((l) => !l.scene).length : at
  d.layers = d.layers.filter((l) => !l.scene)
  d.layers.splice(Math.max(0, Math.min(base, d.layers.length)), 0, ...slices)
  restack(d)
}
