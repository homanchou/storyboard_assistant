/**
 * 3D sets changed in words (experimental): the local language model (through Ollama) reads the set as one JSON line
 * per piece and answers with operations (add / set / delete), which the app cleans and applies (src/editor/set3d/
 * setModel.ts applyOps), so a bad answer can only make an odd set, never a broken one.
 *
 * STORYBOARD_SET_MODEL picks the model (default qwen2.5-coder:32b), OLLAMA_HOST the server (default 127.0.0.1:11434).
 */
const HOST = (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/$/, '').replace(/^(?!https?:)/, 'http://')
export const MODEL = process.env.STORYBOARD_SET_MODEL || 'qwen2.5-coder:32b'

export const SYSTEM = `You build and edit rough 3D sets for a storyboard artist (blocking, like a theatre set made of simple shapes).
A set is a list of pieces. Units are metres. World axes: x to the right (east), y UP, z toward the viewer (south); north is -z.
Every piece:
  {"id", "name", "kind", "pos": [x,y,z], "rot": [pitch_x, yaw_y, roll_z] degrees, "size": [width_x, height_y, depth_z], "color": "#rrggbb", "parent": id (optional)}
- "pos" is the centre of the piece's BASE (bottom face): a piece on the floor has pos y = 0; a piece standing on a 0.75 m table has y = 0.75.
- The size is BEFORE rotation. Yaw "rot":[0,90,0] turns a piece a quarter turn counter-clockwise seen from above: its width then runs along z.
- Pieces FACE +z (toward the viewer) when not turned: chairs, sofas, beds (headboard at -z), shelves, figures (their nose), doors.
  To face -z use yaw 180; to face +x use yaw 90; to face -x use yaw -90.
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

Answer with JSON only:
{"say": "one short sentence on what you did", "ops": [ ... ]}
Operations:
 {"op":"add", "obj": {piece with a new short id}, "copies": {"count": n, "offset": [dx,dy,dz], "rotate": [0,dyaw,0], "center": [x,0,z]}}
   ("copies" is optional: a row of n, each moved by "offset" from the one before; or a ring of n, each turned by dyaw more about "center", which defaults to the parent's origin)
 {"op":"set", "id": "existing id", "changes": {only the fields that change}}
 {"op":"delete", "id": "existing id"}   (deletes its children too)
Rules:
- Change only what is asked. Keep everything else as it is. Never re-add pieces that already exist.
- When SELECTED pieces are given, the request is about them: change, replace or rebuild those (delete them and add new ones in the same place), and leave the rest alone unless asked.
- Build anything that has no kind of its own (a whale, a hot air balloon, a car, an anvil, a boat, a lamp post) as a "group" with 3-30 primitive parts parented to it, part positions relative to the group's base centre. Make the silhouette read: right proportions and the main masses, no tiny details.
- New pieces must not overlap existing walls or furniture; put them on the floor (y = 0) or on what holds them; keep them inside the room they belong to (use the walls' positions).
- A whole new kind of place ("make it a stairwell", "a street corner", "a gothic cathedral") may delete most pieces and add many: build it fully, 20-120 pieces, floor/ground first, then walls and big structure, then furniture and props.
- Give every new piece a clear name ("North wall", "Left front pew") and an id made of lower case words (e.g. "pew_l1").
- Use plain, believable colours (#rrggbb).`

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

function userMessage({ prompt, set, selected }) {
  let m = `SET (one piece per line):\n${set || '(empty)'}\n`
  if (selected) m += `\nSELECTED pieces (the request is about these):\n${selected}\n`
  m += `\nREQUEST: ${prompt}`
  return m
}

function parseAnswer(text) {
  const s = text.indexOf('{'), e = text.lastIndexOf('}')
  if (s < 0 || e <= s) throw new Error('the model did not answer with JSON')
  const raw = text.slice(s, e + 1)
  try { return JSON.parse(raw) } catch {
    // a common slip: trailing commas
    return JSON.parse(raw.replace(/,\s*([}\]])/g, '$1'))
  }
}

export async function setAiStatus() {
  try {
    const r = await fetch(`${HOST}/api/tags`, { signal: AbortSignal.timeout(3000) })
    const j = await r.json()
    const models = (j.models || []).map((m) => m.name)
    const ok = models.some((n) => n === MODEL || n === `${MODEL}:latest`)
    return { ok, model: MODEL, models, ...(ok ? {} : { error: `${MODEL} is not in Ollama yet (ollama pull ${MODEL})` }) }
  } catch (e) {
    return { ok: false, model: MODEL, error: `Ollama is not running at ${HOST}` }
  }
}

/** { prompt, set (compact lines), selected (compact lines, or ''), model? } -> { say, ops, ms, model, raw? } */
export async function setAi(body) {
  const prompt = String(body.prompt || '').trim()
  if (!prompt) return { error: 'empty request' }
  const model = body.model || MODEL
  const t = Date.now()
  const res = await fetch(`${HOST}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model, stream: false, format: 'json', keep_alive: '15m',
      options: { temperature: 0.2, num_ctx: Number(process.env.STORYBOARD_SET_CTX || 12288), num_predict: 6000 },
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: EXAMPLE_USER },
        { role: 'assistant', content: EXAMPLE_ANSWER },
        { role: 'user', content: userMessage({ prompt, set: String(body.set || ''), selected: String(body.selected || '') }) },
      ],
    }),
    signal: AbortSignal.timeout(15 * 60 * 1000),
  }).catch((e) => { throw new Error(`Ollama is not reachable at ${HOST} (${e.message})`) })
  if (!res.ok) return { error: `Ollama answered ${res.status}: ${(await res.text()).slice(0, 300)}` }
  const j = await res.json()
  const text = j.message?.content || ''
  let parsed
  try { parsed = parseAnswer(text) } catch (e) { return { error: `${e.message}`, raw: text.slice(0, 2000) } }
  const ops = Array.isArray(parsed.ops) ? parsed.ops : Array.isArray(parsed) ? parsed : []
  return { say: typeof parsed.say === 'string' ? parsed.say : '', ops, ms: Date.now() - t, model,
    tokens: { prompt: j.prompt_eval_count, answer: j.eval_count } }
}
