/**
 * Drag bars between the editor's panels (tools, frame, shot notes, timeline, Layers, Project assets): each panel's size
 * is kept for next time; a double-click puts it back to the usual size.
 */
import { useEffect, useState } from 'react'
import { clamp, store } from './AssetWindow'

/** A panel's size (px), kept under `key`. */
export function usePanelSize(key: string, def: number, min: number, max: number) {
  const [v, setV] = useState(() => {
    const n = Number(store.get(key))
    return store.get(key) !== null && Number.isFinite(n) && n >= min && n <= max ? n : def
  })
  useEffect(() => { store.set(key, String(Math.round(v))) }, [key, v])
  return [v, setV] as const
}

/** A bar to drag: `sign` 1 grows the size as the pointer goes right (x) or down (y), -1 as it goes left or up. */
export function Splitter({ axis, value, min, max, def, sign, onChange, className = '', style }: {
  axis: 'x' | 'y'; value: number; min: number; max: number | (() => number); def: number; sign: 1 | -1
  onChange: (v: number) => void; className?: string; style?: React.CSSProperties
}) {
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    try { el.setPointerCapture(e.pointerId) } catch { /* (the listeners below follow anyway) */ }
    const at = (ev: { clientX: number; clientY: number }) => (axis === 'x' ? ev.clientX : ev.clientY)
    const p0 = at(e), v0 = value, hi = typeof max === 'function' ? max() : max
    el.classList.add('on')
    document.body.classList.add(axis === 'x' ? 'ed-resizing-x' : 'ed-resizing-y')
    const move = (ev: PointerEvent) => onChange(clamp(Math.round(v0 + sign * (at(ev) - p0)), min, Math.max(min, hi)))
    const up = () => {
      el.classList.remove('on')
      document.body.classList.remove('ed-resizing-x', 'ed-resizing-y')
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  return (
    <div className={`ed-split ${axis} ${className}`} style={style} role="separator" aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      title="Drag to resize · double-click: the usual size" onPointerDown={down} onDoubleClick={() => onChange(def)} />
  )
}
