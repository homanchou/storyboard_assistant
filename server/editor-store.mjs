// Projects for the editor. A project is a home folder anywhere on disk, entered through its project file:
//
//   <home>/<name>.sba              the project database (SQLite): title, frames, assets, layers, timeline, outputs
//   <home>/frames/<id>/<layer>.png one image per layer (the layer's own pixels, before its transform); a frame's id
//                                  is when it was made: 2026-11-29_143205 (_2, _3… for more in the same second)
//   <home>/frames/<id>/thumb.jpg   composite thumbnail
//   <home>/frames/<id>/<name>.psd  the frame as a Photoshop file, while it is linked (Edit in Photoshop), with
//   <home>/frames/<id>/photoshop.json  the link: the PSD's name, when it was last in step with the frame, and each
//                                  PSD layer's app layer and fingerprint then (photoshop.ts)
//   <home>/assets/<id>/…           assets: the same documents as frames (most have one layer)
//   <home>/outputs/                everything the project exports (animatics, image folders)
//   <home>/.trash/                 deleted frames and assets are moved here, not erased
//
// Anything imported or generated is copied into the home folder, so a project never points outside itself.
// The app itself only keeps the list of recent projects (<app data>/recent.json).
// In the API a project is named by its id (the `slug` field), which this store maps to its .sba file.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'

const EXT = '.sba'
const SCHEMA = 2 // 2: frames are keyframes of one scene (each set piece, character and prop is one object: objectOf)
const DEFAULT_SECONDS = 2
const KINDS = ['frames', 'assets']

const newId = () => crypto.randomBytes(5).toString('hex')
/** A new document's id: a frame's is the time it is made (local, to the second; its folder sorts by age), an asset's
 *  random. Never one in use, nor a folder already there. */
function docId(p, kind, t = Date.now()) {
  if (kind !== 'frames') return newId()
  const d = new Date(t), z = (n) => String(n).padStart(2, '0')
  const base = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`
  let id = base
  for (let n = 2; p.doc(kind, id) || fs.existsSync(p.path(kind, id)); n++) id = `${base}_${n}`
  return id
}
const safeName = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)
/** A name usable as a file or folder name on Windows, macOS and Linux. */
const fileSafe = (s) => String(s).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').trim().slice(0, 80)
const stamp = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function jpegSize(buf) {
  let i = 2
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue }
    const marker = buf[i + 1]
    const len = buf.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
    }
    i += 2 + len
  }
  return null
}

function imageSize(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  if (buf[0] === 0xff && buf[1] === 0xd8) return jpegSize(buf)
  return null
}

function decodeDataUrl(url) {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url || '')
  if (!m) throw new Error('Expected a base64 data URL')
  return { mime: m[1], buf: Buffer.from(m[2], 'base64') }
}

// --- paths: the service may run inside WSL while the person thinks in Windows paths -----------------
const WSL = process.platform === 'linux' && (() => { try { return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8')) } catch { return false } })()
const DISTRO = process.env.WSL_DISTRO_NAME || 'Ubuntu'

/** A path as the person would write it (C:\Users\… for Windows drives seen from WSL). */
export function displayPath(p) {
  if (!WSL) return p
  const m = /^\/mnt\/([a-z])(\/.*)?$/.exec(p)
  if (m) return `${m[1].toUpperCase()}:${(m[2] || '\\').replace(/\//g, '\\')}`
  return `\\\\wsl.localhost\\${DISTRO}${p.replace(/\//g, '\\')}`
}

/** A path the person typed (or one from displayPath) as a path this service can open. */
export function localPath(input) {
  const s = String(input || '').trim()
  if (WSL) {
    const drive = /^([a-zA-Z]):(?:[\\/](.*))?$/.exec(s)
    if (drive) return path.posix.join(`/mnt/${drive[1].toLowerCase()}`, ...(drive[2] || '').split(/[\\/]+/).filter(Boolean))
    const unc = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i.exec(s)
    if (unc) return path.posix.join('/', ...(unc[1] || '').split('\\').filter(Boolean))
  }
  return path.resolve(s.replace(/^~(?=$|[\\/])/, os.homedir()))
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory() } catch { return false } }

const MODEL_FILE = 'model.glb'
const CHAR_FILE = 'character.json' // a character asset: its height, colour and stand-in shape (character.ts)
const PSD_LINK = 'photoshop.json' // a frame being edited in Photoshop too (psdOpen)
/** A PSD saved this long ago (ms) is finished: Photoshop, or a sync program, has stopped writing it. */
const PSD_SETTLE = 1500
const SCALE_FILE = 'scale.txt' // a 3D asset's size: the factor its file is scaled by (made for giants: 0.5)
const ROLE_FILE = 'role.txt' // an asset with a job: grid (the project's default floor, every new frame's scene)
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
function parseText(raw) { try { return cleanText(JSON.parse(raw || '{}')) } catch { return {} } }
/** Only dialogue and action, as strings, and not too long. */
function cleanText(t) {
  const out = {}
  for (const k of ['dialogue', 'action']) if (typeof t?.[k] === 'string' && t[k].trim()) out[k] = t[k].slice(0, 4000)
  return out
}

class Project {
  constructor(file) {
    this.file = path.resolve(file)
    this.home = path.dirname(this.file)
    this.db = new DatabaseSync(this.file)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS docs (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, position INTEGER NOT NULL, name TEXT NOT NULL,
        width INTEGER NOT NULL, height INTEGER NOT NULL, layers TEXT NOT NULL DEFAULT '[]', active_layer TEXT,
        created INTEGER NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS timeline (
        frame_id TEXT PRIMARY KEY, position INTEGER NOT NULL, seconds REAL NOT NULL DEFAULT ${DEFAULT_SECONDS});
      CREATE TABLE IF NOT EXISTS outputs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, format TEXT, path TEXT NOT NULL, created INTEGER NOT NULL, settings TEXT);
    `)
    if (!this.get('id')) {
      this.set('id', crypto.randomUUID())
      this.set('schema', String(SCHEMA))
      this.set('created', String(Date.now()))
      this.set('title', path.basename(this.file, EXT))
    }
    // frames gained a text column (dialogue and action) after the first projects were made
    if (!this.db.prepare('PRAGMA table_info(docs)').all().some((c) => c.name === 'text'))
      this.db.exec(`ALTER TABLE docs ADD COLUMN text TEXT NOT NULL DEFAULT '{}'`)
    this.id = this.get('id')
    if (Number(this.get('schema') || 1) < 2) this.toObjects()
  }

  /** Schema 2: every set piece, character and prop is one object across the frames (objectOf). Copies made by
   *  duplicating a frame share their layer id, so they are one object already; copies that differ in what an object
   *  shares (its name, asset, a set's edits and lights, a character's build, a prop's size) become objects of their own,
   *  so no frame changes. The project file is copied first (<name>.sba.v1-backup). */
  toObjects() {
    const backup = `${this.file}.v1-backup`
    if (!fs.existsSync(backup)) this.db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`)
    const rows = this.docs('frames').map((r) => ({ id: r.id, updated: r.updated, layers: JSON.parse(r.layers) }))
    const seen = new Map() // object id -> the shared signature it stands for
    const timeline = new Map(this.timeline().map((r, i) => [r.frame_id, i]))
    rows.sort((a, b) => (timeline.get(a.id) ?? 1e9) - (timeline.get(b.id) ?? 1e9) || a.updated - b.updated) // (the first on the timeline keeps the id)
    const changed = new Set()
    for (const r of rows) {
      for (const l of r.layers) {
        if (!isObject(l)) continue
        const sig = sharedSig(l), o = objectOf(l)
        if (!seen.has(o)) { seen.set(o, sig); continue }
        if (seen.get(o) === sig) continue
        // a copy that differs: the object with that signature (made for an earlier copy), else a new one
        let twin = [...seen].find(([id, s]) => s === sig && id.startsWith(`${o}-`))?.[0]
        if (!twin) { twin = `${o}-${newId()}`; seen.set(twin, sig) }
        l.smart = { ...l.smart, object: twin }
        changed.add(r)
      }
    }
    this.transaction(() => {
      const st = this.db.prepare('UPDATE docs SET layers = ? WHERE id = ?')
      for (const r of changed) st.run(JSON.stringify(r.layers), r.id)
      this.set('schema', String(SCHEMA))
    })
  }

  get(key) { return this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null }
  set(key, value) { this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value) }

  /** A path inside the home folder (never outside it). */
  path(...parts) {
    const target = path.resolve(this.home, ...parts.flatMap((p) => String(p).split(/[\\/]/)).filter((p) => p && p !== '..'))
    if (target !== this.home && !target.startsWith(this.home + path.sep)) throw new Error('Bad path')
    return target
  }

  transaction(fn) {
    this.db.exec('BEGIN')
    try { const r = fn(); this.db.exec('COMMIT'); return r } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  doc(kind, id) {
    const r = this.db.prepare('SELECT * FROM docs WHERE id = ? AND kind = ?').get(safeName(id), kind)
    return r ? { id: r.id, name: r.name, width: r.width, height: r.height, layers: JSON.parse(r.layers),
      activeLayer: r.active_layer, created: r.created, updated: r.updated, text: parseText(r.text) } : null
  }
  docs(kind) { return this.db.prepare('SELECT * FROM docs WHERE kind = ? ORDER BY position').all(kind) }
  ids(kind) { return this.docs(kind).map((r) => r.id) }
  writeDoc(kind, f, position) {
    // (the text is only set when the doc is first written: saving the picture leaves it alone; setText changes it)
    this.db.prepare(`INSERT INTO docs (id, kind, position, name, width, height, layers, active_layer, created, updated, text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, width = excluded.width, height = excluded.height,
        layers = excluded.layers, active_layer = excluded.active_layer, updated = excluded.updated`)
      .run(f.id, kind, position ?? 0, f.name, f.width, f.height, JSON.stringify(f.layers), f.activeLayer ?? null, f.created, f.updated,
        JSON.stringify(cleanText(f.text)))
  }
  /** Put `ids` in this order (the list of one kind). */
  reorder(ids) {
    const st = this.db.prepare('UPDATE docs SET position = ? WHERE id = ?')
    ids.forEach((id, i) => st.run(i, id))
  }
  timeline() { return this.db.prepare('SELECT frame_id, seconds FROM timeline ORDER BY position').all() }
}

export class EditorStore {
  constructor({ appData } = {}) {
    this.appData = appData || process.env.STORYBOARD_APP_DATA || path.join(os.homedir(), '.storyboard-assistant')
    this.recentFile = path.join(this.appData, 'recent.json')
    this.open = new Map() // project id -> Project
  }

  // --- recent projects (the app's only state of its own) -----------------------------------------------
  readRecent() { try { return JSON.parse(fs.readFileSync(this.recentFile, 'utf8')) } catch { return [] } }
  writeRecent(list) {
    fs.mkdirSync(this.appData, { recursive: true })
    fs.writeFileSync(this.recentFile, `${JSON.stringify(list.slice(0, 30), null, 2)}\n`)
  }
  touchRecent(p) {
    const list = this.readRecent().filter((r) => r.id !== p.id && r.file !== p.file)
    this.writeRecent([{ id: p.id, title: p.get('title'), file: p.file, opened: Date.now() }, ...list])
  }
  recent() {
    return this.readRecent().map((r) => {
      const exists = fs.existsSync(r.file)
      let thumb = null
      try { if (exists) thumb = this.coverUrl(this.p(r.id)) } catch { /* unreadable: no cover */ }
      return { ...r, display: displayPath(r.file), exists, thumb }
    })
  }
  forget(id) {
    this.writeRecent(this.readRecent().filter((r) => r.id !== id))
    this.open.get(id)?.db.close()
    this.open.delete(id)
    return this.recent()
  }

  // --- opening and creating ----------------------------------------------------------------------------
  info(p) { return { slug: p.id, id: p.id, title: p.get('title'), file: displayPath(p.file), home: displayPath(p.home), ...this.frameSize(p),
    units: p.get('units') === 'ft' ? 'ft' : 'm' } }
  /** How distances show (metres or feet); they are kept in metres. */
  setUnits(id, units) {
    const p = this.p(id)
    p.set('units', units === 'ft' ? 'ft' : 'm')
    return this.info(p)
  }

  /** The project's frame size (its aspect ratio): set when it was made, or else the first frame's, or 1280 × 720. */
  frameSize(p) {
    const w = Number(p.get('frame_width')), h = Number(p.get('frame_height'))
    if (w > 0 && h > 0) return { frameWidth: w, frameHeight: h }
    const first = p.docs('frames')[0]
    return first ? { frameWidth: first.width, frameHeight: first.height } : { frameWidth: 1280, frameHeight: 720 }
  }
  setFrameSize(id, width, height) {
    const p = this.p(id)
    const w = Math.round(Number(width)), h = Math.round(Number(height))
    if (!(w >= 64 && h >= 64 && w <= 8192 && h <= 8192)) throw new Error('Bad frame size')
    p.set('frame_width', String(w))
    p.set('frame_height', String(h))
    return this.info(p)
  }

  /** The open project with this id (opened again from the recent list after a restart). */
  p(id) {
    let p = this.open.get(id)
    if (p) return p
    const r = this.readRecent().find((x) => x.id === id)
    if (!r || !fs.existsSync(r.file)) throw new Error('This project is not open: pick it again from the project list')
    p = this.load(r.file)
    if (p.id !== id) throw new Error('That project file has changed: open it again')
    return p
  }

  load(file) {
    for (const p of this.open.values()) if (p.file === path.resolve(file)) return p
    const p = new Project(file)
    for (const kind of KINDS) fs.mkdirSync(p.path(kind), { recursive: true })
    fs.mkdirSync(p.path('outputs'), { recursive: true })
    this.open.set(p.id, p)
    return p
  }

  openProject(input) {
    let file = localPath(input)
    if (isDir(file)) {
      const found = fs.readdirSync(file).filter((n) => n.toLowerCase().endsWith(EXT))
      if (found.length !== 1) throw new Error(found.length ? 'That folder has more than one project file: pick one' : 'No project file (.sba) in that folder')
      file = path.join(file, found[0])
    }
    if (!file.toLowerCase().endsWith(EXT)) throw new Error(`A project file ends in ${EXT}`)
    if (!fs.existsSync(file)) throw new Error(`Not found: ${displayPath(file)}`)
    const p = this.load(file)
    this.touchRecent(p)
    return this.info(p)
  }

  /** A new project: <parent>/<name>/<name>.sba plus its folders. */
  createProject({ parent, name, width, height, units }) {
    const title = String(name || '').trim()
    const base = fileSafe(title)
    if (!base) throw new Error('Give the project a name')
    const dir = localPath(parent)
    if (!isDir(dir)) throw new Error(`Not a folder: ${displayPath(dir)}`)
    const home = path.join(dir, base)
    if (fs.existsSync(home) && fs.readdirSync(home).length) {
      throw new Error(`${displayPath(home)} already exists and is not empty: pick another name or location`)
    }
    fs.mkdirSync(home, { recursive: true })
    const p = this.load(path.join(home, base + EXT))
    p.set('title', title)
    p.set('units', units === 'm' ? 'm' : 'ft') // (feet and inches unless metres were picked; Project settings changes it)
    if (Number(width) > 0 && Number(height) > 0) {
      p.set('frame_width', String(Math.round(Number(width))))
      p.set('frame_height', String(Math.round(Number(height))))
    }
    this.touchRecent(p)
    return this.info(p)
  }

  renameProject(id, title) {
    const p = this.p(id)
    if (String(title).trim()) p.set('title', String(title).trim().slice(0, 80))
    this.touchRecent(p)
    return this.info(p)
  }

  // --- browsing the disk (the browser cannot show a native file dialog) ---------------------------------
  places() {
    const out = []
    const add = (label, p) => { if (p && isDir(p) && !out.some((x) => x.path === p)) out.push({ label, path: p, display: displayPath(p) }) }
    if (WSL) {
      let users = []
      try {
        users = fs.readdirSync('/mnt/c/Users').filter((u) => !/^(Public|Default|Default User|All Users|desktop\.ini|WDAGUtilityAccount)$/i.test(u))
          .map((u) => `/mnt/c/Users/${u}`).filter((u) => isDir(path.join(u, 'Documents')) || isDir(path.join(u, 'Desktop')))
      } catch { /* no C: drive */ }
      for (const u of users) {
        add('Desktop', [path.join(u, 'OneDrive', 'Desktop'), path.join(u, 'Desktop')].find(isDir))
        add('Documents', [path.join(u, 'OneDrive', 'Documents'), path.join(u, 'Documents')].find(isDir))
        add(path.basename(u), u)
      }
      try { for (const d of fs.readdirSync('/mnt').filter((d) => /^[a-z]$/.test(d))) add(`${d.toUpperCase()}:`, `/mnt/${d}`) } catch { /* */ }
      add('Linux home', os.homedir())
    } else {
      add('Desktop', path.join(os.homedir(), 'Desktop'))
      add('Documents', path.join(os.homedir(), 'Documents'))
      add('Home', os.homedir())
      if (process.platform === 'win32') for (const d of 'CDEFG') add(`${d}:`, `${d}:\\`)
      else add('Computer', '/')
    }
    return out
  }

  listDir(input) {
    const dir = input ? localPath(input) : (this.places()[0]?.path ?? os.homedir())
    if (!isDir(dir)) throw new Error(`Not a folder: ${displayPath(dir)}`)
    const entries = []
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.name.startsWith('.') || d.name.startsWith('$') || /^(desktop\.ini|ntuser\.)/i.test(d.name)) continue
      const full = path.join(dir, d.name)
      let folder = d.isDirectory()
      if (d.isSymbolicLink()) folder = isDir(full)
      const sba = !folder && d.name.toLowerCase().endsWith(EXT)
      if (folder || sba) entries.push({ name: d.name, path: full, dir: folder, sba })
    }
    entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
    const parent = path.dirname(dir)
    return { path: dir, display: displayPath(dir), parent: parent !== dir ? parent : null, entries, places: this.places(),
      project: entries.some((e) => e.sba) }
  }

  mkdir(parent, name) {
    const n = fileSafe(name)
    if (!n) throw new Error('Give the folder a name')
    const dir = path.join(localPath(parent), n)
    fs.mkdirSync(dir, { recursive: true })
    return this.listDir(dir)
  }

  // --- documents: frames and assets are the same kind of document (layers, like a PSD) -------------------
  kindOf(kind) { return kind === 'assets' ? 'assets' : 'frames' }

  fileUrl(id, rel, version) {
    return `/api/ed/file?slug=${encodeURIComponent(id)}&path=${encodeURIComponent(rel)}${version ? `&v=${version}` : ''}`
  }

  coverUrl(p) {
    const first = p.timeline()[0]?.frame_id ?? p.ids('frames')[0]
    const f = first && p.doc('frames', first)
    return f ? this.docInfo(p, 'frames', f).thumb : null
  }

  docInfo(p, kind, f) {
    return {
      id: f.id, name: f.name, width: f.width, height: f.height, updated: f.updated, created: f.created,
      ...(kind === 'frames' ? { text: f.text ?? {} } : {}),
      // a 3D asset: its GLB, beside a picture of it (the tile)
      ...(kind === 'assets' && fs.existsSync(p.path(kind, f.id, MODEL_FILE))
        ? { model: this.fileUrl(p.id, `${kind}/${f.id}/${MODEL_FILE}`, f.updated) } : {}),
      ...(kind === 'assets' && fs.existsSync(p.path(kind, f.id, CHAR_FILE)) ? { character: readJson(p.path(kind, f.id, CHAR_FILE)) } : {}),
      ...(kind === 'assets' && fs.existsSync(p.path(kind, f.id, SCALE_FILE)) ? { scale: Number(fs.readFileSync(p.path(kind, f.id, SCALE_FILE), 'utf8')) || 1 } : {}),
      ...(kind === 'assets' && fs.existsSync(p.path(kind, f.id, ROLE_FILE)) ? { role: fs.readFileSync(p.path(kind, f.id, ROLE_FILE), 'utf8').trim() } : {}),
      thumb: fs.existsSync(p.path(kind, f.id, 'thumb.jpg'))
        ? this.fileUrl(p.id, `${kind}/${f.id}/thumb.jpg`, f.updated)
        : f.layers?.[0]?.file ? this.fileUrl(p.id, `${kind}/${f.id}/${f.layers[0].file}`, f.updated) : null,
    }
  }

  docList(p, kind) {
    return p.docs(kind).map((r) => this.docInfo(p, kind, { id: r.id, name: r.name, width: r.width, height: r.height,
      updated: r.updated, created: r.created, layers: JSON.parse(r.layers), text: parseText(r.text) }))
  }

  project(id) {
    const p = this.p(id)
    const t = p.timeline()
    return { ...this.info(p), frames: this.docList(p, 'frames'), assets: this.docList(p, 'assets'),
      timeline: t.map((r) => r.frame_id), durations: Object.fromEntries(t.map((r) => [r.frame_id, r.seconds])) }
  }

  /** The project's objects (set pieces, characters, props) and the frames each one is in: its keyframes. */
  objects(id) {
    const p = this.p(id)
    const out = new Map()
    for (const r of p.docs('frames')) {
      for (const l of JSON.parse(r.layers)) {
        if (!isObject(l)) continue
        const o = objectOf(l)
        let e = out.get(o)
        if (!e) out.set(o, (e = { id: o, kind: l.smart.kind, name: l.name, smart: l.smart, updated: r.updated, frames: [] }))
        else if (r.updated > e.updated) Object.assign(e, { name: l.name, smart: l.smart, updated: r.updated })
        e.frames.push({ frame: r.id, layer: l.id, visible: l.visible !== false, smart: l.smart })
      }
    }
    return [...out.values()].map(({ updated, ...e }) => e) // eslint-disable-line no-unused-vars
  }

  frame(id, fid, kind) {
    kind = this.kindOf(kind)
    const p = this.p(id)
    const f = p.doc(kind, fid)
    if (!f) throw new Error(`No such ${kind === 'assets' ? 'asset' : 'frame'}`)
    return { ...f, kind, layers: f.layers.map((l) => ({ ...l, url: l.file ? this.fileUrl(p.id, `${kind}/${f.id}/${l.file}`, f.updated) : null,
      zurl: l.zfile ? this.fileUrl(p.id, `${kind}/${f.id}/${l.zfile}`, f.updated) : null })) }
  }

  /** layers: [{ id, name, visible, opacity, matrix, image? (data URL, only for changed layers) }] */
  saveFrame(id, doc, thumb, kind) {
    kind = this.kindOf(kind)
    const p = this.p(id)
    const fid = safeName(doc.id)
    const old = p.doc(kind, fid)
    if (!old) throw new Error('No such frame')
    const folder = p.path(kind, fid)
    fs.mkdirSync(folder, { recursive: true })
    const oldFiles = new Map(old.layers.map((l) => [l.id, l.file]))
    const oldZ = new Map(old.layers.map((l) => [l.id, l.zfile]))
    const oldSrc = new Map(old.layers.map((l) => [l.id, l.srcfile]))
    const layers = doc.layers.map((l) => {
      const layer = { id: safeName(l.id), name: String(l.name || 'Layer'), visible: l.visible !== false,
        opacity: Number(l.opacity ?? 1), matrix: (l.matrix || [1, 0, 0, 1, 0, 0]).map(Number), file: oldFiles.get(l.id) || null }
      if (l.image) {
        const { buf } = decodeDataUrl(l.image)
        const file = `${layer.id}.png`
        fs.writeFileSync(path.join(folder, file), buf)
        if (layer.file && layer.file !== file) fs.rmSync(path.join(folder, layer.file), { force: true })
        layer.file = file
      }
      if (l.scene) { // the frame's smart scene: its picture, and how far each pixel is (zimage: a PNG of centimetres)
        layer.scene = true
        if (l.zimage) {
          layer.zfile = `${layer.id}.z.png`
          fs.writeFileSync(path.join(folder, layer.zfile), decodeDataUrl(l.zimage).buf)
        } else if (oldZ.get(l.id)) layer.zfile = oldZ.get(l.id)
      }
      if (l.note) layer.note = String(l.note)
      const smart = cleanSmart(l.smart)
      if (smart) layer.smart = smart
      if (Number(l.depth) > 0 && Number.isFinite(Number(l.depth))) layer.depth = Number(l.depth)
      if (typeof l.parent === 'string' && l.parent) layer.parent = safeName(l.parent) // (drawn inside a character layer)
      if (typeof l.of === 'string' && l.of) layer.of = safeName(l.of) // (made from that layer: its tone fill)
      if (typeof l.standIn === 'boolean') layer.standIn = l.standIn // (a smart layer's own picture shown)
      const v3 = (a) => Array.isArray(a) && a.length === 3 && a.every((x) => typeof x === 'number' && Number.isFinite(x))
      if (l.plane === 'view') layer.plane = 'view' // (a drawn layer: what it lies on in the world)
      else if (l.plane && v3(l.plane.o) && v3(l.plane.n) && ['upright', 'floor', 'wall', 'ceiling', 'surface'].includes(l.plane.on))
        layer.plane = { o: l.plane.o, n: l.plane.n, on: l.plane.on }
      return layer
    })
    const keep = new Set(layers.flatMap((l) => [l.file, l.zfile])) // (a .src.png of the earlier standing layers goes)
    for (const file of [...oldFiles.values(), ...oldZ.values(), ...oldSrc.values()]) if (file && !keep.has(file)) fs.rmSync(path.join(folder, file), { force: true })
    if (thumb) fs.writeFileSync(path.join(folder, 'thumb.jpg'), decodeDataUrl(thumb).buf)
    p.writeDoc(kind, { id: fid, name: String(doc.name || old.name), width: Number(doc.width), height: Number(doc.height),
      layers, activeLayer: doc.activeLayer || layers.at(-1)?.id, created: old.created, updated: Date.now() })
    return this.frame(id, fid, kind)
  }

  /** A new frame or asset from an image (data URL, copied into the project), or blank at width x height; `after` an existing one. */
  addFrame(id, { name, image, width, height, after, kind }) {
    kind = this.kindOf(kind)
    const p = this.p(id)
    const fid = docId(p, kind)
    const folder = p.path(kind, fid)
    fs.mkdirSync(folder, { recursive: true })
    let layers = []
    const frame = kind === 'frames' ? this.frameSize(p) : null
    if (frame && !(Number(width) > 0 && Number(height) > 0)) { width = frame.frameWidth; height = frame.frameHeight }
    if (image) {
      const { mime, buf } = decodeDataUrl(image)
      const size = imageSize(buf)
      if (!size) throw new Error('Only PNG and JPEG images can be imported')
      let matrix = [1, 0, 0, 1, 0, 0]
      if (frame) { // a frame keeps the project's shape: the picture fits inside it, centred
        const s = Math.min(width / size.width, height / size.height)
        matrix = [s, 0, 0, s, (width - s * size.width) / 2, (height - s * size.height) / 2]
      } else {
        width = size.width
        height = size.height
      }
      const file = mime === 'image/png' ? 'bg.png' : 'bg.jpg'
      fs.writeFileSync(path.join(folder, file), buf)
      layers = [{ id: 'bg', name: 'Background', visible: true, opacity: 1, matrix, file }]
    }
    const list = p.ids(kind)
    const now = Date.now()
    p.transaction(() => {
      p.writeDoc(kind, { id: fid, name: String(name || `${kind === 'assets' ? 'Asset' : 'Frame'} ${list.length + 1}`).slice(0, 80),
        width: Number(width) || 1280, height: Number(height) || 720, layers, activeLayer: layers[0]?.id || null, created: now, updated: now }, list.length)
      const at = after ? list.indexOf(after) + 1 : list.length
      list.splice(at > 0 ? at : list.length, 0, fid)
      p.reorder(list)
    })
    if (kind === 'frames') this.stageFrame(id, fid, after)
    return this.frame(id, fid, kind)
  }

  /** A new frame goes on the timeline: right after `after` when that is on it, else at the end. (Frames off the
   *  timeline are archived.) */
  stageFrame(id, fid, after) {
    const ids = this.p(id).timeline().map((r) => r.frame_id)
    const i = after ? ids.indexOf(safeName(after)) : -1
    ids.splice(i >= 0 ? i + 1 : ids.length, 0, fid)
    this.setTimeline(id, ids)
  }

  /** A copy of a document (all its layers), listed right after it. */
  duplicateFrame(id, fid, kind) {
    kind = this.kindOf(kind)
    const p = this.p(id)
    const src = p.doc(kind, fid)
    if (!src) throw new Error('No such frame')
    const nid = docId(p, kind)
    if (fs.existsSync(p.path(kind, src.id))) fs.cpSync(p.path(kind, src.id), p.path(kind, nid), { recursive: true })
    const names = new Set(p.docs(kind).map((r) => r.name))
    let name = `${src.name} copy`
    for (let n = 2; names.has(name); n++) name = `${src.name} copy ${n}`
    const now = Date.now()
    const list = p.ids(kind)
    p.transaction(() => {
      p.writeDoc(kind, { ...src, id: nid, name, created: now, updated: now }, list.length)
      list.splice(list.indexOf(src.id) + 1, 0, nid)
      p.reorder(list)
    })
    if (kind === 'frames') this.stageFrame(id, nid, src.id)
    return this.frame(id, nid, kind)
  }

  /** A frame's dialogue and action (screen direction). Kept apart from the picture, so saving one never undoes the other. */
  setFrameText(id, fid, text) {
    const p = this.p(id)
    const r = p.db.prepare(`UPDATE docs SET text = ? WHERE id = ? AND kind = 'frames'`).run(JSON.stringify(cleanText(text)), safeName(fid))
    if (!r.changes) throw new Error('No such frame')
    return { ok: true }
  }

  deleteFrame(id, fid, kind) {
    kind = this.kindOf(kind)
    const p = this.p(id)
    fid = safeName(fid)
    const trash = p.path('.trash')
    fs.mkdirSync(trash, { recursive: true })
    const src = p.path(kind, fid)
    if (fs.existsSync(src)) fs.renameSync(src, path.join(trash, `${kind === 'assets' ? 'asset-' : ''}${fid}-${Date.now()}`))
    p.transaction(() => {
      p.db.prepare('DELETE FROM docs WHERE id = ? AND kind = ?').run(fid, kind)
      p.db.prepare('DELETE FROM timeline WHERE frame_id = ?').run(fid)
    })
    return this.project(id)
  }

  renameFrame(id, fid, name, kind) {
    kind = this.kindOf(kind)
    const p = this.p(id)
    if (String(name).trim()) p.db.prepare('UPDATE docs SET name = ? WHERE id = ? AND kind = ?').run(String(name).trim().slice(0, 80), safeName(fid), kind)
    return this.project(id)
  }

  /** The timeline: frame ids in order (a frame at most once); each shot keeps its duration. */
  setTimeline(id, timeline, durations = {}) {
    const p = this.p(id)
    const known = new Set(p.ids('frames'))
    const old = new Map(p.timeline().map((r) => [r.frame_id, r.seconds]))
    const ids = [...new Set((timeline || []).map(safeName))].filter((f) => known.has(f))
    p.transaction(() => {
      p.db.exec('DELETE FROM timeline')
      const st = p.db.prepare('INSERT INTO timeline (frame_id, position, seconds) VALUES (?, ?, ?)')
      ids.forEach((f, i) => st.run(f, i, clampSeconds(durations[f] ?? old.get(f) ?? DEFAULT_SECONDS)))
    })
    return ids
  }

  setDuration(id, fid, seconds) {
    this.p(id).db.prepare('UPDATE timeline SET seconds = ? WHERE frame_id = ?').run(clampSeconds(seconds), safeName(fid))
    return this.project(id)
  }

  // --- assets: the same documents as frames, in assets/; these keep the asset routes working ------------
  assets(id) { return this.docList(this.p(id), 'assets') }
  addAsset(id, { name, image }) { this.addFrame(id, { name: name || 'Asset', image, kind: 'assets' }); return this.assets(id) }
  /** A 3D model as an asset: the GLB (data URL or base64) and a picture of it (PNG data URL) for its tile. */
  addModelAsset(id, { name, glb, image, role }) {
    const buf = Buffer.from(String(glb).replace(/^data:[^,]*,/, ''), 'base64')
    if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'glTF') throw new Error('Not a GLB (binary glTF) file')
    const f = this.addFrame(id, { name: name || '3D model', image, kind: 'assets' })
    fs.writeFileSync(this.p(id).path('assets', f.id, MODEL_FILE), buf)
    if (role === 'grid') fs.writeFileSync(this.p(id).path('assets', f.id, ROLE_FILE), 'grid')
    return { id: f.id, assets: this.assets(id) }
  }
  /** A character: its stand-in (character.json) and a picture of it for its tile. */
  addCharacter(id, { name, spec, image }) {
    const f = this.addFrame(id, { name: name || 'Character', image, kind: 'assets' })
    fs.writeFileSync(this.p(id).path('assets', f.id, CHAR_FILE), JSON.stringify(cleanChar(spec)))
    return { id: f.id, assets: this.assets(id) }
  }
  /** A 3D asset's scale (1: as its file is). */
  setModelScale(id, { id: fid, scale }) {
    const p = this.p(id)
    const f = p.doc('assets', fid)
    if (!f || !fs.existsSync(p.path('assets', f.id, MODEL_FILE))) throw new Error('No such 3D asset')
    const k = Number(scale)
    if (!(k > 0)) throw new Error('The scale must be more than 0')
    const file = p.path('assets', f.id, SCALE_FILE)
    if (Math.abs(k - 1) < 1e-6) fs.rmSync(file, { force: true })
    else fs.writeFileSync(file, String(Math.min(1000, Math.max(0.001, k))))
    return { assets: this.assets(id) }
  }
  /** A character changed: its name, stand-in and tile picture. */
  setCharacter(id, { id: fid, name, spec, image }) {
    const p = this.p(id)
    const f = p.doc('assets', fid)
    if (!f || !fs.existsSync(p.path('assets', f.id, CHAR_FILE))) throw new Error('No such character')
    fs.writeFileSync(p.path('assets', f.id, CHAR_FILE), JSON.stringify(cleanChar(spec)))
    if (image) {
      const file = f.layers[0]?.file || 'bg.png'
      fs.writeFileSync(p.path('assets', f.id, file), decodeDataUrl(image).buf)
      fs.rmSync(p.path('assets', f.id, 'thumb.jpg'), { force: true })
      if (!f.layers.length) f.layers = [{ id: 'bg', name: 'Background', visible: true, opacity: 1, matrix: [1, 0, 0, 1, 0, 0], file }]
    }
    p.writeDoc('assets', { ...f, name: String(name || f.name).slice(0, 80), updated: Date.now() })
    return this.assets(id)
  }
  /** A Blender file (base64) as a GLB (base64), by the Blender installed on this computer, run in the background. */
  async blendToGlb({ data }) {
    const exe = findBlender()
    if (!exe) throw new Error('Blender was not found on this computer (set STORYBOARD_BLENDER to its program file)')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sba-blend-'))
    try {
      const src = path.join(dir, 'in.blend'), out = path.join(dir, 'out.glb')
      fs.writeFileSync(src, Buffer.from(String(data).replace(/^data:[^,]*,/, ''), 'base64'))
      const win = exe.endsWith('.exe') && process.platform !== 'win32' // a Windows Blender run from WSL: Windows paths
      const native = (p) => (win ? execFileSync('wslpath', ['-w', p]).toString().trim() : p)
      const expr = `import bpy; bpy.ops.export_scene.gltf(filepath=${JSON.stringify(native(out))}, export_format='GLB', export_apply=True, export_lights=True, export_cameras=False)`
      await run(exe, ['-b', native(src), '--python-expr', expr], dir)
      if (!fs.existsSync(out)) throw new Error('Blender did not write a GLB')
      return { glb: fs.readFileSync(out).toString('base64') }
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  }
  deleteAsset(id, fid) { this.deleteFrame(id, fid, 'assets'); return this.assets(id) }
  renameAsset(id, fid, name) { this.renameFrame(id, fid, name, 'assets'); return this.assets(id) }

  filePath(id, rel) { return this.p(id).path(rel) }

  // --- outputs -------------------------------------------------------------------------------------------
  // The editor renders each shot, sends the files one at a time into a job folder, then finishes the job:
  // the folder becomes the output (image exports), or ffmpeg turns it into a movie (animatics).
  exportBegin(id) {
    const p = this.p(id)
    const job = newId()
    fs.mkdirSync(p.path('outputs', `.partial-${job}`), { recursive: true })
    return { job }
  }

  exportFile(id, job, name, data) {
    const p = this.p(id)
    const dir = p.path('outputs', `.partial-${safeName(job)}`)
    if (!isDir(dir)) throw new Error('No such export')
    const file = fileSafe(name)
    if (!file) throw new Error('Bad file name')
    fs.writeFileSync(path.join(dir, file), data.startsWith('data:') ? decodeDataUrl(data).buf : Buffer.from(data, 'base64'))
    return { ok: true }
  }

  async exportFinish(id, job, { kind, format, shots = [], fps = 24 }) {
    const p = this.p(id)
    const dir = p.path('outputs', `.partial-${safeName(job)}`)
    if (!isDir(dir)) throw new Error('No such export')
    const title = fileSafe(p.get('title')) || 'Storyboard'
    let target
    try {
      if (kind === 'animatic') {
        if (!shots.length) throw new Error('The timeline is empty')
        const lines = ['ffconcat version 1.0']
        for (const s of shots) lines.push(`file '${fileSafe(s.file)}'`, `duration ${clampSeconds(s.seconds)}`)
        lines.push(`file '${fileSafe(shots.at(-1).file)}'`) // (the concat demuxer drops the last duration otherwise)
        fs.writeFileSync(path.join(dir, 'shots.txt'), `${lines.join('\n')}\n`)
        target = p.path('outputs', `${title} animatic ${stamp()}.mp4`)
        const tmp = path.join(dir, 'animatic.mp4')
        await run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'shots.txt',
          '-vf', `fps=${Math.max(1, Math.min(60, Number(fps) || 24))},format=yuv420p`, '-c:v', 'libx264', '-crf', '18', '-preset', 'medium',
          '-movflags', '+faststart', 'animatic.mp4'], dir)
        fs.renameSync(tmp, target)
        fs.rmSync(dir, { recursive: true, force: true })
      } else if (kind === 'boards' || kind === 'contact') {
        const file = fs.readdirSync(dir).find((n) => n.endsWith('.pdf'))
        if (!file) throw new Error('Nothing was exported')
        target = p.path('outputs', `${title} ${kind === 'boards' ? 'storyboard' : 'contact sheet'} ${stamp()}.pdf`)
        fs.renameSync(path.join(dir, file), target)
        fs.rmSync(dir, { recursive: true, force: true })
      } else {
        target = p.path('outputs', `${title} frames ${String(format || 'png').toUpperCase()} ${stamp()}`)
        fs.renameSync(dir, target)
      }
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true })
      throw e
    }
    p.db.prepare('INSERT INTO outputs (kind, format, path, created, settings) VALUES (?, ?, ?, ?, ?)')
      .run(kind, format || null, path.relative(p.home, target), Date.now(), JSON.stringify({ fps, shots: shots.length }))
    return { path: displayPath(target), name: path.basename(target), rel: path.relative(p.home, target) }
  }

  exportCancel(id, job) {
    const p = this.p(id)
    fs.rmSync(p.path('outputs', `.partial-${safeName(job)}`), { recursive: true, force: true })
    return { ok: true }
  }

  /** Show a project folder (or one of its outputs) in the system's file browser. */
  // --- Edit in Photoshop -------------------------------------------------------------------------------------------
  // The editor writes the frame as a PSD next to its layers and the file opens in the computer's app for PSDs
  // (Photoshop). Each save there shows up in psdStatus; the editor reads it back into the frame (photoshop.ts) and
  // tells psdSynced. Projects often sit in a synced folder on the Windows drive, where change events don't come
  // through to WSL: the file's time is looked at instead, each time the editor asks.

  /** Write the frame's PSD (a data URL), link it, and (unless `open` is false) open it. */
  psdOpen(id, fid, { psd, base, open = true }) {
    const p = this.p(id)
    fid = safeName(fid)
    const f = p.doc('frames', fid)
    if (!f) throw new Error('No such frame')
    const folder = p.path('frames', fid)
    fs.mkdirSync(folder, { recursive: true })
    const old = this.psdLink(p, fid)
    const file = `${fileSafe(f.name) || 'frame'}.psd`
    if (old?.file && old.file !== file) fs.rmSync(path.join(folder, old.file), { force: true })
    const target = path.join(folder, file)
    fs.writeFileSync(target, decodeDataUrl(psd).buf)
    fs.writeFileSync(path.join(folder, PSD_LINK), JSON.stringify({ file, synced: fs.statSync(target).mtimeMs, layers: cleanBase(base) }))
    if (open) openWithApp(target)
    return { file, url: this.fileUrl(p.id, `frames/${fid}/${file}`, Date.now()) }
  }
  psdLink(p, fid) {
    const f = p.path('frames', fid, PSD_LINK)
    try { return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null } catch { return null }
  }
  /** The frames linked to a PSD: `changed` once its PSD was saved (and has settled) since they were last in step. */
  psdStatus(id) {
    const p = this.p(id), now = Date.now(), out = []
    for (const fid of p.ids('frames')) {
      const link = this.psdLink(p, fid)
      if (!link?.file) continue
      const target = p.path('frames', fid, link.file)
      if (!fs.existsSync(target)) { out.push({ id: fid, file: link.file, missing: true, changed: false }); continue }
      const mtime = fs.statSync(target).mtimeMs
      out.push({ id: fid, file: link.file, mtime, changed: mtime > link.synced + 1 && now - mtime > PSD_SETTLE,
        url: this.fileUrl(p.id, `frames/${fid}/${link.file}`, Math.round(mtime)), base: link.layers })
    }
    return out
  }
  /** The frame took in the PSD as it was at `mtime`: in step again, with the PSD's layers now `base`. */
  psdSynced(id, fid, { mtime, base }) {
    const p = this.p(id)
    fid = safeName(fid)
    const link = this.psdLink(p, fid)
    if (!link) return { ok: false }
    fs.writeFileSync(p.path('frames', fid, PSD_LINK), JSON.stringify({ ...link, synced: Number(mtime) || link.synced, layers: cleanBase(base) }))
    return { ok: true }
  }
  /** The link goes (the PSD stays in the frame's folder, to open by hand). */
  psdUnlink(id, fid) {
    fs.rmSync(this.p(id).path('frames', safeName(fid), PSD_LINK), { force: true })
    return { ok: true }
  }
  /** Open the linked PSD again. */
  psdReopen(id, fid) {
    const p = this.p(id)
    const link = this.psdLink(p, safeName(fid))
    const target = link?.file && p.path('frames', safeName(fid), link.file)
    if (!target || !fs.existsSync(target)) throw new Error('The Photoshop file is gone: use Edit in Photoshop again')
    openWithApp(target)
    return { ok: true }
  }

  reveal(id, rel = '') {
    const p = this.p(id)
    let target = p.path(rel || '.')
    if (!fs.existsSync(target)) target = p.home
    if (!isDir(target)) target = path.dirname(target)
    if (WSL) {
      const win = execFileSync('wslpath', ['-w', target]).toString().trim()
      spawn('explorer.exe', [win], { detached: true, stdio: 'ignore' }).unref()
    } else if (process.platform === 'win32') spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref()
    else if (process.platform === 'darwin') spawn('open', [target], { detached: true, stdio: 'ignore' }).unref()
    else spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref()
    return { ok: true }
  }
}

/** Open a file in the computer's app for it (a PSD: Photoshop). From WSL, Windows opens it. */
function openWithApp(target) {
  if (WSL) {
    const win = execFileSync('wslpath', ['-w', target]).toString().trim()
    spawn('explorer.exe', [win], { detached: true, stdio: 'ignore' }).unref()
  } else if (process.platform === 'win32') spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref()
  else if (process.platform === 'darwin') spawn('open', [target], { detached: true, stdio: 'ignore' }).unref()
  else spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref()
}
/** A PSD link's layers: PSD layer id -> { id (the app layer's), hash (its pixels' fingerprint then) }. */
function cleanBase(base) {
  const out = {}
  for (const [k, v] of Object.entries(base || {})) {
    if (!/^\d+$/.test(k) || !v || typeof v !== 'object') continue
    out[k] = { id: safeName(v.id), hash: String(v.hash || '').slice(0, 40),
      ...(v.app ? { app: String(v.app).slice(0, 40) } : {}), ...(typeof v.name === 'string' ? { name: v.name.slice(0, 200) } : {}) }
  }
  return out
}

function clampSeconds(s) {
  const n = Number(s)
  return Number.isFinite(n) ? Math.round(Math.max(0.1, Math.min(60, n)) * 100) / 100 : DEFAULT_SECONDS
}

function run(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (d) => { err += d })
    child.on('error', (e) => reject(e.code === 'ENOENT' ? new Error(`${cmd} is not installed`) : e))
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} failed: ${err.trim().slice(-400)}`))))
  })
}

/** A set piece, character or prop: one object of the project's scene, in each frame it is in (a keyframe). */
const isObject = (l) => ['set', 'char', 'prop'].includes(l?.smart?.kind)
/** Its object: named in its smart (a copy that differed when the project was upgraded), else its layer's id. */
const objectOf = (l) => (typeof l.smart?.object === 'string' && l.smart.object) || l.id
/** What an object shares across its frames (its placement and stance are each frame's own). Keep with sharedOf in
 *  src/editor/objects.ts. */
function sharedSig(l) {
  const s = l.smart
  return JSON.stringify(s.kind === 'set' ? [l.name, s.asset, s.edits ?? {}, s.lights ?? {}]
    : s.kind === 'char' ? [l.name, s.asset, s.spec ?? null] : [l.name, s.size ?? null])
}

/** A smart layer's source (see SmartMeta in src/editor/api.ts): the asset it was made from and how (a 3D camera and
 *  the scene's edits, or a picture's four corners), kept as given if it names its asset and is not huge. */
function cleanSmart(smart) {
  if (!smart || typeof smart !== 'object' || (typeof smart.asset !== 'string' && smart.kind !== '3d') || !['2d', '3d', 'char', 'prop', 'set'].includes(smart.kind)) return null
  const json = JSON.stringify(smart)
  return json.length < 400000 ? JSON.parse(json) : null
}

/** Blender's program: STORYBOARD_BLENDER, else the newest in the usual places (from WSL: the Windows install). */
function findBlender() {
  if (process.env.STORYBOARD_BLENDER) return process.env.STORYBOARD_BLENDER
  const roots = process.platform === 'darwin' ? [] : process.platform === 'win32'
    ? ['C:\Program Files\Blender Foundation'] : ['/mnt/c/Program Files/Blender Foundation']
  if (process.platform === 'darwin' && fs.existsSync('/Applications/Blender.app/Contents/MacOS/Blender')) return '/Applications/Blender.app/Contents/MacOS/Blender'
  for (const root of roots) {
    if (!fs.existsSync(root)) continue
    const vers = fs.readdirSync(root).filter((d) => /^Blender/.test(d))
      .sort((x, y) => y.localeCompare(x, undefined, { numeric: true }))
    for (const v of vers) {
      const exe = path.join(root, v, 'blender.exe')
      if (fs.existsSync(exe)) return exe
    }
  }
  try { return execFileSync('which', ['blender']).toString().trim() || null } catch { return null }
}

/** A character's stand-in, kept to known fields and sane numbers. */
function cleanChar(c) {
  const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d }
  const m = c?.marks ?? {}
  return { height: num(c?.height, 0.3, 4, 1.7), color: /^#[0-9a-f]{6}$/i.test(c?.color) ? c.color : '#c98b6b',
    heads: num(c?.heads, 3, 10, 7.5), shoulders: num(c?.shoulders, 0.1, 0.5, 0.26), taper: num(c?.taper, 0, 1, 0),
    marks: { eye: !!m.eye, front: !!m.front, hip: !!m.hip } }
}
