import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { ProjectStore } from './project-store.mjs'

const port = Number(process.env.STORYBOARD_SERVICE_PORT || 4318)
const appData = process.env.STORYBOARD_APP_DATA || path.join(os.homedir(), '.storyboard-assistant')
const store = new ProjectStore({
  settingsPath: path.join(appData, 'settings.json'),
  assetUrl: (relativePath) => `/api/assets?path=${encodeURIComponent(relativePath)}`,
})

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
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  }[extension.toLowerCase()] || 'application/octet-stream'
}

function openFolder(target) {
  if (!target) return false
  if (process.platform === 'win32') spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref()
  else if (process.platform === 'darwin') spawn('open', [target], { detached: true, stdio: 'ignore' }).unref()
  else spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref()
  return true
}

const server = http.createServer(async (request, response) => {
  if (request.method === 'OPTIONS') return json(response, 204, null)
  const url = new URL(request.url, `http://${request.headers.host}`)
  try {
    if (request.method === 'GET' && url.pathname === '/api/health') return json(response, 200, { ok: true })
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
    return json(response, 404, { error: 'Not found' })
  } catch (error) {
    console.error(error)
    return json(response, 400, { error: error instanceof Error ? error.message : 'Request failed' })
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Storyboard Assistant local service: http://127.0.0.1:${port}`)
})
