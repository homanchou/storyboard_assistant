/**
 * Frames are keyframes of one scene. Each set piece, character and prop is one object of the project, in every frame
 * that has it: what it is (its name, its asset, a set's edits and lights, a character's build, a prop's size) is the
 * same everywhere; where it stands, which way it faces and a character's stance are each frame's own. A frame without
 * it does not have it (it is hidden there).
 *
 * An object is named by its layer's id, which a frame's copies share (a duplicated frame keeps its layers' ids), or by
 * `smart.object` when that differs (copies that differed when the project was upgraded: server/editor-store.mjs).
 * When a frame is saved with an object's shared part changed, the change goes to the other frames that have it.
 */
import type { SmartChar, SmartProp, SmartSet } from './api'
import type { Layer } from './doc'

export type ObjectSmart = SmartChar | SmartProp | SmartSet
export const isObject = (l: Layer): l is Layer & { smart: ObjectSmart } =>
  l.smart?.kind === 'set' || l.smart?.kind === 'char' || l.smart?.kind === 'prop'
export const objectOf = (l: Layer) => (l.smart as ObjectSmart | undefined)?.object || l.id

/** What an object shares across its frames (keep with sharedSig in server/editor-store.mjs). */
export function sharedSig(l: Layer & { smart: ObjectSmart }) {
  const s = l.smart
  return JSON.stringify(s.kind === 'set' ? [l.name, s.asset, s.edits ?? {}, s.lights ?? {}]
    : s.kind === 'char' ? [l.name, s.asset, s.spec ?? null] : [l.name, s.size ?? null])
}
/** Each object's shared part in a frame, by object. */
export const sharedSigs = (layers: Layer[]) => new Map(layers.filter(isObject).map((l) => [objectOf(l), sharedSig(l)]))

/** `to` takes what `from` (the same object, in another frame) shares; true when it changed. */
export function takeShared(to: Layer & { smart: ObjectSmart }, from: Layer & { smart: ObjectSmart }) {
  if (to.smart.kind !== from.smart.kind || sharedSig(to) === sharedSig(from)) return false
  to.name = from.name
  const f = from.smart
  if (f.kind === 'set') to.smart = { ...(to.smart as SmartSet), asset: f.asset, edits: f.edits, lights: f.lights }
  else if (f.kind === 'char') to.smart = { ...(to.smart as SmartChar), asset: f.asset, spec: f.spec }
  else to.smart = { ...(to.smart as SmartProp), size: f.size }
  return true
}
