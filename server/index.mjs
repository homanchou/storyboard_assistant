import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { ProjectStore } from './project-store.mjs'
import { EditorStore } from './editor-store.mjs'
import { BrushStore } from './brush-store.mjs'

const port = Number(process.env.STORYBOARD_SERVICE_PORT || 4318)
const appData = process.env.STORYBOARD_APP_DATA || path.join(os.homedir(), '.storyboard-assistant')
const store = new ProjectStore({
  settingsPath: path.join(appData, 'settings.json'),
  assetUrl: (relativePath) => `/api/assets?path=${encodeURIComponent(relativePath)}`,
})

const editor = new EditorStore({ appData })
const brushes = new BrushStore({ appData })

function json(response, status, value) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
  })
  response.end(JSON.stringify(value))
}

async function body(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  if (!chunks.length) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function mimeForExtension(extension) {
  return {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary',
  }[extension.toLowerCase()] || 'application/octet-stream'
}

// --- the built pages (dist/), when the desktop app (electron/main.cjs) runs this service -------------------------
const STATIC_DIR = process.env.STORYBOARD_STATIC_DIR ? path.resolve(process.env.STORYBOARD_STATIC_DIR) : null
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
}
function serveStatic(response, pathname) {
  const rel = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html'
  let target = path.resolve(STATIC_DIR, rel)
  if (target !== STATIC_DIR && !target.startsWith(STATIC_DIR + path.sep)) return json(response, 404, { error: 'Not found' })
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    if (path.extname(rel)) return json(response, 404, { error: 'Not found' })
    target = path.join(STATIC_DIR, 'index.html') // (a page route: the app)
  }
  const ext = path.extname(target).toLowerCase()
  response.writeHead(200, {
    'content-type': STATIC_TYPES[ext] || mimeForExtension(ext),
    'cache-control': rel.startsWith('assets/') ? 'max-age=31536000, immutable' : 'no-cache',
  })
  return fs.createReadStream(target).pipe(response)
}

function openFolder(target) {
  if (!target) return false
  if (process.platform === 'win32') spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref()
  else if (process.platform === 'darwin') spawn('open', [target], { detached: true, stdio: 'ignore' }).unref()
  else spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref()
  return true
}

// --- frame editor (editor-store.mjs) ---------------------------------------------------------------
async function editorRoute(request, response, url) {
  const q = (k) => url.searchParams.get(k) || ''
  const route = `${request.method} ${url.pathname}`
  // projects: recent list, create, open (a project is named by its id, sent as `slug`)
  if (route === 'GET /api/ed/recent') return json(response, 200, editor.recent())
  if (route === 'POST /api/ed/recent/forget') return json(response, 200, editor.forget((await body(request)).id))
  if (route === 'POST /api/ed/projects') return json(response, 200, editor.createProject(await body(request)))
  if (route === 'POST /api/ed/open') return json(response, 200, editor.openProject((await body(request)).file))
  if (route === 'POST /api/ed/project/rename') {
    const b = await body(request)
    return json(response, 200, editor.renameProject(b.slug, b.title))
  }
  if (route === 'GET /api/ed/fs') return json(response, 200, editor.listDir(q('path')))
  if (route === 'POST /api/ed/fs/mkdir') {
    const b = await body(request)
    return json(response, 200, editor.mkdir(b.parent, b.name))
  }
  if (route === 'POST /api/ed/reveal') {
    const b = await body(request)
    return json(response, 200, editor.reveal(b.slug, b.path))
  }
  if (route === 'GET /api/ed/project') return json(response, 200, editor.project(q('slug')))
  if (route === 'GET /api/ed/objects') return json(response, 200, editor.objects(q('slug')))
  if (route === 'GET /api/ed/frame') return json(response, 200, editor.frame(q('slug'), q('id'), q('kind') || 'frames'))
  if (route === 'PUT /api/ed/frame') {
    const b = await body(request)
    return json(response, 200, editor.saveFrame(b.slug, b.frame, b.thumb, b.kind))
  }
  if (route === 'POST /api/ed/frames') {
    const b = await body(request)
    return json(response, 200, editor.addFrame(b.slug, b))
  }
  if (route === 'POST /api/ed/psd/open') {
    const b = await body(request)
    return json(response, 200, editor.psdOpen(b.slug, b.id, b))
  }
  if (route === 'GET /api/ed/psd/status') return json(response, 200, editor.psdStatus(q('slug')))
  if (route === 'POST /api/ed/psd/synced') {
    const b = await body(request)
    return json(response, 200, editor.psdSynced(b.slug, b.id, b))
  }
  if (route === 'POST /api/ed/psd/unlink') {
    const b = await body(request)
    return json(response, 200, editor.psdUnlink(b.slug, b.id))
  }
  if (route === 'POST /api/ed/psd/reopen') {
    const b = await body(request)
    return json(response, 200, editor.psdReopen(b.slug, b.id))
  }
  if (route === 'POST /api/ed/frames/delete') {
    const b = await body(request)
    return json(response, 200, editor.deleteFrame(b.slug, b.id, b.kind))
  }
  if (route === 'POST /api/ed/frames/duplicate') {
    const b = await body(request)
    return json(response, 200, editor.duplicateFrame(b.slug, b.id, b.kind))
  }
  if (route === 'POST /api/ed/frames/rename') {
    const b = await body(request)
    return json(response, 200, editor.renameFrame(b.slug, b.id, b.name, b.kind))
  }
  if (route === 'PUT /api/ed/project/frame-size') {
    const b = await body(request)
    return json(response, 200, editor.setFrameSize(b.slug, b.width, b.height))
  }
  if (route === 'PUT /api/ed/project/units') {
    const b = await body(request)
    return json(response, 200, editor.setUnits(b.slug, b.units))
  }
  if (route === 'PUT /api/ed/frame/text') {
    const b = await body(request)
    return json(response, 200, editor.setFrameText(b.slug, b.id, { dialogue: b.dialogue, action: b.action }))
  }
  if (route === 'PUT /api/ed/timeline') {
    const b = await body(request)
    return json(response, 200, { timeline: editor.setTimeline(b.slug, b.timeline, b.durations) })
  }
  if (route === 'PUT /api/ed/duration') {
    const b = await body(request)
    return json(response, 200, editor.setDuration(b.slug, b.id, b.seconds))
  }
  // outputs: begin a job, send its files, finish (the folder or the movie lands in <home>/outputs)
  if (route === 'POST /api/ed/export/begin') return json(response, 200, editor.exportBegin((await body(request)).slug))
  if (route === 'POST /api/ed/export/file') {
    const b = await body(request)
    return json(response, 200, editor.exportFile(b.slug, b.job, b.name, b.data))
  }
  if (route === 'POST /api/ed/export/finish') {
    const b = await body(request)
    return json(response, 200, await editor.exportFinish(b.slug, b.job, b))
  }
  if (route === 'POST /api/ed/export/cancel') {
    const b = await body(request)
    return json(response, 200, editor.exportCancel(b.slug, b.job))
  }
  if (route === 'GET /api/ed/assets') return json(response, 200, editor.assets(q('slug')))
  if (route === 'POST /api/ed/assets') {
    const b = await body(request)
    return json(response, 200, editor.addAsset(b.slug, b))
  }
  if (route === 'POST /api/ed/assets/model') {
    const b = await body(request)
    return json(response, 200, editor.addModelAsset(b.slug, b))
  }
  if (route === 'POST /api/ed/assets/character') {
    const b = await body(request)
    return json(response, 200, editor.addCharacter(b.slug, b))
  }
  if (route === 'PUT /api/ed/assets/scale') {
    const b = await body(request)
    return json(response, 200, editor.setModelScale(b.slug, b))
  }
  if (route === 'PUT /api/ed/assets/character') {
    const b = await body(request)
    return json(response, 200, editor.setCharacter(b.slug, b))
  }
  if (route === 'POST /api/ed/assets/blend') return json(response, 200, await editor.blendToGlb(await body(request)))
  if (route === 'POST /api/ed/assets/delete') {
    const b = await body(request)
    return json(response, 200, editor.deleteAsset(b.slug, b.id))
  }
  if (route === 'POST /api/ed/assets/rename') {
    const b = await body(request)
    return json(response, 200, editor.renameAsset(b.slug, b.id, b.name))
  }
  if (route === 'GET /api/ed/file') {
    const target = editor.filePath(q('slug'), q('path'))
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return json(response, 404, { error: 'File not found' })
    response.writeHead(200, { 'content-type': mimeForExtension(path.extname(target)), 'cache-control': 'no-store' })
    return fs.createReadStream(target).pipe(response)
  }
  // imported brush tips (brush-store.mjs): kept with the app, shared by every project
  if (route === 'GET /api/ed/brushes') return json(response, 200, brushes.list())
  if (route === 'POST /api/ed/brushes') return json(response, 200, brushes.add((await body(request)).brushes))
  if (route === 'POST /api/ed/brushes/delete') return json(response, 200, brushes.remove((await body(request)).ids))
  if (route === 'GET /api/ed/brushes/file') {
    const target = brushes.file(q('id'))
    if (!fs.existsSync(target)) return json(response, 404, { error: 'Brush not found' })
    response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=31536000, immutable' })
    return fs.createReadStream(target).pipe(response)
  }
  return json(response, 404, { error: 'Not found' })
}

const server = http.createServer(async (request, response) => {
  if (request.method === 'OPTIONS') return json(response, 204, null)
  const url = new URL(request.url, `http://${request.headers.host}`)
  try {
    if (request.method === 'GET' && url.pathname === '/api/health') return json(response, 200, { ok: true })
    if (url.pathname.startsWith('/api/ed/')) return await editorRoute(request, response, url)
    if (request.method === 'GET' && url.pathname === '/api/state') return json(response, 200, store.appState())
    if (request.method === 'POST' && url.pathname === '/api/settings/workspace') return json(response, 200, store.setWorkspaceRoot((await body(request)).rootPath))
    if (request.method === 'POST' && url.pathname === '/api/projects') return json(response, 200, store.createProject((await body(request)).title))
    if (request.method === 'POST' && url.pathname === '/api/projects/open') return json(response, 200, store.openProject((await body(request)).rootPath))
    if (request.method === 'GET' && url.pathname === '/api/projects/current') return json(response, 200, store.snapshot())
    if (request.method === 'GET' && url.pathname === '/api/projects/refresh') return json(response, 200, store.snapshot())
    if (request.method === 'PUT' && url.pathname === '/api/projects/workspace') return json(response, 200, store.saveWorkspace(await body(request)))
    if (request.method === 'POST' && url.pathname === '/api/imports') return json(response, 200, store.writeImport(await body(request)))
    if (request.method === 'POST' && url.pathname === '/api/generations') return json(response, 200, store.saveGeneration(await body(request)))
    if (request.method === 'POST' && url.pathname === '/api/open-folder') {
      const input = await body(request)
      const target = input.kind === 'workspace' ? store.workspaceRoot : store.activeProjectRoot
      return json(response, 200, { opened: openFolder(target) })
    }
    if (request.method === 'GET' && url.pathname === '/api/assets') {
      const target = store.resolveProjectPath(url.searchParams.get('path') || '')
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return json(response, 404, { error: 'Asset not found' })
      response.writeHead(200, { 'content-type': mimeForExtension(path.extname(target)), 'cache-control': 'no-store', 'access-control-allow-origin': '*' })
      return fs.createReadStream(target).pipe(response)
    }
    if (request.method === 'GET' && STATIC_DIR && !url.pathname.startsWith('/api/')) return serveStatic(response, url.pathname)
    return json(response, 404, { error: 'Not found' })
  } catch (error) {
    console.error(error)
    return json(response, 400, { error: error instanceof Error ? error.message : 'Request failed' })
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Storyboard Assistant local service: http://127.0.0.1:${port}`)
})
