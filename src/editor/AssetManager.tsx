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
import { api, type Asset } from './api'
import { CameraControls, CameraView, NO_MOVE, type CamMoves, type CamScene } from './CameraTool'
import { ModelPanel, ModelStage, ShotBar, newStage, type ShotMeta, type Stage3D, type StageHandle } from './Model3D'
import { PlanPanel, PlanView, cleanPlan, planPicture, type PlanState } from './SetPlan'
import { newCanvas, ctx2d } from './doc'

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
}

export default function AssetManager(props: Props) {
  const { open, slug, onClose, onAssets } = props
  const a = open.asset
  const kind = a.plan ? 'plan' : a.model ? 'model' : 'image'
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

  const badge = kind === 'plan' ? 'Floor plan' : kind === 'model' ? '3D model' : `Picture · ${a.width} × ${a.height}`
  return (
    <div className="am" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="am-box" role="dialog" aria-label={`Asset: ${a.name}`}>
        <header className="am-head">
          {kind === 'plan' ? <MapIcon size={16} /> : kind === 'model' ? <Box size={16} /> : <Camera size={16} />}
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
        {kind === 'plan' ? <PlanBody key={a.id} {...props} tab={tab} setTab={setTab} />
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
      <aside className="ed-options am-left"><ModelPanel stage={stage} onChange={change} handle={handle} /></aside>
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
          <aside className="ed-options am-left"><PlanPanel state={ed} set={setEd} /></aside>
          <section className="am-center"><div className="am-view">
            <PlanView key={open.asset.id} state={ed} set={setEd} onGenerate={() => setTab('3d')} />
          </div></section>
        </>
      ) : <View3D props={props} stage={stage} setStage={setStage} />}
      {source && <SourceCard image={source} />}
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
