/**
 * Distances are kept in metres everywhere; the project says how they show: metres or feet (Project menu).
 */
import type { Units } from './api'

const FT = 0.3048
let current: Units = 'm'
/** The open project's units (set when it opens or the setting changes). */
export function setUnits(u: Units) { current = u === 'ft' ? 'ft' : 'm' }
export const units = () => current
export const unitLabel = () => (current === 'ft' ? 'ft' : 'm')

/** Metres in the project's units, as a number (for inputs). */
export const toUnits = (m: number) => (current === 'ft' ? m / FT : m)
/** A number in the project's units back to metres. */
export const fromUnits = (v: number) => (current === 'ft' ? v * FT : v)

/** "4.2 m" or "13.8 ft". */
export function fmtDist(m: number, digits?: number) {
  const v = toUnits(m)
  const d = digits ?? (Math.abs(v) < 10 ? 2 : 1)
  return `${v.toFixed(d)} ${unitLabel()}`
}
