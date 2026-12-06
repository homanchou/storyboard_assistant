/**
 * The 3D view of a 3D asset (a GLB): the scene at its own size (glTF is in metres), a camera the artist drives, and the
 * look a shot is taken in (as the file is, or board style: grey tones, drawn edges, flat fills per object and a ground
 * grid on the floor; one GPU pass, so it is instant).
 *
 * The camera is a rig (orbit around a target: yaw, pitch, distance) with the crew's moves on top (camMoves.ts), and a
 * lens in mm. `cameraPose` turns that into a world pose; a shot keeps both, so later work can place the frame's camera
 * (and the frame's characters as sprites) in the same scene.
 *
 * The view shows more than the shot: the shot is the frame-shaped border in the middle (`border()`); the rest is
 * context. Mouse: Maya (Alt + left tumble, Alt + middle track, Alt + right or the wheel dolly) or Blender (middle orbit, Shift+middle pan,
 * Ctrl+middle or wheel dolly; Alt+left orbits too). A left click picks an object; the gizmo moves, turns or scales it.
 *
 * Edits (hidden, moved, turned, scaled, opacity) are kept by each object's path in the file's scene (child indices from
 * the root), so they can be stored with a layer and applied again to the same file, or baked into a new GLB.
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { NO_MOVE, type CamMoves } from './camMoves'
import type { CamRig, NodeEdit, SceneEdits, StyleJson, V3 } from './api'

export type NavStyle = 'maya' | 'blender'
export type GizmoMode = 'translate' | 'rotate' | 'scale'
// The sliders' middle (50) is the usual board look: faint light edges, low-contrast fills, a faint grid. Below it the
// effect fades to nothing, above it goes up to full strength.
// The fills' greys default to a light spread, since the mid greys are kept for the characters drawn over it.
export const DEFAULT_STYLE: StyleJson = { board: true, edges: 50, edgeTone: 50, edgeWidth: 50, edgeVary: 50, detail: 50,
  grid: 50, fills: 50, gradient: 50, exposure: 0, gridThrough: false, toneLo: 78, toneHi: 92, bleed: 50 }
// what each slider's middle stands for (0..100 of its full effect); edgeTone 78: the ink a little darker than the fill
const BASELINE = { edges: 50, edgeTone: 78, edgeWidth: 50, edgeVary: 50, detail: 50, grid: 18, fills: 88, gradient: 50, bleed: 40 }
const TONE_STEP = 6 // (greys this far apart, in %, read as different tones on a board)
const GRADIENT_SIZE = 0.5 // m: objects bigger than this across get a gradient, smaller ones a flat fill
/** The greys a fill may use, nearest the camera (darkest) first: as many as the spread can tell apart. */
export function toneSteps(lo: number, hi: number): number[] {
  const n = Math.max(1, Math.min(8, Math.round((hi - lo) / TONE_STEP) + 1))
  return Array.from({ length: n }, (_, i) => (n === 1 ? (lo + hi) / 2 : lo + ((hi - lo) * i) / (n - 1)) / 100)
}
const strength = (slider: number, base: number) =>
  slider <= 50 ? (slider / 50) * base : base + ((slider - 50) / 50) * (100 - base)
/** A layer's stored look, with defaults (and the first version's names: sketch, lines). */
export function normStyle(s?: Partial<StyleJson> & { sketch?: boolean; lines?: number }): StyleJson {
  const d = DEFAULT_STYLE
  return { ...d, ...Object.fromEntries(Object.entries(s ?? {}).filter(([k, v]) => k in d && typeof v === typeof d[k as keyof StyleJson])),
    board: s?.board ?? s?.sketch ?? d.board, edges: s?.edges ?? s?.lines ?? d.edges }
}
export const STUDIO_LIGHTS = [
  { key: 'studio-sky', name: 'Studio: sky light' },
  { key: 'studio-head', name: 'Studio: light at the camera' },
]

/** A node of the file's scene, for the object list. */
export type SceneNode = { path: string; name: string; kind: 'mesh' | 'group' | 'light' | 'other'; depth: number; children: number }

type Rig = { yaw: number; pitch: number; dist: number; target: THREE.Vector3 }
const rigOf = (r: Rig): CamRig => ({ yaw: r.yaw, pitch: r.pitch, dist: r.dist, target: [r.target.x, r.target.y, r.target.z] })
const d2r = THREE.MathUtils.degToRad

/** Lens in mm (full-frame equivalent, 36 mm wide) to a vertical field of view in degrees, at an aspect. */
export const vfovFor = (mm: number, aspect: number) => {
  const hfov = 2 * Math.atan(36 / (2 * mm))
  return (2 * Math.atan(Math.tan(hfov / 2) / aspect) * 180) / Math.PI
}

/** The camera's world pose for a rig, the moves on top, and a lens: position, rotation (quaternion), vertical fov
 *  at `aspect`. Shared by the 3D window and (later) anything that places this camera elsewhere. */
export function cameraPose(r: CamRig, m: CamMoves, lens: number, aspect: number) {
  const target = new THREE.Vector3(...r.target)
  const yaw = r.yaw + d2r(m.arc), pitch = THREE.MathUtils.clamp(r.pitch + d2r(m.crane), -1.55, 1.55)
  const dir = new THREE.Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw))
  const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
  const position = target.clone().addScaledVector(dir, r.dist)
    .addScaledVector(right, m.truck).add(new THREE.Vector3(0, m.pedestal, 0)).addScaledVector(dir, -m.dolly)
  const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch + d2r(m.tilt), yaw - d2r(m.pan), -d2r(m.roll), 'YXZ'))
  return { position, quaternion, vfov: vfovFor(lens * m.zoom, aspect) }
}

// --- the board style pass -------------------------------------------------------------------------------------------------
// Grey tones; edges from the picture, from depth and between objects (the fill pass's object ids), drawn with a
// hand's varying thickness; flat fills per object in a few light greys by distance (from the fill pass), laid like
// marker that slips a little past the lines; and a ground grid on the floor and the paper beyond it.
const STYLE_VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`
const STYLE_FRAG = `
uniform sampler2D tColor; uniform sampler2D tDepth; uniform sampler2D tFill; uniform vec2 texel; uniform float near; uniform float far;
uniform float board; uniform float edges; uniform float fills; uniform float grid; uniform float gridStep; uniform float groundY;
uniform float focus; uniform vec3 paper; uniform mat4 projInv; uniform mat4 camWorld; uniform float exposure;
uniform float groundLo; uniform float groundHi; uniform float gridThrough; uniform float bleed;
uniform sampler2D tNorm; uniform float edgeTone; uniform float edgeWidth; uniform float edgeVary; uniform float detail;
varying vec2 vUv;
// the surface's direction (view space; none on the paper), and averaged over a small patch
vec3 nrm(vec2 uv) { vec4 n = texture2D(tNorm, uv); return n.a > 0.5 ? normalize(n.xyz * 2.0 - 1.0) : vec3(0.0); }
vec3 nrmAvg(vec2 uv, vec2 s) {
  vec3 n = nrm(uv) + nrm(uv + vec2(s.x, 0.0)) * 0.5 + nrm(uv - vec2(s.x, 0.0)) * 0.5 + nrm(uv + vec2(0.0, s.y)) * 0.5 + nrm(uv - vec2(0.0, s.y)) * 0.5;
  return length(n) > 1e-4 ? normalize(n) : vec3(0.0);
}
float small(vec2 uv) { vec4 f = texture2D(tFill, uv); return f.a > 0.5 ? f.b : 0.0; }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// the render is linear and unclamped: exposure, then a filmic curve (ACES, fitted) so bright lights and glowing
// materials roll off instead of burning out, then sRGB for the screen
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
vec4 shade(vec2 uv) { vec4 c = texture2D(tColor, uv); return vec4(toSrgb(aces(c.rgb * exposure)), c.a); }
float lum(vec2 uv) { vec4 c = shade(uv); return mix(1.0, dot(c.rgb, vec3(0.299, 0.587, 0.114)), c.a); }
float viewZ(float d) { float z = d * 2.0 - 1.0; return 2.0 * near * far / (far + near - z * (far - near)); }
float ldep(vec2 uv) { return log(viewZ(texture2D(tDepth, uv).x)); }
float fid(vec2 uv) { vec4 f = texture2D(tFill, uv); return f.a > 0.5 ? f.g : -1.0; }
vec3 worldAt(vec2 uv, float d) { vec4 v = projInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); return (camWorld * vec4(v.xyz / v.w, 1.0)).xyz; }
float gridLine(vec3 p) {
  vec2 c = p.xz / gridStep;
  vec2 w = max(fwidth(c), vec2(1e-5));
  vec2 g = abs(fract(c - 0.5) - 0.5) / w;
  return (1.0 - smoothstep(0.4, 1.4, min(g.x, g.y))) * (1.0 - smoothstep(0.12, 0.45, max(w.x, w.y))); // (fades where cells get tiny)
}
void main() {
  vec4 c = shade(vUv);
  float d = texture2D(tDepth, vUv).x;
  float bg = step(1.0, d); // (only where nothing was drawn: the depth is cleared to exactly 1)
  // the ground grid: on the floor's surfaces (from its lowest to its highest top: uneven stones, boards), and on the
  // paper beyond the model; with gridThrough also faintly where walls and furniture stand in front of the floor
  vec3 cam = camWorld[3].xyz;
  vec3 ps = worldAt(vUv, d);
  vec3 dir = worldAt(vUv, 1.0) - cam;
  float tg = (groundY - cam.y) / (abs(dir.y) > 1e-6 ? dir.y : -1e-6);
  vec3 pp = cam + dir * tg; // where this pixel's ray meets the ground plane
  float onPlane = step(0.0, tg) * step(tg, 1.0);
  // the lines are always those of one flat plane at the floor's height (a perspective aid, not a texture on each
  // stone): the surface only decides where they show
  vec3 p = pp;
  float tol = gridStep * 0.005 + viewZ(d) * 0.002;
  float floorHere = onPlane * (bg > 0.5 ? 1.0 : step(groundLo - tol, ps.y) * step(ps.y, groundHi + tol));
  float hidden = (1.0 - bg) * (1.0 - floorHere) * onPlane * step(distance(ps, cam), distance(pp, cam)); // floor behind
  float gr = (gridLine(p) * floorHere + gridLine(pp) * hidden * gridThrough * 0.55) * grid / 100.0;
  if (board < 0.5) { gl_FragColor = vec4(mix(paper, c.rgb, c.a) * (1.0 - 0.6 * gr), 1.0); return; }
  // sizes in the pixels of a 720-high frame, so a bigger render looks the same
  float px = max(1.0, 1.0 / (texel.y * 720.0));
  vec2 pix = vUv / texel / px; // (this pixel, in those units)
  float far01 = clamp((log(viewZ(d)) - log(focus)) / 2.5, 0.0, 1.0);
  // line thickness: edgeWidth, swelling and thinning along the strokes by edgeVary (slow noise), a little heavier near
  // and lighter far. The edge tests below sample this far apart, so a line is about twice this wide.
  float w = px * edgeWidth * max(0.15, 1.0 + edgeVary * (2.0 * vnoise(pix / 38.0) - 1.0)) * mix(1.25, 0.75, far01);
  vec2 t = texel * w;
  // detail decides which lines are drawn: 0 only objects' outlines where the form breaks; then bigger depth breaks;
  // creases (where a surface folds sharply: a table's edge, not a rounded thing's facets); 1 everything down to the
  // lines painted in the picture (textures, facets' shading)
  float e = 0.0;
  float lumW = smoothstep(0.7, 0.95, detail);
  if (lumW > 0.0) {
    float tl = lum(vUv + vec2(-t.x, t.y)), tc = lum(vUv + vec2(0.0, t.y)), tr = lum(vUv + vec2(t.x, t.y));
    float ml = lum(vUv + vec2(-t.x, 0.0)), mr = lum(vUv + vec2(t.x, 0.0));
    float bl = lum(vUv - t), bc = lum(vUv - vec2(0.0, t.y)), br = lum(vUv + vec2(t.x, -t.y));
    float gx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl), gy = (tl + 2.0 * tc + tr) - (bl + 2.0 * bc + br);
    e = smoothstep(0.25, 0.9, length(vec2(gx, gy))) * 0.8 * lumW;
  }
  float dl = ldep(vUv + vec2(-t.x, 0.0)), dr = ldep(vUv + vec2(t.x, 0.0)), du = ldep(vUv + vec2(0.0, t.y)), dd = ldep(vUv - vec2(0.0, t.y));
  float de = max(abs(dr - dl), abs(du - dd));
  float dth = mix(0.3, 0.02, detail);
  float dEdge = smoothstep(dth, dth * 4.0, de);
  // creases: the surface's direction on either side, each side averaged over a patch that is wider at low detail, so
  // small bumps (rivets, a pebble's facets) even out and only big folds remain
  vec2 s = t * mix(3.0, 1.0, detail);
  float cr = max(1.0 - dot(nrmAvg(vUv - vec2(s.x, 0.0), s), nrmAvg(vUv + vec2(s.x, 0.0), s)),
                 1.0 - dot(nrmAvg(vUv - vec2(0.0, s.y), s), nrmAvg(vUv + vec2(0.0, s.y), s)));
  float c0 = 1.0 - cos(radians(mix(70.0, 25.0, detail)));
  float crease = smoothstep(c0, c0 + 0.12, cr) * smoothstep(0.25, 0.5, detail);
  // between objects: always where the form breaks there too; where two pieces just touch flat (wall stones in a row),
  // only at high detail
  float ie = step(0.002, max(abs(fid(vUv + vec2(t.x, 0.0)) - fid(vUv - vec2(t.x, 0.0))), abs(fid(vUv + vec2(0.0, t.y)) - fid(vUv - vec2(0.0, t.y)))));
  ie *= max(max(smoothstep(0.004, 0.02, de), smoothstep(0.03, 0.12, cr)), smoothstep(0.6, 0.9, detail));
  // objects too small on screen for this detail (a pebble, a rivet) get no lines at all
  float sm = max(max(small(vUv + vec2(t.x, 0.0)), small(vUv - vec2(t.x, 0.0))), max(small(vUv + vec2(0.0, t.y)), small(vUv - vec2(0.0, t.y))));
  float ink = clamp(e + dEdge + crease + ie, 0.0, 1.0) * (1.0 - max(sm, small(vUv))) * edges;
  // the fills, laid like marker: the shapes slip a little off the lines (one way, with a wobble) and the darker of two
  // neighbours spreads a little over the lighter one and over the paper
  float r = bleed / 100.0 * 6.0 * px;
  vec2 slip = (vec2(0.6, -0.45) + (vec2(vnoise(pix / 23.0), vnoise(pix / 23.0 + 17.0)) - 0.5) * 1.2) * r * texel;
  vec4 f = texture2D(tFill, vUv + slip);
  for (int i = 0; i < 4; i++) {
    float a = 1.5708 * float(i) + 6.2832 * vnoise(pix / 9.0 + float(i) * 5.3);
    vec4 o = texture2D(tFill, vUv + slip + vec2(cos(a), sin(a)) * r * 0.5 * texel);
    if (o.a > 0.5 && (f.a < 0.5 || o.r < f.r)) f = o;
  }
  float g = bg > 0.5 ? 1.0 : mix(lum(vUv), 1.0, 0.25); // a drawing's light tones, not a photo's
  g = mix(g, 1.0, (1.0 - bg) * far01 * 0.55 * (1.0 - fills / 100.0)); // depth: far things fade towards the paper
  g = mix(g, f.r, fills / 100.0 * f.a); // flat fills per object
  // the ink: its own grey (edgeTone: 0 black .. 1 the fill's own grey), laid over the fill as much as ink says
  vec3 col = vec3(mix(g, g * edgeTone, ink));
  gl_FragColor = vec4(col * (1.0 - 0.6 * gr), 1.0);
}`

// the fill pass: each object (a top-level node of the file) in one tone; g: its id. Gradient: the tone a little lighter
// where the scene's lights reach it and darker where they don't (a soft, low-contrast light, no shadows)
const MAX_FILL_LIGHTS = 8
const FILL_VERT = `varying vec3 vW; varying vec3 vN;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`
const FILL_FRAG = `uniform float tone; uniform float id; uniform float grad; uniform float gradK; uniform float small;
uniform vec3 lp[${MAX_FILL_LIGHTS}]; uniform float li[${MAX_FILL_LIGHTS}]; uniform int ln; uniform float sky; uniform vec3 headDir; uniform float head;
varying vec3 vW; varying vec3 vN;
void main() {
  vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
  float e = sky * (0.55 + 0.45 * n.y) + head * max(dot(n, headDir), 0.0);
  for (int i = 0; i < ${MAX_FILL_LIGHTS}; i++) {
    if (i >= ln) break;
    vec3 L = lp[i] - vW; float d2 = max(dot(L, L), 1e-4);
    e += li[i] * max(dot(n, L * inversesqrt(d2)), 0.0) / d2;
  }
  float s = 1.0 - exp(-e * 0.6); // 0 unlit .. 1 fully lit
  gl_FragColor = vec4(clamp(tone + grad * gradK * (s - 0.55) * 0.32, 0.0, 1.0), id, small, 1.0); // (b: too small for lines)
}`

// the distance pass (for the smart scene, scene.ts): 1 / the distance along the view, so the clear (0) is "nothing here";
// the floor (anything no higher than floorTop: the floor and what lies flat on it) is 0 too, as it never covers a
// drawn layer (a figure's feet would be cut off where the drawing dips below the ground line)
const ZDIST_VERT = `varying vec3 vW; varying float vZ;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vec4 v = viewMatrix * w; vZ = -v.z; gl_Position = projectionMatrix * v; }`
const ZDIST_FRAG = `uniform float floorTop; varying vec3 vW; varying float vZ;
void main() { gl_FragColor = vec4(vW.y <= floorTop ? 0.0 : 1.0 / max(vZ, 1e-4), 0.0, 0.0, 1.0); }`

// a frame's drawn layer over the live view, hidden where the scene is nearer than its depth (the distance pass of the
// same view, read a line's width around each pixel so outlines cover it too, as in captureShot)
const LAYER_VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`
const LAYER_FRAG = `uniform sampler2D tLayer; uniform sampler2D tZ; uniform vec2 texel; uniform float rad; uniform float inv; uniform float opacity;
varying vec2 vUv;
void main() {
  vec2 p = gl_FragCoord.xy * texel;
  float v = 0.0;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) v = max(v, texture2D(tZ, p + vec2(float(i), float(j)) * rad * texel).r);
  if (v > inv) discard; // (1 / distance: larger is nearer)
  vec4 c = texture2D(tLayer, vUv);
  gl_FragColor = vec4(c.rgb, c.a * opacity);
  #include <colorspace_fragment>
}`

// a layer in the scene: its card in the world, hidden by the scene where the scene is nearer (the depth buffer)
const CARD_VERT = `varying vec2 vU; void main() { vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`
const CARD_FRAG = `uniform sampler2D tLayer; uniform float opacity; varying vec2 vU;
void main() {
  vec4 c = texture2D(tLayer, vU);
  if (c.a < 0.004) discard;
  gl_FragColor = vec4(c.rgb, c.a * opacity);
  #include <colorspace_fragment>
}`
// the scene's depth for the cards, the floor left out (as in the frame's distances: the floor never covers a layer)
const FLOORLESS_FRAG = `uniform float floorTop; varying vec3 vW; varying float vZ;
void main() { if (vW.y <= floorTop) discard; gl_FragColor = vec4(0.0); }`

/** A layer over the live view: a frame-size picture at a depth, or its card in the world (seen from a moved camera). */
export type LiveLayer = { canvas: HTMLCanvasElement; depth?: number; opacity: number }
  | { card: { corners: V3[]; src: HTMLCanvasElement }; opacity: number; front?: boolean } // (front: no depth, in front of everything)
/** A camera in the world: position, rotation, vertical fov (degrees). */
export type PartMove = { key: string; path: string; pos: V3; quat: [number, number, number, number] }
export type ShotPose = { position: THREE.Vector3; quaternion: THREE.Quaternion; vfov: number }

function makeTarget(w: number, h: number) {
  // (linear and half float: bright lights and glowing materials keep their range for the tone mapping in the style pass)
  const rt = new THREE.WebGLRenderTarget(w, h, { samples: 0, type: THREE.HalfFloatType })
  rt.depthTexture = new THREE.DepthTexture(w, h)
  rt.depthTexture.type = THREE.UnsignedIntType
  return rt
}

// --- the view ------------------------------------------------------------------------------------------------------------
/** A stand-in dragged this near the floor (m) lands on it (as the Editor does when it is let go). */
const FLOOR_SNAP = 0.15

export class View3D {
  readonly renderer: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(30, 1, 0.01, 1000)
  root: THREE.Group | null = null // the file's scene
  private floorless = new THREE.ShaderMaterial({ vertexShader: ZDIST_VERT, fragmentShader: FLOORLESS_FRAG, side: THREE.DoubleSide,
    colorWrite: false, uniforms: { floorTop: { value: 0 } } })
  private sky = new THREE.HemisphereLight(0xffffff, 0x8a8478, 1.4)
  private head = new THREE.DirectionalLight(0xffffff, 1.6)
  private groundY = 0 // the floor's height (the grid is drawn on it)
  private groundLo = 0 // the floor's surfaces, uneven stones and all, lie between these
  private groundHi = 0
  // the scene's lights for gradient fills (shared by every object's fill material)
  private fillLights = { lp: { value: Array.from({ length: MAX_FILL_LIGHTS }, () => new THREE.Vector3()) },
    li: { value: new Array<number>(MAX_FILL_LIGHTS).fill(0) }, ln: { value: 0 }, sky: { value: 0 },
    headDir: { value: new THREE.Vector3(0, 1, 0) }, head: { value: 0 }, gradK: { value: 0.5 } }
  private normRt = new THREE.WebGLRenderTarget(2, 2) // the surfaces' directions, for creases
  private normMat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide })
  private gridStep = 1 // m between grid lines
  private segments: { id: number; node: THREE.Object3D; tone: number; mat: THREE.ShaderMaterial }[] = [] // objects for fills
  private fillRt: THREE.WebGLRenderTarget
  private box = new THREE.Box3Helper(new THREE.Box3(), 0x3da5ff)
  private gizmo: TransformControls
  private wholeMode: 'translate' | 'rotate' = 'translate' // (a set piece or stand-in: its arrows, or its rings; a click on the gizmo swaps)
  private downAt = [0, 0] // (the last press on the view, and its let-go: a press on the gizmo that hardly moved is a click)
  private upAt = [0, 0]
  private rt: THREE.WebGLRenderTarget
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private quadScene = new THREE.Scene()
  private overlay = new THREE.Scene() // the gizmo and the selection box: drawn over the styled picture, never in a shot
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  // the frame's drawn layers over the shot (the scene editor), each cut live where the scene is nearer
  private layers: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = []
  private zRt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.FloatType })
  private zMat = new THREE.ShaderMaterial({ vertexShader: ZDIST_VERT, fragmentShader: ZDIST_FRAG, side: THREE.DoubleSide, uniforms: { floorTop: { value: 0 } } })
  private frameH = 720 // (the frame's height in px, for the outlines' width)
  private bounds = new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1))
  rig: Rig = { yaw: 0.65, pitch: 0.3, dist: 5, target: new THREE.Vector3(0, 1, 0) }
  moves: CamMoves = { ...NO_MOVE }
  lens = 35
  clip: { near?: number; far?: number } = {} // the clipping planes (m), when set by hand (else from the scene's size)
  aspect = 16 / 9 // the frame's shape (the shot)
  style: StyleJson = { ...DEFAULT_STYLE }
  selected: THREE.Object3D | null = null
  onChange: () => void = () => {} // the camera, selection or an object changed (for the panel)
  onRendered: () => void = () => {} // after each picture of the view (a camera move shows in it)
  // the player (Preview.tsx): the shot's camera, set directly. Through it (throughShot), or from the view's own camera
  // (free: its rig, moved with the mouse) with the shot's camera drawn as a model with its frustum
  shotPose: ShotPose | null = null
  throughShot = true
  fill = false // the shot fills the whole canvas (no margin of context around it)
  private shotRig: THREE.Group | null = null
  private blended = new Map<string, string>() // (blendEdits: what each touched node was last set to)
  private size = { w: 1, h: 1 }
  private queued = 0
  private dragging = false // the gizmo is being dragged
  private dragFrom: string | null = null // (the dragged one's place when the drag began)
  // the camera tool: the frame's characters and props as stand-ins over the view (picked and moved with the gizmo; their
  // pictures, cut by the sets, are the frame's layers), keyed by their layers like the set pieces
  private actors = new THREE.Group()
  onPlaced: (key: string, pos: V3, yaw: number, tilt: [number, number]) => void = () => {}
  /** One object inside a set piece (key) moved or turned with the gizmo: its place in its parent, as the file's path has it. */
  onPartMoved: (moves: PartMove[]) => void = () => {} // objects of sets moved (one drag: all the selected ones)
  /** The stand-ins seen through the sets: where a set hides one, its ghost (a tint) is drawn over it, so it is never lost. */
  xray = false
  private ghost = new THREE.MeshBasicMaterial({ color: 0x8b5cf6, transparent: true, opacity: 0.45, depthTest: true, depthFunc: THREE.GreaterDepth,
    depthWrite: false, side: THREE.DoubleSide })

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true })
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.sky.userData.lightKey = 'studio-sky'
    this.head.userData.lightKey = 'studio-head'
    this.head.position.set(-1, 1.5, 0.5)
    this.camera.add(this.head)
    this.scene.add(this.sky, this.camera)
    this.overlay.add(this.box)
    this.box.visible = false
    this.overlay.add(this.focusBox, this.focusDot)
    this.focusBox.visible = this.focusDot.visible = false
    ;(this.focusBox.material as THREE.Material).depthTest = false
    ;(this.box.material as THREE.Material).depthTest = false // (over the sets: the scene's depth is there for the stand-ins)
    this.gizmo = new TransformControls(this.camera, canvas)
    this.gizmo.setSpace('local')
    // (heard before the gizmo's own handlers: in the capture phase)
    canvas.addEventListener('pointerdown', (e) => { this.downAt = [e.clientX, e.clientY] }, true)
    canvas.addEventListener('pointerup', (e) => { this.upAt = [e.clientX, e.clientY] }, true)
    // a stand-in moved near the floor sticks to it as it is dragged (a magnet; pulled further, it lifts off)
    this.gizmo.addEventListener('objectChange', () => {
      if (this.selected?.userData.part) { this.followProxy(); this.updateBox(); return }
      const o = this.selected
      if (!o || this.gizmo.mode !== 'translate' || !this.actors.children.includes(o)) return
      if (Math.abs(o.position.y - this.groundY) < FLOOR_SNAP) o.position.y = this.groundY
    })
    for (const g of [this.gizmo]) {
      g.addEventListener('change', () => this.draw())
      g.addEventListener('dragging-changed', (e) => {
        this.dragging = !!(e as unknown as { value: boolean }).value
        const o = this.selected, group = this.group()
        if (this.dragging) {
          for (const g of group) g.updateMatrixWorld(true)
          this.dragFrom = o ? o.matrix.toArray().join() : null
          this.dragFroms = group.map((g) => g.matrix.clone())
          this.proxyFrom = o?.userData.part ? { p: this.proxy.matrixWorld.clone(), o: group.map((g) => g.matrixWorld.clone()) } : null
          return
        }
        this.proxyFrom = null
        {
          // a click on the gizmo (it hardly moved): it is put back as it was; the click swaps the gizmo or picks
          // what is under it (SceneEditor)
          if (o && this.dragFrom && Math.hypot(this.upAt[0] - this.downAt[0], this.upAt[1] - this.downAt[1]) < 4) {
            group.forEach((g, i) => {
              const m = this.dragFroms[i]
              if (m) { m.decompose(g.position, g.quaternion, g.scale); g.updateMatrix() }
            })
          }
          if (o?.userData.part) { for (const g of group) g.updateMatrixWorld(true); this.placeProxy() }
          this.updateBox()
          const key = o ? keyOf(o) : null
          if (o && key !== null && o.matrix.toArray().join() !== this.dragFrom) {
            const e = new THREE.Euler().setFromQuaternion(o.quaternion, 'YXZ')
            this.onPlaced(key, o.position.toArray() as V3, e.y, [e.x, e.z])
          } else if (o && key === null && o.userData.part) {
            const moves = group.flatMap((g, i): PartMove[] => g.userData.part && this.dragFroms[i] && !g.matrix.equals(this.dragFroms[i])
              ? [{ ...(g.userData.part as { key: string; path: string }), pos: g.position.toArray() as V3, quat: g.quaternion.toArray() as PartMove['quat'] }] : [])
            if (moves.length) this.onPartMoved(moves)
          }
          this.onChange()
        }
      })
    }
    this.overlay.add(this.gizmo.getHelper(), this.proxy)
    this.overlay.add(this.actors, new THREE.HemisphereLight(0xffffff, 0x8a8478, 2.2)) // (the stand-ins lit; the gizmo is unlit)
    this.rt = makeTarget(2, 2)
    this.fillRt = new THREE.WebGLRenderTarget(2, 2)
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      vertexShader: STYLE_VERT, fragmentShader: STYLE_FRAG, depthTest: false, depthWrite: false,
      uniforms: { tColor: { value: null }, tDepth: { value: null }, tFill: { value: null }, texel: { value: new THREE.Vector2() },
        near: { value: 0.1 }, far: { value: 100 }, board: { value: 1 }, edges: { value: 60 }, fills: { value: 0 }, grid: { value: 0 },
        gridStep: { value: 1 }, groundY: { value: 0 }, groundLo: { value: 0 }, groundHi: { value: 0 }, gridThrough: { value: 0 }, bleed: { value: 0 },
        focus: { value: 5 }, paper: { value: new THREE.Color(0xffffff) },
        projInv: { value: new THREE.Matrix4() }, camWorld: { value: new THREE.Matrix4() }, exposure: { value: 1 },
        tNorm: { value: null }, edgeTone: { value: 0.78 }, edgeWidth: { value: 1 }, edgeVary: { value: 0.6 }, detail: { value: 0.5 } },
    }))
    this.quadScene.add(this.quad)
  }

  dispose() {
    cancelAnimationFrame(this.queued)
    this.queued = -1 // (never draws again)
    this.gizmo.detach()
    this.gizmo.dispose()
    if (this.root) disposeTree(this.root)
    for (const l of this.pool.values()) l.forEach(disposeTree)
    this.pool.clear()
    this.rt.dispose()
    this.fillRt.dispose()
    this.normRt.dispose()
    this.setLayers([], 720)
    this.zRt.dispose()
    this.zMat.dispose()
    this.normMat.dispose()
    for (const s of this.segments) s.mat.dispose()
    this.floorless.dispose()
    this.ghost.dispose()
    this.quad.geometry.dispose()
    this.quad.material.dispose()
    this.renderer.dispose()
  }

  /** The file on its own (the asset window, tiles), at its own size times `scale` (the asset's), its floor at height
   *  0. The camera goes to a three-quarter view of all of it. */
  async load(data: ArrayBuffer, scale = 1) {
    this.clearPieces()
    await this.addPiece('', data, scale)
    this.refresh()
    this.home()
  }

  /** A set piece among others (a frame's sets): the file at `scale`, its floor lifted to height 0, keyed by `key`
   *  (its layer). Place it with placePiece; refresh() when all are in. */
  async addPiece(key: string, data: ArrayBuffer, scale = 1, file = '', park = false) {
    const gltf = await new GLTFLoader().parseAsync(data, '')
    // Blender writes its lights' watts as photometric units (× 683 lm/W), for viewers with a camera exposure; lit
    // as-is here they burn everything white. Back to Blender's own scale, so the file looks as it did in Blender.
    if (/blender/i.test(String((gltf.parser.json as { asset?: { generator?: string } }).asset?.generator ?? '')))
      gltf.scene.traverse((o) => { const l = o as THREE.Light; if (l.isLight) l.intensity /= 683 })
    if (!this.root) { this.root = new THREE.Group(); this.scene.add(this.root) }
    const piece = new THREE.Group(), lift = new THREE.Group()
    piece.userData.piece = key
    piece.userData.file = file // (what it was loaded from: parked, it serves any frame's piece of that file)
    lift.userData.lift = true
    piece.scale.setScalar(scale > 0 ? scale : 1)
    lift.add(gltf.scene)
    piece.add(lift)
    if (!park) this.root.add(piece)
    gltf.scene.traverse((o) => {
      o.userData.orig = { pos: o.position.toArray(), quat: o.quaternion.toArray(), scale: o.scale.toArray(), visible: o.visible }
      const m = o as THREE.Mesh
      if (m.isMesh && !m.geometry.attributes.normal) for (const x of mats(m)) (x as THREE.MeshStandardMaterial).flatShading = true
      if ((o as THREE.Light).isLight) o.userData.lightKey = `${key}:${this.pathOf(o)}`
    })
    piece.updateMatrixWorld(true)
    const b = new THREE.Box3().setFromObject(gltf.scene)
    if (!b.isEmpty()) {
      // a room or a building stands on its floor (found); a smaller thing (furniture: a tabletop looks like a floor
      // from above) on its lowest point
      const sz = b.getSize(new THREE.Vector3())
      const y = Math.max(sz.x, sz.z) < 4 ? b.min.y : this.findGround(gltf.scene, b, stepFor(b)).y
      lift.position.y = -y / piece.scale.y
    }
    if (park) this.pooled(file).push(piece)
    return piece
  }
  private pool = new Map<string, THREE.Object3D[]>() // set pieces out of the scene, still loaded, by their file
  private pooled(file: string) {
    let l = this.pool.get(file)
    if (!l) this.pool.set(file, (l = []))
    return l
  }
  /** Every set piece out of the scene but kept loaded, by its file, for the next frame's pieces (usePiece): going
   *  from frame to frame only places, shows and hides them. */
  parkPieces() {
    this.selected = null
    this.gizmo.detach()
    for (const p of [...(this.root?.children ?? [])]) {
      this.root!.remove(p)
      if (p.userData.file) this.pooled(p.userData.file).push(p)
      else disposeTree(p)
    }
    for (const s of this.segments) s.mat.dispose()
    this.segments = []
  }
  /** A parked piece of this file back in the scene as `key`, as the file has it (no edits, its lights and glows on);
   *  false when none is parked. */
  usePiece(key: string, file: string) {
    const p = this.pool.get(file)?.pop()
    if (!p) return false
    if (!this.root) { this.root = new THREE.Group(); this.scene.add(this.root) }
    this.root.add(p)
    p.userData.piece = key
    p.traverse((o) => {
      const orig = o.userData.orig
      if (orig) { o.position.fromArray(orig.pos); o.quaternion.fromArray(orig.quat); o.scale.fromArray(orig.scale); o.visible = orig.visible }
      const lk = o.userData.lightKey as string | undefined
      if (lk) o.userData.lightKey = `${key}${lk.slice(lk.indexOf(':'))}`
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      for (const x of mats(m) as THREE.MeshStandardMaterial[]) if (x.userData.glow && !x.userData.glow.on) { x.userData.glow.on = true; x.emissive.setHex(x.userData.glow.color) }
      if (m.userData.ownMats) mats(m).forEach((q, i) => { q.opacity = m.userData.baseOpacity[i] ?? 1; q.transparent = q.opacity < 1; q.needsUpdate = true })
    })
    p.traverse((o) => { if (o.userData.opacity != null) o.userData.opacity = 1 })
    return true
  }
  /** Whether a piece of this file is loaded (in the scene or parked). */
  hasFile(file: string) {
    return !!this.pool.get(file)?.length || !!this.root?.children.some((c) => c.userData.file === file)
  }
  /** A set piece's place: its floor at pos (m), turned by yaw (radians) about its own origin, then tilted. */
  placePiece(key: string, pos: V3, yaw: number, tilt?: [number, number]) {
    const p = this.piece(key)
    if (!p) return
    p.position.set(...pos)
    p.rotation.set(tilt?.[0] ?? 0, yaw, tilt?.[1] ?? 0, 'YXZ')
    this.draw()
  }
  piece(key: string) { return this.root?.children.find((c) => c.userData.piece === key) ?? null }
  /** The characters' and props' stand-ins (the camera tool), each at its place; the selected one stays selected. */
  setActors(list: { key: string; obj: THREE.Object3D; opacity?: number }[]) {
    const keep = this.selected?.userData.actor ? this.selected.userData.key as string : null
    if (keep !== null) this.select(null)
    for (const c of [...this.actors.children]) { this.actors.remove(c); disposeTree(c) }
    for (const { key, obj, opacity = 1 } of list) {
      obj.userData.actor = true
      obj.userData.key = key
      // (always shown, in 3D: part of the scene as the camera moves, hidden where a set is nearer; the frame's own
      // picture of it is drawn from the frame's camera)
      obj.traverse((o) => {
        if ((o as THREE.Mesh).material) for (const m of mats(o as THREE.Mesh)) { m.transparent = true; m.opacity = Math.min(m.opacity, 0.85) * opacity; m.depthWrite = false } // (its layer's opacity)
      })
      this.actors.add(obj)
    }
    if (keep !== null) this.selectKey(keep)
    this.draw()
  }
  /** The set piece or stand-in under a point of the view (css px): its key (its layer), or null. */
  pickKey(x: number, y: number) {
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2((x / this.size.w) * 2 - 1, -(y / this.size.h) * 2 + 1), this.camera)
    const hits = [...(this.root ? ray.intersectObject(this.root, true).filter((h) => isShown(h.object)) : []), ...ray.intersectObject(this.actors, true)]
      .filter((h) => (h.object as THREE.Mesh).isMesh) // (only surfaces: a line counts as hit up to a metre away, so a stand-in's outlines took clicks meant for its neighbour)
    hits.sort((a, b) => a.distance - b.distance)
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object
      while (o && keyOf(o) === null) o = o.parent
      if (o) return keyOf(o)
    }
    return null
  }
  /** What a click at a point of the view (css px) picks: a character's or prop's stand-in (its key), or one object of
   *  a set piece (its piece's key, its path in the piece's file, its name: the anvil, not the whole forge). What the
   *  near clip cuts away and hidden objects are passed through. Null: nothing there. */
  pickAt(px: number, py: number): { kind: 'actor'; key: string; name: string } | { kind: 'part'; key: string; path: string; name: string } | null {
    const cam = this.camera
    cam.updateMatrixWorld()
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion)
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2((px / this.size.w) * 2 - 1, -(py / this.size.h) * 2 + 1), cam)
    const hits = [...(this.root ? ray.intersectObject(this.root, true) : []), ...ray.intersectObject(this.actors, true)]
      .filter((h) => isShown(h.object) && (h.object as THREE.Mesh).isMesh && h.point.clone().sub(cam.position).dot(fwd) > cam.near)
      .sort((a, b) => a.distance - b.distance)
    const h = hits[0]
    if (!h) return null
    for (let a: THREE.Object3D | null = h.object; a; a = a.parent) if (a.parent === this.actors) return { kind: 'actor', key: a.userData.key as string, name: nameOf(a) }
    let p: THREE.Object3D | null = h.object
    while (p && typeof p.userData.piece !== 'string') p = p.parent
    if (!p) return null
    const m = movable(h.object, p.children[0])
    return { kind: 'part', key: p.userData.piece as string, path: this.pathOf(m), name: nameOf(m) }
  }
  /** One object of a set piece selected (the gizmo on it: it moves and turns on its own). False: it is not there. */
  selectPart(key: string, path: string) { return this.selectParts([{ key, path }]) }
  /** Objects of set pieces selected (Shift-click adds one): one gizmo at the middle of them all moves and turns them
   *  together. The first is the main one. False: none of them is there. */
  selectParts(list: { key: string; path: string }[]) {
    const os = list.flatMap((p) => {
      const lift = this.piece(p.key)?.children[0], o = lift ? byPathIn(lift, p.path) : null
      if (o) o.userData.part = { key: p.key, path: p.path }
      return o ? [o] : []
    }).filter((o, i, a) => a.indexOf(o) === i)
    if (!os.length) { if (this.selected?.userData.part) this.select(null); return false }
    const extra = os.slice(1)
    if (os[0] !== this.selected) { this.extra = extra; this.select(os[0]); return true }
    if (extra.length !== this.extra.length || extra.some((o, i) => o !== this.extra[i])) {
      this.extra = extra
      this.placeProxy(); this.updateBox(); this.draw(); this.onChange()
    }
    return true
  }
  /** What the gizmo moves: the selected one, and with it the other objects selected (Shift-click). */
  private group() { return this.selected ? [this.selected, ...(this.selected.userData.part ? this.extra : [])] : [] }
  private extra: THREE.Object3D[] = []
  private extraBoxes: THREE.Box3Helper[] = []
  private dragFroms: THREE.Matrix4[] = []
  /** The set piece or stand-in with this key selected (the gizmo on it), or none. */
  selectKey(key: string | null) {
    const o = key === null ? null : this.actors.children.find((c) => c.userData.key === key) ?? this.piece(key)
    if (o === this.selected) return
    this.select(o)
  }
  /** How far in front of the shot's camera a piece's middle is (m; null when it is not in front). */
  pieceDepth(key: string) {
    const p = this.piece(key)
    if (!p) return null
    p.updateMatrixWorld(true)
    const b = new THREE.Box3().setFromObject(p)
    if (b.isEmpty()) return null
    const pose = this.pose()
    const d = b.getCenter(new THREE.Vector3()).sub(pose.position).dot(new THREE.Vector3(0, 0, -1).applyQuaternion(pose.quaternion))
    return d > 0.1 ? d : null
  }
  /** The file's own scene inside a piece. */
  private fileOf(piece: THREE.Object3D | null | undefined) { return piece?.children[0]?.children[0] ?? null }
  clearPieces() {
    if (this.root) { this.scene.remove(this.root); disposeTree(this.root) }
    for (const l of this.pool.values()) l.forEach(disposeTree)
    this.pool.clear()
    this.root = null
    for (const s of this.segments) s.mat.dispose()
    this.segments = []
    this.selected = null
    this.gizmo.detach()
  }
  /** After pieces were added, moved or hidden: the bounds, the floor and the objects for fills. */
  refresh() {
    if (!this.root) return
    this.root.updateMatrixWorld(true)
    this.bounds = new THREE.Box3().setFromObject(this.root)
    if (this.bounds.isEmpty()) this.bounds.set(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1))
    this.gridStep = stepFor(this.bounds)
    const g = this.findGround(this.root, this.bounds, this.gridStep)
    this.groundY = g.y; this.groundLo = g.lo; this.groundHi = g.hi
    this.makeSegments()
    this.draw()
  }
  /** A piece's object edits and lights (paths as in its own file; light keys as stored). */
  applyPieceEdits(key: string, edits: SceneEdits, lights?: Record<string, boolean>) {
    const lift = this.piece(key)?.children[0]
    if (!lift) return
    for (const [path, e] of Object.entries(edits)) {
      const o = byPathIn(lift, path)
      if (!o) continue
      if (e.hidden != null) o.visible = !e.hidden
      if (e.pos) o.position.fromArray(e.pos)
      if (e.quat) o.quaternion.fromArray(e.quat)
      if (e.scale) o.scale.fromArray(e.scale)
      if (e.opacity != null) this.setOpacity(o, e.opacity)
    }
    for (const [k, on] of Object.entries(lights ?? {})) {
      if (k.startsWith('glow:') || k.startsWith('studio-')) { this.setLight(k, on); continue }
      this.setLight(`${key}${k.slice(k.indexOf(':'))}`, on)
    }
    this.draw()
  }
  /** A piece's object edits afresh: every object back as its file has it, then these (an unhide or an undo shows). */
  setPieceEdits(key: string, edits: SceneEdits) {
    const lift = this.piece(key)?.children[0]
    if (!lift) return
    lift.traverse((o) => {
      const orig = o.userData.orig
      if (!orig || (o as THREE.Light).isLight) return
      o.position.fromArray(orig.pos); o.quaternion.fromArray(orig.quat); o.scale.fromArray(orig.scale); o.visible = orig.visible
      if (o.userData.opacity != null && o.userData.opacity !== 1) this.setOpacity(o, 1)
    })
    this.applyPieceEdits(key, edits)
  }
  /** The set piece's object (the mesh the file made) under a point of the view (css px): its piece's key, its path as
   *  in the piece's file, its name. What the near clip cuts away is not counted. Null: none there. */
  objectAt(px: number, py: number): { key: string; path: string; name: string } | null {
    if (!this.root) return null
    const cam = this.camera
    cam.updateMatrixWorld()
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion)
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2((px / this.size.w) * 2 - 1, -(py / this.size.h) * 2 + 1), cam)
    const hit = ray.intersectObject(this.root, true)
      .filter((h) => isShown(h.object) && (h.object as THREE.Mesh).isMesh && h.point.clone().sub(cam.position).dot(fwd) > cam.near)
      .sort((a, b) => a.distance - b.distance)[0]
    if (!hit) return null
    let p: THREE.Object3D | null = hit.object
    while (p && typeof p.userData.piece !== 'string') p = p.parent
    if (!p) return null
    return { key: p.userData.piece as string, path: this.pathOf(hit.object), name: nameOf(hit.object) }
  }
  /** An object of a set piece by its path (as in the piece's file): its name, or null when it is not there. */
  objectName(key: string, path: string) {
    const lift = this.piece(key)?.children[0]
    const o = lift ? byPathIn(lift, path) : null
    return o ? nameOf(o) : null
  }
  /** A piece's edits, its paths as in its own file. */
  pieceEdits(key: string): SceneEdits {
    const lift = this.piece(key)?.children[0]
    if (!lift) return {}
    return this.editsUnder(lift)
  }

  /** The floor: looking straight down over the model, the lowest surface facing up under each spot (a floor's base,
   *  under the ceiling and the furniture), and the top of whatever lies right on it (paving stones, boards, a rug).
   *  The grid is drawn on every surface between the lowest and highest of those tops; the model's bottom when nothing
   *  faces up. */
  private findGround(obj: THREE.Object3D, b: THREE.Box3, step: number) {
    obj.updateMatrixWorld(true)
    // What a 15 × 15 grid of rays straight down would hit facing up, found in one pass over the triangles (each into
    // the grid spots under it) instead of every ray against every triangle: a big set took seconds that way.
    const N = 15, cells: number[][] = Array.from({ length: N * N }, () => [])
    const sx = (b.max.x - b.min.x) / N, sz = (b.max.z - b.min.z) / N
    const gx = (i: number) => b.min.x + (i + 0.5) * sx, gz = (j: number) => b.min.z + (j + 0.5) * sz
    const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), nn = new THREE.Vector3()
    const world = new THREE.Matrix4(), inst = new THREE.Matrix4()
    const tri = (a: THREE.Vector3, bb: THREE.Vector3, c: THREE.Vector3) => {
      nn.crossVectors(e1.subVectors(bb, a), e2.subVectors(c, a))
      const len = nn.length()
      if (len < 1e-12 || nn.y / len <= 0.7) return // (facing up only, as the rays counted)
      const i0 = Math.max(0, Math.ceil((Math.min(a.x, bb.x, c.x) - b.min.x) / sx - 0.5)), i1 = Math.min(N - 1, Math.floor((Math.max(a.x, bb.x, c.x) - b.min.x) / sx - 0.5))
      const j0 = Math.max(0, Math.ceil((Math.min(a.z, bb.z, c.z) - b.min.z) / sz - 0.5)), j1 = Math.min(N - 1, Math.floor((Math.max(a.z, bb.z, c.z) - b.min.z) / sz - 0.5))
      if (i0 > i1 || j0 > j1) return
      const d = (bb.z - c.z) * (a.x - c.x) + (c.x - bb.x) * (a.z - c.z)
      if (Math.abs(d) < 1e-15) return
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const x = gx(i), z = gz(j)
        const u = ((bb.z - c.z) * (x - c.x) + (c.x - bb.x) * (z - c.z)) / d
        const v = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / d
        if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue
        cells[i * N + j].push(u * a.y + v * bb.y + (1 - u - v) * c.y)
      }
    }
    obj.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh || !isShown(m)) return
      const pos = m.geometry.attributes.position as THREE.BufferAttribute | undefined
      if (!pos) return
      const idx = m.geometry.index, count = idx ? idx.count : pos.count
      const im = (m as THREE.InstancedMesh).isInstancedMesh ? m as THREE.InstancedMesh : null
      for (let k = 0; k < (im ? im.count : 1); k++) {
        world.copy(m.matrixWorld)
        if (im) world.multiply((im.getMatrixAt(k, inst), inst))
        for (let t = 0; t + 2 < count; t += 3) {
          const ia = idx ? idx.getX(t) : t, ib = idx ? idx.getX(t + 1) : t + 1, ic = idx ? idx.getX(t + 2) : t + 2
          A.fromBufferAttribute(pos, ia).applyMatrix4(world)
          B.fromBufferAttribute(pos, ib).applyMatrix4(world)
          C.fromBufferAttribute(pos, ic).applyMatrix4(world)
          tri(A, B, C)
        }
      }
    })
    const spots = cells.filter((u) => u.length)
    if (!spots.length) return { y: b.min.y, lo: b.min.y, hi: b.min.y }
    const pick = (a: number[], f: number) => a[Math.min(a.length - 1, Math.floor(a.length * f))]
    const base = pick(spots.map((u) => Math.min(...u)).sort((p, q) => p - q), 0.5)
    const lie = Math.max(step * 0.3, b.getSize(new THREE.Vector3()).y * 0.03) // (how high what lies on it can be)
    const tops = spots.map((u) => Math.max(...u.filter((y) => y <= base + lie), -Infinity)).filter((y) => y > -Infinity)
    tops.sort((p, q) => p - q)
    return { y: pick(tops, 0.5), lo: Math.min(base, pick(tops, 0.1)), hi: pick(tops, 0.9) }
  }

  /** The objects that get one fill each: each piece's file's top-level nodes (inside its single top group, if that is
   *  all there is). Their tones are set for each frame by distance (see setTones). */
  private makeSegments() {
    for (const s of this.segments) s.mat.dispose()
    this.segments = []
    let i = 0
    for (const piece of this.root?.children ?? []) {
      let top = this.fileOf(piece)
      if (!top) continue
      while (top.children.length === 1 && top.children[0].children.length && !(top.children[0] as THREE.Mesh).isMesh) top = top.children[0]
      for (const node of top.children) {
        const tone = DEFAULT_STYLE.toneHi / 100, id = i++
        const mat = new THREE.ShaderMaterial({ vertexShader: FILL_VERT, fragmentShader: FILL_FRAG, side: THREE.DoubleSide,
          uniforms: { tone: { value: tone }, grad: { value: 0 }, small: { value: 0 }, id: { value: ((id % 250) + 1) / 255 }, ...this.fillLights } })
        node.traverse((o) => { o.userData.segment = id })
        this.segments.push({ id, node, tone, mat })
      }
    }
  }

  /** A three-quarter view from slightly above with the whole file (or the picked object) in the shot. */
  home(obj?: THREE.Object3D | null) {
    const b = obj ? new THREE.Box3().setFromObject(obj) : this.bounds
    const sphere = b.getBoundingSphere(new THREE.Sphere())
    const v = d2r(vfovFor(this.lens * this.moves.zoom, this.aspect))
    const fit = Math.min(v, 2 * Math.atan(Math.tan(v / 2) * this.aspect))
    this.rig = { yaw: obj ? this.rig.yaw : 0.65, pitch: obj ? this.rig.pitch : 0.3,
      dist: Math.max(0.05, (sphere.radius * 1.1) / Math.sin(fit / 2)), target: sphere.center.clone() }
    this.moves = { ...this.moves, pan: 0, tilt: 0, dolly: 0, truck: 0, pedestal: 0 }
    this.draw()
    this.onChange()
  }

  rigJson(): CamRig { return rigOf(this.rig) }
  /** The floor's height (m): where characters stand. */
  floorY() { return this.groundY }
  setRig(r: CamRig) { this.rig = { yaw: r.yaw, pitch: r.pitch, dist: r.dist, target: new THREE.Vector3(...r.target) }; this.clearFocus(); this.draw() }
  /** The shot's camera in the world: position, rotation, vertical fov at the frame's shape. */
  pose(): ShotPose { return this.shotPose && this.throughShot ? this.shotPose : cameraPose(this.rigJson(), this.moves, this.lens, this.aspect) }

  private arm: number | null = null // (the crane's arm last found: kept while nothing is in the middle of the frame)
  // what Arc and Crane circle when one was clicked (instead of what is in the middle of the frame): the spot clicked,
  // and the piece it is on, outlined
  private focus: { at: THREE.Vector3; local: THREE.Vector3; obj: THREE.Object3D; name: string } | null = null
  private focusBox = new THREE.Box3Helper(new THREE.Box3(), 0xffb020)
  private focusDot = focusSprite()
  /** Arc and Crane circle the spot on what is under this point of the view (css px; the near clip and hidden pieces
   *  are passed through): its name, or null (nothing there: they circle the middle of the frame again). */
  focusAt(px: number, py: number): string | null {
    const cam = this.camera
    cam.updateMatrixWorld()
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion)
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2((px / this.size.w) * 2 - 1, -(py / this.size.h) * 2 + 1), cam)
    const hits = [...(this.root ? ray.intersectObject(this.root, true) : []), ...ray.intersectObject(this.actors, true)]
      .filter((h) => isShown(h.object) && (h.object as THREE.Mesh).isMesh && h.point.clone().sub(cam.position).dot(fwd) > cam.near)
      .sort((a, b) => a.distance - b.distance)
    const h = hits[0]
    if (!h) { this.clearFocus(); this.draw(); return null }
    let o: THREE.Object3D | null = h.object, name = nameOf(h.object)
    for (; o; o = o.parent) if (o.parent === this.actors) { if (o.name) name = nameOf(o); break } // (a stand-in: its own name)
    h.object.updateWorldMatrix(true, false)
    this.focus = { at: h.point.clone(), local: h.object.worldToLocal(h.point.clone()), obj: h.object, name }
    this.orbitMemo = null
    this.draw()
    return name
  }
  /** The focus where its object is now (it may have been moved since it was clicked). */
  private focusFollow() {
    const f = this.focus
    if (!f) return
    f.obj.updateWorldMatrix(true, false)
    f.at.copy(f.obj.localToWorld(f.local.clone()))
  }
  /** Back to circling what is in the middle of the frame. */
  clearFocus() { this.focus = null; this.orbitMemo = null; this.focusBox.visible = this.focusDot.visible = false }
  /** The focus in the overlay: the piece's box and the spot (or nothing, when it has gone or been hidden). */
  private showFocus() {
    const f = this.focus
    if (f && !(isShown(f.obj) && inScene(f.obj))) this.clearFocus()
    this.focusBox.visible = this.focusDot.visible = !!this.focus
    if (!this.focus) return
    this.focusFollow()
    this.focusBox.box.setFromObject(this.focus.obj)
    this.focusDot.position.copy(this.focus.at)
  }
  private orbitMemo: { key: string; t: number; o: { at: THREE.Vector3; dist: number; kept: boolean } } | null = null
  /** What Arc and Crane circle: what is in the middle of the frame, the first surface drawn there straight along the
   *  view (a set's, a character's or a prop's; what the near clip cuts away and hidden pieces are not drawn, so not
   *  counted); else the floor ahead; else the arm it had (kept). `dist`: the crane's arm, from the camera. */
  orbitPoint(): { at: THREE.Vector3; dist: number; kept: boolean; name?: string } {
    const p = cameraPose(this.rigJson(), this.moves, this.lens, this.aspect)
    if (this.focus && isShown(this.focus.obj) && inScene(this.focus.obj)) {
      this.focusFollow()
      return { at: this.focus.at.clone(), dist: p.position.distanceTo(this.focus.at), kept: false, name: this.focus.name }
    }
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(p.quaternion)
    const key = [...p.position.toArray(), ...p.quaternion.toArray(), this.clip.near ?? -1].map((v) => v.toFixed(5)).join()
    const now = performance.now() // (the same view: the same answer, for a moment; a piece hidden or moved since shows soon after)
    if (this.orbitMemo && this.orbitMemo.key === key && now - this.orbitMemo.t < 400) return this.orbitMemo.o
    const near = this.clip.near && this.clip.near > 0 ? this.clip.near : this.autoClip(p.position).near
    const ray = new THREE.Raycaster(p.position.clone(), fwd.clone())
    let d = Infinity
    for (const t of [this.root, this.actors]) {
      if (!t) continue
      t.updateMatrixWorld(true)
      for (const h of ray.intersectObject(t, true)) {
        if (h.distance > near && h.distance < d && (h.object as THREE.Mesh).isMesh && isShown(h.object)) d = h.distance
      }
    }
    if (d === Infinity && fwd.y < -1e-3) { // (looking down at open floor: the spot on it)
      const t = (this.groundY - p.position.y) / fwd.y
      if (t > near) d = t
    }
    const kept = d === Infinity
    if (kept) d = this.arm ?? Math.max(0.5, this.rig.dist - this.moves.dolly)
    else this.arm = d
    const o = { at: p.position.clone().addScaledVector(fwd, d), dist: d, kept }
    this.orbitMemo = { key, t: now, o }
    return o
  }
  /** What Maya's or Blender's tumble circles: the spot clicked for Arc / Crane, else the middle of what is picked (the
   *  outlined objects, a set piece, a stand-in), else what is in the middle of the frame. */
  tumblePoint(): THREE.Vector3 {
    if (this.focus && isShown(this.focus.obj) && inScene(this.focus.obj)) return this.orbitPoint().at
    const b = new THREE.Box3()
    for (const g of this.group()) if (isShown(g) && inScene(g)) b.expandByObject(g)
    return b.isEmpty() ? this.orbitPoint().at : b.getCenter(new THREE.Vector3())
  }
  /** Arc (sideways) and crane (up or down) by these degrees around `at`: the whole camera turns around it, so what is
   *  there stays where it is in the frame. The moves keep their totals (the frame's move names); the rig's target moves
   *  so that they give this camera. The view never goes steeper than about 85°. */
  orbitBy(da: number, dc: number, at: THREE.Vector3) {
    const m = this.moves, r = this.rig, LIM = 1.48
    const pitch0 = r.pitch + d2r(m.crane)
    if (dc > 0) dc = Math.min(dc, Math.max(0, THREE.MathUtils.radToDeg(LIM - pitch0)))
    if (dc < 0) dc = Math.max(dc, Math.min(0, THREE.MathUtils.radToDeg(-LIM - pitch0)))
    if (!da && !dc) return
    const pos = cameraPose(this.rigJson(), m, this.lens, this.aspect).position
    const arc = ((m.arc + da + 540) % 360) - 180, crane = m.crane + dc
    const yaw = r.yaw + d2r(arc), pitch = r.pitch + d2r(crane)
    const ey = yaw - d2r(m.pan) // (the view's heading: the crane turns about its level right-hand axis)
    const rel = pos.clone().sub(at)
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), d2r(da))
      .applyAxisAngle(new THREE.Vector3(Math.cos(ey), 0, -Math.sin(ey)), -d2r(dc))
    const dir = new THREE.Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw))
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
    r.target = at.clone().add(rel).addScaledVector(dir, -(r.dist - m.dolly)).addScaledVector(right, -m.truck).add(new THREE.Vector3(0, -m.pedestal, 0))
    this.moves = { ...m, arc, crane }
    this.orbitMemo = null
    this.draw()
  }

  setSize(w: number, h: number) {
    this.size = { w: Math.max(1, w), h: Math.max(1, h) }
    this.renderer.setSize(this.size.w, this.size.h, false)
    const pr = this.renderer.getPixelRatio()
    this.rt.setSize(Math.round(this.size.w * pr), Math.round(this.size.h * pr))
    this.rt.depthTexture!.image.width = Math.round(this.size.w * pr)
    this.rt.depthTexture!.image.height = Math.round(this.size.h * pr)
    this.fillRt.setSize(Math.round(this.size.w * pr), Math.round(this.size.h * pr))
    this.zRt.setSize(Math.round(this.size.w * pr), Math.round(this.size.h * pr))
    this.draw()
  }

  /** The shot inside the view (css px): the frame's shape, as big as fits with a margin around it. */
  border() {
    const { w, h } = this.size
    if (this.fill) return { x: 0, y: 0, w, h }
    const m = Math.max(16, Math.min(w, h) * 0.06)
    const bw = Math.min(w - 2 * m, (h - 2 * m) * this.aspect), bh = bw / this.aspect
    return { x: (w - bw) / 2, y: (h - bh) / 2, w: bw, h: bh }
  }

  /** Point `cam` along the shot; `outer` is how much taller than the shot the picture is (the view's context). */
  private place(cam: THREE.PerspectiveCamera, aspect: number, outer = 1) {
    const p = this.pose()
    cam.position.copy(p.position)
    cam.quaternion.copy(p.quaternion)
    cam.fov = (2 * Math.atan(Math.tan(d2r(p.vfov) / 2) * outer) * 180) / Math.PI
    cam.aspect = aspect
    const auto = this.autoClip(cam.position)
    cam.near = auto.near
    cam.far = auto.far
    if (this.clip.near && this.clip.near > 0) cam.near = this.clip.near
    if (this.clip.far && this.clip.far > cam.near) cam.far = this.clip.far
    else if (cam.far <= cam.near) cam.far = cam.near * 1000
    cam.updateProjectionMatrix()
  }

  /** The clipping planes the view picks itself (m from the camera), for the camera here (or at its shot). */
  autoClip(at?: THREE.Vector3) {
    const pos = at ?? this.pose().position
    const size = this.bounds.getSize(new THREE.Vector3()).length() || 1
    const toCentre = pos.distanceTo(this.bounds.getCenter(new THREE.Vector3()))
    // (not too small inside the model: the far walls need the depth's precision, for edges and to tell them from paper)
    const near = Math.max(size / 3000, 0.005, Math.min(this.rig.dist / 200, (toCentre - size) / 2))
    return { near, far: Math.max(near * 1000, toCentre + size * 2) }
  }

  /** A near clip (m along the view) that just clears what is under a point of the view (css px): the surface there and
   *  its back (a wall's thickness), measured at the point and at a ring of points around it, stopping short of what
   *  lies behind (the furniture). Surfaces nearer than the clip now are not seen, so not counted. Null: nothing there. */
  nearPast(px: number, py: number) {
    if (!this.root) return null
    const cam = this.camera
    cam.updateMatrixWorld()
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion), eye = cam.position
    const ray = new THREE.Raycaster()
    const sides: [THREE.Material, THREE.Side][] = [] // (both faces hit for now: a wall's back faces away from the camera)
    this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) for (const x of mats(m)) { sides.push([x, x.side]); x.side = THREE.DoubleSide } })
    let exit = -Infinity, next = Infinity
    try {
      const r = 10, k = r * 0.7
      for (const [dx, dy] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [k, k], [-k, k], [k, -k], [-k, -k]]) {
        ray.setFromCamera(new THREE.Vector2(((px + dx) / this.size.w) * 2 - 1, -((py + dy) / this.size.h) * 2 + 1), cam)
        const hits = ray.intersectObject(this.root, true)
          .filter((h) => isShown(h.object) && (h.object as THREE.Mesh).isMesh)
          .map((h) => ({ d: h.point.clone().sub(eye).dot(fwd),
            away: !!h.face && h.face.normal.clone().transformDirection(h.object.matrixWorld).dot(ray.ray.direction) > 0 }))
          .filter((h) => h.d > cam.near)
          .sort((a, b) => a.d - b.d)
        if (!hits.length) continue
        // the surface hit and, if it faces the camera and the next one faces away, its back (the wall's other side)
        const i = !hits[0].away && hits[1]?.away ? 1 : 0
        exit = Math.max(exit, hits[i].d)
        const after = hits.find((h, j) => j > i && h.d > hits[i].d + 1e-3)
        if (after) next = Math.min(next, after.d)
      }
    } finally { for (const [m, s] of sides) m.side = s }
    if (exit === -Infinity) return null
    return exit + Math.min(0.05, Math.max(0.002, (next < Infinity ? next - exit : 0.1) / 2))
  }

  /** Redraw on the next animation frame. */
  draw() {
    if (this.queued) return
    this.queued = requestAnimationFrame(() => { this.queued = 0; this.render() })
  }

  /** The fill pass: each object drawn in its tone (big ones graded: lighter toward the lights that are on), its id in green. */
  private fills(target: THREE.WebGLRenderTarget, cam: THREE.PerspectiveCamera) {
    const r = this.renderer
    r.setRenderTarget(target)
    r.setClearColor(0x000000, 0)
    r.clear()
    if (!this.root || !this.style.board) return
    this.gatherFillLights(cam)
    this.fillLights.gradK.value = strength(this.style.gradient, BASELINE.gradient) / 100
    this.setTones(cam)
    const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = []
    this.root.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh || o.userData.segment == null) return
      swapped.push([m, m.material])
      m.material = this.segments[o.userData.segment].mat
    })
    r.render(this.scene, cam)
    for (const [m, mat] of swapped) m.material = mat
    // the surfaces' directions (for creases), at the same size
    if (this.normRt.width !== target.width || this.normRt.height !== target.height) this.normRt.setSize(target.width, target.height)
    r.setRenderTarget(this.normRt)
    r.clear()
    this.scene.overrideMaterial = this.normMat
    r.render(this.scene, cam)
    this.scene.overrideMaterial = null
  }

  /** Each object's fill grey, from how far it is from the camera: the floor and the farthest things (the walls) the
   *  lightest, things nearer the camera a step or more darker, within the style's tone range. The steps split the
   *  range of distances of what is in the shot (from its middle, so a stray far or near piece doesn't stretch them).
   *  Objects bigger than GRADIENT_SIZE across are graded by the lights; smaller ones stay flat. Objects smaller on
   *  screen than the detail allows get no lines, and if they lie on the floor (pebbles) the floor's grey. */
  private setTones(cam: THREE.PerspectiveCamera) {
    const greys = toneSteps(Math.min(this.style.toneLo, this.style.toneHi), Math.max(this.style.toneLo, this.style.toneHi))
    const at = cam.getWorldPosition(new THREE.Vector3()), size = new THREE.Vector3()
    const detail = strength(this.style.detail, BASELINE.detail) / 100
    const minPx = 60 * Math.pow(1 - detail, 1.5) // (px of a 720-high frame)
    const pxPerM = 720 / (2 * Math.tan(d2r(cam.fov) / 2)) // (at 1 m away)
    const lying = this.groundHi + Math.max(0.15, this.gridStep * 0.15)
    cam.updateMatrixWorld()
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
    const box = new THREE.Box3(), c = new THREE.Vector3(), seen: { s: View3D['segments'][number]; d: number }[] = []
    const floorTop = this.groundHi + Math.max(0.02, this.gridStep * 0.05)
    for (const s of this.segments) {
      box.setFromObject(s.node)
      box.getSize(size)
      s.mat.uniforms.grad.value = !box.isEmpty() && Math.max(size.x, size.y, size.z) > GRADIENT_SIZE ? 1 : 0
      const across = size.length(), dist = box.isEmpty() ? 1 : Math.max(across / 2, box.getCenter(c).distanceTo(at))
      const small = !box.isEmpty() && (across / dist) * pxPerM < minPx
      s.mat.uniforms.small.value = small ? 1 : 0
      if (box.isEmpty() || box.max.y <= floorTop || (small && box.max.y <= lying)) { this.setTone(s, greys[greys.length - 1]); continue } // the floor
      const d = Math.log(Math.max(1e-3, dist))
      if (frustum.intersectsBox(box)) seen.push({ s, d })
      else this.setTone(s, greys[greys.length - 1])
    }
    if (!seen.length) return
    const ds = seen.map((x) => x.d).sort((p, q) => p - q)
    const lo = ds[Math.floor(ds.length * 0.1)], hi = ds[Math.min(ds.length - 1, Math.floor(ds.length * 0.9))]
    for (const { s, d } of seen) {
      const k = hi > lo ? Math.min(greys.length - 1, Math.max(0, Math.floor(((d - lo) / (hi - lo)) * greys.length))) : greys.length - 1
      this.setTone(s, greys[k])
    }
  }
  private setTone(s: (typeof this.segments)[number], tone: number) { s.tone = tone; s.mat.uniforms.tone.value = tone }

  /** The lights that are on, for the gradient fills: the studio's sky and head lights, and the file's point and spot
   *  lights (the strongest few where they reach the camera's surroundings, as their brightness falls off). */
  private gatherFillLights(cam: THREE.PerspectiveCamera) {
    const f = this.fillLights, at = cam.getWorldPosition(new THREE.Vector3())
    f.sky.value = isShown(this.sky) ? this.sky.intensity / 1.4 : 0
    f.head.value = isShown(this.head) ? this.head.intensity / 1.6 : 0
    ;(f.headDir.value as THREE.Vector3).copy(this.head.position).normalize().transformDirection(this.head.parent?.matrixWorld ?? cam.matrixWorld)
    const found: { p: THREE.Vector3; i: number; rank: number }[] = []
    this.root?.traverse((o) => {
      const l = o as THREE.PointLight
      if (!(l.isPointLight || (l as unknown as THREE.SpotLight).isSpotLight) || !isShown(l) || l.intensity <= 0) return
      const p = l.getWorldPosition(new THREE.Vector3())
      const i = l.intensity * (0.299 * l.color.r + 0.587 * l.color.g + 0.114 * l.color.b)
      found.push({ p, i, rank: i / Math.max(1, p.distanceToSquared(at)) })
    })
    found.sort((a, b) => b.rank - a.rank)
    const use = found.slice(0, MAX_FILL_LIGHTS)
    use.forEach((x, k) => { (f.lp.value[k] as THREE.Vector3).copy(x.p); f.li.value[k] = x.i })
    f.ln.value = use.length
  }

  private styled(target: THREE.WebGLRenderTarget, fill: THREE.WebGLRenderTarget, out: THREE.WebGLRenderTarget | null, cam: THREE.PerspectiveCamera) {
    const r = this.renderer
    this.fills(fill, cam)
    r.setRenderTarget(target)
    r.setClearColor(0xffffff, 0)
    r.clear()
    r.render(this.scene, cam)
    const u = this.quad.material.uniforms, s = this.style
    u.tColor.value = target.texture
    u.tDepth.value = target.depthTexture
    u.tFill.value = fill.texture
    u.texel.value.set(1 / target.width, 1 / target.height)
    u.near.value = cam.near
    u.far.value = cam.far
    u.board.value = s.board ? 1 : 0
    u.tNorm.value = this.normRt.texture
    u.edges.value = strength(s.edges, BASELINE.edges) / 100
    u.edgeTone.value = strength(s.edgeTone, BASELINE.edgeTone) / 100
    u.edgeWidth.value = Math.max(0.25, strength(s.edgeWidth, BASELINE.edgeWidth) / 50)
    u.edgeVary.value = (strength(s.edgeVary, BASELINE.edgeVary) / 100) * 1.2
    u.detail.value = strength(s.detail, BASELINE.detail) / 100
    u.fills.value = strength(s.fills, BASELINE.fills)
    u.grid.value = strength(s.grid, BASELINE.grid)
    u.gridThrough.value = s.gridThrough ? 1 : 0
    u.bleed.value = strength(s.bleed, BASELINE.bleed)
    u.groundLo.value = this.groundLo
    u.groundHi.value = this.groundHi
    u.exposure.value = Math.pow(2, s.exposure ?? 0)
    u.gridStep.value = this.gridStep
    u.groundY.value = this.groundY
    ;(u.projInv.value as THREE.Matrix4).copy(cam.projectionMatrixInverse)
    ;(u.camWorld.value as THREE.Matrix4).copy(cam.matrixWorld)
    u.focus.value = Math.max(cam.near * 2, this.rig.dist - this.moves.dolly)
    ;(u.paper.value as THREE.Color).set(s.board ? 0xffffff : 0xe9ebee)
    r.setRenderTarget(out)
    r.render(this.quadScene, this.quadCam)
    r.setRenderTarget(null)
  }

  render() {
    if (this.selected?.userData.part && !this.dragging) this.placeProxy() // (moved since: an undo, another view)
    this.place(this.camera, this.size.w / this.size.h, this.size.h / this.border().h)
    this.camera.add(this.head)
    this.camera.updateMatrixWorld()
    this.styled(this.rt, this.fillRt, null, this.camera)
    const r = this.renderer
    r.autoClear = false
    const stands = this.layers.some((m) => m.visible && m.userData.stands)
    if (this.layers.length) this.drawLayers()
    if (!stands && this.actors.children.length) { // the scene's depth (the floor left out), so the sets hide the stand-ins behind them
      r.clearDepth()
      this.floorless.uniforms.floorTop.value = this.groundHi + Math.max(0.05, this.gridStep * 0.05)
      this.scene.overrideMaterial = this.floorless
      r.render(this.scene, this.camera)
      this.scene.overrideMaterial = null
    }
    if (this.xray && !stands && this.actors.children.length) this.drawGhosts()
    this.placeShotRig()
    this.showFocus()
    r.render(this.overlay, this.camera)
    r.autoClear = true
    this.onRendered()
  }
  /** The stand-ins' parts behind the sets (the scene's depth is in the buffer: farther than it), as a tint. */
  private drawGhosts() {
    const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [], hid: THREE.Object3D[] = []
    this.actors.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.isMesh) { swapped.push([m, m.material]); m.material = this.ghost }
      else if (o !== this.actors && o.visible && !o.children.length) { hid.push(o); o.visible = false } // (its lines: not ghosted)
    })
    this.renderer.render(this.actors, this.camera)
    for (const [m, mat] of swapped) m.material = mat
    for (const o of hid) o.visible = true
  }

  /** The shot at w × h (the frame's size), in its look (grid included), without the gizmo or the selection box. */
  capture(w: number, h: number): HTMLCanvasElement {
    const cam = new THREE.PerspectiveCamera()
    this.place(cam, w / h)
    cam.add(this.head) // (the head light follows whichever camera renders)
    cam.updateMatrixWorld()
    // (b stays a plain target: the look pass writes display values, as on screen. An sRGB target would gamma-encode
    // them again on write, and the captured scene layer came out much lighter than the live view)
    const a = makeTarget(w, h), f = new THREE.WebGLRenderTarget(w, h), b = new THREE.WebGLRenderTarget(w, h)
    this.styled(a, f, b, cam)
    const px = new Uint8Array(w * h * 4)
    this.renderer.readRenderTargetPixels(b, 0, 0, w, h, px)
    a.dispose(); f.dispose(); b.dispose()
    this.camera.add(this.head)
    const out = document.createElement('canvas')
    out.width = w
    out.height = h
    const img = new ImageData(w, h)
    for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4) // (GL rows are bottom-up)
    out.getContext('2d')!.putImageData(img, 0, 0)
    this.draw()
    return out
  }

  /** The shot (as capture) and how far its scene is at each pixel: m along the view, Infinity where nothing is or on
   *  the floor. Each object's outline (a line drawn a little outside it) counts as that object's distance. */
  /** The frame's drawn layers (frame-size pictures, bottom first) over the shot: each hidden, as the view moves, where
   *  the scene is nearer than its depth (none: in front of everything). frameH: the frame's height in px. */
  setLayers(list: LiveLayer[], frameH: number) {
    for (const m of this.layers) {
      m.material.uniforms.tLayer.value.dispose()
      m.material.dispose()
      m.geometry.dispose()
    }
    this.layers = []
    this.frameH = frameH
    for (const l of list) {
      if ('card' in l) {
        const { corners, src } = l.card
        const tex = new THREE.CanvasTexture(src)
        tex.colorSpace = THREE.SRGBColorSpace
        tex.flipY = false // (picture uv: 0 at the top)
        tex.anisotropy = 4
        const g = new THREE.BufferGeometry() // (a flat card: the GPU's perspective-correct uv maps the picture exactly)
        g.setAttribute('position', new THREE.Float32BufferAttribute(corners.flat(), 3))
        g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2))
        g.setIndex([0, 3, 1, 1, 3, 2])
        const mat = new THREE.ShaderMaterial({ vertexShader: CARD_VERT, fragmentShader: CARD_FRAG, transparent: true, depthTest: !l.front,
          depthWrite: false, side: THREE.DoubleSide, uniforms: { tLayer: { value: tex }, opacity: { value: l.opacity } } })
        const m = new THREE.Mesh(g, mat)
        m.frustumCulled = false
        m.userData.stands = true
        m.userData.opacity = l.opacity
        this.layers.push(m)
        continue
      }
      const tex = new THREE.CanvasTexture(l.canvas)
      tex.colorSpace = THREE.SRGBColorSpace
      const mat = new THREE.ShaderMaterial({ vertexShader: LAYER_VERT, fragmentShader: LAYER_FRAG, transparent: true, depthTest: false, depthWrite: false,
        uniforms: { tLayer: { value: tex }, tZ: { value: this.zRt.texture }, texel: { value: new THREE.Vector2() }, rad: { value: 1 },
          inv: { value: l.depth && l.depth > 0 ? 1 / l.depth : 1e9 }, opacity: { value: l.opacity } } })
      this.layers.push(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat))
    }
    this.draw()
  }
  /** The layers over the view, bottom first: the pinned ones by the scene's distances (this frame's), the standing
   *  ones by its depth (the floor left out), each turned to face the camera. */
  private drawLayers() {
    const r = this.renderer, b = this.border(), { w, h } = this.size
    const floorTop = this.groundHi + Math.max(0.05, this.gridStep * 0.05)
    const pinned = this.layers.some((m) => !m.userData.stands), stands = this.layers.some((m) => m.userData.stands)
    if (pinned) { // the scene's distances from this camera, this frame
      this.zMat.uniforms.floorTop.value = floorTop
      r.setRenderTarget(this.zRt)
      r.setClearColor(0x000000, 0)
      r.clear()
      this.scene.overrideMaterial = this.zMat
      r.render(this.scene, this.camera)
      this.scene.overrideMaterial = null
      r.setRenderTarget(null)
    }
    if (stands) { // the scene's depth, for the cards
      r.clearDepth()
      this.floorless.uniforms.floorTop.value = floorTop
      this.scene.overrideMaterial = this.floorless
      r.render(this.scene, this.camera)
      this.scene.overrideMaterial = null
    }
    const pr = r.getPixelRatio()
    const rad = Math.max(1, (b.h * pr / 720) * 1.5 * Math.max(0.5, strength(this.style.edgeWidth, BASELINE.edgeWidth) / 50))
    for (const m of this.layers) {
      if (!m.visible) continue
      if (m.userData.stands) {
        r.render(m, this.camera)
        continue
      }
      m.position.set(((b.x + b.w / 2) / w) * 2 - 1, 1 - ((b.y + b.h / 2) / h) * 2, 0)
      m.scale.set(b.w / w, b.h / h, 1)
      m.material.uniforms.texel.value.set(1 / this.zRt.width, 1 / this.zRt.height)
      m.material.uniforms.rad.value = rad
      r.render(m, this.quadCam)
    }
  }

  /** How much each layer shows (0..1, by its order in setLayers), times its own opacity: the player's fades. */
  fadeLayers(alphas: number[]) {
    this.layers.forEach((m, i) => {
      const a = alphas[i] ?? 0
      m.visible = a > 0.002
      m.material.uniforms.opacity.value = (m.userData.opacity ?? 1) * a
    })
    this.draw()
  }

  private movedKey = ''
  private movedTouched = new Map<string, Set<string>>()
  /** The objects moved in each frame (by set piece: its moved objects' places) part way (k: 0..1) from one shot's to
   *  the next's: they glide. Objects neither shot moved go back to where the file has them. */
  blendMoved(a: Record<string, SceneEdits>, b: Record<string, SceneEdits>, k: number) {
    const key = JSON.stringify([a, b, Math.round(k * 1000)])
    if (key === this.movedKey) return
    this.movedKey = key
    const v = new THREE.Vector3(), q = new THREE.Quaternion()
    for (const pk of new Set([...Object.keys(a), ...Object.keys(b), ...this.movedTouched.keys()])) {
      const lift = this.piece(pk)?.children[0]
      if (!lift) continue
      const ea = a[pk] ?? {}, eb = b[pk] ?? {}, touched = this.movedTouched.get(pk) ?? new Set<string>()
      for (const path of new Set([...Object.keys(ea), ...Object.keys(eb), ...touched])) {
        const o = byPathIn(lift, path), orig = o?.userData.orig
        if (!o || !orig) continue
        const x = ea[path] ?? {}, y = eb[path] ?? {}
        o.position.fromArray(x.pos ?? orig.pos).lerp(v.fromArray(y.pos ?? orig.pos), k)
        o.quaternion.fromArray(x.quat ?? orig.quat).slerp(q.fromArray(y.quat ?? orig.quat), k)
        touched.add(path)
      }
      this.movedTouched.set(pk, touched)
    }
    this.draw()
  }

  /** The scene's objects part way (k: 0..1) from one shot's edits to the next's: moved ones glide, hidden, shown and
   *  lights switch half way. Nodes neither shot touches stay as the file has them. */
  blendEdits(a: { edits?: SceneEdits; lights?: Record<string, boolean> }, b: { edits?: SceneEdits; lights?: Record<string, boolean> }, k: number) {
    const ea = a.edits ?? {}, eb = b.edits ?? {}
    const paths = new Set([...Object.keys(ea), ...Object.keys(eb), ...[...this.blended.keys()].filter((x) => x[0] !== '\u0000')])
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3()
    for (const path of paths) {
      const o = this.byPath(path)
      const orig = o?.userData.orig
      if (!o || !orig || (o as THREE.Light).isLight) continue
      const x = ea[path] ?? {}, y = eb[path] ?? {}
      const key = JSON.stringify([x, y, Math.round(k * 1000)])
      if (this.blended.get(path) === key) continue
      this.blended.set(path, key)
      o.position.fromArray(x.pos ?? orig.pos).lerp(p.fromArray(y.pos ?? orig.pos), k)
      o.quaternion.fromArray(x.quat ?? orig.quat).slerp(q.fromArray(y.quat ?? orig.quat), k)
      o.scale.fromArray(x.scale ?? orig.scale).lerp(s.fromArray(y.scale ?? orig.scale), k)
      const hidden = (k < 0.5 ? x.hidden : y.hidden) ?? !orig.visible
      o.visible = !hidden
      const op = (x.opacity ?? 1) + ((y.opacity ?? 1) - (x.opacity ?? 1)) * k
      if ((o.userData.opacity ?? 1) !== op) this.setOpacity(o, op)
    }
    const lights = (k < 0.5 ? a.lights : b.lights) ?? {}, lk = JSON.stringify(lights)
    if (this.blended.get('\u0000lights') !== lk) {
      this.blended.set('\u0000lights', lk)
      for (const [key, on] of Object.entries(lights)) this.setLight(key, on)
    }
    this.draw()
  }

  /** The shot's camera as a model (a body, a lens and its frustum out to the frame), drawn in a free view. */
  private placeShotRig() {
    const show = !!this.shotPose && !this.throughShot
    if (!show) { if (this.shotRig) this.shotRig.visible = false; return }
    const size = this.bounds.getSize(new THREE.Vector3()).length() || 10
    if (!this.shotRig) {
      const g = new THREE.Group()
      const ink = new THREE.MeshBasicMaterial({ color: 0x2b2f36 })
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.22, 0.3), ink)
      body.position.z = 0.17
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.1, 20), ink)
      lens.rotation.x = Math.PI / 2
      lens.position.z = -0.03
      const reels = [0.13, 0.33].map((z) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.05, 24), ink); m.rotation.z = Math.PI / 2; m.position.set(0, 0.2, z); return m })
      const frustum = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x3da5ff }))
      frustum.geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Array(16 * 3).fill(0), 3))
      frustum.name = 'frustum'
      g.add(body, lens, ...reels, frustum)
      this.shotRig = g
      this.overlay.add(g)
    }
    const g = this.shotRig, sp = this.shotPose!
    g.visible = true
    g.position.copy(sp.position)
    g.quaternion.copy(sp.quaternion)
    // (the model's size: readable in a room or a city; and never too small to find from where the view looks)
    const k = Math.max(Math.min(2, Math.max(0.4, size / 25)), this.camera.position.distanceTo(sp.position) * 0.06)
    for (const c of g.children) if (c.name !== 'frustum') c.scale.setScalar(k)
    const ty = Math.tan(d2r(sp.vfov) / 2), tx = ty * this.aspect, d = Math.min(6, Math.max(1.5, size / 8))
    const c = [[-tx, ty], [tx, ty], [tx, -ty], [-tx, -ty]].map(([x, y]) => [x * d, y * d, -d])
    const pts: number[] = []
    for (let i = 0; i < 4; i++) pts.push(0, 0, 0, ...c[i], ...c[i], ...c[(i + 1) % 4])
    const f = g.getObjectByName('frustum') as THREE.LineSegments
    ;(f.geometry.getAttribute('position') as THREE.BufferAttribute).set(pts)
    f.geometry.getAttribute('position').needsUpdate = true
  }

  captureShot(w: number, h: number): { canvas: HTMLCanvasElement; zbuf: Float32Array } {
    const canvas = this.capture(w, h)
    const cam = new THREE.PerspectiveCamera()
    this.place(cam, w / h)
    cam.updateMatrixWorld()
    const t = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType })
    const mat = new THREE.ShaderMaterial({ vertexShader: ZDIST_VERT, fragmentShader: ZDIST_FRAG, side: THREE.DoubleSide,
      uniforms: { floorTop: { value: this.groundHi + Math.max(0.05, this.gridStep * 0.05) } } })
    const r = this.renderer
    r.setRenderTarget(t)
    r.setClearColor(0x000000, 0)
    r.clear()
    this.scene.overrideMaterial = mat
    r.render(this.scene, cam)
    this.scene.overrideMaterial = null
    const px = new Float32Array(w * h * 4)
    r.readRenderTargetPixels(t, 0, 0, w, h, px)
    r.setRenderTarget(null)
    t.dispose()
    mat.dispose()
    let z = new Float32Array(w * h)
    for (let y = 0; y < h; y++) {
      const row = (h - 1 - y) * w // (GL rows are bottom-up)
      for (let x = 0; x < w; x++) { const v = px[(row + x) * 4]; z[y * w + x] = v > 0 ? 1 / v : Infinity }
    }
    // the lines: the nearer side's distance spreads over them (a min filter as wide as a line)
    const rad = Math.max(1, Math.round((h / 720) * 1.5 * Math.max(0.5, strength(this.style.edgeWidth, BASELINE.edgeWidth) / 50)))
    z = minFilter(z, w, h, rad)
    this.draw()
    return { canvas, zbuf: z }
  }

  // --- the mouse -------------------------------------------------------------------------------------------------------
  /** The scene's size (m, at least 3): how fast the camera slides (a big drag's step is capped by it, not where it goes). */
  reach() { return Math.max(3, this.bounds.isEmpty() ? 10 : this.bounds.getSize(new THREE.Vector3()).length()) }

  /** Dolly by a log step (out > 0); moving in past the pivot carries it forward, so the camera can go through a room
   *  and on out of it. How far is not capped (the callers cap each step: a flick never throws it far). */
  dolly(step: number) {
    const r = this.rig
    const before = cameraPose(this.rigJson(), this.moves, this.lens, this.aspect)
    const d = r.dist * Math.exp(step)
    const min = Math.max(0.05, this.bounds.getSize(new THREE.Vector3()).length() / 400)
    const inward = r.dist - d
    r.dist = Math.max(min, d)
    this.slideFrom(before.position, before.quaternion, inward, 0, 0)
  }

  /** New moves (all but Arc and Crane, which orbitBy turns): dolly, truck and pedestal go from where the camera is,
   *  along how it points now (dolly along the lens, truck to its own right, pedestal straight up), never along the
   *  rig's first direction (after a pan or tilt that slid them off to the side). The totals stay the moves' names. */
  setMoves(next: CamMoves, prev: CamMoves = this.moves) {
    this.moves = prev
    const before = cameraPose(this.rigJson(), prev, this.lens, this.aspect).position
    this.moves = next
    const di = next.dolly - prev.dolly, dt = next.truck - prev.truck, dp = next.pedestal - prev.pedestal
    if (di || dt || dp) this.slideFrom(before, cameraPose(this.rigJson(), next, this.lens, this.aspect).quaternion, di, dt, dp)
  }

  /** The camera `inward` along its lens, `right` to its own right and `up` straight up from `before` (q: how it points),
   *  wherever the rig's sums would put it: the rig's target takes up the difference. */
  private slideFrom(before: THREE.Vector3, q: THREE.Quaternion, inward: number, right: number, up: number) {
    const want = before.clone()
      .addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(q), inward)
      .addScaledVector(new THREE.Vector3(1, 0, 0).applyQuaternion(q), right)
    want.y += up
    const now = cameraPose(this.rigJson(), this.moves, this.lens, this.aspect).position
    this.rig.target.add(want.sub(now))
    this.orbitMemo = null
  }

  /** What a pointer press does: a left or middle drag does the camera mode picked in the camera pane ('camera'); a left
   *  click that does not move picks. No Alt combos (they were set off by accident). */
  static gesture(e: { button: number }): 'camera' | null {
    return e.button === 0 || e.button === 1 ? 'camera' : null
  }
  /** Maya's or Blender's mouse (when the camera pane's controls are set to one): what a press does; 'pick': a left
   *  click (it picks when it ends without moving). */
  static navGesture(nav: NavStyle, e: { button: number; altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }):
    'tumble' | 'pan' | 'dolly' | 'pick' | null {
    if (nav === 'maya') { // Alt + left tumble, Alt + middle track, Alt + right dolly; a plain left click picks
      if (!e.altKey) return e.button === 0 ? 'pick' : null
      if (e.button === 0) return e.ctrlKey || e.metaKey ? 'dolly' : e.shiftKey ? 'pan' : 'tumble' // (no middle or right button: extras)
      return e.button === 1 ? 'pan' : e.button === 2 ? 'dolly' : null
    }
    if (e.button === 1) return e.shiftKey ? 'pan' : e.ctrlKey || e.metaKey ? 'dolly' : 'tumble'
    if (e.button === 0) return e.altKey ? (e.shiftKey ? 'pan' : e.ctrlKey || e.metaKey ? 'dolly' : 'tumble') : 'pick' // (Emulate 3 Button Mouse)
    return null
  }
  /** A plain viewer's mouse (the scale dialog, the preview): left-drag orbits, middle-drag pans, right-drag dollies. */
  static orbitGesture(e: { button: number }): 'tumble' | 'pan' | 'dolly' | null {
    return e.button === 0 ? 'tumble' : e.button === 1 ? 'pan' : e.button === 2 ? 'dolly' : null
  }

  /** The gizmo is under the pointer (its own drag comes first). */
  overGizmo(x?: number, y?: number) {
    if (!this.selected) return false
    // (its hover is brought up to date at the point first: a click with no move over the view keeps an old one)
    const at = x !== undefined && y !== undefined ? { x: (x / this.size.w) * 2 - 1, y: -(y / this.size.h) * 2 + 1, button: 0 } as unknown as PointerEvent : null // (the types say an event; it takes a point)
    if (at) this.gizmo.pointerHover(at)
    return this.gizmo.axis !== null
  }

  drag(mode: 'tumble' | 'pan' | 'dolly', dx: number, dy: number) {
    const r = this.rig
    if (mode === 'tumble') {
      r.yaw -= dx * 0.008
      r.pitch = THREE.MathUtils.clamp(r.pitch + dy * 0.008, -1.55, 1.55)
    } else if (mode === 'pan') {
      const k = (2 * r.dist * Math.tan(d2r(this.camera.fov) / 2)) / this.size.h
      const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0)
      const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1)
      r.target.addScaledVector(right, -dx * k).addScaledVector(up, dy * k)
    } else this.dolly((dy - dx) * 0.006)
    this.draw()
  }

  /** The object under a point of the view (css px), or null; picks the mesh hit. */
  pick(x: number, y: number) {
    if (!this.root) return null
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2((x / this.size.w) * 2 - 1, -(y / this.size.h) * 2 + 1), this.camera)
    const hit = ray.intersectObject(this.root, true).find((h) => isShown(h.object))
    return hit?.object ?? null
  }

  // --- objects -------------------------------------------------------------------------------------------------------
  pathOf(o: THREE.Object3D) {
    const parts: number[] = []
    let x: THREE.Object3D | null = o
    while (x && x.parent && !x.userData.lift && x !== this.root) { parts.unshift(x.parent.children.indexOf(x)); x = x.parent }
    return parts.join('/')
  }
  /** An object by its path in the (first) file. */
  byPath(path: string): THREE.Object3D | null {
    const lift = this.root?.children[0]?.children[0]
    return lift ? byPathIn(lift, path) : null
  }

  /** Every node of the file's scene, depth-first, for the object list. */
  nodes(): SceneNode[] {
    const out: SceneNode[] = []
    const walk = (o: THREE.Object3D, depth: number) => {
      for (const c of o.children) {
        const kind = (c as THREE.Light).isLight ? 'light' : (c as THREE.Mesh).isMesh ? 'mesh' : c.children.length ? 'group' : 'other'
        out.push({ path: this.pathOf(c), name: c.name || ({ light: 'Light', mesh: 'Mesh', group: 'Group', other: 'Object' }[kind]), kind, depth, children: c.children.length })
        walk(c, depth + 1)
      }
    }
    const file = this.fileOf(this.root?.children[0])
    if (file) walk(file, 0) // (the file's scene itself is not listed: its contents are)
    return out
  }

  select(o: THREE.Object3D | null) {
    if (!o?.userData.part) this.extra = []
    this.selected = o
    if (o?.userData.part) { this.placeProxy(); this.gizmo.attach(this.proxy) } // (one object of a set: the gizmo on its middle)
    else if (o) this.gizmo.attach(o)
    else this.gizmo.detach()
    this.constrain()
    this.updateBox()
    this.draw()
    this.onChange()
  }
  setGizmo(mode: GizmoMode) {
    if (mode !== 'scale') this.wholeMode = mode
    this.gizmo.setMode(mode); this.constrain(); this.draw(); this.onChange()
  }
  /** A set piece's or stand-in's gizmo: its arrows, else its rings (a click on the gizmo). */
  toggleGizmo() { this.setGizmo(this.wholeMode === 'translate' ? 'rotate' : 'translate') }
  /** Whether this key is a character's or a prop's (not a set piece's). */
  isActor(key: string) { return this.actors.children.some((c) => c.userData.key === key) }
  /** A set piece or a stand-in moves anywhere (a stand-in near the floor lands on it) and turns about the upright: one
   *  gizmo at a time, the arrows to move or the rings to turn (a click on it swaps them). Neither scales (a set's size
   *  is its asset's, a prop's is typed). */
  private constrain() {
    const o = this.selected, whole = !!o && (keyOf(o) !== null || !!o.userData.part), flat = false
    this.gizmo.showE = !whole; this.gizmo.showXYZE = !whole // (a whole one's rings: turned upright, or tipped over)
    if (whole) {
      this.gizmo.setMode(this.wholeMode)
      this.gizmo.showX = true; this.gizmo.showZ = true; this.gizmo.showY = true
      this.gizmo.setSpace(this.wholeMode === 'translate' ? 'world' : 'local')
      return
    }
    const turn = this.gizmo.mode === 'rotate'
    this.gizmo.showX = !(whole && turn)
    this.gizmo.showZ = !(whole && turn)
    this.gizmo.showY = !(flat && !turn)
    this.gizmo.setSpace(whole && !turn ? 'world' : 'local')
  }
  get gizmoMode() { return (this.selected && (keyOf(this.selected) !== null || this.selected.userData.part) ? this.wholeMode : this.gizmo.mode) as GizmoMode }
  // one object of a set: the gizmo sits on a stand-in at the object's middle (a file's objects often have their origin
  // far from them: the room's middle), and what the stand-in does, the object does
  private proxy = new THREE.Object3D()
  private proxyFrom: { p: THREE.Matrix4; o: THREE.Matrix4[] } | null = null
  private placeProxy() {
    const o = this.selected
    if (!o) return
    const b = new THREE.Box3()
    for (const g of this.group()) b.expandByObject(g)
    if (b.isEmpty()) o.getWorldPosition(this.proxy.position)
    else b.getCenter(this.proxy.position)
    this.proxy.quaternion.identity()
    this.proxy.updateMatrixWorld()
  }
  /** The object where the gizmo's stand-in has taken it (as it moved and turned since the drag began). */
  private followProxy() {
    const f = this.proxyFrom
    if (!this.selected?.userData.part || !f) return
    this.proxy.updateMatrixWorld()
    const delta = this.proxy.matrixWorld.clone().multiply(f.p.clone().invert())
    this.group().forEach((o, i) => {
      if (!o.parent || !f.o[i]) return
      const world = delta.clone().multiply(f.o[i])
      const keep = o.scale.clone()
      o.parent.updateWorldMatrix(true, false)
      o.parent.matrixWorld.clone().invert().multiply(world).decompose(o.position, o.quaternion, new THREE.Vector3())
      o.scale.copy(keep)
      o.updateMatrixWorld(true)
    })
  }
  private updateBox() {
    const o = this.selected
    this.box.visible = !!o
    if (o) this.box.box.setFromObject(o)
    const ex = o?.userData.part ? this.extra : []
    while (this.extraBoxes.length < ex.length) {
      const h = new THREE.Box3Helper(new THREE.Box3(), 0x3da5ff)
      ;(h.material as THREE.Material).depthTest = false
      this.overlay.add(h)
      this.extraBoxes.push(h)
    }
    this.extraBoxes.forEach((h, i) => { h.visible = i < ex.length; if (h.visible) h.box.setFromObject(ex[i]) })
  }

  setHidden(o: THREE.Object3D, hidden: boolean) { o.visible = !hidden; this.updateBox(); this.draw(); this.onChange() }
  /** Opacity 0..1 for an object and everything under it (its materials are its own from the first change). */
  setOpacity(o: THREE.Object3D, a: number) {
    o.userData.opacity = a
    o.traverse((x) => {
      const m = x as THREE.Mesh
      if (!m.isMesh) return
      if (!m.userData.ownMats) {
        m.userData.baseOpacity = mats(m).map((q) => q.opacity)
        m.material = Array.isArray(m.material) ? m.material.map((q) => q.clone()) : m.material.clone()
        m.userData.ownMats = true
      }
      const k = opacityAbove(m, this.root)
      mats(m).forEach((q, i) => { q.opacity = (m.userData.baseOpacity[i] ?? 1) * k; q.transparent = q.opacity < 1; q.needsUpdate = true })
    })
    this.draw()
    this.onChange()
  }
  /** The scene's lights: the studio's two, then the file's, with whether each is on. */
  lights() {
    const out: { key: string; name: string; on: boolean }[] = STUDIO_LIGHTS.map((l) => ({ ...l, on: (l.key === 'studio-sky' ? this.sky : this.head).visible }))
    this.root?.traverse((o) => { if ((o as THREE.Light).isLight) out.push({ key: o.userData.lightKey, name: o.name || 'Light', on: o.visible }) })
    return out
  }
  /** Glowing materials (emissive: fire, molten metal, lamps), which light themselves whatever the lights do. */
  glows() {
    const seen = new Map<string, { key: string; name: string; on: boolean }>()
    for (const x of this.glowMats()) if (!seen.has(x.userData.glow.key)) seen.set(x.userData.glow.key, { key: x.userData.glow.key, name: x.name || 'Glow', on: x.userData.glow.on })
    return [...seen.values()]
  }
  /** The file's glowing materials, each marked once with a key that is the same every time the file opens. */
  private glowMats() {
    const out: THREE.MeshStandardMaterial[] = []
    let n = 0
    this.root?.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      for (const x of mats(m) as THREE.MeshStandardMaterial[]) {
        if (!x.userData.glow) {
          if (!x.emissive || x.emissive.getHex() === 0) continue
          x.userData.glow = { key: `glow:${x.name || n}`, color: x.emissive.getHex(), on: true }
          n++
        }
        out.push(x)
      }
    })
    return out
  }
  setGlow(key: string, on: boolean) {
    for (const x of this.glowMats()) if (x.userData.glow.key === key) {
      x.userData.glow.on = on
      x.emissive.setHex(on ? x.userData.glow.color : 0)
    }
    this.draw()
    this.onChange()
  }
  setLight(key: string, on: boolean) {
    if (key.startsWith('glow:')) return this.setGlow(key, on)
    let l: THREE.Object3D | null = key === 'studio-sky' ? this.sky : key === 'studio-head' ? this.head : null
    if (!l) this.root?.traverse((o) => { if (o.userData.lightKey === key) l = o })
    if (l) { l.visible = on; this.draw(); this.onChange() }
  }

  /** What differs from the file: per object, only what changed. */
  edits(): SceneEdits {
    const lift = this.root?.children[0]?.children[0]
    return lift ? this.editsUnder(lift) : {}
  }
  private editsUnder(base: THREE.Object3D): SceneEdits {
    const out: SceneEdits = {}
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6)
    base.traverse((o) => {
      const orig = o.userData.orig
      if (!orig || (o as THREE.Light).isLight) return
      const e: NodeEdit = {}
      if (o.visible !== orig.visible) e.hidden = !o.visible
      if (!near(o.position.toArray(), orig.pos)) e.pos = o.position.toArray() as V3
      if (!near(o.quaternion.toArray(), orig.quat)) e.quat = o.quaternion.toArray() as [number, number, number, number]
      if (!near(o.scale.toArray(), orig.scale)) e.scale = o.scale.toArray() as V3
      if (o.userData.opacity != null && o.userData.opacity !== 1) e.opacity = o.userData.opacity
      if (Object.keys(e).length) out[this.pathOf(o)] = e
    })
    return out
  }
  lightState(): Record<string, boolean> { return Object.fromEntries([...this.lights(), ...this.glows()].map((l) => [l.key, l.on])) }
  /** Every object back as the file has it (before applying another set of edits, e.g. after an undo). */
  resetEdits() {
    this.root?.traverse((o) => {
      const orig = o.userData.orig
      if (!orig || (o as THREE.Light).isLight) return
      o.position.fromArray(orig.pos)
      o.quaternion.fromArray(orig.quat)
      o.scale.fromArray(orig.scale)
      o.visible = orig.visible
      if (o.userData.opacity != null && o.userData.opacity !== 1) this.setOpacity(o, 1)
    })
  }
  applyEdits(edits: SceneEdits, lights?: Record<string, boolean>) {
    for (const [path, e] of Object.entries(edits)) {
      const o = this.byPath(path)
      if (!o) continue
      if (e.hidden != null) o.visible = !e.hidden
      if (e.pos) o.position.fromArray(e.pos)
      if (e.quat) o.quaternion.fromArray(e.quat)
      if (e.scale) o.scale.fromArray(e.scale)
      if (e.opacity != null) this.setOpacity(o, e.opacity)
    }
    for (const [k, on] of Object.entries(lights ?? {})) this.setLight(k, on)
    this.updateBox()
    this.draw()
  }

  /** The file's scene as it is now (hidden objects left out) as a new GLB. */
  async exportGlb(): Promise<ArrayBuffer> {
    if (!this.root) throw new Error('Nothing loaded')
    // (the file's scene's children, so they stay at the top of the new file instead of nesting a level deeper each save)
    const file = this.fileOf(this.root.children[0])
    if (!file) throw new Error('Nothing loaded')
    const out = await new GLTFExporter().parseAsync([...file.children], { binary: true, onlyVisible: true })
    return out as ArrayBuffer
  }
}

/** An object by its path under `base` (child indices). */
/** The key of a set piece (its group) or a stand-in: its layer's id; null for anything else. */
const keyOf = (o: THREE.Object3D): string | null =>
  o.userData.actor ? o.userData.key as string : typeof o.userData.piece === 'string' ? o.userData.piece as string : null

/** An object's name for a list: its own, or its parent's (a file's meshes are often unnamed parts of a named object). */
function nameOf(o: THREE.Object3D) {
  // (three.js loads a "Right wall" as "Right_wall": shown with its spaces)
  const say = (n: string) => n.replace(/_/g, ' ').trim()
  for (let x: THREE.Object3D | null = o; x && !x.userData.lift; x = x.parent) if (x.name && !/^(mesh|object|node)?[_ .-]?\d*$/i.test(x.name)) return say(x.name)
  return say(o.name) || 'Object'
}

/** What moves when a surface of a set piece is clicked: its object; or, when that is one part of a mesh made of several
 *  materials (loaded as a group of meshes of one name: "Anvil", "Anvil_1"), the whole mesh. Never the file's scene. */
function movable(m: THREE.Object3D, lift: THREE.Object3D | undefined) {
  const g = m.parent, file = lift?.children[0]
  const base = (n: string) => n.replace(/_\d+$/, '')
  if (g && g !== lift && g !== file && g.children.length > 1 && g.children.every((c) => (c as THREE.Mesh).isMesh && !c.children.length)
    && new Set(g.children.map((c) => base(c.name))).size === 1) return g
  return m
}

function byPathIn(base: THREE.Object3D, path: string): THREE.Object3D | null {
  let x: THREE.Object3D | undefined = base
  for (const i of path.split('/').filter(Boolean).map(Number)) x = x?.children[i]
  return x && x !== base ? x : null
}
/** m between grid lines, for a model this big. */
function stepFor(b: THREE.Box3) {
  const size = b.getSize(new THREE.Vector3()).length()
  return Math.pow(10, Math.floor(Math.log10(Math.max(0.1, size / 4))))
}

/** Each pixel the smallest value within r px (a square, done as rows then columns). */
function minFilter(src: Float32Array, w: number, h: number, r: number) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = Infinity
    for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) { const v = src[y * w + k]; if (v < m) m = v }
    tmp[y * w + x] = m
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = Infinity
    for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) { const v = tmp[k * w + x]; if (v < m) m = v }
    out[y * w + x] = m
  }
  return out
}

function mats(m: THREE.Mesh): THREE.Material[] { return Array.isArray(m.material) ? m.material : [m.material] }
/** Still in a scene (not taken out with its piece or stand-in). */
function inScene(o: THREE.Object3D) { let x: THREE.Object3D | null = o; while (x?.parent) x = x.parent; return !!(x as THREE.Scene | null)?.isScene }
/** The orbit focus's spot: a ring with a dot, a fixed size on screen, over everything. */
function focusSprite() {
  const c = document.createElement('canvas'); c.width = c.height = 64
  const g = c.getContext('2d')!
  g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 9; g.beginPath(); g.arc(32, 32, 22, 0, Math.PI * 2); g.stroke()
  g.strokeStyle = '#ffb020'; g.lineWidth = 5; g.beginPath(); g.arc(32, 32, 22, 0, Math.PI * 2); g.stroke()
  g.fillStyle = '#ffb020'; g.beginPath(); g.arc(32, 32, 5, 0, Math.PI * 2); g.fill()
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, sizeAttenuation: false, transparent: true }))
  s.scale.set(0.08, 0.08, 1)
  s.renderOrder = 10
  return s
}
function isShown(o: THREE.Object3D | null): boolean { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true }
function opacityAbove(o: THREE.Object3D, root: THREE.Object3D | null) {
  let k = 1
  for (let x: THREE.Object3D | null = o; x && x !== root; x = x.parent) k *= x.userData.opacity ?? 1
  return k
}
function disposeTree(g: THREE.Object3D) {
  g.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    m.geometry.dispose()
    for (const x of mats(m)) x.dispose()
  })
}

/** A GLB's size (width, depth, height in m), at a scale. */
export async function modelSize(data: ArrayBuffer, scale = 1): Promise<[number, number, number]> {
  const gltf = await new GLTFLoader().parseAsync(data, '')
  gltf.scene.updateMatrixWorld(true)
  const b = new THREE.Box3().setFromObject(gltf.scene)
  if (b.isEmpty()) return [0, 0, 0]
  const v = b.getSize(new THREE.Vector3()).multiplyScalar(scale)
  return [v.x, v.z, v.y]
}

/** A tile picture of a GLB: its three-quarter view, as the file looks, square. */
export async function modelTile(data: ArrayBuffer, size = 512) {
  const canvas = document.createElement('canvas')
  const v = new View3D(canvas)
  try {
    v.aspect = 1
    v.style = { ...DEFAULT_STYLE, board: false, grid: 0 }
    v.setSize(size, size)
    await v.load(data)
    return v.capture(size, size).toDataURL('image/png')
  } finally { v.dispose() }
}

/** glTF files (a .gltf with its .bin and textures, picked together) as GLBs, one per .gltf. */
export async function gltfToGlb(files: File[]) {
  const byName = new Map(files.map((f) => [f.name.toLowerCase(), f]))
  const urls: string[] = []
  const out: { name: string; glb: ArrayBuffer }[] = []
  try {
    const manager = new THREE.LoadingManager()
    manager.setURLModifier((url) => {
      if (/^(data|blob):/.test(url)) return url
      const f = byName.get(decodeURIComponent(url.split(/[\\/]/).pop() ?? '').toLowerCase())
      if (!f) return url
      const u = URL.createObjectURL(f)
      urls.push(u)
      return u
    })
    for (const f of files.filter((x) => /\.gltf$/i.test(x.name))) {
      const gltf = await new GLTFLoader(manager).parseAsync(await f.text(), '')
      out.push({ name: f.name.replace(/\.gltf$/i, ''), glb: (await new GLTFExporter().parseAsync(gltf.scene, { binary: true })) as ArrayBuffer })
    }
  } finally { urls.forEach((u) => URL.revokeObjectURL(u)) }
  return out
}
