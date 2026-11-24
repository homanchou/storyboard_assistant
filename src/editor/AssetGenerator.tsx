/**
 * New project assets made by AI, in two modes:
 * - from scratch (the sparkle in the Project assets header): any subject, any style, no starting image;
 * - from an existing asset (the sparkle on an asset): edit it, extend it past its edges, or build on it
 *   (a turnaround sheet of the character, the room next door…).
 * The AI first reads the request (aiPlan): whether it uses the image, whether it extends it, and the full
 * instruction. Then it makes four images: two on this computer and, when Cloudflare is set up (ai/spike/cloud.py), two
 * on Cloudflare at the same time (else all four here). The ones picked are kept as new assets; closing keeps nothing.
 * Each result opens big (the magnifier, or double-click): wheel zooms, drag pans, arrows step through, Space picks.
 */
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Cloud, Cpu, Loader2, Maximize2, Sparkles, X } from 'lucide-react'
import { aiCloud, aiGenerate, aiPlan, type Asset, type Engine, type Extend, type GenPlan } from './api'

type Idea = { title: string; prompt: string; hint: string }
const SCRATCH_IDEAS: Idea[] = [
  { title: 'A setting', prompt: 'A cozy kitchen interior at night, warm lamp light, loose watercolor', hint: 'interior or exterior, any style' },
  { title: 'A character', prompt: 'A new character: a tall old fisherman in a yellow raincoat, full body, plain white background, pencil sketch', hint: 'full body on a plain background' },
  { title: 'A prop', prompt: 'A battered brass ship lantern, three-quarter view, plain white background, ink drawing', hint: 'one object on its own' },
]
const MODIFY_IDEAS: Idea[] = [
  { title: 'Extend the image', prompt: 'Use this image, but extend it to include the feet', hint: 'show more past an edge' },
  { title: 'Change the clothing', prompt: "Change this character's clothing to a swimsuit", hint: 'edit something in it' },
  { title: 'Turnaround sheet', prompt: 'Create a character turnaround sheet for this image', hint: 'front, side and back views' },
  { title: 'The space next to it', prompt: 'Create the other side of this interior, adjacent to the left', hint: 'continue a setting' },
]
const PER_RUN = 4
const CLOUD_PER_RUN = 2 // of the four, when Cloudflare is set up

type Result = { key: string; url?: string; error?: string; picked: boolean; name: string; engine: Engine; ms?: number }

const extendText = (e: Extend) => {
  const sides = (['left', 'right', 'top', 'bottom'] as const).filter((k) => e[k] > 0.02)
  return 'extends ' + sides.map((k) => `${k} +${Math.round(e[k] * 100)}%`).join(', ')
}

export default function AssetGenerator({ source, sourceImage, aiReady, onKeep, onClose }: {
  source: Asset | null; aiReady: boolean; onKeep: (images: { image: string; name: string }[]) => Promise<void>; onClose: () => void
  sourceImage: (id: string) => Promise<string> // the asset's visible layers, full size, as a data URL
}) {
  const [prompt, setPrompt] = useState('')
  const [results, setResults] = useState<Result[]>([])
  const [phase, setPhase] = useState<'idle' | 'reading' | 'making'>('idle')
  const [plan, setPlan] = useState<GenPlan | null>(null)
  const [needImage, setNeedImage] = useState(false)
  const [keeping, setKeeping] = useState(false)
  const [note, setNote] = useState('')
  const [cloud, setCloud] = useState<{ configured: boolean; config: string } | null>(null)
  const [big, setBig] = useState<string | null>(null) // the result shown big (its key)
  const alive = useRef(true)
  const text = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    alive.current = true // (set again on mount: React's dev mode mounts twice)
    return () => { alive.current = false }
  }, [])
  useEffect(() => { aiCloud().then(setCloud).catch(() => setCloud(null)) }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !big) onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose, big])

  const ideas = source ? MODIFY_IDEAS : SCRATCH_IDEAS
  const running = phase !== 'idle'
  const picked = results.filter((r) => r.picked && r.url)

  const generate = async () => {
    if (!prompt.trim() || running) return
    setNote('')
    setNeedImage(false)
    setPhase('reading')
    try {
      const image = source ? await sourceImage(source.id) : null
      const p = await aiPlan(prompt.trim(), image)
      if (!alive.current) return
      setPlan(p)
      if (p.needs_image && !image) {
        setNeedImage(true)
        setPhase('idle')
        return
      }
      setPhase('making')
      const base = Math.floor(Math.random() * 1e6)
      const nCloud = cloud?.configured ? CLOUD_PER_RUN : 0
      const slots = Array.from({ length: PER_RUN }, (_, k) => ({ key: `${base}-${k}`, engine: (k % 2 === 1 && k < nCloud * 2 ? 'cloud' : 'local') as Engine, seed: base + k }))
      setResults((r) => [...slots.map((x) => ({ key: x.key, engine: x.engine, picked: false, name: p.summary })), ...r])
      const t0 = performance.now()
      const one = async (x: (typeof slots)[number]) => {
        const t = performance.now()
        try {
          const r = await aiGenerate(p.prompt, p.use_image ? image : null, p.aspect, x.seed, p.use_image ? p.extend : null, x.engine)
          if (!alive.current) return
          setResults((rs) => rs.map((y) => (y.key === x.key ? { ...y, url: r.image, ms: performance.now() - t } : y)))
        } catch (e) {
          if (!alive.current) return
          setResults((rs) => rs.map((y) => (y.key === x.key ? { ...y, error: (e as Error).message } : y)))
        }
      }
      // the cloud ones all at once (they do not use this computer's GPU); the local ones one after another
      const local = (async () => { for (const x of slots.filter((s) => s.engine === 'local')) { if (alive.current) await one(x) } })()
      await Promise.all([local, ...slots.filter((s) => s.engine === 'cloud').map(one)])
      if (alive.current) setNote(`${PER_RUN} images in ${((performance.now() - t0) / 1000).toFixed(0)} s${nCloud ? ` (${nCloud} from Cloudflare)` : ''}. Click the ones to keep; the magnifier shows one big.`)
    } catch (e) {
      if (alive.current) setNote(`Could not generate: ${(e as Error).message}`)
    } finally {
      if (alive.current) setPhase('idle')
    }
  }

  const keep = async () => {
    if (!picked.length) return
    setKeeping(true)
    const n = new Map<string, number>()
    try {
      await onKeep(picked.map((r) => {
        const i = (n.get(r.name) ?? 0) + 1
        n.set(r.name, i)
        const same = picked.filter((x) => x.name === r.name).length
        return { image: r.url!, name: same > 1 ? `${r.name} ${i}` : r.name }
      }))
      onClose()
    } catch (e) {
      setNote(`Could not keep them: ${(e as Error).message}`)
      setKeeping(false)
    }
  }

  const toggle = (key: string) => setResults((rs) => rs.map((x) => (x.key === key ? { ...x, picked: !x.picked } : x)))

  const useIdea = (p: string) => {
    setPrompt(p)
    setNeedImage(false)
    text.current?.focus()
  }

  const how = plan && (plan.use_image
    ? (plan.extend ? extendText(plan.extend) : `builds on ${source?.name ?? 'the image'}`)
    : plan.needs_image ? 'needs a starting image' : source ? 'a new image (does not use this one)' : 'from scratch')

  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="ed-gen">
        <header>
          <Sparkles size={16} /> <strong>{source ? <>Change “{source.name}” with AI</> : 'New asset with AI'}</strong>
          <span className="ed-gen-sub">{cloud?.configured ? `${PER_RUN - CLOUD_PER_RUN} made on this computer, ${CLOUD_PER_RUN} on Cloudflare (the prompt and picture are sent there)`
            : cloud ? 'made on this computer (Cloudflare is not set up)' : 'made on this computer'}</span>
          <button className="ed-icon" onClick={onClose} title="Close (Esc): nothing is kept"><X size={16} /></button>
        </header>

        <div className="ed-gen-body">
          <div className="ed-gen-left">
            {source && (
              <div className="ed-gen-source">
                <img src={source.url} alt="" draggable={false} />
                <span><b>{source.name}</b>{source.width} × {source.height}<br />The original stays; results are added as new assets.</span>
              </div>
            )}
            <h4>{source ? 'What should change?' : 'Describe what to make'}</h4>
            <textarea ref={text} value={prompt} onChange={(e) => { setPrompt(e.target.value); setNeedImage(false) }} rows={4} autoFocus
              placeholder={source ? 'Edit it, extend it past an edge, make a turnaround, show the room next door…'
                : 'Any subject, any style: a setting, a character, a prop…'}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) generate() }} />
            {needImage && (
              <p className="ed-gen-warn"><AlertTriangle size={14} /> This request builds on an existing image. Close this, then use the
                <Sparkles size={12} /> on that asset in Project assets.</p>
            )}

            <h4>Suggestions</h4>
            <div className="ed-gen-ideas">
              {ideas.map((it) => (
                <button key={it.title} onClick={() => useIdea(it.prompt)} title={it.prompt}>
                  <b>{it.title}</b><span>{it.hint}</span>
                </button>
              ))}
            </div>

            <div className="ed-gen-go">
              <button className="primary" onClick={generate} disabled={!aiReady || !prompt.trim() || running}
                title={!aiReady ? 'The AI service is not ready' : `Read the request, then make ${PER_RUN} images (Ctrl+Enter)`}>
                {running ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                {phase === 'reading' ? 'Reading the request…' : phase === 'making' ? 'Generating…' : `Generate ${PER_RUN}`}
              </button>
              <span className="ed-hint">{!aiReady ? 'The AI service is still loading…' : ''}</span>
            </div>

            {plan && (
              <div className="ed-gen-plan">
                <h4>How the AI read it</h4>
                <p><b>{plan.summary}</b> · {how}{plan.extend && plan.use_image ? '' : ` · ${plan.aspect === 'same' ? 'same shape' : plan.aspect}`}</p>
                <details><summary>Full instruction</summary><p>{plan.prompt}</p></details>
              </div>
            )}
          </div>

          <div className="ed-gen-right">
            {!results.length && <div className="ed-gen-empty">Generated images appear here. Click the ones you like, then Keep.</div>}
            <div className="ed-gen-results">
              {results.map((r) => (
                <div key={r.key} className={`ed-gen-res ${r.picked ? 'on' : ''} ${r.url ? '' : 'empty'}`} title={r.url ? `${r.name}: click to pick, double-click to see it big` : r.name}
                  onClick={() => r.url && toggle(r.key)} onDoubleClick={() => r.url && setBig(r.key)}>
                  {r.url ? <img src={r.url} alt="" draggable={false} />
                    : r.error ? <span className="ed-gen-err">{r.error}</span>
                    : <span className="ed-gen-wait"><Loader2 size={18} className="spin" /></span>}
                  <span className={`ed-gen-tag ${r.engine}`}>{r.engine === 'cloud' ? <><Cloud size={11} /> Cloudflare</> : <><Cpu size={11} /> This computer</>}
                    {r.ms ? ` · ${(r.ms / 1000).toFixed(0)} s` : ''}</span>
                  {r.url && <button className="ed-gen-zoom" title="See it big (double-click)" onClick={(e) => { e.stopPropagation(); setBig(r.key) }}><Maximize2 size={14} /></button>}
                  {r.picked && <i><Check size={14} /></i>}
                </div>
              ))}
            </div>
          </div>
          {big && <BigView results={results.filter((r) => r.url)} at={big} onAt={setBig} onToggle={toggle} onClose={() => setBig(null)} />}
        </div>

        <footer>
          <span className="ed-hint">{note}</span>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={keep} disabled={!picked.length || keeping}>
            <Check size={14} /> Keep {picked.length || ''} {picked.length === 1 ? 'image' : 'images'}
          </button>
        </footer>
      </div>
    </div>
  )
}

/** One result big, over the generator: wheel zooms (at the cursor), drag pans, double-click fits, ← → step through,
 *  Space or the button picks it, Esc closes. */
function BigView({ results, at, onAt, onToggle, onClose }: {
  results: Result[]; at: string; onAt: (key: string) => void; onToggle: (key: string) => void; onClose: () => void
}) {
  const i = Math.max(0, results.findIndex((r) => r.key === at))
  const r = results[i]
  const [view, setView] = useState({ k: 1, x: 0, y: 0 })
  useEffect(() => setView({ k: 1, x: 0, y: 0 }), [at])
  const step = (d: number) => { if (results.length) onAt(results[(i + d + results.length) % results.length].key) }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose() }
      else if (e.key === 'ArrowLeft') step(-1)
      else if (e.key === 'ArrowRight') step(1)
      else if (e.key === ' ') { e.preventDefault(); if (r) onToggle(r.key) }
      else return
      e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  if (!r) return null
  const wheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect()
    const cx = e.clientX - b.left - b.width / 2, cy = e.clientY - b.top - b.height / 2
    setView((v) => {
      const k = Math.min(12, Math.max(1, v.k * Math.exp(-e.deltaY * 0.0015)))
      return k === 1 ? { k, x: 0, y: 0 } : { k, x: cx - (cx - v.x) * (k / v.k), y: cy - (cy - v.y) * (k / v.k) }
    })
  }
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const x0 = e.clientX, y0 = e.clientY, v0 = view
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => setView({ ...v0, x: v0.x + ev.clientX - x0, y: v0.y + ev.clientY - y0 })
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  return (
    <div className="ed-gen-big">
      <div className="ed-gen-big-view" onWheel={wheel} onPointerDown={drag} onDoubleClick={() => setView({ k: view.k > 1 ? 1 : 3, x: 0, y: 0 })}>
        <img src={r.url} alt="" draggable={false} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }} />
      </div>
      <div className="ed-gen-big-bar">
        <button onClick={() => step(-1)} title="Previous (←)"><ChevronLeft size={16} /></button>
        <span>{i + 1} / {results.length} · {r.engine === 'cloud' ? 'Cloudflare' : 'this computer'} · {Math.round(view.k * 100)}% · wheel zooms, drag pans</span>
        <button onClick={() => step(1)} title="Next (→)"><ChevronRight size={16} /></button>
        <button className={r.picked ? 'primary' : ''} onClick={() => onToggle(r.key)} title="Pick it to keep (Space)"><Check size={14} /> {r.picked ? 'Picked' : 'Pick'}</button>
        <button onClick={onClose} title="Back to all (Esc)"><X size={16} /></button>
      </div>
    </div>
  )
}
