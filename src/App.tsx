import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Download,
  FileImage,
  Film,
  FolderOpen,
  Grid2X2,
  HardDrive,
  ImagePlus,
  Inbox,
  Layers3,
  LoaderCircle,
  MousePointer2,
  PenLine,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  Undo2,
  WandSparkles,
  X,
} from 'lucide-react'
import { DrawingCanvas } from './components/DrawingCanvas'
import { demoCharacter, demoFrame } from './lib/demo'
import { createProofVariants } from './lib/generator'
import { createLocalServiceClient } from './lib/local-service'
import type { DesktopAppState, DesktopProject } from './desktop'
import type { Frame, Reference, Stroke, Tool, Variant } from './types'

const initialFrame: Frame = {
  id: crypto.randomUUID(),
  number: 1,
  imageUrl: '',
  createdAt: Date.now(),
}

const examplePrompts = [
  'Push in and extend her arm across the table',
  'Make this a wider two-shot',
  'Pan camera right; he leans away',
]

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

export default function App() {
  const [frames, setFrames] = useState<Frame[]>([initialFrame])
  const [activeId, setActiveId] = useState(initialFrame.id)
  const [references, setReferences] = useState<Reference[]>([])
  const [strokes, setStrokes] = useState<Stroke[]>([])
  const [redoStack, setRedoStack] = useState<Stroke[]>([])
  const [tool, setTool] = useState<Tool>('redline')
  const [instruction, setInstruction] = useState('')
  const [variants, setVariants] = useState<Variant[]>([])
  const [selectedVariant, setSelectedVariant] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [contactOpen, setContactOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const [project, setProject] = useState<DesktopProject | null>(null)
  const [desktopState, setDesktopState] = useState<DesktopAppState | null>(null)
  const [projectLoading, setProjectLoading] = useState(true)
  const [launcherOpen, setLauncherOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [newProjectTitle, setNewProjectTitle] = useState('')
  const [projectError, setProjectError] = useState('')
  const [workspacePath, setWorkspacePath] = useState('')
  const frameInput = useRef<HTMLInputElement>(null)
  const refInput = useRef<HTMLInputElement>(null)
  const projectReady = useRef(false)

  const desktop = useMemo(() => window.storyboardDesktop ?? createLocalServiceClient(), [])

  const activeFrame = frames.find((frame) => frame.id === activeId) ?? frames[0]
  const activeIndex = frames.findIndex((frame) => frame.id === activeId)

  useEffect(() => {
    if (!desktop) return
    let mounted = true
    desktop.getAppState().then((state) => {
      if (!mounted) return
      setDesktopState(state)
      setWorkspacePath(state.settings.workspaceRoot || state.settings.suggestedWorkspaceRoot || '')
      if (state.currentProject) hydrateProject(state.currentProject)
      else if (state.settings.workspaceRoot) setLauncherOpen(true)
      setProjectLoading(false)
    }).catch((error) => {
      if (!mounted) return
      setProjectError(`Local service unavailable: ${error instanceof Error ? error.message : 'unknown error'}`)
      setProjectLoading(false)
    })
    const unsubscribe = desktop.onProjectChanged(() => {
      desktop.refreshProject().then((snapshot) => {
        if (snapshot && mounted) setProject(snapshot)
      })
    })
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!desktop || !project || !projectReady.current) return
    const timer = window.setTimeout(() => {
      desktop.saveWorkspace({ frames, references })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [desktop, frames, project, references])

  const status = useMemo(() => {
    if (generating) return 'Building four local proofs…'
    if (variants.length) return `${variants.length} candidates ready`
    if (strokes.length) return `${strokes.length} correction${strokes.length === 1 ? '' : 's'} marked`
    return 'Ready for direction'
  }, [generating, strokes.length, variants.length])

  function flash(message: string) {
    setNotice(message)
    window.setTimeout(() => setNotice(''), 2200)
  }

  function hydrateProject(snapshot: DesktopProject) {
    projectReady.current = false
    setProject(snapshot)
    const savedFrames = snapshot.metadata.workspace.frames
    const savedReferences = snapshot.metadata.workspace.references
    if (savedFrames.length) {
      setFrames(savedFrames)
      setActiveId(savedFrames[0].id)
    } else {
      const empty = { ...initialFrame, id: crypto.randomUUID() }
      setFrames([empty])
      setActiveId(empty.id)
    }
    setReferences(savedReferences)
    setStrokes([])
    setVariants([])
    window.setTimeout(() => { projectReady.current = true }, 0)
  }

  async function syncDesktopState() {
    if (!desktop) return
    setDesktopState(await desktop.getAppState())
  }

  async function chooseWorkspaceRoot() {
    if (!desktop) return
    setProjectError('')
    try {
      const state = desktop.platform === 'browser'
        ? await desktop.setWorkspaceRoot(workspacePath)
        : await desktop.chooseWorkspaceRoot()
      if (!state) return
      setDesktopState(state)
      setWorkspacePath(state.settings.workspaceRoot || state.settings.suggestedWorkspaceRoot || '')
      if (state.currentProject) hydrateProject(state.currentProject)
      else setProject(null)
      setSettingsOpen(false)
      setLauncherOpen(true)
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : 'Could not change the projects directory')
    }
  }

  async function createProject() {
    if (!desktop || !newProjectTitle.trim()) return
    setProjectError('')
    try {
      const snapshot = await desktop.createProject({ title: newProjectTitle.trim() })
      hydrateProject(snapshot)
      await syncDesktopState()
      setNewProjectTitle('')
      setLauncherOpen(false)
      flash(`Created ${snapshot.metadata.title}`)
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : 'Could not create the project')
    }
  }

  async function openProject(rootPath: string) {
    if (!desktop) return
    setProjectError('')
    try {
      const snapshot = await desktop.openProject(rootPath)
      hydrateProject(snapshot)
      await syncDesktopState()
      setLauncherOpen(false)
      flash(`Opened ${snapshot.metadata.title}`)
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : 'Could not open the project')
    }
  }

  async function refreshProject() {
    if (!desktop) return
    const snapshot = await desktop.refreshProject()
    if (snapshot) setProject(snapshot)
  }

  async function importFrame(file?: File) {
    if (!file) return
    let imageUrl = await readFile(file)
    let filePath: string | undefined
    if (desktop && project) {
      const saved = await desktop.writeImport({ bucket: 'Artwork', filename: file.name, dataUrl: imageUrl })
      imageUrl = saved.imageUrl
      filePath = saved.filePath
      await refreshProject()
    }
    setFrames((current) => current.map((frame) => frame.id === activeId ? { ...frame, imageUrl, filePath } : frame))
    setStrokes([])
    setVariants([])
    flash('Frame imported')
  }

  async function importReferences(files: FileList | null) {
    if (!files) return
    const additions = await Promise.all(Array.from(files).map(async (file) => {
      let url = await readFile(file)
      let filePath: string | undefined
      if (desktop && project) {
        const saved = await desktop.writeImport({ bucket: 'References', filename: file.name, dataUrl: url })
        url = saved.imageUrl
        filePath = saved.filePath
      }
      return { id: crypto.randomUUID(), name: file.name, url, filePath }
    }))
    setReferences((current) => [...current, ...additions])
    if (desktop && project) await refreshProject()
    flash(`${additions.length} reference${additions.length === 1 ? '' : 's'} added`)
  }

  async function loadDemo() {
    const demoId = crypto.randomUUID()
    let frameUrl = demoFrame
    let framePath: string | undefined
    let referenceUrl = demoCharacter
    let referencePath: string | undefined
    if (desktop && project) {
      try {
        const [savedFrame, savedReference] = await Promise.all([
          desktop.writeImport({ bucket: 'Artwork', filename: 'demo-frame.svg', dataUrl: demoFrame }),
          desktop.writeImport({ bucket: 'References', filename: 'character-turnaround.svg', dataUrl: demoCharacter }),
        ])
        frameUrl = savedFrame.imageUrl
        framePath = savedFrame.filePath
        referenceUrl = savedReference.imageUrl
        referencePath = savedReference.filePath
        await refreshProject()
      } catch (error) {
        flash(`Demo import failed: ${error instanceof Error ? error.message : 'unknown error'}`)
        return
      }
    }
    setFrames([{ ...initialFrame, id: demoId, imageUrl: frameUrl, filePath: framePath }])
    setReferences([{ id: crypto.randomUUID(), name: 'Character turnaround', url: referenceUrl, filePath: referencePath }])
    setActiveId(demoId)
    setStrokes([])
    setVariants([])
    setInstruction('Push in slightly; extend her arm across the table')
    flash('Demo project loaded')
  }

  function duplicateFrame() {
    if (!activeFrame.imageUrl) return flash('Import a frame first')
    const child: Frame = {
      ...activeFrame,
      id: crypto.randomUUID(),
      number: frames.length + 1,
      parentId: activeFrame.id,
      createdAt: Date.now(),
    }
    setFrames((current) => [...current, child])
    setActiveId(child.id)
    setStrokes([])
    setVariants([])
    flash(`Frame ${child.number} branched from ${activeFrame.number}`)
  }

  function chooseFrame(id: string) {
    setActiveId(id)
    setStrokes([])
    setVariants([])
    setSelectedVariant(null)
  }

  function undo() {
    if (!strokes.length) return
    setRedoStack((current) => [...current, strokes[strokes.length - 1]])
    setStrokes((current) => current.slice(0, -1))
  }

  function redo() {
    const stroke = redoStack[redoStack.length - 1]
    if (!stroke) return
    setStrokes((current) => [...current, stroke])
    setRedoStack((current) => current.slice(0, -1))
  }

  async function generate() {
    if (!activeFrame.imageUrl) return flash('Import a frame first')
    if (!instruction.trim() && !strokes.length) return flash('Add a note or draw a correction')
    setGenerating(true)
    setVariants([])
    setSelectedVariant(null)
    try {
      await new Promise((resolve) => window.setTimeout(resolve, 380))
      let nextVariants = await createProofVariants(activeFrame.imageUrl, instruction, strokes)
      if (desktop && project) {
        const saved = await desktop.saveGeneration({
          frameLabel: `frame-${String(activeIndex + 1).padStart(3, '0')}`,
          sourceFrameId: activeFrame.id,
          instruction,
          strokes,
          referenceIds: references.map((reference) => reference.id),
          candidates: nextVariants,
        })
        nextVariants = saved.candidates
        await refreshProject()
      }
      setVariants(nextVariants)
    } catch (error) {
      console.error('Proof generation failed', error)
      flash(`Proofs failed: ${error instanceof Error ? error.message : 'unknown error'}`)
    } finally {
      setGenerating(false)
    }
  }

  function acceptVariant() {
    const variant = variants.find((item) => item.id === selectedVariant)
    if (!variant) return
    const child: Frame = {
      id: crypto.randomUUID(),
      number: frames.length + 1,
      imageUrl: variant.imageUrl,
      filePath: variant.filePath,
      parentId: activeFrame.id,
      instruction,
      createdAt: Date.now(),
    }
    setFrames((current) => [...current, child])
    setActiveId(child.id)
    setVariants([])
    setSelectedVariant(null)
    setStrokes([])
    setInstruction('')
    flash(`Candidate ${variant.label} added as frame ${child.number}`)
  }

  function nudgeComposition(direction: 'left' | 'right' | 'up' | 'down') {
    const phrase = { left: 'recrop left', right: 'recrop right', up: 'recrop higher', down: 'recrop lower' }[direction]
    setInstruction((current) => current ? `${current}; ${phrase}` : phrase)
  }

  function moveFrame(index: number, delta: number) {
    const target = index + delta
    if (target < 0 || target >= frames.length) return
    setFrames((current) => {
      const next = [...current]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  function downloadContactSheet() {
    const canvas = document.createElement('canvas')
    const cellW = 640
    const cellH = 400
    const columns = 2
    const rows = Math.ceil(frames.length / columns)
    canvas.width = cellW * columns
    canvas.height = cellH * rows
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#efebe2'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    Promise.all(frames.map((frame) => new Promise<HTMLImageElement>((resolve) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.src = frame.imageUrl
    }))).then((images) => {
      images.forEach((image, index) => {
        const x = (index % columns) * cellW
        const y = Math.floor(index / columns) * cellH
        ctx.drawImage(image, x + 16, y + 16, cellW - 32, cellH - 56)
        ctx.fillStyle = '#22231f'
        ctx.font = '600 18px Arial'
        ctx.fillText(`${index + 1}. ${frames[index].instruction || 'Original frame'}`, x + 18, y + cellH - 16)
      })
      const link = document.createElement('a')
      link.download = 'storyboard-assistant-contact-sheet.jpg'
      link.href = canvas.toDataURL('image/jpeg', 0.92)
      link.click()
    })
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><Film size={20} /></span>
          <div><strong>STORYBOARD</strong><small>ASSISTANT</small></div>
        </div>
        <button className="project-title" onClick={() => setLauncherOpen(true)} disabled={!desktop}>
          <span>{project?.metadata.title || (desktop ? 'Choose or create a project' : 'Browser prototype')}</span><ChevronDown size={14} />
        </button>
        <div className="top-actions">
          <span className="engine-pill"><span className="pulse" /> {desktop.platform === 'browser' ? 'Local Node service' : 'Electron adapter'}</span>
          {desktop && <button className="icon-button" aria-label="Settings" title="Settings" onClick={() => setSettingsOpen(true)}><Settings2 size={17} /></button>}
          <button className="button ghost" onClick={() => setContactOpen(true)}><Grid2X2 size={16} /> Contact sheet</button>
        </div>
      </header>

      <aside className="left-panel">
        <div className="panel-heading"><span>FRAMES</span><button aria-label="Duplicate frame" onClick={duplicateFrame}><Plus size={16} /></button></div>
        <div className="frame-list">
          {frames.map((frame, index) => (
            <button key={frame.id} className={`frame-card ${frame.id === activeId ? 'active' : ''}`} onClick={() => chooseFrame(frame.id)}>
              <span className="frame-number">{String(index + 1).padStart(2, '0')}</span>
              <span className="frame-thumb">{frame.imageUrl ? <img src={frame.imageUrl} alt="" /> : <FileImage size={22} />}</span>
              <span className="frame-meta">
                <strong>{frame.instruction ? 'Generated take' : frame.imageUrl ? 'Source drawing' : 'Empty frame'}</strong>
                <small>{frame.parentId ? 'Branched revision' : index === 0 ? 'Starting point' : 'New beat'}</small>
              </span>
            </button>
          ))}
        </div>
        <button className="add-frame" onClick={duplicateFrame}><Plus size={16} /> Duplicate active frame</button>

        {desktop && project && (
          <div className="project-files">
            <div className="panel-heading">
              <span><Inbox size={12} /> PROJECT FILES <b>{project.assets.length}</b></span>
              <div className="panel-heading-actions">
                <button aria-label="Open project folder" title="Open project folder" onClick={() => desktop.openProjectFolder()}><FolderOpen size={14} /></button>
                <button aria-label="Refresh project files" title="Refresh project files" onClick={refreshProject}><RefreshCw size={14} /></button>
              </div>
            </div>
            <div className="asset-list">
              {project.assets.slice(0, 4).map((asset) => (
                <button key={asset.id} onClick={() => desktop.showInFolder(asset.relativePath)} title={asset.relativePath}>
                  <span>{asset.imageUrl ? <img src={asset.imageUrl} alt="" /> : <FileImage size={14} />}</span>
                  <small>{asset.name}</small>
                </button>
              ))}
              {!project.assets.length && <p>Images added to this folder will appear here.</p>}
            </div>
          </div>
        )}

        <div className="reference-section">
          <div className="panel-heading"><span>REFERENCES</span><button aria-label="Add reference" onClick={() => refInput.current?.click()}><Plus size={16} /></button></div>
          <div className="reference-grid">
            {references.map((reference) => (
              <div className="reference-card" key={reference.id} title={reference.name}>
                <img src={reference.url} alt={reference.name} />
                <button aria-label={`Remove ${reference.name}`} onClick={() => setReferences((items) => items.filter((item) => item.id !== reference.id))}><X size={12} /></button>
              </div>
            ))}
            <button className="reference-add" onClick={() => refInput.current?.click()}><ImagePlus size={20} /><span>Add</span></button>
          </div>
          <input ref={refInput} hidden multiple type="file" accept="image/*" onChange={(event) => importReferences(event.target.files)} />
        </div>
      </aside>

      <main className="workspace">
        <div className="workspace-bar">
          <div className="tool-group">
            <button className={tool === 'move' ? 'selected' : ''} onClick={() => setTool('move')} title="Select"><MousePointer2 size={17} /></button>
            <button className={tool === 'redline' ? 'selected' : ''} onClick={() => setTool('redline')}><PenLine size={17} /> Redline</button>
            <button className={tool === 'mask' ? 'selected' : ''} onClick={() => setTool('mask')}><WandSparkles size={17} /> Mask</button>
          </div>
          <div className="tool-group subtle">
            <button onClick={undo} disabled={!strokes.length} title="Undo"><Undo2 size={16} /></button>
            <button onClick={redo} disabled={!redoStack.length} title="Redo"><Redo2 size={16} /></button>
            <button onClick={() => { setStrokes([]); setRedoStack([]) }} disabled={!strokes.length}><Trash2 size={15} /> Clear</button>
          </div>
          <div className="frame-label">FRAME {Math.max(1, activeIndex + 1)} <span>16:9</span></div>
        </div>

        <section className="stage-wrap">
          <DrawingCanvas imageUrl={activeFrame?.imageUrl || ''} strokes={strokes} tool={tool} onChange={(next) => { setStrokes(next); setRedoStack([]) }} />
          {!activeFrame?.imageUrl && (
            <div className="import-actions">
              <button className="button primary" onClick={() => frameInput.current?.click()}><ImagePlus size={17} /> Import first frame</button>
              <button className="button ghost light" onClick={() => loadDemo()}><Play size={16} /> Load demo project</button>
            </div>
          )}
          <input ref={frameInput} hidden type="file" accept="image/*" onChange={(event) => importFrame(event.target.files?.[0])} />
        </section>

        <section className="direction-panel">
          <div className="direction-head">
            <div><Sparkles size={16} /><span>DIRECTION</span></div>
            <small>{status}</small>
          </div>
          <div className="direction-body">
            <textarea
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              placeholder="What changes in the next frame?  e.g. “extend her arm and push in slightly”"
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') generate()
              }}
            />
            <div className="camera-pad" aria-label="2D composition nudges" title="Recrops the current drawing; this is not a 3D scene camera">
              <button onClick={() => nudgeComposition('up')}><ArrowUp size={15} /></button>
              <button onClick={() => nudgeComposition('left')}><ArrowLeft size={15} /></button>
              <span><Layers3 size={15} /></span>
              <button onClick={() => nudgeComposition('right')}><ArrowRight size={15} /></button>
              <button onClick={() => nudgeComposition('down')}><ArrowDown size={15} /></button>
            </div>
            <button className="generate-button" onClick={generate} disabled={generating}>
              {generating ? <LoaderCircle className="spin" size={18} /> : <Sparkles size={18} />}
              {generating ? 'Making proofs' : 'Make 4 composition proofs'}
              <kbd>⌘ ↵</kbd>
            </button>
          </div>
          <div className="proof-scope">Current prototype: 2D crop, scale, contrast, and redline proofs only. Pose and scene changes require the image-model slice.</div>
          {!instruction && !strokes.length && activeFrame?.imageUrl && (
            <div className="prompt-suggestions">
              {examplePrompts.map((prompt) => <button key={prompt} onClick={() => setInstruction(prompt)}>{prompt}</button>)}
            </div>
          )}
        </section>

        {(generating || variants.length > 0) && (
          <section className="variant-drawer">
            <div className="variant-heading">
              <div><strong>CANDIDATE TAKES</strong><span>Choose one to make a new frame</span></div>
              <button onClick={() => setVariants([])}><X size={16} /></button>
            </div>
            <div className="variant-grid">
              {generating
                ? [1, 2, 3, 4].map((item) => <div className="variant-skeleton" key={item}><LoaderCircle className="spin" size={19} /></div>)
                : variants.map((variant) => (
                  <button key={variant.id} className={`variant ${selectedVariant === variant.id ? 'selected' : ''}`} onClick={() => setSelectedVariant(variant.id)}>
                    <img src={variant.imageUrl} alt={`Candidate ${variant.label}`} />
                    <span className="variant-letter">{variant.label}</span>
                    <span className="variant-copy"><strong>{variant.description}</strong><small>Local proof</small></span>
                    {selectedVariant === variant.id && <span className="variant-check"><Check size={14} /></span>}
                  </button>
                ))}
            </div>
            <button className="button primary accept" disabled={!selectedVariant} onClick={acceptVariant}><Check size={17} /> Use selected take</button>
          </section>
        )}
      </main>

      {contactOpen && (
        <div className="modal-backdrop" onMouseDown={() => setContactOpen(false)}>
          <section className="contact-modal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="contact-head">
              <div><small>SEQUENCE</small><h2>Contact sheet</h2><p>Reorder the working cut, then export a review image.</p></div>
              <button onClick={() => setContactOpen(false)}><X size={20} /></button>
            </div>
            <div className="contact-grid">
              {frames.filter((frame) => frame.imageUrl).map((frame, index) => (
                <article key={frame.id}>
                  <img src={frame.imageUrl} alt={`Frame ${index + 1}`} />
                  <div><strong>{String(index + 1).padStart(2, '0')}</strong><span>{frame.instruction || 'Original drawing'}</span></div>
                  <nav>
                    <button disabled={index === 0} onClick={() => moveFrame(index, -1)}><ArrowLeft size={14} /></button>
                    <button disabled={index === frames.length - 1} onClick={() => moveFrame(index, 1)}><ArrowRight size={14} /></button>
                  </nav>
                </article>
              ))}
            </div>
            <div className="contact-footer">
              <span>{frames.filter((frame) => frame.imageUrl).length} frames · 16:9</span>
              <button className="button primary" onClick={downloadContactSheet}><Download size={16} /> Export JPG</button>
            </div>
          </section>
        </div>
      )}

      {desktop && !projectLoading && (!desktopState?.settings.workspaceRoot || launcherOpen || !project) && (
        <div className="modal-backdrop project-backdrop">
          {!desktopState?.settings.workspaceRoot ? (
            <section className="project-welcome">
              <span className="welcome-icon"><FolderOpen size={30} /></span>
              <small>ONE-TIME SETUP</small>
              <h1>Choose a home for your projects</h1>
              <p>Storyboard Assistant will create one self-contained folder per project here. Imported artwork is copied into the project, so source files stay untouched.</p>
              {desktop.platform === 'browser' && (
                <input className="workspace-path-input" value={workspacePath} onChange={(event) => setWorkspacePath(event.target.value)} aria-label="Projects directory" />
              )}
              {projectError && <p className="form-error">{projectError}</p>}
              <button className="button primary" onClick={chooseWorkspaceRoot}><FolderOpen size={17} /> {desktop.platform === 'browser' ? 'Use this directory' : 'Choose projects directory'}</button>
              <div><HardDrive size={14} /> You can change this later in Settings</div>
            </section>
          ) : (
            <section className="project-launcher">
              <div className="launcher-head">
                <div><small>PROJECTS</small><h1>Storyboard Assistant</h1><p title={desktopState.settings.workspaceRoot}>{desktopState.settings.workspaceRoot}</p></div>
                {project && <button className="icon-button dark" aria-label="Close project launcher" onClick={() => setLauncherOpen(false)}><X size={19} /></button>}
              </div>
              <div className="new-project-row">
                <input
                  value={newProjectTitle}
                  onChange={(event) => setNewProjectTitle(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') createProject() }}
                  placeholder="New project name"
                  autoFocus
                />
                <button className="button primary" disabled={!newProjectTitle.trim()} onClick={createProject}><Plus size={16} /> Create project</button>
              </div>
              {projectError && <p className="form-error">{projectError}</p>}
              <div className="project-list">
                {desktopState.projects.map((item) => (
                  <button key={item.projectId} className={project?.rootPath === item.rootPath ? 'current' : ''} onClick={() => openProject(item.rootPath)}>
                    <span className="project-list-icon"><Film size={18} /></span>
                    <span><strong>{item.title}</strong><small>Updated {new Date(item.updatedAt).toLocaleString()}</small></span>
                    {project?.rootPath === item.rootPath && <em>OPEN</em>}
                  </button>
                ))}
                {!desktopState.projects.length && <div className="empty-project-list">No projects yet. Name the first one above.</div>}
              </div>
              <div className="launcher-footer">
                <button className="button" onClick={() => desktop.openWorkspaceFolder()}><FolderOpen size={15} /> Open projects directory</button>
                <button className="button" onClick={() => setSettingsOpen(true)}><Settings2 size={15} /> Settings</button>
              </div>
            </section>
          )}
        </div>
      )}

      {desktop && settingsOpen && desktopState?.settings.workspaceRoot && (
        <div className="modal-backdrop settings-backdrop" onMouseDown={() => setSettingsOpen(false)}>
          <section className="settings-modal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="settings-head">
              <div><small>SETTINGS</small><h2>Project storage</h2></div>
              <button className="icon-button dark" aria-label="Close settings" onClick={() => setSettingsOpen(false)}><X size={19} /></button>
            </div>
            <label>Projects directory</label>
            <div className={`path-field ${desktop.platform === 'browser' ? 'editable' : ''}`}><FolderOpen size={17} />{desktop.platform === 'browser' ? <input value={workspacePath} onChange={(event) => setWorkspacePath(event.target.value)} /> : <span>{desktopState.settings.workspaceRoot}</span>}</div>
            <p>Every project gets its own folder containing <b>project.json</b>, Artwork, References, Generated proofs, and Contact Sheets.</p>
            <div className="settings-actions">
              <button className="button" onClick={() => desktop.openWorkspaceFolder()}><FolderOpen size={15} /> Open folder</button>
              <button className="button primary" onClick={chooseWorkspaceRoot}>{desktop.platform === 'browser' ? 'Save directory' : 'Change directory'}</button>
            </div>
          </section>
        </div>
      )}

      {notice && <div className="toast"><Check size={15} /> {notice}</div>}
    </div>
  )
}
