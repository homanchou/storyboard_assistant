/**
 * 3D sets changed in words (experimental): the local language model (through Ollama) reads the set as one JSON line
 * per piece and answers with operations (add / set / delete), which the app cleans and applies (src/editor/set3d/
 * setModel.ts applyOps), so a bad answer can only make an odd set, never a broken one.
 *
 * STORYBOARD_SET_MODEL picks the model (default qwen2.5-coder:32b), OLLAMA_HOST the server (default 127.0.0.1:11434).
 */
import vm from 'node:vm'

const HOST = (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/$/, '').replace(/^(?!https?:)/, 'http://')
export const MODEL = process.env.STORYBOARD_SET_MODEL || 'qwen2.5-coder:32b'

const SCENE_DOC = `You build and edit rough 3D sets for a storyboard artist (blocking, like a theatre set made of simple shapes).
A set is a list of pieces. Units are metres. World axes: x to the right (east), y UP, z toward the viewer (south); north is -z.
Every piece:
  {"id", "name", "kind", "pos": [x,y,z], "rot": [pitch_x, yaw_y, roll_z] degrees, "size": [width_x, height_y, depth_z], "color": "#rrggbb", "parent": id (optional)}
- "pos" is the centre of the piece's BASE (bottom face), for EVERY kind, spheres too: a piece on the floor has pos y = 0; a piece standing on a 0.75 m table has y = 0.75.
  A sphere with pos y 0 and size y 8 fills y 0..8, so something riding on its top stands at y = 8 (or 7.5 to sink in a little). The top of any piece is pos y + size y.
- The size is BEFORE rotation. Yaw "rot":[0,90,0] turns a piece a quarter turn counter-clockwise seen from above: its width then runs along z.
- Pieces FACE +z (toward the viewer) when not turned: chairs, sofas, beds (headboard at -z), shelves, figures (their nose), doors.
  To face -z use yaw 180; to face +x use yaw 90; to face -x use yaw -90.
- In the SET, "spans" (read only, never write it) tells where a piece really is after turning: its world x range, z range and the height of its top. Use the spans to find free floor space and the rooms' walls.
- "parent": a piece with a parent is placed in the parent's frame: its pos is RELATIVE to the parent's base centre and it turns and moves with the parent.
  Use a "group" piece (no shape) as the parent of every part of a built object.

Kinds (default size in brackets):
 primitives: box [1,1,1], cylinder [1,1,1] (round in x/z), cone [1,1,1] (point up), sphere [1,1,1] (an ellipsoid filling its size: stretch it for bodies), dome [1,0.5,1] (half sphere, flat side down),
   wedge [1,1,1] (a ramp: full height at -z, zero at +z), roof [4,1.5,4] (a gable roof: ridge along z, sloping to the -x and +x edges), pyramid [1,1,1], torus [1,0.2,1] (a flat ring: size[0] outer diameter, size[1] tube thickness).
   Tip: to point a cone or cylinder sideways, pitch it: rot [90,0,0] lays it along z, rot [0,0,90] along x (a pitched piece still has pos at its base centre, which then becomes one end).
 ground [400,0,400] (flat ground to the horizon), terrain [60,6,60] (hills up to size[1] high, "seed" varies them),
 floor [4,0.1,4] (a slab), wall [4,2.7,0.15] (a straight wall; its length is size[0]; "openings": [{"kind":"door"|"window"|"arch","at": centre along the wall from its middle (+ toward the wall's local +x), "w","h","sill" (windows: height above the wall base)}]),
 stairs [1,2.7,4] (straight stairs climbing toward -z; size[1] is the total rise; "steps"), spiral_stairs [2.4,3,2.4] ("steps", "turns"),
 arch [2.4,3,0.5] (a free-standing archway), column [0.5,3,0.5], door [0.9,2.05,0.05] ("open": degrees it swings), window [1.2,1.2,0.08] (a free-standing frame, pos at its bottom edge),
 table [1.6,0.75,0.9], chair [0.45,0.9,0.5], bed [1.6,0.55,2.1], sofa [2.1,0.85,0.9], shelf [1.2,2,0.35] ("steps": number of shelves),
 figure [0.5,1.75,0.3] (a stand-in person for scale and staging; "pose": "stand"|"sit"), tree [3,6,3], rock [1.5,1,1.2] ("seed"), cloud [6,2,3] ("seed"),
 group [1,1,1] (an empty parent for the parts of a built object).
Typical sizes: door 0.9 x 2.05, ceiling 2.7 (grand halls 6-15), table top 0.75, chair seat 0.45, counter 0.9, a person 1.6-1.85, a storey 3, a car 4.5 x 1.5 x 1.8.
`
const RULES = `Rules:
- Walls, floors, stairs, spiral stairs, doors, furniture and figures always stand upright: their pos y is the height they stand on (0 on the ground floor) and their rot has only a yaw (rot [0, yaw, 0]). Pitch and roll are only for primitive parts of built objects. A staircase "going up through the ceiling" simply has its size[1] taller than the room.
- Change only what is asked. Keep everything else as it is. Never re-add pieces that already exist.
- When SELECTED pieces are given, the request is about them: change, replace or rebuild those (delete them and add new ones in the same place), and leave the rest alone unless asked.
- Build anything that has no kind of its own (a whale, a hot air balloon, a car, an anvil, a boat, a lamp post) as a "group" with 5-40 primitive parts parented to it, part positions relative to the group's base centre. Make the silhouette read: right proportions and the main masses (stretched spheres for bodies, cones and cylinders for tapering parts), no tiny details. Size it in real metres (a whale 20-30 m long, a hot air balloon envelope 15-20 m tall).
- New pieces must not overlap existing walls or furniture; put them on the floor (y = 0) or on what holds them; keep them inside the room they belong to (use the walls' positions).
- A whole new kind of place ("make it a stairwell", "a street corner", "a gothic cathedral") may delete most pieces and add many: build it fully, 30-200 pieces: ground/floor first, then walls and big structure, then furniture and props, then a stand-in figure for scale. Repeat what repeats (rows of columns, pews, windows, lamps, steps).
- People and characters are always "figure" pieces (never build a person from primitives); a rider or passenger is a figure parented to what carries it, standing (or "pose":"sit") on its top.
- Give every new piece a clear name ("North wall", "Left pew 3").
- Use plain, believable colours (#rrggbb).`

const SYSTEM_CODE = `${SCENE_DOC}
Answer with JavaScript only, in one \`\`\`js block. It runs once and changes the set through these functions:
  add(kind, {name, pos, rot, size, color, parent, ...kind options}) -> the new piece's id (leave out what should stay default)
  set(id, {only the fields that change})
  del(id)            (deletes its children too)
  say("one short sentence on what you did")
  pieces             (read only: the set's pieces as objects, each with its spans)
  find("name or id") -> the first piece whose name or id contains it, or undefined
Use loops and arithmetic for anything that repeats or must line up (rows, rings, steps, windows along a wall). Math is available. Nothing else is: no require, no fetch, no DOM.

${RULES}`

export const SYSTEM = `${SCENE_DOC}
Answer with JSON only:
{"say": "one short sentence on what you did", "ops": [ ... ]}
Operations:
 {"op":"add", "obj": {piece with a new short id}, "copies": {"count": n, "offset": [dx,dy,dz], "rotate": [0,dyaw,0], "center": [x,0,z]}}
   ("copies" is optional: a row of n, each moved by "offset" from the one before; or a ring of n, each turned by dyaw more about "center", which defaults to the parent's origin)
 {"op":"set", "id": "existing id", "changes": {only the fields that change}}
 {"op":"delete", "id": "existing id"}   (deletes its children too)
${RULES}
- Give every new piece an id made of lower case words (e.g. "pew_l1").`

const EXAMPLE_USER = `SET (one piece per line):
{"id":"ground","name":"Ground","kind":"ground","pos":[0,-0.01,0],"size":[400,0,400]}
{"id":"floor","name":"Floor","kind":"floor","pos":[0,-0.1,0],"size":[6,0.1,5]}
{"id":"wall_n","name":"North wall","kind":"wall","pos":[0,0,-2.5],"size":[6,2.7,0.15]}

REQUEST: a round table in the middle with four chairs around it, and a balloon floating over it`
const EXAMPLE_ANSWER = JSON.stringify({ say: 'Added a round table with four chairs and a balloon above it.', ops: [
  { op: 'add', obj: { id: 'round_table', name: 'Round table', kind: 'group', pos: [0, 0, 0] } },
  { op: 'add', obj: { id: 'table_top', name: 'Table top', kind: 'cylinder', parent: 'round_table', pos: [0, 0.72, 0], size: [1.1, 0.04, 1.1], color: '#8b6a4a' } },
  { op: 'add', obj: { id: 'table_leg', name: 'Table leg', kind: 'cylinder', parent: 'round_table', pos: [0, 0, 0], size: [0.12, 0.72, 0.12], color: '#5e4630' } },
  { op: 'add', obj: { id: 'chair_s', name: 'Chair', kind: 'chair', pos: [0, 0, 0.85], rot: [0, 180, 0] }, copies: { count: 4, rotate: [0, 90, 0], center: [0, 0, 0] } },
  { op: 'add', obj: { id: 'balloon', name: 'Balloon', kind: 'group', pos: [0, 1.6, 0] } },
  { op: 'add', obj: { id: 'balloon_body', name: 'Balloon body', kind: 'sphere', parent: 'balloon', pos: [0, 0.3, 0], size: [0.35, 0.42, 0.35], color: '#b04a3c' } },
  { op: 'add', obj: { id: 'balloon_string', name: 'String', kind: 'cylinder', parent: 'balloon', pos: [0, -0.85, 0], size: [0.01, 1.15, 0.01], color: '#eeeeee' } },
] })

const EXAMPLE_CODE = '```js\n' + `say('Added a round table with four chairs and a balloon above it.')
const table = add('group', { name: 'Round table', pos: [0, 0, 0] })
add('cylinder', { name: 'Table top', parent: table, pos: [0, 0.72, 0], size: [1.1, 0.04, 1.1], color: '#8b6a4a' })
add('cylinder', { name: 'Table leg', parent: table, pos: [0, 0, 0], size: [0.12, 0.72, 0.12], color: '#5e4630' })
for (let i = 0; i < 4; i++) {
  const a = (i * 90 * Math.PI) / 180 // around the table, each chair turned to face its middle
  add('chair', { name: \`Chair \${i + 1}\`, pos: [0.85 * Math.sin(a), 0, 0.85 * Math.cos(a)], rot: [0, i * 90 + 180, 0] })
}
const balloon = add('group', { name: 'Balloon', pos: [0, 1.6, 0] })
add('sphere', { name: 'Balloon body', parent: balloon, pos: [0, 0.3, 0], size: [0.35, 0.42, 0.35], color: '#b04a3c' })
add('cylinder', { name: 'String', parent: balloon, pos: [0, -0.85, 0], size: [0.01, 1.15, 0.01], color: '#eeeeee' })` + '\n```'

/** Run the model's program with only the set functions in reach; answers the ops it made (and any error). */
export function runCode(code, pieces) {
  const ops = [], taken = new Set(pieces.map((p) => p.id))
  let said = ''
  const newId = (name) => {
    const base = String(name || 'piece').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'piece'
    let id = base, n = 2
    while (taken.has(id)) id = `${base}_${n++}`
    taken.add(id)
    return id
  }
  const plain = (o) => JSON.parse(JSON.stringify(o ?? {}))
  const idOf = (x) => String(x && typeof x === 'object' ? x.id : x) // (a piece from find() or pieces works as well as its id)
  const ctx = {
    Math,
    pieces: plain(pieces),
    add: (kind, props = {}) => {
      if (ops.length > 3000) throw new Error('too many pieces (over 3000)')
      const p = plain(props)
      if (p.parent !== undefined) p.parent = idOf(p.parent)
      const id = p.id && !taken.has(p.id) ? (taken.add(p.id), p.id) : newId(p.name || kind)
      ops.push({ op: 'add', obj: { ...p, kind: String(kind), id } })
      return id
    },
    set: (id, changes) => {
      const c = plain(changes)
      if (c.parent !== undefined && c.parent !== null) c.parent = idOf(c.parent)
      ops.push({ op: 'set', id: idOf(id), changes: c })
    },
    del: (id) => { ops.push({ op: 'delete', id: idOf(id) }) },
    say: (s) => { said = String(s).slice(0, 300) },
    find: (q) => { q = String(q).toLowerCase(); return plain(pieces.find((p) => p.id === q) ?? pieces.find((p) => `${p.name} ${p.id}`.toLowerCase().includes(q))) || undefined },
    console: { log: () => {} },
  }
  let error = ''
  try { vm.runInNewContext(code, ctx, { timeout: 3000 }) } catch (e) { error = e instanceof Error ? e.message : String(e) }
  return { ops, say: said, error }
}

const codeOf = (text) => {
  const m = /```(?:js|javascript)?\s*\n([\s\S]*?)```/.exec(text)
  return m ? m[1] : text.replace(/^```\w*|```$/g, '')
}

function userMessage({ prompt, set, selected }) {
  let m = `SET (one piece per line):\n${set || '(empty)'}\n`
  if (selected) m += `\nSELECTED pieces (the request is about these):\n${selected}\n`
  m += `\nREQUEST: ${prompt}`
  return m
}

/** Each balanced {...} at the top level of text[from..] (strings respected), as [start, end] pairs. */
function topObjects(text, from) {
  const out = []
  let depth = 0, start = -1, inStr = false, esc = false
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue }
    if (c === '"') inStr = true
    else if (c === '{') { if (depth++ === 0) start = i }
    else if (c === '}') { if (depth > 0 && --depth === 0) out.push([start, i + 1]) }
    else if (c === ']' && depth === 0) break // (the end of the ops list)
  }
  return out
}

/** The answer's JSON; if it does not parse, the ops one by one (broken ones skipped, a stray "copies" put back on the
 *  op before it), so one slip in a long answer costs one piece, not the whole answer. */
export function parseAnswer(text) {
  const s = text.indexOf('{'), e = text.lastIndexOf('}')
  if (s < 0 || e <= s) throw new Error('the model did not answer with JSON')
  const raw = text.slice(s, e + 1)
  try { return JSON.parse(raw) } catch { /* below */ }
  try { return JSON.parse(raw.replace(/,\s*([}\]])/g, '$1')) } catch { /* below */ }
  const say = /"say"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw)?.[1] ?? ''
  const at = raw.search(/"ops"\s*:\s*\[/)
  if (at < 0) throw new Error('the answer was not valid JSON and had no ops list')
  const ops = []
  let broken = 0
  for (const [a, b] of topObjects(raw, raw.indexOf('[', at) + 1)) {
    let o
    try { o = JSON.parse(raw.slice(a, b)) } catch { try { o = JSON.parse(raw.slice(a, b).replace(/,\s*([}\]])/g, '$1')) } catch { broken++; continue } }
    if (o && typeof o === 'object' && (o.op || o.action)) ops.push(o)
    else if (o && typeof o === 'object' && 'count' in o && ops.length && ops[ops.length - 1].op === 'add' && !ops[ops.length - 1].copies) ops[ops.length - 1].copies = o
    else broken++
  }
  if (!ops.length) throw new Error('the answer was not valid JSON')
  return { say: say.replace(/\\"/g, '"'), ops, repaired: broken + 1 }
}

export async function setAiStatus() {
  try {
    const r = await fetch(`${HOST}/api/tags`, { signal: AbortSignal.timeout(3000) })
    const j = await r.json()
    const models = (j.models || []).map((m) => m.name)
    const ok = models.some((n) => n === MODEL || n === `${MODEL}:latest`)
    const criticOk = models.some((n) => n === CRITIC || n === `${CRITIC}:latest`)
    return { ok, model: MODEL, models, critic: CRITIC, criticOk, ...(ok ? {} : { error: `${MODEL} is not in Ollama yet (ollama pull ${MODEL})` }) }
  } catch (e) {
    return { ok: false, model: MODEL, error: `Ollama is not running at ${HOST}` }
  }
}

/** The answer format: 'code' (the model writes a small program, runCode) or 'json' (it lists the ops itself). */
export const MODE = process.env.STORYBOARD_SET_MODE || 'code'

/** { prompt, set (compact lines), selected (compact lines, or ''), model?, mode? } -> { say, ops, ms, model, raw? } */
export async function setAi(body) {
  const prompt = String(body.prompt || '').trim()
  if (!prompt) return { error: 'empty request' }
  const model = body.model || MODEL
  const mode = body.mode === 'json' || body.mode === 'code' ? body.mode : MODE
  const t = Date.now()
  const set = String(body.set || '')
  const messages = [
    { role: 'system', content: mode === 'code' ? SYSTEM_CODE : SYSTEM },
    { role: 'user', content: EXAMPLE_USER },
    { role: 'assistant', content: mode === 'code' ? EXAMPLE_CODE : EXAMPLE_ANSWER },
    { role: 'user', content: userMessage({ prompt, set, selected: String(body.selected || '') }) },
  ]
  if (mode === 'code') return codeAnswer(model, messages, set, t)
  // the context: the prompt (about 3.2 characters a token) plus room for a long answer; small sets stay at 8k so a
  // 32B model fits wholly on a 24 GB card (a bigger context spills layers to the CPU and runs several times slower)
  const chars = messages.reduce((a, m) => a + m.content.length, 0)
  const need = Math.ceil((chars / 3.2 + 3500) / 2048) * 2048
  const numCtx = Number(process.env.STORYBOARD_SET_CTX) || Math.min(32768, Math.max(8192, need))
  let text = '', j = {}, parsed, lastErr = ''
  for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
    const res = await fetch(`${HOST}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // (no `format: 'json'`: with Ollama's JSON grammar on, long answers from qwen2.5-coder degenerate into broken
      // escapes; plain answers are clean JSON and parseAnswer picks the object out of any text around it)
      body: JSON.stringify({ model, stream: false, keep_alive: '15m',
        options: { temperature: attempt ? 0.4 : 0.2, num_ctx: numCtx, num_predict: Math.min(8000, numCtx - Math.ceil(chars / 3.2)) }, messages }),
      signal: AbortSignal.timeout(15 * 60 * 1000),
    }).catch((e) => { throw new Error(`Ollama is not reachable at ${HOST} (${e.message})`) })
    if (!res.ok) return { error: `Ollama answered ${res.status}: ${(await res.text()).slice(0, 300)}` }
    j = await res.json()
    text = j.message?.content || ''
    try { parsed = parseAnswer(text) } catch (e) { lastErr = `${e.message} (stopped: ${j.done_reason}, ${j.eval_count} tokens)` }
  }
  if (!parsed) return { error: lastErr, raw: text.slice(0, 2000) }
  const ops = Array.isArray(parsed.ops) ? parsed.ops : Array.isArray(parsed) ? parsed : []
  return { say: typeof parsed.say === 'string' ? parsed.say : '', ops, ms: Date.now() - t, model,
    tokens: { prompt: j.prompt_eval_count, answer: j.eval_count, ctx: numCtx } }
}

const ctxFor = (messages, out = 3500) => {
  const chars = messages.reduce((a, m) => a + m.content.length, 0)
  return { chars, numCtx: Number(process.env.STORYBOARD_SET_CTX) || Math.min(32768, Math.max(8192, Math.ceil((chars / 3.2 + out) / 2048) * 2048)) }
}
async function chat(model, messages, numCtx, chars, temperature) {
  const res = await fetch(`${HOST}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, stream: false, keep_alive: '15m',
      options: { temperature, num_ctx: numCtx, num_predict: Math.min(8000, numCtx - Math.ceil(chars / 3.2)) }, messages }),
    signal: AbortSignal.timeout(15 * 60 * 1000),
  }).catch((e) => { throw new Error(`Ollama is not reachable at ${HOST} (${e.message})`) })
  if (!res.ok) throw new Error(`Ollama answered ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return res.json()
}

/** Code mode: run the model's program; if it throws before making anything, show the model the error once. */
async function codeAnswer(model, messages, set, t) {
  const pieces = set.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  let { chars, numCtx } = ctxFor(messages)
  let j = await chat(model, messages, numCtx, chars, 0.2)
  let code = codeOf(j.message?.content || ''), r = runCode(code, pieces)
  let tokens = j.eval_count, retried = false
  if (r.error && !r.ops.length) {
    retried = true
    const again = [...messages, { role: 'assistant', content: j.message?.content || '' },
      { role: 'user', content: `Your code failed with: ${r.error}\nAnswer with the whole corrected program.` }]
    ;({ chars, numCtx } = ctxFor(again))
    j = await chat(model, again, numCtx, chars, 0.3)
    code = codeOf(j.message?.content || '')
    r = runCode(code, pieces)
    tokens += j.eval_count
  }
  if (!r.ops.length) return { error: r.error ? `the model's program failed: ${r.error}` : 'the model\'s program changed nothing', raw: code.slice(0, 3000) }
  return { say: r.say, ops: r.ops, ms: Date.now() - t, model, code, ...(r.error ? { warning: `stopped part way: ${r.error}` } : {}),
    tokens: { prompt: j.prompt_eval_count, answer: tokens, ctx: numCtx, retried } }
}

// --- a vision critic: looks at renders of the set and says what does not match the request ----------------------------
export const CRITIC = process.env.STORYBOARD_SET_CRITIC || 'qwen3-vl:8b-instruct' // (not plain qwen3-vl:8b: that build always thinks first)
const CRITIC_SYSTEM = `You review rough 3D blocking sets made of simple grey and coloured shapes (boxes, cylinders, spheres, simple furniture,
grey stand-in people). They are meant to be crude: never ask for detail, texture or realism.
Look at the renders and judge only whether the LAYOUT matches the request: is everything asked for there, at a believable
size, standing on what should hold it (not floating, not sunk, not inside something), in sensible places, and does the
main object read as what it is meant to be?
Answer with JSON only: {"ok": true|false, "problems": ["one concrete, fixable problem per line, naming the object and what to do,
e.g. 'the basket floats far below the balloon: move it up to hang just under the envelope'"]}. At most 3 problems, the worst first.
Only report what you are sure of from the pictures and what the request asked for:
- small pieces (people seen from far away, lamps) can be hard to see: never call something missing just because it is small;
- a shadow on the ground is cast from above: a dark patch under a thing does not mean the thing is on the ground;
- never ask for things the request did not mention.
If it is good enough for blocking, answer {"ok": true, "problems": []}. Most decent results are good enough.`

/** { prompt, images: [data URLs of renders], model? } -> { ok, problems: string[], ms, model } */
export async function setCritic(body) {
  const prompt = String(body.prompt || '').trim()
  const images = (Array.isArray(body.images) ? body.images : []).slice(0, 4).map((d) => String(d).replace(/^data:[^,]*,/, ''))
  if (!prompt || !images.length) return { error: 'the critic needs the request and at least one render' }
  const model = body.model || CRITIC, t = Date.now()
  const res = await fetch(`${HOST}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, stream: false, think: false, keep_alive: '10m', options: { temperature: 0.1, num_ctx: 8192, num_predict: 600 },
      messages: [{ role: 'system', content: CRITIC_SYSTEM },
        { role: 'user', content: `REQUEST: ${prompt}\n${images.length > 1 ? `${images.length} renders of the same set from different angles.` : 'A render of the set.'}`, images }] }),
    signal: AbortSignal.timeout(5 * 60 * 1000),
  }).catch((e) => { throw new Error(`Ollama is not reachable at ${HOST} (${e.message})`) })
  if (!res.ok) return { error: `Ollama answered ${res.status}: ${(await res.text()).slice(0, 300)}` }
  const j = await res.json(), text = (j.message?.content || '').replace(/<think>[\s\S]*?<\/think>/, '')
  let parsed
  try { parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) } catch { return { error: 'the critic did not answer with JSON', raw: text.slice(0, 1000) } }
  const problems = (Array.isArray(parsed.problems) ? parsed.problems : []).map(String).filter(Boolean).slice(0, 5)
  return { ok: !!parsed.ok && !problems.length, problems, ms: Date.now() - t, model }
}
