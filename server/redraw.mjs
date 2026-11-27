/**
 * A new middle drawing between two frames, redrawn by OpenAI's image model (POST /v1/images/edits with both frames as
 * input images): the "AI redraw" of the editor's Insert tween. Unlike the local RIFE guide (inbetween.mjs), which only
 * moves the two drawings' pixels, this draws a new pose. It is a cloud service: it needs an OpenAI API key, costs money
 * per tween, and takes tens of seconds. The key: OPENAI_API_KEY in the service's environment, or the file
 * ~/.storyboard-assistant/openai-key (STORYBOARD_APP_DATA), outside the repo.
 * OPENAI_IMAGE_MODEL (default gpt-image-2.6-sunburst) and OPENAI_IMAGE_QUALITY (default medium) choose the model.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const keyFile = path.join(process.env.STORYBOARD_APP_DATA || path.join(os.homedir(), '.storyboard-assistant'), 'openai-key')
const apiKey = () => process.env.OPENAI_API_KEY || (fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').trim() : '')
const model = () => process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2.6-sunburst'
const quality = () => process.env.OPENAI_IMAGE_QUALITY || 'medium'

const prompt = (note) => `Image 1 is the starting animation keyframe. Image 2 is the ending keyframe of the same shot.
Draw exactly ONE new frame halfway through the movement from image 1 to image 2.
Infer a coherent intermediate pose and redraw every contour cleanly: a new drawing, not a blend or crossfade of the two.
Characters keep moving in the same direction they move from image 1 to image 2; do not reverse or invent motion.
Preserve the character designs, proportions, line style, shading style, camera position, framing and background.
Use single clear contours, with no ghosting, doubled limbs or motion blur. Return only the intermediate frame, the same size and framing as the inputs.${
  note ? `\nThe movement: ${note}` : ''}`

/** The middle drawing between PNG data URLs a and b (the same size: `size`, "WxH", multiples of 16, ratio within 1:3–3:1),
 *  as a PNG data URL, with an optional note on the movement. */
export async function redraw(a, b, size, note = '') {
  const key = apiKey()
  if (!key) throw new Error(`No OpenAI API key: put one in ${keyFile} (or set OPENAI_API_KEY for the app's service)`)
  const blob = (s) => new Blob([Buffer.from(String(s).replace(/^data:image\/\w+;base64,/, ''), 'base64')], { type: 'image/png' })
  const form = new FormData()
  form.append('model', model())
  form.append('prompt', prompt(String(note || '').trim().slice(0, 500)))
  form.append('image[]', blob(a), 'key1.png')
  form.append('image[]', blob(b), 'key2.png')
  form.append('size', size)
  form.append('quality', quality())
  form.append('output_format', 'png')
  form.append('n', '1')
  const t0 = Date.now()
  const res = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form,
    signal: AbortSignal.timeout(240_000) })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`OpenAI: ${out?.error?.message || res.statusText} (${res.status})`)
  const png = out?.data?.[0]?.b64_json
  if (!png) throw new Error('OpenAI answered with no image')
  console.log(`[redraw] ${model()} ${quality()} ${size} in ${((Date.now() - t0) / 1000).toFixed(1)} s, usage ${JSON.stringify(out.usage ?? {})}`)
  return `data:image/png;base64,${png}`
}
