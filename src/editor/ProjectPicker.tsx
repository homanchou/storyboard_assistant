/**
 * The first screen: nothing can be edited until a project is open. A project is a folder anywhere on disk
 * with its project file (<name>.sba) inside; everything the project makes or brings in lives in that folder.
 * The browser cannot show the system's file dialog, so folders are browsed through the local service.
 */
import { SHAPES, type Shape } from './FrameShape'
import { ProjectFields } from './ProjectDialog'
import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, ArrowUp, Clapperboard, FileBox, Folder, FolderOpen, FolderPlus, HardDrive, Loader2, Plus, RefreshCw, X } from 'lucide-react'
import Updates, { desktopApp, useNewerVersion } from './Updates'
import { api, type DirListing, type ProjectInfo, type RecentProject, type Units } from './api'

const LAST_DIR = 'storyboard.lastDir'
const remembered = () => { try { return localStorage.getItem(LAST_DIR) || undefined } catch { return undefined } }
const remember = (p: string) => { try { localStorage.setItem(LAST_DIR, p) } catch { /* */ } }

const when = (t: number) => {
  const d = Math.round((Date.now() - t) / 86400000)
  return d < 1 ? 'today' : d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : new Date(t).toLocaleDateString()
}

export default function ProjectPicker({ onOpen, error: outerError }: { onOpen: (p: ProjectInfo) => void; error?: string }) {
  const [recent, setRecent] = useState<RecentProject[] | null>(null)
  const [mode, setMode] = useState<'home' | 'new' | 'open'>('home')
  const [error, setError] = useState(outerError || '')
  const [busy, setBusy] = useState(false)
  const [updates, setUpdates] = useState(false)
  const newer = useNewerVersion()

  useEffect(() => { api.recent().then(setRecent).catch((e) => { setRecent([]); setError(`Project service: ${e.message}`) }) }, [])
  useEffect(() => { if (outerError) setError(outerError) }, [outerError])

  const open = async (file: string) => {
    setError('')
    setBusy(true)
    try { onOpen(await api.openProject(file)) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="pp">
      <div className="pp-card">
        <header className="pp-head">
          <Clapperboard size={22} />
          <div><h1>Storyboard Assistant</h1><p>Open a project, or start a new one</p></div>
        </header>

        {error && <p className="pp-error"><AlertTriangle size={14} /> {error}</p>}

        {mode === 'home' && (
          <div className="pp-home">
            <section className="pp-recent">
              <h2>Recent projects</h2>
              {recent === null && <p className="pp-muted"><Loader2 size={14} className="spin" /> Loading…</p>}
              {recent?.length === 0 && <p className="pp-muted">No projects yet. Make a new one, or open a .sba project file.</p>}
              <ul>
                {recent?.map((r) => (
                  <li key={r.id} className={r.exists ? '' : 'missing'}>
                    <button className="pp-item" disabled={!r.exists || busy} onClick={() => open(r.file)} title={r.display}>
                      <span className="pp-thumb">{r.thumb ? <img src={r.thumb} alt="" /> : <FileBox size={20} />}</span>
                      <span className="pp-item-text">
                        <b>{r.title}</b>
                        <small>{r.display}</small>
                      </span>
                      <span className="pp-when">{r.exists ? when(r.opened) : 'Not found'}</span>
                    </button>
                    <button className="pp-forget" title="Remove from this list (the project itself is not touched)"
                      onClick={async () => setRecent(await api.forgetRecent(r.id))}><X size={13} /></button>
                  </li>
                ))}
              </ul>
            </section>
            <aside className="pp-actions">
              <button className="primary" onClick={() => { setError(''); setMode('new') }}><Plus size={16} /> New project…</button>
              <button onClick={() => { setError(''); setMode('open') }}><FolderOpen size={16} /> Open project…</button>
              <p className="pp-muted">Each project is a folder with a <code>.sba</code> project file, plus its frames, assets and outputs.</p>
              {desktopApp() && <button className={`pp-update ${newer ? 'new' : ''}`} onClick={() => setUpdates(true)}
                title={newer ? `Version ${newer} is out: see what changed, and install it` : 'Look for a newer version of the app'}>
                <RefreshCw size={14} /> {newer ? `Update to ${newer}…` : 'Check for updates…'}
              </button>}
            </aside>
          </div>
        )}

        {mode === 'new' && <NewProject busy={busy} onCancel={() => setMode('home')} onCreate={async (parent, name, size, units) => {
          setError('')
          setBusy(true)
          try { remember(parent); onOpen(await api.createProject(parent, name, size, units)) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
        }} />}

        {mode === 'open' && <OpenProject busy={busy} onCancel={() => setMode('home')} onOpen={(file, dir) => { remember(dir); open(file) }} />}
      </div>
      {updates && <Updates onClose={() => setUpdates(false)} />}
    </div>
  )
}

function NewProject({ busy, onCreate, onCancel }: {
  busy: boolean; onCreate: (parent: string, name: string, size: { width: number; height: number }, units: Units) => void; onCancel: () => void
}) {
  const [name, setName] = useState('')
  const [units, setUnits] = useState<Units>('ft')
  const [shape, setShape] = useState<Shape>(SHAPES[0])
  const size = { width: shape.width, height: shape.height }
  const [dir, setDir] = useState<DirListing | null>(null)
  const clean = name.trim().replace(/[<>:"/\\|?*]/g, '-')
  const sep = dir?.display.includes('\\') ? '\\' : '/'
  const target = dir && clean ? `${dir.display.replace(/[\\/]$/, '')}${sep}${clean}${sep}${clean}.sba` : ''
  const taken = !!dir && dir.entries.some((e) => e.dir && e.name.toLowerCase() === clean.toLowerCase())
  return (
    <div className="pp-form">
      <ProjectFields name={name} onName={setName} units={units} onUnits={setUnits} shape={shape} onShape={setShape} disabled={busy} placeholder="Cool scene"
        onEnter={() => { if (dir && clean && !busy) onCreate(dir.path, name.trim(), size, units) }} shapeNote={<em>(all of these can be changed later in Project settings)</em>} />
      <div className="pp-field">
        <span>Location: the project gets its own folder here</span>
        <Browser listing={dir} onListing={setDir} allowNewFolder />
      </div>
      <p className="pp-target">{target
        ? <>Creates <code>{target}</code>{taken && <em> · a folder with that name is already here: it must be empty</em>}</>
        : 'Name the project and pick where it goes.'}</p>
      <div className="pp-btns">
        <button onClick={onCancel}>Back</button>
        <button className="primary" disabled={!dir || !clean || busy} onClick={() => dir && onCreate(dir.path, name.trim(), size, units)}>
          {busy ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Create project
        </button>
      </div>
    </div>
  )
}

function OpenProject({ busy, onOpen, onCancel }: { busy: boolean; onOpen: (file: string, dir: string) => void; onCancel: () => void }) {
  const [dir, setDir] = useState<DirListing | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => {
    const only = dir?.entries.filter((e) => e.sba) ?? []
    setPicked(only.length === 1 ? only[0].path : null)
  }, [dir])
  return (
    <div className="pp-form">
      <div className="pp-field">
        <span>Find the project's <code>.sba</code> file</span>
        <Browser listing={dir} onListing={setDir} picked={picked} onPickFile={setPicked}
          onOpenFile={(f) => dir && onOpen(f, dir.path)} />
      </div>
      <div className="pp-btns">
        <button onClick={onCancel}>Back</button>
        <button className="primary" disabled={!picked || busy} onClick={() => picked && dir && onOpen(picked, dir.path)}>
          {busy ? <Loader2 size={14} className="spin" /> : <FolderOpen size={14} />} Open project
        </button>
      </div>
    </div>
  )
}

/** A small file browser: places on the left, the folder's contents on the right, an editable path on top. */
function Browser({ listing, onListing, allowNewFolder, picked, onPickFile, onOpenFile }: {
  listing: DirListing | null; onListing: (l: DirListing) => void; allowNewFolder?: boolean
  picked?: string | null; onPickFile?: (path: string) => void; onOpenFile?: (path: string) => void
}) {
  const [typed, setTyped] = useState('')
  const [err, setErr] = useState('')
  const go = useCallback(async (p?: string) => {
    try {
      const l = await api.listDir(p)
      onListing(l)
      setTyped(l.display)
      setErr('')
    } catch (e) {
      setErr((e as Error).message)
    }
  }, [onListing])
  useEffect(() => {
    if (!listing) go(remembered()).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // a remembered folder that has gone away: start from the first place instead
  useEffect(() => { if (err && !listing) go() }, [err, listing, go])

  const newFolder = async () => {
    if (!listing) return
    const n = window.prompt('New folder name')
    if (!n?.trim()) return
    try { const l = await api.mkdir(listing.path, n.trim()); onListing(l); setTyped(l.display) } catch (e) { setErr((e as Error).message) }
  }

  return (
    <div className="pp-browser">
      <nav className="pp-places">
        {listing?.places.map((p) => (
          <button key={p.path} className={listing.path === p.path ? 'on' : ''} onClick={() => go(p.path)} title={p.display}>
            {/^[A-Z]:$/.test(p.label) ? <HardDrive size={14} /> : <Folder size={14} />} {p.label}
          </button>
        ))}
      </nav>
      <div className="pp-files">
        <div className="pp-pathbar">
          <button className="ed-icon" disabled={!listing?.parent} onClick={() => listing?.parent && go(listing.parent)} title="Up one folder"><ArrowUp size={15} /></button>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') go(typed) }}
            onBlur={() => listing && typed !== listing.display && go(typed)} spellCheck={false} title="Type or paste a folder path, then Enter" />
          {allowNewFolder && <button className="ed-icon" onClick={newFolder} disabled={!listing} title="New folder"><FolderPlus size={15} /></button>}
        </div>
        {err && <p className="pp-error small"><AlertTriangle size={13} /> {err}</p>}
        <ul className="pp-list">
          {listing?.entries.map((e) => (
            <li key={e.path}>
              <button className={`${e.sba ? 'sba' : ''} ${picked === e.path ? 'on' : ''}`}
                onClick={() => (e.dir ? go(e.path) : onPickFile?.(e.path))}
                onDoubleClick={() => { if (e.sba) onOpenFile?.(e.path) }}>
                {e.dir ? <Folder size={15} /> : <FileBox size={15} />} {e.name}
              </button>
            </li>
          ))}
          {listing && !listing.entries.length && <li className="pp-muted">Empty folder</li>}
        </ul>
      </div>
    </div>
  )
}
