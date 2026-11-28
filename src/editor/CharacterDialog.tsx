/**
 * A character asset made or changed: its name, height and colour, and its stand-in's shape (head size, shoulders,
 * how the peg narrows) and optional landmarks. The stand-in shows as it will look.
 */
import { useEffect, useMemo, useState } from 'react'
import { X } from 'lucide-react'
import type { CharSpec } from './api'
import { charTile } from './character'
import { editDist, parseDist } from './units'

type Props = {
  title: string
  name: string
  spec: CharSpec
  onSave: (name: string, spec: CharSpec, tile: string) => void
  onClose: () => void
}

export default function CharacterDialog({ title, name: name0, spec: spec0, onSave, onClose }: Props) {
  const [name, setName] = useState(name0)
  const [spec, setSpec] = useState<CharSpec>(spec0)
  const [heightText, setHeightText] = useState(editDist(spec0.height))
  const tile = useMemo(() => charTile(spec, 256), [spec])
  const set = (p: Partial<CharSpec>) => setSpec((s) => ({ ...s, ...p }))
  const mark = (k: keyof CharSpec['marks'], v: boolean) => setSpec((s) => ({ ...s, marks: { ...s.marks, [k]: v } }))
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose])
  const height = (t: string) => {
    setHeightText(t)
    const m = parseDist(t)
    if (m !== null && m > 0) set({ height: Math.max(0.3, Math.min(4, m)) })
  }
  const ok = name.trim().length > 0
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="ed-dialog ch-dialog" role="dialog" aria-label={title}>
        <div className="ch-head"><h3>{title}</h3><button className="ed-icon" onClick={onClose} title="Cancel (Esc)"><X size={16} /></button></div>
        <div className="ch-body">
          <div className="ch-preview"><img src={tile} alt="" draggable={false} /></div>
          <div className="ch-fields">
            <label className="ch-row"><span>Name</span>
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sam" /></label>
            <label className="ch-row"><span>Height</span>
              <span className="ch-num"><input type="text" value={heightText} onChange={(e) => height(e.target.value)}
                onBlur={() => setHeightText(editDist(spec.height))} title={`Feet and inches (5' 7"), or metres (1.7 m)`} /></span></label>
            <label className="ch-row"><span>Fill colour</span>
              <input type="color" value={spec.color} onChange={(e) => set({ color: e.target.value })} /></label>
            <h4>Stand-in</h4>
            <Range label="Heads tall" value={spec.heads} min={4} max={9} step={0.25} show={spec.heads.toFixed(2).replace(/\.?0+$/, '')}
              onChange={(v) => set({ heads: v })} hint="The head's size: the height in heads (7.5 is an adult; fewer for a child, more for a hero)" />
            <Range label="Shoulders" value={Math.round(spec.shoulders * 100)} min={14} max={40} step={1} show={`${Math.round(spec.shoulders * 100)}%`}
              onChange={(v) => set({ shoulders: v / 100 })} hint="Shoulder width, as a share of the height" />
            <Range label="At the feet" value={Math.round(spec.taper * 100)} min={0} max={100} step={1} show={spec.taper < 0.01 ? 'a point' : `${Math.round(spec.taper * 100)}%`}
              onChange={(v) => set({ taper: v / 100 })} hint="How wide the peg is at the floor, as a share of the shoulders" />
            <h4>Landmarks <em>(off by default: they can steer the drawing)</em></h4>
            <div className="ch-marks">
              <label><input type="checkbox" checked={spec.marks.eye} onChange={(e) => mark('eye', e.target.checked)} /> Eye line</label>
              <label><input type="checkbox" checked={spec.marks.front} onChange={(e) => mark('front', e.target.checked)} /> Centre front</label>
              <label><input type="checkbox" checked={spec.marks.hip} onChange={(e) => mark('hip', e.target.checked)} /> Hip line</label>
            </div>
          </div>
        </div>
        <div className="ed-dialog-btns">
          <button className="primary" disabled={!ok} onClick={() => onSave(name.trim(), spec, tile)}>Save</button>
          <button onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  )
}

function Range({ label, value, min, max, step, show, hint, onChange }: {
  label: string; value: number; min: number; max: number; step: number; show: string; hint: string; onChange: (v: number) => void
}) {
  return (
    <label className="ch-row" title={hint}><span>{label}</span>
      <span className="ch-range"><input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} /><b>{show}</b></span>
    </label>
  )
}
