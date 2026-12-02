/**
 * Scale mode for a 3D asset: one factor for the whole set (a model made for giants, or in centimetres), set against a
 * person standing in it. The set shows in 3D with a reference figure on its floor (an average adult, or one of the
 * project's characters) at true size; a slider, a percentage or the height the set should be changes the scale, and the
 * figure can be slid about the floor (the gizmo) or the view turned to compare it with a door or a chair.
 * Opened when a 3D file is imported, and again from the asset's Scale…; the factor is kept with the asset.
 */
import { useEffect, useRef, useState } from 'react'
import { Loader2, RotateCcw, Scissors, X } from 'lucide-react'
import type { Asset, CharSpec } from './api'
import { glbOf } from './SceneEditor'
import { DEFAULT_CHAR, standIn } from './character'
import { editDist, fmtDist, parseDist } from './units'
import { View3D, modelSize } from './view3d'
import { store } from './AssetWindow'

type Props = { asset: Asset; assets: Asset[]; frames: number; first?: boolean; onSave: (scale: number) => Promise<void>; onClose: () => void }

const pct = (k: number) => `${+(k * 100).toPrecision(4)}`
/** The reference everyone knows: an average adult, 5′ 9″. */
const ADULT: CharSpec = { ...DEFAULT_CHAR, height: 1.7526, color: '#8f96a0' }
const LO = -2, HI = 1 // the slider: 1 % to 1000 %, evenly by ratio
const FIG = 'storyboard.scaleFigure' // (the figure last used)

export default function ModelScaleDialog({ asset, assets, frames, first, onSave, onClose }: Props) {
  const k0 = asset.scale ?? 1
  const [size, setSize] = useState<[number, number, number] | null>(null) // (at scale 1)
  const [k, setK] = useState(k0)
  const [pctText, setPctText] = useState<string | null>(null)
  const [hText, setHText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const people = assets.filter((a) => a.character)
  const [fig, setFig] = useState(() => { const f = store.get(FIG) as string; return people.some((a) => a.id === f) ? f : '' })
  const spec = people.find((a) => a.id === fig)?.character ?? ADULT
  const host = useRef<HTMLDivElement>(null)
  const v = useRef<View3D | null>(null)
  const at = useRef<[number, number, number]>([0, 0, 0]) // where the figure stands (m, in the set at scale 1)
  // the walls between the camera and the figure cut away (a closed room is seen into), on to begin with
  const [cut, setCut] = useState(true)
  useEffect(() => { const x = v.current; if (x) { x.clip = { cutaway: cut }; x.draw() } }, [cut, state])

  useEffect(() => {
    let stop = false
    glbOf(asset).then((b) => modelSize(b.slice(0))).then((s) => { if (!stop) setSize(s) }).catch((e) => !stop && setError(`Could not read the model: ${(e as Error).message}`))
    return () => { stop = true }
  }, [asset])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose, busy])

  // the set at its file's size; the figure scaled the other way (the same picture as the set scaled, and quick)
  useEffect(() => {
    const canvas = document.createElement('canvas')
    host.current!.appendChild(canvas)
    const x = new View3D(canvas)
    v.current = x
    x.fill = true
    x.xray = true // (the figure is never lost inside a closed model: its ghost shows through the walls)
    const size = () => { const r = host.current!.getBoundingClientRect(); x.aspect = r.width / Math.max(1, r.height); x.setSize(r.width, r.height) }
    size()
    const ro = new ResizeObserver(size)
    ro.observe(host.current!)
    x.onPlaced = (_key, pos) => { at.current = pos }
    let stop = false
    ;(async () => {
      try {
        await x.load((await glbOf(asset)).slice(0), 1)
        if (stop) return
        x.home()
        at.current = [x.rig.target.x, 0, x.rig.target.z] // (the middle of the set, on its floor)
        setState('ready')
      } catch (e) { if (!stop) { setError(`Could not open the model: ${(e as Error).message}`); setState('error') } }
    })()
    return () => { stop = true; ro.disconnect(); x.dispose(); canvas.remove(); v.current = null }
  }, [asset])
  useEffect(() => {
    const x = v.current
    if (!x || state !== 'ready') return
    const g = standIn({ kind: 'char', asset: '', spec, stance: 'stand', pos: at.current, yaw: 0.4 }, x.pose())
    g.scale.setScalar(1 / k)
    x.setActors([{ key: 'figure', obj: g }])
    x.selectKey('figure')
    x.setGizmo('translate')
  }, [state, k, spec])

  const ok = k > 0 && Number.isFinite(k)
  const save = async () => {
    if (!ok || Math.abs(k - k0) < 1e-6) return onClose()
    setBusy(true)
    setError('')
    try { await onSave(k); onClose() } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  const enter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') e.currentTarget.blur() }

  // the mouse: turn, pan and dolly as in the camera tool; the gizmo slides the figure
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    const x = v.current
    if (!x || state !== 'ready') return
    const r = e.currentTarget.getBoundingClientRect()
    if (x.overGizmo(e.clientX - r.left, e.clientY - r.top)) return
    const m = View3D.orbitGesture(e) // (no Alt combos)
    if (!m) return
    e.preventDefault()
    let lx = e.clientX, ly = e.clientY
    const move = (ev: PointerEvent) => { x.drag(m, ev.clientX - lx, ev.clientY - ly); lx = ev.clientX; ly = ev.clientY }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const t = Math.log10(Math.max(10 ** LO, Math.min(10 ** HI, k)))
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="ed-dialog pj ms" role="dialog" aria-label="Scale">
        <header className="ex-head">
          <h3>{first ? `How big is “${asset.name}”?` : `Scale “${asset.name}”`}</h3>
          <button className="ed-icon" onClick={onClose} disabled={busy} title="Close (Esc)"><X size={16} /></button>
        </header>
        <p className="ex-sub">One size for the whole set, in every frame that uses it. Size it against the person standing in it{first ? ' (Scale… on the asset brings this back)' : ''}.</p>
        <div className="ms-view" ref={host} onPointerDown={down} onContextMenu={(e) => e.preventDefault()}
          onWheel={(e) => { const x = v.current; if (x) { x.dolly(e.deltaY * 0.0012); x.draw() } }}>
          {state !== 'ready' && <p className="ms-msg">{state === 'loading' ? <><Loader2 size={16} className="ed-spin" /> Opening the set…</> : 'Could not open the set'}</p>}
          <span className="ms-tools">
            <button className={`ed-btn ${cut ? 'on' : ''}`} aria-pressed={cut} onClick={() => setCut((c) => !c)} disabled={state !== 'ready'}
              title="Walls between the camera and the middle of the view are not drawn, to see into a closed room"><Scissors size={13} /> Cutaway walls</button>
            <button className="ed-btn" onClick={() => v.current?.home()} disabled={state !== 'ready'} title="Frame the whole set"><RotateCcw size={13} /> Home</button>
          </span>
        </div>
        <p className="ed-hint">Drag to turn the view (middle-drag pans, the wheel goes in); the arrows slide the figure about the floor. Where the set hides the figure, it shows through in purple.</p>
        <label className="pj-row"><span>Figure</span>
          <select value={fig} disabled={busy} onChange={(e) => { setFig(e.target.value); store.set(FIG, e.target.value) }}>
            <option value="">An average adult ({fmtDist(ADULT.height)})</option>
            {people.map((a) => <option key={a.id} value={a.id}>{a.name} ({fmtDist(a.character!.height)})</option>)}
          </select>
        </label>
        <label className="pj-row"><span>Scale</span>
          <input type="range" min={LO} max={HI} step={0.001} value={t} disabled={busy} aria-label="Scale"
            onChange={(e) => { const v = 10 ** Number(e.target.value); setK(+v.toPrecision(3)) }} />
          <input value={pctText ?? pct(k)} disabled={busy} style={{ maxWidth: 80, flex: 'none' }} aria-label="Scale, percent"
            onFocus={(e) => { setPctText(pct(k)); e.currentTarget.select() }} onChange={(e) => setPctText(e.target.value)} onKeyDown={enter}
            onBlur={() => { const v = parseFloat(pctText ?? ''); setPctText(null); if (v > 0) setK(v / 100) }} />
          <em className="pj-unit">%</em>
        </label>
        <label className="pj-row"><span>Height</span>
          <input value={hText ?? (size ? editDist(size[2] * k) : '')} disabled={busy || !size} style={{ maxWidth: 120 }} placeholder={size ? '' : 'measuring…'}
            onFocus={(e) => { if (size) setHText(editDist(size[2] * k)); e.currentTarget.select() }} onChange={(e) => setHText(e.target.value)} onKeyDown={enter}
            onBlur={() => { const m = parseDist(hText ?? ''); setHText(null); if (m && size && size[2] > 0) setK(m / size[2]) }} />
          <em className="pj-unit">the whole set, floor to top</em>
          <span className="pj-chips">
            {[50, 100].map((p) => <button key={p} className="ed-btn" disabled={busy} onClick={() => setK(p / 100)}>{p}%</button>)}
          </span>
        </label>
        <p className="ed-hint">{size
          ? <>The set is {fmtDist(size[0] * k)} wide, {fmtDist(size[1] * k)} deep and {fmtDist(size[2] * k)} tall{Math.abs(k - k0) > 1e-6 ? <> (now {fmtDist(size[2] * k0)} tall)</> : null}.</>
          : <><Loader2 size={12} className="ed-spin" /> Measuring the set…</>}</p>
        {frames > 0 && Math.abs(k - k0) > 1e-6 && (
          <p className="ed-hint">{frames} frame{frames > 1 ? 's use' : ' uses'} it: they are drawn again with the set at its new size (the camera stays; drawings stay where they are).</p>
        )}
        {error && <p className="ex-error">{error}</p>}
        <div className="ed-dialog-btns">
          <button onClick={onClose} disabled={busy}>{first ? 'Keep as it is' : 'Cancel'}</button>
          <button className="primary" disabled={busy || !ok} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  )
}
