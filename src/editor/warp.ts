/**
 * A picture placed by its four corners (Photoshop's free transform with distort): the projective map from the
 * picture's rectangle onto any quadrilateral, drawn exactly per pixel by WebGL (no seams, no triangle shear).
 */
import type { Corners } from './api'

type P = { x: number; y: number }

/** The 3x3 homography (row-major, h[8] = 1) taking the unit square's corners (0,0) (1,0) (1,1) (0,1) to `q`. */
export function squareToQuad(q: P[]) {
  const [p0, p1, p2, p3] = q
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y
  let g = 0, h = 0
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    const den = dx1 * dy2 - dx2 * dy1
    g = (dx3 * dy2 - dx2 * dy3) / den
    h = (dx1 * dy3 - dx3 * dy1) / den
  }
  return [p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x, p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y, g, h, 1]
}
export function inverse3(m: number[]) {
  const [a, b, c, d, e, f, g, h, i] = m
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g
  const det = a * A + b * B + c * C
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det)
}

/** Whether the four corners make a convex quadrilateral (a picture that is not folded over itself). */
export function convex(q: P[]) {
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4]
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (Math.abs(z) < 1e-9) continue
    if (sign && Math.sign(z) !== sign) return false
    sign = Math.sign(z)
  }
  return true
}

let gl: { canvas: HTMLCanvasElement; ctx: WebGLRenderingContext; prog: WebGLProgram } | null = null
function context() {
  if (gl) return gl
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true })!
  const sh = (type: number, src: string) => { const s = ctx.createShader(type)!; ctx.shaderSource(s, src); ctx.compileShader(s); return s }
  const prog = ctx.createProgram()!
  ctx.attachShader(prog, sh(ctx.VERTEX_SHADER, 'attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }'))
  ctx.attachShader(prog, sh(ctx.FRAGMENT_SHADER, `precision highp float;
    uniform mat3 inv; uniform vec2 size; uniform sampler2D img;
    void main() {
      vec2 f = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y); // frame px, y down
      vec3 u = inv * vec3(f, 1.0);
      vec2 uv = u.xy / u.z;
      if (u.z <= 0.0 || uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { gl_FragColor = vec4(0.0); return; }
      gl_FragColor = texture2D(img, uv);
    }`))
  ctx.linkProgram(prog)
  gl = { canvas, ctx, prog }
  return gl
}

/** `src` drawn onto a transparent w × h canvas with its corners at `q` (top-left, top-right, bottom-right, bottom-left). */
export function warp(src: HTMLCanvasElement | HTMLImageElement, q: Corners, w: number, h: number) {
  return warpBy(src, inverse3(squareToQuad(q)), w, h)
}
/** `src` drawn onto a transparent w × h canvas by `H` (3x3 row-major: frame px -> the picture's 0..1, y down); where
 *  it gives w <= 0 (behind the camera, for a plane seen in perspective) nothing is drawn. */
export function warpBy(src: HTMLCanvasElement | HTMLImageElement, H: number[], w: number, h: number) {
  const { canvas, ctx, prog } = context()
  canvas.width = w
  canvas.height = h
  ctx.viewport(0, 0, w, h)
  ctx.useProgram(prog)
  const buf = ctx.createBuffer()
  ctx.bindBuffer(ctx.ARRAY_BUFFER, buf)
  ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), ctx.STATIC_DRAW)
  const loc = ctx.getAttribLocation(prog, 'p')
  ctx.enableVertexAttribArray(loc)
  ctx.vertexAttribPointer(loc, 2, ctx.FLOAT, false, 0, 0)
  const tex = ctx.createTexture()
  ctx.bindTexture(ctx.TEXTURE_2D, tex)
  ctx.pixelStorei(ctx.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  ctx.texImage2D(ctx.TEXTURE_2D, 0, ctx.RGBA, ctx.RGBA, ctx.UNSIGNED_BYTE, src)
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MIN_FILTER, ctx.LINEAR)
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MAG_FILTER, ctx.LINEAR)
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_S, ctx.CLAMP_TO_EDGE)
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_T, ctx.CLAMP_TO_EDGE)
  // GLSL mat3 is column-major: pass the transpose of the row-major matrix
  ctx.uniformMatrix3fv(ctx.getUniformLocation(prog, 'inv'), false, [H[0], H[3], H[6], H[1], H[4], H[7], H[2], H[5], H[8]])
  ctx.uniform2f(ctx.getUniformLocation(prog, 'size'), w, h)
  ctx.clearColor(0, 0, 0, 0)
  ctx.clear(ctx.COLOR_BUFFER_BIT)
  ctx.drawArrays(ctx.TRIANGLE_STRIP, 0, 4)
  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  out.getContext('2d')!.drawImage(canvas, 0, 0)
  ctx.deleteTexture(tex)
  ctx.deleteBuffer(buf)
  return out
}
