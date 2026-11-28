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

/** "4.2 m", or in feet and inches: "5′ 7″" (whole feet past 100 ft). */
export function fmtDist(m: number, digits?: number) {
  if (current === 'ft') return feetInches(m, '′', '″')
  const v = toUnits(m)
  const d = digits ?? (Math.abs(v) < 10 ? 2 : 1)
  return `${v.toFixed(d)} ${unitLabel()}`
}

function feetInches(m: number, ft: string, inch: string) {
  const sign = m < 0 ? '-' : ''
  const total = Math.round(Math.abs(m) / 0.0254) // whole inches
  if (total >= 1200) return `${sign}${Math.round(total / 12)}${ft}`
  const f = Math.floor(total / 12), i = total - f * 12
  return f ? `${sign}${f}${ft}${i ? ` ${i}${inch}` : ''}` : `${sign}${i}${inch}`
}

/** A distance for a text box, in the project's units: 1.70 or 5' 7". */
export const editDist = (m: number) => (current === 'ft' ? feetInches(m, "'", '"') : toUnits(m).toFixed(2))

/** A typed distance in metres, or null: 5' 7", 5'7, 5 ft 7 in, 5 7 (feet and inches), 67", 5.5 (the project's
 *  units), 1.7 m, 170 cm. */
export function parseDist(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/[′’]/g, "'").replace(/[″”]/g, '"')
  if (!t) return null
  const num = '(\\d+(?:\\.\\d*)?|\\.\\d+)'
  let r = t.match(new RegExp(`^${num}\\s*(m|cm|mm|metres?|meters?)$`))
  if (r) return Number(r[1]) * (r[2] === 'cm' ? 0.01 : r[2] === 'mm' ? 0.001 : 1)
  r = t.match(new RegExp(`^${num}\\s*(?:'|ft|feet|foot)\\s*(?:${num}\\s*(?:"|in|inch|inches)?)?$`))
  if (r) return Number(r[1]) * FT + (r[2] ? Number(r[2]) * 0.0254 : 0)
  r = t.match(new RegExp(`^${num}\\s*(?:"|in|inch|inches)$`))
  if (r) return Number(r[1]) * 0.0254
  r = t.match(new RegExp(`^${num}\\s+${num}$`))
  if (r && current === 'ft') return Number(r[1]) * FT + Number(r[2]) * 0.0254
  r = t.match(new RegExp(`^${num}$`))
  if (r) return fromUnits(Number(r[1]))
  return null
}
