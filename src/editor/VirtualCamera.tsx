/**
 * The virtual camera (Image menu): the open frame's 3D background and its drawn layers, staged in 3D so the camera can
 * move and the whole frame follows. Each drawn layer is a flat card at its depth (metres from the frame's camera);
 * the background renders again from the new camera, and the cards move with parallax (vcam.ts).
 *
 * Two views of the same staging: through the camera (what the new frame will be, the frame border in the middle), and
 * the scene view: a camera of the viewer's own, with the shot's camera drawn as an object and its frustum, and the
 * cards standing in the set. The moves are counted from the frame's camera (all zero: the frame as it is).
 *
 * "Save as next frame" makes a copy of the frame after this one with the new camera; "Apply to this frame" changes
 * this one (Ctrl+Z undoes it). Both keep each layer's new depth, so the next move starts from there.
 */
import { useEffect, useRef, useState } from 'react'
import { Box, Clapperboard, Eye, EyeOff, Loader2, RotateCcw, Video, X } from 'lucide-react'
import * as THREE from 'three'
import { CameraControls, NO_MOVE, type CamMoves } from './camMoves'
import { View3D, cameraPose, normStyle, type NavStyle, type Slice } from './view3d'
import { PRIMES, borderIn, clamp, store, useSize } from './AssetWindow'
import { cardCorners, cardMesh, cardOf, depthFrom, disposeMesh, moveMesh, shotCorners, type Card, type Pose } from './vcam'
import { warp } from './warp'
import type { Asset, Smart3D, V3 } from './api'
import type { FrameDoc, Layer } from './doc'

/** What the camera made: the background's new shot and each card's layer in the new frame (by its index in the
 *  frame's layers; canvas null: it went behind the camera, so it is hidden). */
export type VcamResult = {
  bg: { index: number; canvas: HTMLCanvasElement; slices: Slice[]; smart: Smart3D; name: string } // (slices: the scene's, by depth)
  layers: { index: number; canvas: HTMLCanvasElement | null; depth: number }[]
  moves: string // the move in words, for the status line
}

type Props = {
  doc: FrameDoc
  bg: Layer // the frame's 3D background (a smart 3D layer)
  asset: Asset // its 3D asset
  onDone: (r: VcamResult, where: 'here' | 'next') => Promise<void>
  onStatus: (s: string) => void
  onClose: () => void
}

const GEOM = 'storyboard.vcamWindow'
const NAV = 'storyboard.nav3d'

/** The frame's moves plus the virtual camera's: each move adds (zoom multiplies), which is exact for cameraPose. */
export function addMoves(a: CamMoves, b: CamMoves): CamMoves {
  return { pan: a.pan + b.pan, tilt: a.tilt + b.tilt, roll: a.roll + b.roll, dolly: a.dolly + b.dolly, truck: a.truck + b.truck,
    pedestal: a.pedestal + b.pedestal, arc: a.arc + b.arc, crane: a.crane + b.crane, zoom: a.zoom * b.zoom }
}

export default function VirtualCamera(props: Props) {
  const { doc, bg, onClose } = props
  const smart = bg.smart as Smart3D
  const frame = { width: doc.width, height: doc.height }
  const aspect = frame.width / frame.height
  const base: CamMoves = { ...NO_MOVE, ...smart.moves }

  const [geom, setGeom] = useState(() => {
    const g = JSON.parse(store.get(GEOM) || 'null') as { x: number; y: number; w: number; h: number } | null
    const w = Math.min(window.innerWidth - 40, g?.w ?? 1100), h = Math.min(window.innerHeight - 40, g?.h ?? 700)
    return { w, h, x: clamp(g?.x ?? (window.innerWidth - w) / 2, 0, window.innerWidth - 120), y: clamp(g?.y ?? 40, 0, window.innerHeight - 60) }
  })
  useEffect(() => { store.set(GEOM, JSON.stringify(geom)) }, [geom])
  const grab = (e: React.PointerEvent, kind: 'move' | 'size') => {
    if (e.button !== 0) return
    e.preventDefault()
    const x0 = e.clientX, y0 = e.clientY, g0 = geom
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0
      setGeom(kind === 'move'
        ? { ...g0, x: clamp(g0.x + dx, -g0.w + 120, window.innerWidth - 120), y: clamp(g0.y + dy, 0, window.innerHeight - 40) }
        : { ...g0, w: Math.max(620, g0.w + dx), h: Math.max(420, g0.h + dy) })
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const viewEl = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const v = useRef<View3D | null>(null)
  const size = useSize(viewEl)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [, tick] = useState(0)
  const [mode, setMode] = useState<'through' | 'scene'>('through')
  const [moves, setMoves] = useState<CamMoves>({ ...NO_MOVE }) // counted from the frame's camera
  const [lens, setLens] = useState(smart.lens)
  const nav = (store.get(NAV) as NavStyle) || 'maya'

  // the frame's camera, where the cards were drawn from, and the distance to its subject (the cards' default depth)
  const from = useRef<Pose>(cameraPose(smart.rig, base, smart.lens, aspect))
  const subject = (() => {
    const p = from.current
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(p.quaternion)
    const d = new THREE.Vector3(...smart.rig.target).sub(p.position).dot(fwd)
    return Math.round((d > 0.05 ? d : smart.rig.dist) * 100) / 100
  })()
  // the drawn layers above the background, as cards
  const [cards] = useState<{ card: Card; index: number }[]>(() => {
    const at = doc.layers.indexOf(bg)
    return doc.layers.flatMap((l, index) => {
      if (index <= at || l.smart?.kind === '3d' || l.scene) return []
      const card = cardOf(l)
      return card ? [{ card, index }] : []
    })
  })
  const [depths, setDepths] = useState<Record<string, number>>(() =>
    Object.fromEntries(cards.map(({ card }) => [card.layer.id, card.layer.depth && card.layer.depth > 0 ? card.layer.depth : subject])))
  const meshes = useRef(new Map<string, THREE.Mesh>())

  useEffect(() => {
    // (a canvas, so a GL context, of its own: see AssetWindow)
    const canvas = document.createElement('canvas')
    host.current!.appendChild(canvas)
    const view3 = new View3D(canvas)
    v.current = view3
    view3.aspect = aspect
    view3.setSize(viewEl.current!.clientWidth, viewEl.current!.clientHeight)
    view3.onChange = () => tick((n) => n + 1)
    let stop = false
    ;(async () => {
      try {
        const r = await fetch(props.asset.model!)
        if (!r.ok) throw new Error(`could not read the file (${r.status})`)
        const buf = await r.arrayBuffer()
        if (stop) return
        await view3.load(buf)
        view3.applyEdits(smart.edits ?? {}, smart.lights)
        view3.setRig(smart.rig)
        view3.moves = base
        view3.lens = smart.lens
        view3.style = normStyle(smart.style)
        cards.forEach(({ card, index }) => {
          if (!card.layer.visible) return
          const m = cardMesh(card, cardCorners(card, from.current, frame, depths[card.layer.id]), index)
          meshes.current.set(card.layer.id, m)
          view3.extras.add(m)
        })
        setState('ready')
      } catch (e) { if (!stop) { setError(`Could not open the 3D background: ${(e as Error).message}`); setState('error') } }
    })()
    return () => {
      stop = true
      for (const m of meshes.current.values()) { view3.extras.remove(m); disposeMesh(m) }
      meshes.current.clear()
      view3.dispose(); canvas.remove(); v.current = null
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { v.current?.setSize(size.w, size.h) }, [size.w, size.h])
  useEffect(() => {
    const x = v.current
    if (!x) return
    x.moves = addMoves(base, moves)
    x.lens = lens
    x.draw()
  }, [moves, lens]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const x = v.current
    if (!x) return
    for (const { card } of cards) {
      const m = meshes.current.get(card.layer.id)
      if (m) moveMesh(m, cardCorners(card, from.current, frame, depths[card.layer.id]))
    }
    x.frustumLength = Math.max(1, ...Object.values(depths)) * 1.25
    x.draw()
  }, [depths, state]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const x = v.current
    if (!x || state !== 'ready') return
    if (mode === 'scene') x.startSceneView()
    else { x.sceneView = false; x.draw() }
  }, [mode, state])

  // the mouse: through the camera it moves the shot's camera; in the scene view, the viewer's own
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    const x = v.current
    if (!x || state !== 'ready') return
    let g = View3D.gesture(nav, e)
    if (!g) return
    if (g === 'pick') g = 'tumble'
    e.preventDefault()
    let lx = e.clientX, ly = e.clientY
    const move = (ev: PointerEvent) => {
      x.drag(g as 'tumble' | 'pan' | 'dolly', ev.clientX - lx, ev.clientY - ly)
      lx = ev.clientX; ly = ev.clientY
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); tick((n) => n + 1) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const wheel = (e: React.WheelEvent) => { v.current?.dolly(e.deltaY * 0.0012); v.current?.draw(); tick((n) => n + 1) }

  const backToFrame = () => {
    setMoves({ ...NO_MOVE })
    setLens(smart.lens)
    v.current?.setRig(smart.rig)
  }

  const take = async (where: 'here' | 'next') => {
    const x = v.current
    if (!x || busy) return
    setBusy(true)
    try {
      const all = addMoves(base, moves)
      const { canvas, slices } = x.captureScene(frame.width, frame.height)
      const to = x.pose()
      const p = { position: to.position, quaternion: to.quaternion, vfov: to.vfov }
      const layers = cards.map(({ card, index }) => {
        const world = cardCorners(card, from.current, frame, depths[card.layer.id])
        const q = shotCorners(world, p, frame)
        return { index, canvas: q ? warp(card.canvas, q, frame.width, frame.height) : null,
          depth: q ? Math.round(depthFrom(world, p, frame) * 1000) / 1000 : depths[card.layer.id] }
      })
      const next: Smart3D = { ...smart, rig: x.rigJson(), moves: all, lens,
        cam: { pos: to.position.toArray() as V3, quat: to.quaternion.toArray() as [number, number, number, number], vfov: to.vfov, aspect } }
      const said = describe(moves, lens, smart.lens)
      await props.onDone({ bg: { index: doc.layers.indexOf(bg), canvas, slices, smart: next, name: `${props.asset.name} · ${Math.round(lens * all.zoom)} mm` },
        layers, moves: said }, where)
      onClose()
    } catch (e) {
      props.onStatus(`Virtual camera: ${(e as Error).message}`)
    } finally { setBusy(false) }
  }

  const x = v.current
  const b = borderIn(size.w, size.h, aspect)
  const maxDepth = Math.max(10, Math.ceil(subject * 4))
  return (
    <>
      <div className="vc-back" />
      <div className="aw vc" style={{ left: geom.x, top: geom.y, width: geom.w, height: geom.h }} role="dialog" aria-label="Virtual camera">
        <header className="aw-head" onPointerDown={(e) => { if ((e.target as HTMLElement).closest('button, input, select')) return; grab(e, 'move') }}>
          <Video size={15} />
          <b>Virtual camera</b>
          <span className="aw-badge">{doc.name}</span>
          <span className="aw-spacer" />
          <div className="aw-seg vc-mode" role="group" aria-label="View">
            <button className={mode === 'through' ? 'on' : ''} onClick={() => setMode('through')} title="What the new frame will be">
              <Video size={13} /> Through the camera</button>
            <button className={mode === 'scene' ? 'on' : ''} onClick={() => setMode('scene')} title="The set from a camera of your own: the shot's camera, its frustum and the layers as cards">
              <Box size={13} /> Scene view</button>
          </div>
          <span className="aw-spacer" />
          <button className="ed-icon" onClick={onClose} title="Close (nothing changes)"><X size={16} /></button>
        </header>
        <div className="aw-body">
          <aside className="aw-side ed-options">
            <div className="aw-pane">
              <h4>Camera <span className="ed-hint vc-from">from this frame’s</span></h4>
              <CameraControls moves={moves} scene={{ depth: subject, mm: lens }} onMoves={setMoves} />
              <div className="m3-lens-wrap">
                <label className="m3-lens">Lens <input type="range" min={14} max={135} value={lens} onChange={(e) => setLens(Number(e.target.value))} /> <b>{Math.round(lens * moves.zoom * base.zoom)} mm</b></label>
                <div className="m3-primes">{PRIMES.map((mm) => <button key={mm} className={lens === mm ? 'on' : ''} onClick={() => setLens(mm)}>{mm}</button>)}</div>
              </div>
              <button className="ed-btn" onClick={backToFrame} disabled={state !== 'ready'}><RotateCcw size={14} /> Back to the frame’s camera</button>

              <h4>Layers <span className="ed-hint vc-from">distance from the camera</span></h4>
              {cards.length ? cards.slice().reverse().map(({ card }) => {
                const id = card.layer.id
                return (
                  <label key={id} className={`vc-depth ${card.layer.visible ? '' : 'off'}`} title={card.layer.visible ? '' : 'Hidden in the frame: it moves with the camera too'}>
                    <span className="vc-name">{card.layer.visible ? <Eye size={12} /> : <EyeOff size={12} />} {card.layer.name}</span>
                    <input type="range" min={0.2} max={maxDepth} step={0.05} value={depths[id]}
                      onChange={(e) => setDepths({ ...depths, [id]: Number(e.target.value) })}
                      onDoubleClick={() => setDepths({ ...depths, [id]: subject })} />
                    <input type="number" min={0.1} step={0.1} value={depths[id]}
                      onChange={(e) => { const n = Number(e.target.value); if (n > 0) setDepths({ ...depths, [id]: n }) }} /> m
                  </label>
                )
              }) : <p className="ed-hint">This frame has nothing drawn over its background.</p>}
              {cards.length > 0 && <p className="ed-hint">Each layer is a flat card this far from the camera (double-click: the subject, {subject} m). Near cards move more than far ones.</p>}
            </div>
          </aside>
          <section className="aw-main">
            <div className="aw-view" ref={viewEl}>
              <div ref={host} className="aw-3d" style={{ width: size.w, height: size.h }} onPointerDown={down} onWheel={wheel}
                onContextMenu={(e) => e.preventDefault()} onAuxClick={(e) => e.preventDefault()} onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }} />
              {mode === 'through' && <div className="aw-border" style={{ left: b.x, top: b.y, width: b.w, height: b.h }} />}
              {mode === 'scene' && state === 'ready' && <p className="vc-legend">Orange: the shot’s camera and what it sees. The mouse moves your view, not the shot.</p>}
              {state !== 'ready' && <p className="aw-msg">{state === 'error' ? <span className="ex-error">{error}</span> : <><Loader2 size={18} className="ed-spin" /> Opening {props.asset.name}…</>}</p>}
            </div>
            <div className="aw-foot">
              <span className="ed-hint">{x && describe(moves, lens, smart.lens) ? `Move: ${describe(moves, lens, smart.lens)}` : 'Move the camera: the background renders again and the layers follow.'}</span>
              <button className="ed-btn" onClick={() => take('here')} disabled={state !== 'ready' || busy} title="Change this frame (Ctrl+Z undoes it)">Apply to this frame</button>
              <button className="ed-btn primary" onClick={() => take('next')} disabled={state !== 'ready' || busy} title="A copy of this frame, after it, with the new camera">
                {busy ? <Loader2 size={14} className="ed-spin" /> : <Clapperboard size={14} />} Save as next frame</button>
            </div>
          </section>
        </div>
        <div className="aw-resize" onPointerDown={(e) => grab(e, 'size')} title="Resize" />
      </div>
    </>
  )
}

/** The move in words ("dolly in 0.40 m, pan right 12°, lens 35 → 50 mm"), or '' for none. */
function describe(m: CamMoves, lens: number, was: number) {
  const words: string[] = []
  const deg = (v: number, pos: string, neg: string) => `${v > 0 ? pos : neg} ${Math.abs(v).toFixed(0)}°`
  const met = (v: number, pos: string, neg: string) => `${v > 0 ? pos : neg} ${Math.abs(v).toFixed(2)} m`
  if (m.pan) words.push(`pan ${deg(m.pan, 'right', 'left')}`)
  if (m.tilt) words.push(`tilt ${deg(m.tilt, 'up', 'down')}`)
  if (m.roll) words.push(`dutch ${m.roll.toFixed(0)}°`)
  if (m.dolly) words.push(`dolly ${met(m.dolly, 'in', 'out')}`)
  if (m.truck) words.push(`truck ${met(m.truck, 'right', 'left')}`)
  if (m.pedestal) words.push(`pedestal ${met(m.pedestal, 'up', 'down')}`)
  if (m.arc) words.push(`arc ${deg(m.arc, 'right', 'left')}`)
  if (m.crane) words.push(`crane ${deg(m.crane, 'up', 'down')}`)
  if (m.zoom !== 1) words.push(`zoom ×${m.zoom.toFixed(2)}`)
  if (lens !== was) words.push(`lens ${was} → ${lens} mm`)
  return words.join(', ')
}
