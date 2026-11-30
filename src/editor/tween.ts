/**
 * Onion skins and in-betweens: a timeline neighbour's drawing shown tinted under the pen, and the halfway camera of a
 * tween between two frames.
 */
import { ctx2d, loadImage, newCanvas } from './doc'
import type { CamMovesJson, CamRig, Smart3D } from './api'

/** The onion skin colours: the frame before (red) and the frame after (green), in the timeline and on the canvas. */
export const ONION_PREV = '#e5484d'
export const ONION_NEXT = '#2fb36d'

/** A drawing's ink as one colour: dark → solid `color`, paper (white or clear) → clear, greys in between. */
export function inkOnly(src: HTMLCanvasElement, color: string) {
  const out = newCanvas(src.width, src.height)
  const x = ctx2d(out)
  x.drawImage(src, 0, 0)
  const img = x.getImageData(0, 0, out.width, out.height)
  const d = img.data
  const r = parseInt(color.slice(1, 3), 16), g = parseInt(color.slice(3, 5), 16), b = parseInt(color.slice(5, 7), 16)
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
    const a = ((255 - lum) * d[i + 3]) / 255
    d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = a
  }
  x.putImageData(img, 0, 0)
  return out
}

/** A drawing on white paper with the paper made clear and its colours kept (white → clear, light tints → faint, ink
 *  and solid colours → solid), so it lies over a scene as if drawn there. */
export function paperClear(src: HTMLCanvasElement) {
  const out = newCanvas(src.width, src.height)
  const x = ctx2d(out)
  x.drawImage(src, 0, 0)
  const img = x.getImageData(0, 0, out.width, out.height)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const a = 255 - Math.min(d[i], d[i + 1], d[i + 2])
    if (a > 0) for (let k = 0; k < 3; k++) d[i + k] = 255 - ((255 - d[i + k]) * 255) / a
    d[i + 3] = (a * d[i + 3]) / 255
  }
  x.putImageData(img, 0, 0)
  return out
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
/** Angles (radians) the short way round. */
const lerpAngle = (a: number, b: number, t: number) => {
  let d = (b - a) % (2 * Math.PI)
  if (d > Math.PI) d -= 2 * Math.PI
  if (d < -Math.PI) d += 2 * Math.PI
  return a + d * t
}

/** The camera part way (t) from shot a to shot b of the same 3D asset; the rest (objects, lights, look) is a's.
 *  `cam` is a's until the shot is rendered (renderShot answers the real one). */
export function tweenShot(a: Smart3D, b: Smart3D, t = 0.5): Smart3D {
  const rig: CamRig = { yaw: lerpAngle(a.rig.yaw, b.rig.yaw, t), pitch: lerp(a.rig.pitch, b.rig.pitch, t), dist: lerp(a.rig.dist, b.rig.dist, t),
    target: [0, 1, 2].map((i) => lerp(a.rig.target[i], b.rig.target[i], t)) as CamRig['target'] }
  const moves = { ...a.moves } as CamMovesJson
  for (const k of Object.keys(moves) as (keyof CamMovesJson)[]) moves[k] = lerp(moves[k], b.moves?.[k] ?? moves[k], t) // (degrees within ±180, metres, a factor)
  return { ...a, rig, moves, lens: lerp(a.lens, b.lens, t) }
}

/** Whether two shots look through the same camera (nothing to tween). */
export const sameCamera = (a: Smart3D, b: Smart3D) =>
  [...a.cam.pos, ...a.cam.quat, a.cam.vfov].every((v, i) => Math.abs(v - [...b.cam.pos, ...b.cam.quat, b.cam.vfov][i]) < 1e-4)
