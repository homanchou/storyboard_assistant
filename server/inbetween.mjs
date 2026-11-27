/**
 * A rough middle drawing between two frames, from a local frame-interpolation model (scripts/inbetween.py, RIFE):
 * the AI guide of the editor's Insert tween. Optional: the model and its Python live outside the app
 * (RIFE_DIR, RIFE_PYTHON); without them the editor makes tweens with no guide.
 * The Python process starts on the first request and stays running (loading the model takes a few seconds; each
 * middle drawing then takes milliseconds).
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const home = os.homedir()
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'inbetween.py')
const rifeDir = process.env.RIFE_DIR || path.join(home, 'ai', 'rife')
const python = process.env.RIFE_PYTHON || path.join(home, 'miniconda3', 'envs', 'rife', 'bin', 'python')

let proc = null // { child, ready: Promise, waiting: Map<id, {resolve, reject}> }
let nextId = 1

function start() {
  if (!fs.existsSync(python)) throw new Error(`No AI in-between model here: the Python for it (${python}) is missing. Set RIFE_PYTHON`)
  if (!fs.existsSync(path.join(rifeDir, 'train_log', 'flownet.pkl'))) throw new Error(`No AI in-between model here: ${rifeDir} has no train_log/flownet.pkl. Set RIFE_DIR`)
  const child = spawn(python, ['-u', script], { env: { ...process.env, RIFE_DIR: rifeDir }, stdio: ['pipe', 'pipe', 'pipe'] })
  const waiting = new Map()
  let err = ''
  let onReady
  const ready = new Promise((resolve, reject) => { onReady = { resolve, reject } })
  const fail = (e) => {
    onReady.reject(e)
    for (const w of waiting.values()) w.reject(e)
    waiting.clear()
    if (proc?.child === child) proc = null
  }
  let buf = ''
  child.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      let m
      try { m = JSON.parse(line) } catch { continue } // (a library's own print)
      if (m.ready) onReady.resolve()
      else if (m.fatal) fail(new Error(`The AI in-between model did not start: ${m.fatal}`))
      else if (waiting.has(m.id)) {
        const w = waiting.get(m.id)
        waiting.delete(m.id)
        if (m.error) w.reject(new Error(m.error))
        else w.resolve(m.png)
      }
    }
  })
  child.stderr.on('data', (d) => { err = (err + d).slice(-2000) })
  child.on('error', (e) => fail(e))
  child.on('exit', (code) => fail(new Error(`The AI in-between model stopped (${code})${err ? `: ${err.trim().split('\n').pop()}` : ''}`)))
  return { child, ready, waiting }
}

/** The middle drawing between PNGs a and b (data URLs or base64, the same size), as a PNG data URL. */
export async function inbetween(a, b) {
  const strip = (s) => String(s || '').replace(/^data:image\/\w+;base64,/, '')
  if (!proc) proc = start()
  const p = proc
  await p.ready
  const id = nextId++
  const png = await new Promise((resolve, reject) => {
    p.waiting.set(id, { resolve, reject })
    p.child.stdin.write(JSON.stringify({ id, a: strip(a), b: strip(b) }) + '\n')
  })
  return `data:image/png;base64,${png}`
}

process.on('exit', () => { try { proc?.child.kill() } catch { /* gone */ } })
