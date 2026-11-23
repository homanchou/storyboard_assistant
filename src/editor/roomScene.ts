/**
 * An interior as a room box the camera can stand anywhere in (Camera move > Room). The AI service fits the box
 * (ai/spike/roomset.py): the room's own axes, its floor, ceiling and walls, an empty-room picture (the plate) and
 * the furniture as cut-out reliefs. Here it becomes three.js geometry:
 *
 *  - each face of the box is coloured by projecting the plate from the original camera, so straight lines on
 *    walls and floor stay straight from anywhere; what the original view never saw takes the face's own tone
 *  - each piece of furniture is a small relief at its own depth, cut to its outline
 *
 * Spaces: "camera" (the service's): x right, y down, z forward, the original camera at the origin. "room":
 * X right, Y up, Z forward along the room's axes (rows of M: room = M camera). three.js world: x right, y up,
 * z backward, i.e. (x, -y, -z) of camera space, the same as the depth surface's.
 */
import * as THREE from 'three'

export type RoomBox = { floor: number; ceiling: number; left: number; right: number; back: number; front: number }
export type Face = keyof RoomBox
export type RoomPiece = { label: string; box: [number, number, number, number]; image: string; depth: { width: number; height: number; data: string } }
export type RoomData = {
  width: number; height: number; f: number; hfov: number; M: number[]; yaw: number
  box: RoomBox; seen: Record<Face, boolean>; tones: Record<Face, [number, number, number]>
  plate: string; pieces: RoomPiece[]; labels: string[]; ms: Record<string, number>
}

/** Just the room's axes and box (the service's layout-only answer, a few seconds): enough for the grey box. */
export type RoomLayout = {
  width: number; height: number; f: number; hfov: number; M: number[]; yaw: number
  box: RoomBox; seen: Record<Face, boolean>; indoor: boolean; labels: string[]; ms: Record<string, number>
}
type Axes = { M: number[] }

export const FACES: Face[] = ['floor', 'ceiling', 'left', 'right', 'back', 'front']

/** Room coordinates to three.js world. */
export function roomToWorld(d: Axes, X: number, Y: number, Z: number) {
  const M = d.M // rows R, U, F in camera space: camera = X R + Y U + Z F
  const cx = X * M[0] + Y * M[3] + Z * M[6], cy = X * M[1] + Y * M[4] + Z * M[7], cz = X * M[2] + Y * M[5] + Z * M[8]
  return new THREE.Vector3(cx, -cy, -cz)
}
/** three.js world to room coordinates. */
export function worldToRoom(d: Axes, p: THREE.Vector3) {
  const c = [p.x, -p.y, -p.z], M = d.M
  return { X: M[0] * c[0] + M[1] * c[1] + M[2] * c[2], Y: M[3] * c[0] + M[4] * c[1] + M[5] * c[2], Z: M[6] * c[0] + M[7] * c[1] + M[8] * c[2] }
}

const FACE_VERT = /* glsl */ `
varying vec3 vP;
void main() {
  vP = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
}`
// the plate, projected from the original camera; elsewhere the face's tone (blended over a few pixels at the frame edge)
const FACE_FRAG = /* glsl */ `
uniform sampler2D plate;
uniform float f;
uniform vec2 size;
uniform vec3 tone;
varying vec3 vP;
void main() {
  vec3 c = vec3(vP.x, -vP.y, -vP.z);
  vec3 col = tone;
  if (c.z > 0.02) {
    vec2 px = vec2(f * c.x / c.z + size.x * 0.5, f * c.y / c.z + size.y * 0.5);
    float edge = min(min(px.x, size.x - px.x), min(px.y, size.y - px.y));
    if (edge > 0.0) col = mix(tone, texture2D(plate, vec2(px.x / size.x, 1.0 - px.y / size.y)).rgb, clamp(edge / 6.0, 0.0, 1.0));
  }
  gl_FragColor = vec4(col, 1.0);
}`

function loadTexture(url: string, srgb: boolean) {
  return new Promise<THREE.Texture>((ok, fail) => {
    const img = new Image()
    img.onload = () => {
      const t = new THREE.Texture(img)
      if (srgb) t.colorSpace = THREE.SRGBColorSpace
      t.needsUpdate = true
      ok(t)
    }
    img.onerror = () => fail(new Error('image did not load'))
    img.src = url
  })
}

function faceCorners(b: RoomBox, face: Face): [number, number, number][] {
  const { left: l, right: r, floor: fl, ceiling: c, front: fr, back: bk } = b
  switch (face) {
    case 'floor': return [[l, fl, fr], [r, fl, fr], [r, fl, bk], [l, fl, bk]]
    case 'ceiling': return [[l, c, fr], [l, c, bk], [r, c, bk], [r, c, fr]]
    case 'left': return [[l, fl, fr], [l, fl, bk], [l, c, bk], [l, c, fr]]
    case 'right': return [[r, fl, fr], [r, c, fr], [r, c, bk], [r, fl, bk]]
    case 'back': return [[l, fl, bk], [r, fl, bk], [r, c, bk], [l, c, bk]]
    case 'front': return [[l, fl, fr], [l, c, fr], [r, c, fr], [r, fl, fr]]
  }
}

function decodeF32(b64: string) {
  const bin = atob(b64)
  const u8 = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i)
  return new Float32Array(u8.buffer)
}

/** One piece of furniture: its outline's depth as a relief (camera space), the cut-out as its texture. */
function pieceMesh(d: RoomData, p: RoomPiece, tex: THREE.Texture) {
  const { width: pw, height: ph } = p.depth
  const z = decodeF32(p.depth.data)
  const [x0, y0, x1, y1] = p.box
  const pos = new Float32Array(pw * ph * 3), uv = new Float32Array(pw * ph * 2)
  for (let j = 0; j < ph; j++) {
    for (let i = 0; i < pw; i++) {
      const k = j * pw + i, zz = z[k]
      const px = x0 + (i / (pw - 1)) * (x1 - x0), py = y0 + (j / (ph - 1)) * (y1 - y0)
      pos[k * 3] = ((px - d.width / 2) / d.f) * zz
      pos[k * 3 + 1] = -((py - d.height / 2) / d.f) * zz
      pos[k * 3 + 2] = -zz
      uv[k * 2] = i / (pw - 1)
      uv[k * 2 + 1] = 1 - j / (ph - 1)
    }
  }
  const idx: number[] = []
  for (let j = 0; j < ph - 1; j++) {
    for (let i = 0; i < pw - 1; i++) {
      const a = j * pw + i, b = a + 1, c = a + pw, e = c + 1
      const zs = [z[a], z[b], z[c], z[e]]
      if (Math.max(...zs) / Math.min(...zs) > 1.15) continue // a jump inside the outline: no rubber sheet across it
      idx.push(a, c, b, b, c, e)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  g.setIndex(idx)
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, alphaTest: 0.5 }))
  mesh.name = p.label
  return mesh
}

export type RoomSet = { group: THREE.Group; setBox: (b: RoomBox) => void; dispose: () => void }

const WALL = 0.15 // wall, floor and ceiling thickness (m)
// clay greys by which way a face looks (room axes), so corners read without lights: the floor lightest, the ceiling darkest
const SHADE: Record<string, number> = { '+Y': 0.8, '-Y': 0.42, '+X': 0.62, '-X': 0.55, '-Z': 0.7, '+Z': 0.5 }
const GRID = 0x7c7c7c, WALL_GRID = 0x5a5a5a, CREASE = 0x262626

export type GreySet = RoomSet & { setOpen: (open: boolean) => void }
const GROUND = 400 // open ground: how far it reaches (m); the horizon ring sits much further out
const HORIZON = 4000

/**
 * The grey shapes behind the picture (CameraTool draws the picture over them): indoors a room, its floor, ceiling
 * and four walls as thin slabs, a 1 m grid on the floor and the room's corners as dark lines; outdoors ("open")
 * just the ground with its grid out to the horizon. No textures and no lights: it draws instantly from any camera,
 * for perspective and layout (a stand-in for the simple Maya model the artist used to screen-grab).
 */
export function buildGreyBox(d: Axes): GreySet {
  const group = new THREE.Group()
  const solid = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })
  const grid = new THREE.LineBasicMaterial({ color: GRID })
  const crease = new THREE.LineBasicMaterial({ color: CREASE })
  const wallGrid = new THREE.LineBasicMaterial({ color: WALL_GRID })
  const W = (X: number, Y: number, Z: number) => roomToWorld(d, X, Y, Z)
  const grey = (g: number) => new THREE.Color().setRGB(g, g, g, THREE.SRGBColorSpace)

  let open = false, last: RoomBox | null = null
  const setBox = (b: RoomBox) => {
    last = b
    group.children.forEach((o) => (o as THREE.Mesh).geometry.dispose())
    group.clear()
    if (open) { openGround(b.floor); return }
    const pos: number[] = [], col: number[] = []
    const quad = (cs: THREE.Vector3[], shade: number) => {
      const c = grey(shade)
      for (const i of [0, 1, 2, 0, 2, 3]) { pos.push(cs[i].x, cs[i].y, cs[i].z); col.push(c.r, c.g, c.b) }
    }
    // a slab from (x0, y0, z0) to (x1, y1, z1) in room coordinates: its six faces, each shaded by where it looks
    const slab = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
      quad([W(x0, y0, z0), W(x0, y1, z0), W(x0, y1, z1), W(x0, y0, z1)], SHADE['-X'])
      quad([W(x1, y0, z0), W(x1, y0, z1), W(x1, y1, z1), W(x1, y1, z0)], SHADE['+X'])
      quad([W(x0, y0, z0), W(x0, y0, z1), W(x1, y0, z1), W(x1, y0, z0)], SHADE['-Y'])
      quad([W(x0, y1, z0), W(x1, y1, z0), W(x1, y1, z1), W(x0, y1, z1)], SHADE['+Y'])
      quad([W(x0, y0, z0), W(x1, y0, z0), W(x1, y1, z0), W(x0, y1, z0)], SHADE['-Z'])
      quad([W(x0, y0, z1), W(x0, y1, z1), W(x1, y1, z1), W(x1, y0, z1)], SHADE['+Z'])
    }
    const { left: l, right: r, floor: fl, ceiling: c, front: fr, back: bk } = b, t = WALL
    slab(l - t, r + t, fl - t, fl, fr - t, bk + t) // floor
    slab(l - t, r + t, c, c + t, fr - t, bk + t) // ceiling
    slab(l - t, l, fl, c, fr, bk) // left wall
    slab(r, r + t, fl, c, fr, bk) // right wall
    slab(l - t, r + t, fl, c, bk, bk + t) // back wall
    slab(l - t, r + t, fl, c, fr - t, fr) // front wall (behind the original camera)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
    group.add(new THREE.Mesh(g, solid))

    // the floor grid, whole metres from the original camera
    const gl: THREE.Vector3[] = []
    for (let x = Math.ceil(l); x <= Math.floor(r); x++) gl.push(W(x, fl, fr), W(x, fl, bk))
    for (let z = Math.ceil(fr); z <= Math.floor(bk); z++) gl.push(W(l, fl, z), W(r, fl, z))
    group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(gl), grid))
    // a fainter metre grid on the walls and ceiling, so a view of a bare wall still shows its perspective
    const wl: THREE.Vector3[] = []
    for (let y = Math.ceil(fl); y <= Math.floor(c); y++) {
      wl.push(W(l, y, fr), W(l, y, bk), W(r, y, fr), W(r, y, bk), W(l, y, bk), W(r, y, bk), W(l, y, fr), W(r, y, fr))
    }
    for (let z = Math.ceil(fr); z <= Math.floor(bk); z++) wl.push(W(l, fl, z), W(l, c, z), W(r, fl, z), W(r, c, z), W(l, c, z), W(r, c, z))
    for (let x = Math.ceil(l); x <= Math.floor(r); x++) wl.push(W(x, fl, bk), W(x, c, bk), W(x, fl, fr), W(x, c, fr), W(x, c, fr), W(x, c, bk))
    group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(wl), wallGrid))

    // the room's twelve inside corners
    const k = [[l, fl, fr], [r, fl, fr], [r, fl, bk], [l, fl, bk], [l, c, fr], [r, c, fr], [r, c, bk], [l, c, bk]].map(([X, Y, Z]) => W(X, Y, Z))
    const e = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7].map((i) => k[i])
    group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(e), crease))
  }
  /** Open ground at height y (room axes): the plane, a metre grid near the camera, 10 m further out, and the horizon. */
  const openGround = (y: number) => {
    const g = new THREE.BufferGeometry().setFromPoints([W(-GROUND, y, -GROUND), W(GROUND, y, -GROUND), W(GROUND, y, GROUND),
      W(-GROUND, y, -GROUND), W(GROUND, y, GROUND), W(-GROUND, y, GROUND)])
    const c = grey(SHADE['+Y'])
    g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: 6 }, () => [c.r, c.g, c.b]).flat(), 3))
    group.add(new THREE.Mesh(g, solid))
    const gl: THREE.Vector3[] = []
    const lines = (step: number, reach: number) => {
      for (let v = -reach; v <= reach; v += step) gl.push(W(v, y, -reach), W(v, y, reach), W(-reach, y, v), W(reach, y, v))
    }
    lines(1, 40)
    lines(10, GROUND)
    group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(gl), grid))
    // the horizon: a ring at eye level (the starting camera's), far enough out to stay put as the camera moves
    const ring: THREE.Vector3[] = []
    for (let i = 0; i <= 256; i++) { const a = (i / 256) * Math.PI * 2; ring.push(W(Math.sin(a) * HORIZON, 0, Math.cos(a) * HORIZON)) }
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ring), crease))
  }
  return {
    group, setBox,
    setOpen: (o: boolean) => { if (o !== open) { open = o; if (last) setBox(last) } },
    dispose: () => {
      group.children.forEach((o) => (o as THREE.Mesh).geometry.dispose())
      solid.dispose(); grid.dispose(); crease.dispose(); wallGrid.dispose()
    },
  }
}

export async function buildRoom(d: RoomData, box: RoomBox): Promise<RoomSet> {
  const group = new THREE.Group()
  const plate = await loadTexture(d.plate, false) // raw sRGB values in, raw out: the face shader does no colour conversion
  const faces = new THREE.Group()
  group.add(faces)
  const mats = FACES.map((face) => new THREE.ShaderMaterial({
    vertexShader: FACE_VERT, fragmentShader: FACE_FRAG, side: THREE.DoubleSide,
    uniforms: {
      plate: { value: plate }, f: { value: d.f }, size: { value: new THREE.Vector2(d.width, d.height) },
      tone: { value: new THREE.Vector3(...d.tones[face].map((v) => v / 255)) },
    },
  }))
  const setBox = (b: RoomBox) => {
    faces.children.forEach((m) => (m as THREE.Mesh).geometry.dispose())
    faces.clear()
    FACES.forEach((face, i) => {
      const cs = faceCorners(b, face).map(([X, Y, Z]) => roomToWorld(d, X, Y, Z))
      const g = new THREE.BufferGeometry().setFromPoints([cs[0], cs[1], cs[2], cs[0], cs[2], cs[3]])
      faces.add(new THREE.Mesh(g, mats[i]))
    })
  }
  setBox(box)
  const pieces = await Promise.all(d.pieces.map(async (p) => pieceMesh(d, p, await loadTexture(p.image, true))))
  pieces.forEach((m) => group.add(m))
  return {
    group, setBox,
    dispose: () => {
      group.traverse((o) => {
        const m = o as THREE.Mesh
        if (!m.isMesh) return
        m.geometry.dispose()
        const mat = m.material as THREE.MeshBasicMaterial
        mat.map?.dispose()
        mat.dispose()
      })
      plate.dispose()
    },
  }
}
