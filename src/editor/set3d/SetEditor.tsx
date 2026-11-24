/**
 * The 3D set page (experimental): a blocking editor. The set is a list of pieces (setModel.ts); the artist drags them
 * in the 3D view (G move, R rotate, T size), builds from the Add menu, and asks the local model for changes in words,
 * for the whole set or for the pieces selected (click, Shift+click, or L and draw a loop round them).
 * Ctrl+Z / Ctrl+Y undo and redo every change, the model's included. Copy shot puts the view on the clipboard as a
 * picture for the storyboard; Export GLB saves the set for Blender, Maya, Unreal and the rest.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Box, Camera, ChevronDown, ChevronRight, Copy, Download, Eye, EyeOff, Lasso, Maximize, Move3d, Plus, Redo2, Rotate3d,
  Scaling, Scissors, Sparkles, Trash2, Undo2 } from 'lucide-react'
import { KINDS, aiEdit, cleanObj, newPiece, uid, withDescendants, type AskAnswer, type AskPayload, type Kind, type Opening, type SetDoc, type SetObj, type V3 } from './setModel'
import { SetView, type GizmoMode } from './setView'
import './set3d.css'

export type SetState = { doc: SetDoc; sel: string[]; past: SetDoc[]; future: SetDoc[] }
type SetSS = React.Dispatch<React.SetStateAction<SetState | null>>

type Props = {
  state: SetState
  set: SetSS
  name: string
  frame: { width: number; height: number }
  viewRef: React.MutableRefObject<SetView | null>
  onCopy: (canvas: HTMLCanvasElement, name: string) => void
  onStatus: (s: string) => void
}

/** A stand-in tile for a new set (replaced by a picture of the set when it is first saved). */
export function setTile() {
  const c = document.createElement('canvas')
  c.width = 960
  c.height = 540
  const x = c.getContext('2d')!
  x.fillStyle = '#cfd8e3'
  x.fillRect(0, 0, 960, 540)
  x.fillStyle = '#5a6270'
  x.font = '600 48px sans-serif'
  x.textAlign = 'center'
  x.fillText('3D set', 480, 290)
  return c.toDataURL('image/png')
}

/** A change to the set as one undo step. */
export const commit = (set: SetSS, f: (d: SetDoc) => SetDoc, sel?: string[]) =>
  set((s) => {
    if (!s) return s
    const doc = f(s.doc)
    if (doc === s.doc) return sel ? { ...s, sel } : s
    return { ...s, doc, sel: sel ?? s.sel.filter((id) => doc.objects.some((o) => o.id === id)), past: [...s.past.slice(-100), s.doc], future: [] }
  })

const undo = (set: SetSS) => set((s) => s && s.past.length ? { ...s, doc: s.past[s.past.length - 1], past: s.past.slice(0, -1), future: [s.doc, ...s.future] } : s)
const redo = (set: SetSS) => set((s) => s && s.future.length ? { ...s, doc: s.future[0], future: s.future.slice(1), past: [...s.past, s.doc] } : s)

export function SetEditor(props: Props) {
  const { state, set, viewRef } = props
  const host = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<GizmoMode>('translate')
  const [lasso, setLasso] = useState<{ x: number; y: number }[] | null>(null)
  const [loopTool, setLoopTool] = useState(false)
  const [cut, setCut] = useState(true)
  const stateRef = useRef(state)
  stateRef.current = state

  // the view (once), and the set shown in it whenever it changes
  useEffect(() => {
    const v = new SetView(host.current!, {
      onPick: (id, additive, exact) => {
        const s = stateRef.current
        let pick = id
        // a part of a group selects the group (Alt+click: the part itself); stand-ins riding on something stay themselves
        if (pick && !exact) {
          const byId = new Map(s.doc.objects.map((o) => [o.id, o]))
          let o = byId.get(pick)
          while (o?.parent && byId.get(o.parent)?.kind === 'group' && o.kind !== 'figure' && o.kind !== 'group') o = byId.get(o.parent)
          pick = o?.id ?? pick
        }
        if (pick && s.doc.objects.find((o) => o.id === pick)?.kind === 'ground' && !exact) pick = null
        set((x) => x && { ...x, sel: !pick ? (additive ? x.sel : []) : additive ? (x.sel.includes(pick) ? x.sel.filter((i) => i !== pick) : [...x.sel, pick]) : [pick] })
      },
      onCommit: (id, change) => commit(set, (d) => ({ ...d, objects: d.objects.map((o) => (o.id === id ? { ...o, ...change } : o)) })),
    })
    viewRef.current = v
    if (import.meta.env.DEV) (window as unknown as { __setView?: SetView }).__setView = v // (for testing in the browser)
    return () => { v.dispose(); viewRef.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { viewRef.current?.sync(state.doc, state.sel) }, [state.doc, state.sel, viewRef])
  useEffect(() => { viewRef.current?.setMode(mode) }, [mode, viewRef])
  useEffect(() => { viewRef.current?.setCut(cut ? 1.3 : null) }, [cut, viewRef])

  const selected = state.sel.map((id) => state.doc.objects.find((o) => o.id === id)).filter((o): o is SetObj => !!o)
  const del = useCallback(() => {
    const s = stateRef.current
    if (!s.sel.length) return
    const gone = withDescendants(s.doc, s.sel)
    commit(set, (d) => ({ ...d, objects: d.objects.filter((o) => !gone.has(o.id)) }), [])
  }, [set])
  const duplicate = useCallback(() => {
    const s = stateRef.current
    if (!s.sel.length) return
    const all = withDescendants(s.doc, s.sel)
    const map = new Map<string, string>()
    for (const id of all) map.set(id, uid())
    const copies = s.doc.objects.filter((o) => all.has(o.id)).map((o) => ({
      ...o, id: map.get(o.id)!, name: s.sel.includes(o.id) ? `${o.name} copy` : o.name,
      parent: o.parent && map.has(o.parent) ? map.get(o.parent) : o.parent,
      pos: (s.sel.includes(o.id) ? [o.pos[0] + 0.5, o.pos[1], o.pos[2] + 0.5] : o.pos) as V3,
    }))
    commit(set, (d) => ({ ...d, objects: [...d.objects, ...copies] }), s.sel.map((id) => map.get(id)!))
  }, [set])
  const add = (kind: Kind) => {
    const v = viewRef.current
    const t = v ? v.orbit.target : null
    const p = newPiece(kind, t ? [Math.round(t.x * 10) / 10, 0, Math.round(t.z * 10) / 10] : [0, 0, 0])
    commit(set, (d) => ({ ...d, objects: [...d.objects, p] }), [p.id])
  }
  const exportGlb = async () => {
    const v = viewRef.current
    if (!v) return
    try {
      const buf = await v.exportGlb()
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([buf], { type: 'model/gltf-binary' }))
      a.download = `${props.name.replace(/[^\w -]/g, '').trim() || 'set'}.glb`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 5000)
      props.onStatus(`Exported ${a.download}: opens in Blender, Maya, Unreal, Cinema 4D and most 3D programs`)
    } catch (e) { props.onStatus(`Could not export: ${(e as Error).message}`) }
  }
  const copyShot = () => {
    const v = viewRef.current
    if (!v) return
    props.onCopy(v.capture(props.frame.width, props.frame.height), `${props.name.slice(0, 28)} · shot`)
  }

  // keys (not while typing)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return
      const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey
      if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo(set) : undo(set) }
      else if (mod && k === 'y') { e.preventDefault(); redo(set) }
      else if (mod && k === 'd') { e.preventDefault(); duplicate() }
      else if (mod) return
      else if (k === 'delete' || k === 'backspace') del()
      else if (k === 'g') setMode('translate')
      else if (k === 'r') setMode('rotate')
      else if (k === 't') setMode('scale')
      else if (k === 'l') setLoopTool((x) => !x)
      else if (k === 'c') setCut((x) => !x)
      else if (k === 'f') viewRef.current?.frame(stateRef.current.sel)
      else if (k === 'h' && stateRef.current.sel.length) {
        const ids = new Set(stateRef.current.sel)
        commit(set, (d) => ({ ...d, objects: d.objects.map((o) => (ids.has(o.id) ? { ...o, hidden: !o.hidden || undefined } : o)) }))
      } else if (k === 'escape' && stateRef.current.sel.length) { e.stopPropagation(); set((s) => s && { ...s, sel: [] }) }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [set, del, duplicate, viewRef])

  // the loop: drawn over the view, picks what is inside on release
  const loopDown = (e: React.PointerEvent) => {
    if (!loopTool || e.button !== 0) return
    e.preventDefault()
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    setLasso([{ x: e.clientX, y: e.clientY }])
  }
  const loopMove = (e: React.PointerEvent) => { if (lasso) setLasso([...lasso, { x: e.clientX, y: e.clientY }]) }
  const loopUp = (e: React.PointerEvent) => {
    if (!lasso) return
    const v = viewRef.current
    const ids = v && lasso.length > 3 ? v.pickInLoop(lasso) : []
    setLasso(null)
    set((s) => s && { ...s, sel: e.shiftKey ? [...new Set([...s.sel, ...ids])] : ids })
    props.onStatus(ids.length ? `${ids.length} piece${ids.length === 1 ? '' : 's'} selected: ask the AI to change them, or press Delete` : 'Nothing inside the loop')
  }
  const r = host.current?.getBoundingClientRect()

  return (
    <section className="am-center">
      <div className="set-bar">
        <Btn on={mode === 'translate'} onClick={() => setMode('translate')} title="Move (G)"><Move3d size={16} /></Btn>
        <Btn on={mode === 'rotate'} onClick={() => setMode('rotate')} title="Rotate (R)"><Rotate3d size={16} /></Btn>
        <Btn on={mode === 'scale'} onClick={() => setMode('scale')} title="Size (T)"><Scaling size={16} /></Btn>
        <Btn on={loopTool} onClick={() => setLoopTool((x) => !x)} title="Select by drawing a loop round pieces (L); Shift adds"><Lasso size={16} /></Btn>
        <span className="set-sep" />
        <select className="set-add" value="" onChange={(e) => e.target.value && add(e.target.value as Kind)} title="Add a piece where the view is looking">
          <option value="">+ Add piece…</option>
          {Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <Btn onClick={duplicate} disabled={!state.sel.length} title="Duplicate (Ctrl+D)"><Copy size={16} /></Btn>
        <Btn onClick={del} disabled={!state.sel.length} title="Delete (Del)"><Trash2 size={16} /></Btn>
        <span className="set-sep" />
        <Btn onClick={() => undo(set)} disabled={!state.past.length} title="Undo (Ctrl+Z)"><Undo2 size={16} /></Btn>
        <Btn onClick={() => redo(set)} disabled={!state.future.length} title="Redo (Ctrl+Y)"><Redo2 size={16} /></Btn>
        <Btn onClick={() => viewRef.current?.frame(state.sel)} title="Frame the selection, or everything (F)"><Maximize size={16} /></Btn>
        <Btn on={cut} onClick={() => setCut((x) => !x)} title="Cutaway: walls cut at 1.3 m so you can see in (C). Shots always show whole walls"><Scissors size={16} /></Btn>
        <span className="am-spacer" />
        <Btn onClick={copyShot} title="Copy this view as a picture, then Ctrl+V into the storyboard"><Camera size={16} /> <span>Copy shot</span></Btn>
        <Btn onClick={exportGlb} title="Save the set as a GLB file (Blender, Maya, Unreal, Cinema 4D, ...)"><Download size={16} /> <span>Export GLB</span></Btn>
      </div>
      <div className="am-view set-view" ref={host}>
        {loopTool && <div className="set-loop" onPointerDown={loopDown} onPointerMove={loopMove} onPointerUp={loopUp} />}
        {lasso && r && (
          <svg className="set-loop-svg"><polygon points={lasso.map((p) => `${p.x - r.left},${p.y - r.top}`).join(' ')} /></svg>
        )}
        <div className="set-hint">Drag: turn · right drag: pan · wheel: zoom · WASD/QE: fly · click: select (Alt: a part) · G/R/T: move/rotate/size · L: loop · F: frame · H: hide · C: cutaway</div>
        {selected.length > 0 && <div className="set-selnote">{selected.length === 1 ? selected[0].name : `${selected.length} pieces`}</div>}
      </div>
    </section>
  )
}

function Btn({ on, children, ...p }: { on?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={`ed-btn set-btn${on ? ' on' : ''}`} {...p}>{children}</button>
}

// --- the left panel: outliner, the selected piece, the AI ---------------------------------------------------------------
export function SetPanel({ state, set, viewRef }: { state: SetState; set: SetSS; viewRef?: React.MutableRefObject<SetView | null> }) {
  const kids = useMemo(() => {
    const m = new Map<string, SetObj[]>()
    for (const o of state.doc.objects) {
      const k = o.parent ?? ''
      if (!m.has(k)) m.set(k, [])
      m.get(k)!.push(o)
    }
    return m
  }, [state.doc])
  const [open, setOpen] = useState<Set<string>>(new Set())
  const row = (o: SetObj, depth: number): React.ReactNode => {
    const ch = kids.get(o.id) ?? []
    const on = state.sel.includes(o.id)
    return (
      <div key={o.id}>
        <div className={`set-row${on ? ' on' : ''}${o.hidden ? ' hid' : ''}`} style={{ paddingLeft: 4 + depth * 12 }}
          onClick={(e) => set((s) => s && { ...s, sel: e.shiftKey || e.ctrlKey ? (on ? s.sel.filter((i) => i !== o.id) : [...s.sel, o.id]) : [o.id] })}>
          {ch.length ? <button className="set-tw" onClick={(e) => { e.stopPropagation(); setOpen((x) => { const n = new Set(x); n.has(o.id) ? n.delete(o.id) : n.add(o.id); return n }) }}>
            {open.has(o.id) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button> : <span className="set-tw" />}
          <span className="set-name" title={`${o.name} (${KINDS[o.kind].label})`}>{o.name}</span>
          {ch.length > 0 && <span className="set-count">{ch.length}</span>}
          <button className="set-eye" title={o.hidden ? 'Show' : 'Hide (H)'} onClick={(e) => {
            e.stopPropagation()
            commit(set, (d) => ({ ...d, objects: d.objects.map((x) => (x.id === o.id ? { ...x, hidden: !x.hidden || undefined } : x)) }))
          }}>{o.hidden ? <EyeOff size={12} /> : <Eye size={12} />}</button>
        </div>
        {open.has(o.id) && ch.map((c) => row(c, depth + 1))}
      </div>
    )
  }
  // a selected piece inside a closed group opens it
  useEffect(() => {
    const byId = new Map(state.doc.objects.map((o) => [o.id, o]))
    const want = new Set(open)
    for (const id of state.sel) { let p = byId.get(id)?.parent; while (p) { want.add(p); p = byId.get(p)?.parent } }
    if (want.size !== open.size) setOpen(want)
  }, [state.sel]) // eslint-disable-line react-hooks/exhaustive-deps

  const one = state.sel.length === 1 ? state.doc.objects.find((o) => o.id === state.sel[0]) : undefined
  return (
    <div className="set-panel">
      <h4><Box size={13} /> Pieces <span className="set-dim">{state.doc.objects.length}</span></h4>
      <div className="set-tree">{(kids.get('') ?? []).map((o) => row(o, 0))}</div>
      {one ? <PieceProps key={one.id} o={one} doc={state.doc} set={set} /> : state.sel.length > 1
        ? <p className="set-dim set-pad">{state.sel.length} pieces selected</p>
        : <p className="set-dim set-pad">Click a piece to edit it. <Plus size={11} /> Add piece is above the view.</p>}
      <SetAI state={state} set={set} viewRef={viewRef} />
    </div>
  )
}

function NumIn({ v, onChange, step = 0.05, title }: { v: number; onChange: (n: number) => void; step?: number; title?: string }) {
  const [t, setT] = useState(String(v))
  useEffect(() => setT(String(Math.round(v * 1000) / 1000)), [v])
  const done = () => { const n = parseFloat(t); if (Number.isFinite(n) && n !== v) onChange(n); else setT(String(Math.round(v * 1000) / 1000)) }
  return <input className="set-num" type="number" step={step} value={t} title={title} onChange={(e) => setT(e.target.value)} onBlur={done}
    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
}

function PieceProps({ o, doc, set }: { o: SetObj; doc: SetDoc; set: SetSS }) {
  const change = (c: Partial<SetObj>) => commit(set, (d) => ({ ...d, objects: d.objects.map((x) => (x.id === o.id ? cleanObj({ ...x, ...c })! : x)) }))
  const v3row = (label: string, k: 'pos' | 'rot' | 'size', step: number) => (
    <div className="set-prop"><label>{label}</label>
      {[0, 1, 2].map((i) => <NumIn key={i} v={o[k][i]} step={step} title={'xyz'[i]} onChange={(n) => { const a = [...o[k]] as V3; a[i] = n; change({ [k]: a }) }} />)}
    </div>
  )
  const own = withDescendants(doc, [o.id])
  const setOpening = (i: number, c: Partial<Opening> | null) => {
    const list = [...(o.openings ?? [])]
    if (c === null) list.splice(i, 1)
    else list[i] = { ...list[i], ...c }
    change({ openings: list })
  }
  return (
    <div className="set-props">
      <div className="set-prop"><label>Name</label><input className="set-text" value={o.name} onChange={(e) => change({ name: e.target.value })} /></div>
      <div className="set-prop"><label>Kind</label>
        <select value={o.kind} onChange={(e) => change({ kind: e.target.value as Kind })}>
          {Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <input type="color" value={o.color} onChange={(e) => change({ color: e.target.value })} title="Colour" />
      </div>
      {v3row('Position', 'pos', 0.05)}
      {v3row('Turn °', 'rot', 5)}
      {v3row('Size w·h·d', 'size', 0.05)}
      <div className="set-prop"><label>Inside</label>
        <select value={o.parent ?? ''} onChange={(e) => change({ parent: e.target.value || undefined })} title="Put this piece inside another (it moves with it; its position is then relative to it)">
          <option value="">(the set)</option>
          {doc.objects.filter((x) => !own.has(x.id) && x.kind !== 'ground').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </div>
      {(o.kind === 'stairs' || o.kind === 'spiral_stairs' || o.kind === 'shelf') && (
        <div className="set-prop"><label>{o.kind === 'shelf' ? 'Shelves' : 'Steps'}</label><NumIn v={o.steps ?? (o.kind === 'shelf' ? 4 : Math.round(o.size[1] / 0.18))} step={1} onChange={(n) => change({ steps: n })} />
          {o.kind === 'spiral_stairs' && <><label>Turns</label><NumIn v={o.turns ?? 1} step={0.25} onChange={(n) => change({ turns: n })} /></>}
        </div>
      )}
      {o.kind === 'door' && <div className="set-prop"><label>Open °</label><NumIn v={o.open ?? 0} step={10} onChange={(n) => change({ open: n })} /></div>}
      {o.kind === 'figure' && (
        <div className="set-prop"><label>Pose</label>
          <select value={o.pose ?? 'stand'} onChange={(e) => change({ pose: e.target.value as 'stand' | 'sit' })}><option value="stand">Standing</option><option value="sit">Sitting</option></select>
        </div>
      )}
      {(o.kind === 'rock' || o.kind === 'cloud' || o.kind === 'terrain') && (
        <div className="set-prop"><label>Variation</label><NumIn v={o.seed ?? 1} step={1} onChange={(n) => change({ seed: n })} /></div>
      )}
      {o.kind === 'wall' && (
        <div className="set-openings">
          <div className="set-prop"><label>Openings</label>
            <button className="ed-btn" onClick={() => change({ openings: [...(o.openings ?? []), { kind: 'door', at: 0, w: 0.9, h: 2.05, sill: 0 }] })}>+ Door</button>
            <button className="ed-btn" onClick={() => change({ openings: [...(o.openings ?? []), { kind: 'window', at: 0, w: 1.2, h: 1.2, sill: 0.9 }] })}>+ Window</button>
            <button className="ed-btn" onClick={() => change({ openings: [...(o.openings ?? []), { kind: 'arch', at: 0, w: 1.4, h: 2.4, sill: 0 }] })}>+ Arch</button>
          </div>
          {(o.openings ?? []).map((q, i) => (
            <div className="set-prop set-op" key={i}>
              <select value={q.kind} onChange={(e) => setOpening(i, { kind: e.target.value as Opening['kind'] })}>
                <option value="door">Door</option><option value="window">Window</option><option value="arch">Arch</option>
              </select>
              <NumIn v={q.at} title="along the wall from its middle" onChange={(n) => setOpening(i, { at: n })} />
              <NumIn v={q.w} title="width" onChange={(n) => setOpening(i, { w: n })} />
              <NumIn v={q.h} title="height" onChange={(n) => setOpening(i, { h: n })} />
              {q.kind === 'window' && <NumIn v={q.sill} title="sill height" onChange={(n) => setOpening(i, { sill: n })} />}
              <button className="set-eye" title="Remove" onClick={() => setOpening(i, null)}><Trash2 size={12} /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// --- the AI ------------------------------------------------------------------------------------------------------------
type AiStatus = { ok: boolean; model: string; models?: string[]; error?: string; critic?: string; criticOk?: boolean }
type Critique = { ok?: boolean; problems?: string[]; ms?: number; error?: string }
function SetAI({ state, set, viewRef }: { state: SetState; set: SetSS; viewRef?: React.MutableRefObject<SetView | null> }) {
  const [look, setLook] = useState(false) // (off by default: in tests the look-and-fix round changed little and sometimes made things worse)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<number | null>(null)
  const [phase, setPhase] = useState('building')
  const [now, setNow] = useState(0)
  const [reply, setReply] = useState<{ text: string; error?: boolean } | null>(null)
  const [status, setStatus] = useState<AiStatus | null>(null)
  useEffect(() => { fetch('/api/ed/set/ai').then((r) => r.json()).then(setStatus).catch(() => setStatus({ ok: false, model: '', error: 'no service' })) }, [])
  useEffect(() => { if (busy === null) return; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t) }, [busy])
  const sel = state.sel
  const run = async () => {
    const prompt = text.trim()
    if (!prompt || busy !== null) return
    setBusy(Date.now())
    setReply(null)
    const before = state.doc
    try {
      const ask = async (p: AskPayload): Promise<AskAnswer> => {
        if (!p.prompt.startsWith('LOOK:')) setPhase(p.prompt.startsWith('FIX:') ? 'fixing overlaps' : 'building')
        const res = await fetch('/api/ed/set/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p) })
        const body = await res.json().catch(() => ({}))
        return !res.ok && !body.error ? { error: `the service answered ${res.status}` } : body
      }
      let r = await aiEdit(before, prompt, sel, ask, 1)
      if (r.error && !r.rounds.length) throw new Error(r.error)
      // look at the result: render it from two sides, let the vision model say what is wrong, and fix that once
      let seen = ''
      const v = viewRef?.current
      if (look && status?.criticOk && v) {
        setPhase('looking at it')
        v.sync(r.doc, [])
        const roots = r.added.filter((id) => { const p = r.doc.objects.find((o) => o.id === id)?.parent; return !p || !r.added.includes(p) })
        const images = v.reviewShots(roots.length && roots.length < r.doc.objects.length / 2 ? roots : [])
        const c: Critique = await fetch('/api/ed/set/critic', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt, images }) })
          .then((x) => x.json()).catch((e) => ({ error: String(e) }))
        if (c.problems?.length) {
          setPhase('fixing what it saw')
          const fix = `LOOK: renders of your result for the request "${prompt}" show these problems:\n${c.problems.map((p) => `- ${p}`).join('\n')}\n` +
            'Fix them with as few changes as possible (move, resize, turn, add or delete pieces). Keep everything else.'
          const r2 = await aiEdit(r.doc, fix, [], ask, 0)
          if (!r2.error || r2.rounds.length) {
            seen = ` Looked at it and fixed: ${c.problems.join('; ')}.`
            r = { ...r2, rounds: [...r.rounds, ...r2.rounds], added: [...r.added, ...r2.added].filter((id) => r2.doc.objects.some((o) => o.id === id)) }
          } else seen = ` Looked at it (${c.problems.join('; ')}) but the fix failed: ${r2.error}.`
        } else if (c.error) seen = ` (The look-over failed: ${c.error}.)`
        else seen = ' Looked at it: fine.'
      }
      const ids = new Set(r.added)
      const top = r.added.filter((id) => { const p = r.doc.objects.find((o) => o.id === id)?.parent; return !p || !ids.has(p) })
      set((s) => s && { ...s, doc: r.doc, sel: top.length ? top : s.sel.filter((id) => r.doc.objects.some((o) => o.id === id)),
        past: [...s.past.slice(-100), s.doc], future: [] })
      const sum = (k: 'added' | 'changed' | 'deleted') => r.rounds.reduce((a, x) => a + x[k], 0)
      const parts = [sum('added') && `+${sum('added')} added`, sum('changed') && `${sum('changed')} changed`, sum('deleted') && `${sum('deleted')} removed`].filter(Boolean)
      const secs = Math.round(r.rounds.reduce((a, x) => a + x.ms, 0) / 100) / 10
      const left = r.rounds[r.rounds.length - 1].problems
      setReply({ text: `${r.rounds[0].say} (${parts.join(', ')}; ${secs} s${r.rounds.length > 1 ? `, ${r.rounds.length - 1} fix-up round` : ''})` +
        `${left.length ? `. Still ${left.length} problem${left.length === 1 ? '' : 's'}: ${left.slice(0, 3).join('; ')}` : ''}.${seen} Ctrl+Z undoes it.` })
      setText('')
    } catch (e) {
      setReply({ text: `Could not change the set: ${(e as Error).message}`, error: true })
    } finally { setBusy(null) }
  }
  return (
    <div className="am-prompt set-ai">
      <h4><Sparkles size={13} /> Change with AI <span className="am-exp">local · experimental</span></h4>
      <div className="set-dim">{sel.length ? `For the ${sel.length} selected piece${sel.length === 1 ? '' : 's'} (Esc: the whole set)` : 'For the whole set (select pieces, or L and draw a loop, to aim it)'}</div>
      <textarea rows={4} value={text} disabled={busy !== null}
        placeholder={sel.length ? 'e.g. redo this as a gothic arch; make these into a long bench; turn it to face the door' : 'e.g. add a spiral staircase in the hall; make the living room a gothic hall with columns; two people riding a flying whale'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run() } }} />
      <button className="ed-btn primary" onClick={run} disabled={busy !== null || !text.trim() || (status !== null && !status.ok)}>
        <Sparkles size={14} /> {busy !== null ? `${phase[0].toUpperCase()}${phase.slice(1)}… ${Math.max(0, Math.round((now - busy) / 1000))} s` : 'Change (Ctrl+Enter)'}
      </button>
      {reply && <p className={reply.error ? 'ex-error' : 'set-reply'}>{reply.text}</p>}
      {status && !status.ok && <p className="ex-error">The local model is not available: {status.error}</p>}
      {status?.ok && <p className="set-dim">Model: {status.model}</p>}
      {status?.ok && <label className="set-dim"><input type="checkbox" checked={look && !!status.criticOk} disabled={!status.criticOk} onChange={(e) => setLook(e.target.checked)} />
        {' '}Look at the result and fix it ({status.criticOk ? status.critic : `needs ${status.critic ?? 'a vision model'}`})</label>}
    </div>
  )
}
