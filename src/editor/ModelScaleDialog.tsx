/**
 * A 3D asset's scale: one factor for the whole set (a model made for giants, or in centimetres). Typed as a
 * percentage, or as the height the set should be; its size shows as it will be.
 */
import { useEffect, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import type { Asset } from './api'
import { glbOf } from './SceneEditor'
import { editDist, fmtDist, parseDist } from './units'
import { modelSize } from './view3d'

type Props = { asset: Asset; frames: number; onSave: (scale: number) => Promise<void>; onClose: () => void }

const pct = (k: number) => `${+(k * 100).toPrecision(4)}`

export default function ModelScaleDialog({ asset, frames, onSave, onClose }: Props) {
  const k0 = asset.scale ?? 1
  const [size, setSize] = useState<[number, number, number] | null>(null) // (at scale 1)
  const [k, setK] = useState(k0)
  const [pctText, setPctText] = useState<string | null>(null)
  const [hText, setHText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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
  const ok = k > 0 && Number.isFinite(k)
  const save = async () => {
    if (!ok || Math.abs(k - k0) < 1e-6) return onClose()
    setBusy(true)
    setError('')
    try { await onSave(k); onClose() } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  const enter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') e.currentTarget.blur() }
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="ed-dialog pj" role="dialog" aria-label="Scale">
        <header className="ex-head">
          <h3>Scale “{asset.name}”</h3>
          <button className="ed-icon" onClick={onClose} disabled={busy} title="Close (Esc)"><X size={16} /></button>
        </header>
        <p className="ex-sub">One size for the whole set, in every frame that uses it. Type a percentage, or how tall the set should be.</p>
        <label className="pj-row"><span>Scale</span>
          <input value={pctText ?? pct(k)} disabled={busy} style={{ maxWidth: 90 }}
            onFocus={(e) => { setPctText(pct(k)); e.currentTarget.select() }} onChange={(e) => setPctText(e.target.value)} onKeyDown={enter}
            onBlur={() => { const v = parseFloat(pctText ?? ''); setPctText(null); if (v > 0) setK(v / 100) }} />
          <em className="pj-unit">%</em>
          <span className="pj-chips">
            {[25, 50, 75, 100].map((v) => <button key={v} className="ed-btn" disabled={busy} onClick={() => setK(v / 100)}>{v}%</button>)}
          </span>
        </label>
        <label className="pj-row"><span>Height</span>
          <input value={hText ?? (size ? editDist(size[2] * k) : '')} disabled={busy || !size} style={{ maxWidth: 120 }} placeholder={size ? '' : 'measuring…'}
            onFocus={(e) => { if (size) setHText(editDist(size[2] * k)); e.currentTarget.select() }} onChange={(e) => setHText(e.target.value)} onKeyDown={enter}
            onBlur={() => { const m = parseDist(hText ?? ''); setHText(null); if (m && size && size[2] > 0) setK(m / size[2]) }} />
          <em className="pj-unit">the whole set, floor to top</em>
        </label>
        <p className="ed-hint">{size
          ? <>The set is {fmtDist(size[0] * k)} wide, {fmtDist(size[1] * k)} deep and {fmtDist(size[2] * k)} tall{k !== k0 ? <> (now {fmtDist(size[2] * k0)} tall)</> : null}.</>
          : <><Loader2 size={12} className="spin" /> Measuring the set…</>}</p>
        {frames > 0 && Math.abs(k - k0) > 1e-6 && (
          <p className="ed-hint">{frames} frame{frames > 1 ? 's use' : ' uses'} it. Each keeps its picture of the set (its camera moves with the scale); characters, props and drawings stay where they stand, so they come out {k < k0 ? 'larger' : 'smaller'} next to the set. Those frames' undo history is cleared.</p>
        )}
        {error && <p className="ex-error">{error}</p>}
        <div className="ed-dialog-btns">
          <button onClick={onClose} disabled={busy}>Cancel</button>
          <button className="primary" disabled={busy || !ok} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  )
}
