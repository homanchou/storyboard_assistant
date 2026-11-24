/**
 * The asset manager: a click on a project asset opens it here, in a modal over the storyboard, so the open frame,
 * its layers and the timeline stay exactly as they were (closing it cancels whatever was not kept).
 *  - a picture: Copy it; Simulate camera move (a new asset), Make 3D model, Predict floor plan, Change with AI
 *  - a 3D model: turn it like a camera, the lens and Copy shot in the bar under the view
 *  - a floor plan: Floor plan / 3D view (top right); the plan is drawn and saved as it changes; the 3D view flies
 *    through its set; the picture it was predicted from is shown beside both
 * What leaves an asset is a copy: Copy (or Copy shot) puts it on the clipboard, and Ctrl+V pastes it into the panel
 * clicked last (Layers: a new layer; Project frames: a new frame; Project assets: a new asset). A shot taken in a 3D
 * view keeps its camera, so Simulate camera move on it picks the 3D view up again from there.
 */
import { useEffect, useRef, useState } from 'react'
import { Box, Camera, Copy, House, Map as MapIcon, Sparkles, Trash2, X, Check } from 'lucide-react'
import { aiGenerate, api, type Asset } from './api'
import { CameraControls, CameraView, NO_MOVE, type CamMoves, type CamScene } from './CameraTool'
import { ModelPanel, ModelStage, ShotBar, newStage, type ShotMeta, type Stage3D, type StageHandle } from './Model3D'
import { PlanPanel, PlanView, cleanPlan, planPicture, type PlanState } from './SetPlan'
import { newCanvas, ctx2d } from './doc'
import { SetEditor, SetPanel, type SetState } from './set3d/SetEditor'
import { cleanSet } from './set3d/setModel'
import type { SetView } from './set3d/setView'

export type AmOpen = { asset: Asset; tab?: 'plan' | '3d'; shot?: ShotMeta }

type Props = {
  open: AmOpen
  slug: string
  frame: { width: number; height: number } // the project's frame size: shots are taken at its shape
  assets: Asset[]
  aiReady: boolean; aiWait: string
  onClose: () => void
  onAssets: (list: Asset[]) => void
  onOpen: (o: AmOpen) => void // show another asset here (a new plan, a shot's source)
  onCopy: (canvas: HTMLCanvasElement, name: string, shot?: ShotMeta) => void
  onPredict: (canvas: HTMLCanvasElement, name: string) => void
  onMakeModel: (canvas: HTMLCanvasElement, name: string) => void
  onGenerate: (a: Asset) => void
  onDelete: (a: Asset) => void
  onStatus: (s: string) => void
  assetImage: (id: string) => Promise<HTMLCanvasElement>
  onBusy: (label: string) => { job: string; done: () => void } | null // the busy card while an AI request runs
}

export default function AssetManager(props: Props) {
  const { open, slug, onClose, onAssets } = props
  const a = open.asset
  const kind = a.set ? 'set' : a.plan ? 'plan' : a.model ? 'model' : 'image'
  const [name, setName] = useState(a.name)
  useEffect(() => setName(a.name), [a.id, a.name])
  const rename = async () => {
    const n = name.trim()
    if (!n || n === a.name) return setName(a.name)
    try { onAssets(await api.renameAsset(slug, a.id, n)) } catch (e) { props.onStatus(`Could not rename: ${(e as Error).message}`) }
  }
  const [tab, setTab] = useState<'plan' | '3d'>(open.tab ?? (open.shot ? '3d' : 'plan'))
  useEffect(() => setTab(open.tab ?? (open.shot ? '3d' : 'plan')), [open])

  // Esc closes (unless a dialog is open on top of this one, or a box is being typed in)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.ed-modal')) return
      const t = e.target as HTMLElement | null
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return t.blur()
      onClose()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])

  const badge = kind === 'set' ? '3D set (experimental)' : kind === 'plan' ? 'Floor plan' : kind === 'model' ? '3D model' : `Picture · ${a.width} × ${a.height}`
  return (
    <div className="am" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="am-box" role="dialog" aria-label={`Asset: ${a.name}`}>
        <header className="am-head">
          {kind === 'plan' ? <MapIcon size={16} /> : kind === 'model' || kind === 'set' ? <Box size={16} /> : <Camera size={16} />}
          <input className="am-name" value={name} onChange={(e) => setName(e.target.value)} onBlur={rename}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} title="Asset name" />
          <span className="am-badge">{badge}</span>
          <span className="am-spacer" />
          {kind === 'plan' && (
            <div className="am-tabs" role="tablist">
              <button role="tab" aria-selected={tab === 'plan'} className={tab === 'plan' ? 'on' : ''} onClick={() => setTab('plan')} title="Draw the rooms from above">Floor plan</button>
              <button role="tab" aria-selected={tab === '3d'} className={tab === '3d' ? 'on' : ''} onClick={() => setTab('3d')} title="Fly a camera through the set (G)">3D view</button>
            </div>
          )}
          <button className="ed-icon" onClick={() => props.onDelete(a)} title="Delete this asset…"><Trash2 size={15} /></button>
          <button className="ed-icon am-close" onClick={onClose} title="Close (Esc): the storyboard is just as it was"><X size={18} /></button>
        </header>
        {kind === 'set' ? <SetBody key={a.id} {...props} />
          : kind === 'plan' ? <PlanBody key={a.id} {...props} tab={tab} setTab={setTab} />
          : kind === 'model' ? <ModelBody key={`${a.id}|${open.shot ? 'shot' : ''}`} {...props} />
            : <ImageBody key={a.id} {...props} />}
      </div>
    </div>
  )
}

// --- a 3D view: the stage, its panel and the shot bar ------------------------------------------------------------------
function useShot(props: Props, stage: Stage3D | null, handle: React.MutableRefObject<StageHandle | null>) {
  const [copied, setCopied] = useState(false)
  useEffect(() => { if (!copied) return; const t = window.setTimeout(() => setCopied(false), 1600); return () => window.clearTimeout(t) }, [copied])
  const copy = () => {
    const h = handle.current
    if (!stage || !h) return
    const W = props.frame.width, H = props.frame.height
    const canvas = h.capture(W, H)
    const mm = Math.round(stage.lens * stage.moves.zoom)
    const shot: ShotMeta = { asset: stage.asset.id, rig: h.rig(), moves: stage.moves, lens: stage.lens, near: stage.near }
    props.onCopy(canvas, `${stage.asset.name.slice(0, 28)} · ${mm} mm`, shot)
    setCopied(true)
  }
  return { copied, copy }
}

function View3D({ props, stage, setStage }: { props: Props; stage: Stage3D; setStage: React.Dispatch<React.SetStateAction<Stage3D | null>> }) {
  const handle = useRef<StageHandle | null>(null)
  const change = (s: Partial<Stage3D>) => setStage((x) => x && { ...x, ...s })
  const { copied, copy } = useShot(props, stage, handle)
  return (
    <>
      <aside className="ed-options am-left">
        <ModelPanel stage={stage} onChange={change} handle={handle} />
        {!stage.plan && <ModelPrompt props={props} stage={stage} handle={handle} />}
      </aside>
      <section className="am-center">
        <div className="am-view">
          <ModelStage stage={stage} aspect={props.frame.width / props.frame.height} handle={handle} onChange={change} onClose={props.onClose} />
        </div>
        <ShotBar stage={stage} onChange={change} onCopy={copy} copied={copied} />
      </section>
    </>
  )
}

function ModelBody(props: Props) {
  const [stage, setStage] = useState<Stage3D | null>(() => newStage(props.open.asset, undefined, props.open.shot))
  return stage ? <div className="am-body"><View3D props={props} stage={stage} setStage={setStage} /></div> : null
}

// --- a 3D set (experimental) -------------------------------------------------------------------------------------------
function SetBody(props: Props) {
  const { open, slug, onAssets } = props
  const [ed, setEd] = useState<SetState | null>(null)
  const [error, setError] = useState('')
  const view = useRef<SetView | null>(null)
  const saved = useRef<unknown>(null)
  const timer = useRef(0)
  const pending = useRef<SetState['doc'] | null>(null)
  const flush = () => {
    window.clearTimeout(timer.current)
    const doc = pending.current
    pending.current = null
    if (!doc) return
    saved.current = doc
    const v = view.current
    const out = v ? { ...doc, camera: v.cameraState() } : doc
    const image = v ? v.capture(960, 540).toDataURL('image/png') : null
    api.saveSet(slug, open.asset.id, out, image).then(onAssets).catch((e) => props.onStatus(`Could not save the set: ${(e as Error).message}`))
  }
  useEffect(() => {
    let stop = false
    ;(async () => {
      try {
        const r = await fetch(open.asset.set!)
        if (!r.ok) throw new Error(`could not read it (${r.status})`)
        const doc = cleanSet(await r.json())
        if (stop) return
        saved.current = doc
        setEd({ doc, sel: [], past: [], future: [] })
      } catch (e) { if (!stop) setError(`Could not open the set: ${(e as Error).message}`) }
    })()
    return () => { stop = true; if (!pending.current && saved.current && view.current) pending.current = saved.current as SetState['doc']; flush() } // (closing saves, the view's camera too)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // saved a moment after it changes
    if (!ed || ed.doc === saved.current) return
    pending.current = ed.doc
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(flush, 1200)
  }, [ed?.doc]) // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="am-body"><p className="ex-error am-msg">{error}</p></div>
  if (!ed) return <div className="am-body"><p className="am-msg">Opening the set…</p></div>
  return (
    <div className="am-body">
      <aside className="ed-options am-left set-left"><SetPanel state={ed} set={setEd} viewRef={view} /></aside>
      <SetEditor state={ed} set={setEd} name={open.asset.name} frame={props.frame} viewRef={view}
        onCopy={(c, n) => props.onCopy(c, n)} onStatus={props.onStatus} />
    </div>
  )
}

// --- a floor plan ------------------------------------------------------------------------------------------------------
function PlanBody(props: Props & { tab: 'plan' | '3d'; setTab: (t: 'plan' | '3d') => void }) {
  const { open, slug, tab, setTab, onAssets } = props
  const [ed, setEd] = useState<PlanState | null>(null)
  const [error, setError] = useState('')
  const saved = useRef<unknown>(null)
  const timer = useRef(0)
  const pending = useRef<PlanState['plan'] | null>(null)
  const flush = () => {
    window.clearTimeout(timer.current)
    const plan = pending.current
    pending.current = null
    if (!plan) return
    saved.current = plan
    api.savePlan(slug, open.asset.id, plan, planPicture(plan).toDataURL('image/png'))
      .then(onAssets).catch((e) => props.onStatus(`Could not save the plan: ${(e as Error).message}`))
  }
  useEffect(() => {
    let stop = false
    ;(async () => {
      try {
        const r = await fetch(open.asset.plan!)
        if (!r.ok) throw new Error(`could not read it (${r.status})`)
        const plan = cleanPlan(await r.json())
        if (stop) return
        saved.current = plan
        setEd({ asset: open.asset, plan, sel: null, tool: 'select', past: [], future: [] })
      } catch (e) { if (!stop) setError(`Could not open the plan: ${(e as Error).message}`) }
    })()
    return () => { stop = true; flush() } // (closing saves what changed)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // saved a moment after it changes
    if (!ed || ed.plan === saved.current) return
    pending.current = ed.plan
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(flush, 800)
  }, [ed?.plan]) // eslint-disable-line react-hooks/exhaustive-deps

  // the 3D view: the set built from the plan as it is when the view opens (a shot's camera the first time)
  const [stage, setStage] = useState<Stage3D | null>(null)
  const firstShot = useRef(open.shot)
  useEffect(() => {
    if (tab !== '3d' || !ed) return setStage(null)
    if (!ed.plan.rooms.length) { props.onStatus('Draw a room first'); return setTab('plan') }
    flush()
    setStage(newStage(open.asset, ed.plan, firstShot.current))
    firstShot.current = undefined
  }, [tab, !!ed]) // eslint-disable-line react-hooks/exhaustive-deps

  const source = ed?.plan.source ?? ed?.plan.projection?.image
  if (error) return <div className="am-body"><p className="ex-error am-msg">{error}</p></div>
  if (!ed) return <div className="am-body"><p className="am-msg">Opening the plan…</p></div>
  return (
    <div className="am-body">
      {tab === 'plan' || !stage ? (
        <>
          <aside className="ed-options am-left">
            <PlanPanel state={ed} set={setEd} />
            <PlanPrompt props={props} state={ed} set={setEd} />
          </aside>
          <section className="am-center"><div className="am-view">
            <PlanView key={open.asset.id} state={ed} set={setEd} onGenerate={() => setTab('3d')} />
          </div></section>
        </>
      ) : <View3D props={props} stage={stage} setStage={setStage} />}
      {source && <SourceCard image={source} />}
    </div>
  )
}

/** Change with AI (experimental): the plan rewritten from words by the local vision model (planedit.py). The
 *  answer replaces the plan as one step, so Ctrl+Z puts it back. */
function PlanPrompt({ props, state, set }: { props: Props; state: PlanState; set: React.Dispatch<React.SetStateAction<PlanState | null>> }) {
  const [text, setText] = useState('')
  const [last, setLast] = useState('')
  const run = async () => {
    const instruction = text.trim()
    if (!instruction || !props.aiReady) return
    const b = props.onBusy(`Changing the plan: "${instruction.slice(0, 60)}" (usually 10–30 s)`)
    if (!b) return
    const before = state.plan
    try {
      const res = await fetch('/ai/planedit', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plan: before, instruction, job: b.job }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.detail || body.error || `The AI service answered ${res.status}`)
      const plan = cleanPlan(body.plan)
      if (!plan.rooms.length) throw new Error('the answer had no rooms')
      set((s) => s && { ...s, plan, sel: null, past: [...s.past.slice(-80), s.plan], future: [] })
      const d = (k: 'rooms' | 'openings' | 'props' | 'figures') => (plan[k]?.length ?? 0) - (before[k]?.length ?? 0)
      const parts = ([['rooms', 'room'], ['openings', 'opening'], ['props', 'prop'], ['figures', 'stand-in']] as const)
        .map(([k, w]) => [d(k), w] as const).filter(([n]) => n).map(([n, w]) => `${n > 0 ? '+' : ''}${n} ${w}${Math.abs(n) === 1 ? '' : 's'}`)
      setLast(instruction)
      setText('')
      props.onStatus(`Changed the plan${parts.length ? ` (${parts.join(', ')})` : ''}. A guess: check it, Ctrl+Z puts it back`)
    } catch (e) {
      props.onStatus(`Could not change the plan: ${(e as Error).message}`)
    } finally { b.done() }
  }
  return (
    <div className="am-prompt">
      <h4><Sparkles size={13} /> Change with AI <span className="am-exp">experimental</span></h4>
      <textarea rows={3} value={text} placeholder="e.g. add a 3 × 4 m kitchen south of the room, through a doorway; brick walls; a table with four chairs"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run() } }} />
      <button className="ed-btn" onClick={run} disabled={!text.trim() || !props.aiReady}>Change the plan (Ctrl+Enter)</button>
      {last && <p className="ed-hint">Last: “{last}”. Ctrl+Z puts the plan back.</p>}
      {!props.aiReady && <p className="ed-hint">The AI {props.aiWait === 'off' ? 'service is not running' : 'is loading…'}</p>}
    </div>
  )
}

/** Change with AI on a 3D model (experimental): the model is photographed as it is turned now, the picture changed by
 *  the prompt, and the result goes to Make 3D model, which builds a new model (the original stays as it was). The
 *  new mesh is rebuilt from that one view, so its back is a guess and some detail is lost each time. */
function ModelPrompt({ props, stage, handle }: { props: Props; stage: Stage3D; handle: React.MutableRefObject<StageHandle | null> }) {
  const [text, setText] = useState('')
  const run = async () => {
    const want = text.trim()
    const h = handle.current
    if (!want || !h || !props.aiReady) return
    const b = props.onBusy(`Changing "${stage.asset.name.slice(0, 30)}": "${want.slice(0, 50)}"`)
    if (!b) return
    try {
      // the model as big as it will go in a square (the edit sees detail), on a plain light background
      const shot = h.capture(2048, 2048)
      const px = ctx2d(shot).getImageData(0, 0, shot.width, shot.height).data
      let x0 = shot.width, y0 = shot.height, x1 = -1, y1 = -1
      for (let y = 0; y < shot.height; y += 2) for (let x = 0; x < shot.width; x += 2) {
        if (px[(y * shot.width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
      }
      if (x1 < 0) throw new Error('nothing of the model is in view')
      const side = Math.max(x1 - x0, y1 - y0) * 1.25
      const flat = newCanvas(1024, 1024)
      const x = ctx2d(flat)
      x.fillStyle = '#ebeae6'; x.fillRect(0, 0, 1024, 1024)
      x.drawImage(shot, (x0 + x1) / 2 - side / 2, (y0 + y1) / 2 - side / 2, side, side, 0, 0, 1024, 1024)
      const prompt = `${want.replace(/[.\s]+$/, '')}. Keep everything else the same: the same object, the same grey clay material, ` +
        'the same view and the same plain light background.'
      const r = await aiGenerate(prompt, flat.toDataURL('image/png'), 'same', 7)
      const img = new Image()
      img.src = r.image
      await img.decode()
      const out = newCanvas(img.naturalWidth, img.naturalHeight)
      ctx2d(out).drawImage(img, 0, 0)
      setText('')
      props.onStatus('Changed the picture of the model: check it in Make 3D model, then make the new model (the original stays)')
      props.onMakeModel(out, `${stage.asset.name.slice(0, 22)} + ${want.slice(0, 20)}`)
    } catch (e) {
      props.onStatus(`Could not change the model: ${(e as Error).message}`)
    } finally { b.done() }
  }
  return (
    <div className="am-prompt">
      <h4><Sparkles size={13} /> Change with AI <span className="am-exp">experimental</span></h4>
      <textarea rows={3} value={text} placeholder="e.g. add a tall round tower on the right; make the roof flat; add a balcony"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run() } }} />
      <button className="ed-btn" onClick={run} disabled={!text.trim() || !props.aiReady}>Change it (Ctrl+Enter)</button>
      <p className="ed-hint">Turn the model so the change shows, then describe it. A new model is made from this view (about 40 s); the back is a guess.</p>
    </div>
  )
}

/** The picture a plan was predicted from, in a corner to compare with (click: bigger). */
function SourceCard({ image }: { image: string }) {
  const [big, setBig] = useState(false)
  const [hidden, setHidden] = useState(false)
  if (hidden) return <button className="am-source-show ed-btn" onClick={() => setHidden(false)}>Show the picture</button>
  return (
    <figure className={`am-source ${big ? 'big' : ''}`} title="The picture this plan was predicted from (click: bigger or smaller)">
      <img src={image} alt="The picture the plan came from" onClick={() => setBig((b) => !b)} draggable={false} />
      <figcaption>From this picture <button className="ed-icon" onClick={() => setHidden(true)} title="Hide"><X size={12} /></button></figcaption>
    </figure>
  )
}

// --- a picture -----------------------------------------------------------------------------------------------------------
function ImageBody(props: Props) {
  const { open, assets } = props
  const a = open.asset
  const [img, setImg] = useState<HTMLCanvasElement | null>(null)
  const [url, setUrl] = useState('')
  const [mode, setMode] = useState<'view' | 'camera'>('view')
  const [moves, setMoves] = useState<CamMoves>({ ...NO_MOVE })
  const [scene, setScene] = useState<CamScene>({ depth: 3, mm: 31 })
  const [copied, setCopied] = useState(false)
  useEffect(() => { if (!copied) return; const t = window.setTimeout(() => setCopied(false), 1600); return () => window.clearTimeout(t) }, [copied])
  useEffect(() => {
    let stop = false
    props.assetImage(a.id).then((c) => { if (!stop) { setImg(c); setUrl(c.toDataURL('image/png')) } })
      .catch((e) => props.onStatus(`Could not open the picture: ${(e as Error).message}`))
    return () => { stop = true }
  }, [a.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const from = a.shot ? assets.find((x) => x.id === a.shot!.asset && (x.plan || x.model)) : undefined
  /** On white, for the camera and the AI (they film paper, not transparency). */
  const onWhite = () => {
    const c = newCanvas(img!.width, img!.height)
    const x = ctx2d(c)
    x.fillStyle = '#fff'
    x.fillRect(0, 0, c.width, c.height)
    x.drawImage(img!, 0, 0)
    return c
  }
  const camera = () => {
    if (from && a.shot) return props.onOpen({ asset: from, tab: '3d', shot: a.shot })
    setMoves({ ...NO_MOVE })
    setMode('camera')
  }
  const keepCamera = async (image: string, label: string) => {
    const c = newCanvas(img!.width, img!.height)
    const im = new Image()
    await new Promise((res, rej) => { im.onload = res; im.onerror = rej; im.src = image })
    ctx2d(c).drawImage(im, 0, 0, c.width, c.height)
    const n = `${a.name.slice(0, 24)} · ${label.slice(0, 32)}`
    props.onAssets(await api.addAsset(props.slug, n, c.toDataURL('image/png')))
    props.onStatus(`Simulated camera move: kept as a new asset "${n}"; the original is unchanged`)
    setMode('view')
  }

  if (mode === 'camera' && img) {
    return (
      <div className="am-body">
        <aside className="ed-options am-left">
          <h4>Simulate camera move</h4>
          <p className="ed-hint">The picture's depth makes a small 3D scene; the AI fills what the new view shows. The result is kept as a new asset.</p>
          <CameraControls moves={moves} scene={scene} onMoves={setMoves} />
          <button className="ed-btn" onClick={() => setMode('view')}><X size={14} /> Back to the picture</button>
        </aside>
        <section className="am-center"><div className="am-view">
          <CameraView source={{ key: `${a.id}|cam`, canvas: onWhite() }} moves={moves} onMoves={setMoves} aiReady={props.aiReady}
            aiWait={props.aiWait} onScene={setScene} onApply={keepCamera} onCancel={() => setMode('view')} />
        </div></section>
      </div>
    )
  }
  return (
    <div className="am-body">
      <aside className="ed-options am-left">
        <h4>Picture</h4>
        <button className={`ed-btn primary ${copied ? 'done' : ''}`} disabled={!img}
          onClick={() => { props.onCopy(img!, a.name, a.shot); setCopied(true) }}
          title="Then click Layers, Project frames or Project assets and press Ctrl+V">
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
        </button>
        <p className="ed-hint">Ctrl+V pastes it into the panel you click last: Layers (a new layer), Project frames (a new frame) or Project assets. Or drag the asset's tile onto a frame.</p>
        <h4>Make something from it</h4>
        <button className="ed-btn" disabled={!img} onClick={camera}
          title={from ? `Taken in the 3D view of “${from.name}”: pick that camera up again` : 'From the picture\'s depth; the result is a new asset'}>
          <Camera size={14} /> {from ? `Camera move (3D: ${from.name.slice(0, 18)})` : 'Simulate camera move'}
        </button>
        <button className="ed-btn" disabled={!img || !props.aiReady} onClick={() => props.onMakeModel(img!, a.name)}
          title="The picture's main subject as a 3D model asset (grey clay)"><Box size={14} /> Make 3D model…</button>
        <button className="ed-btn" disabled={!img || !props.aiReady} onClick={() => props.onPredict(onWhite(), a.name)}
          title="A floor plan asset around the picture's camera (rooms, doors, windows), to fly through in 3D"><House size={14} /> Predict floor plan</button>
        <button className="ed-btn" onClick={() => props.onGenerate(a)} disabled={!props.aiReady}
          title="New assets from this one with a prompt: edit it, extend it past its edges, a turnaround…"><Sparkles size={14} /> Change with AI…</button>
        {!props.aiReady && <p className="ed-hint">The AI {props.aiWait === 'off' ? 'service is not running' : `is loading${props.aiWait ? `: ${props.aiWait}` : '…'}`}</p>}
      </aside>
      <section className="am-center"><div className="am-view"><div className="am-picture">
        {url ? <img src={url} alt={a.name} draggable={false} /> : <p className="am-msg">Opening…</p>}</div>
      </div></section>
    </div>
  )
}
