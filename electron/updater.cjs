/**
 * Updates the desktop app from its GitHub releases (the repository is public, so no sign-in): find the latest release,
 * download this computer's zip and check it against the digest GitHub keeps for it, unpack it beside the app, then hand
 * over to a small script that waits for the app to quit, swaps the new copy in and opens it.
 *
 * Why not Electron's own updater: on macOS it needs an app signed with an Apple Developer ID. These Mac builds are
 * signed ad hoc, so the Mac script does what install.sh does (clears the quarantine flag, signs ad hoc). A file the app
 * downloads itself is not quarantined anyway, so no Terminal step is needed.
 *
 * No Electron in here (main.cjs passes in what it needs), so it can be tried with plain Node.
 */
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')

const REPO = 'homanchou/storyboard_assistant'
const NAME = 'Storyboard Assistant'
const API = `https://api.github.com/repos/${REPO}/releases/latest`
const STAGE = '.storyboard-assistant-update' // the new copy is unpacked here, beside the app, before the swap

/** 1.10.0 > 1.9.3: numbers compared part by part ("v" and anything after "-" ignored). */
function isNewer(a, b) {
  const p = (v) => String(v).replace(/^v/, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0)
  const x = p(a), y = p(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  }
  return false
}

/** The zip for this computer, as scripts/package.mjs names it. */
const zipSuffix = (platform, arch) => `-${platform === 'darwin' ? 'mac' : 'win'}-${arch}.zip`

/** The latest release, and whether it is newer than this copy. */
async function check({ current, platform, arch, fetchImpl = fetch, url = API }) {
  const r = await fetchImpl(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Storyboard-Assistant-updater' } })
  if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? 'GitHub is busy: try again in a few minutes' : `GitHub answered ${r.status}`)
  const rel = await r.json()
  const latest = String(rel.tag_name || '').replace(/^v/, '')
  const a = (rel.assets || []).find((x) => x.name.endsWith(zipSuffix(platform, arch)))
  return {
    current,
    latest,
    newer: !!latest && isNewer(latest, current),
    notes: rel.body || '',
    page: rel.html_url,
    published: rel.published_at,
    asset: a ? { name: a.name, size: a.size, url: a.browser_download_url, sha256: (a.digest || '').replace(/^sha256:/, '') || null } : null,
  }
}

/** Where this copy is installed: the .app on macOS, the folder holding the .exe on Windows. */
function installOf(execPath, platform) {
  if (platform === 'darwin') {
    const i = execPath.indexOf('.app/')
    return i < 0 ? null : execPath.slice(0, i + 4)
  }
  return path.dirname(execPath)
}

/** Can the app replace itself where it is (not when run from a read-only place, or from a folder only an admin can change)? */
function canReplace(install) {
  try {
    fs.accessSync(path.dirname(install), fs.constants.W_OK)
    fs.accessSync(install, fs.constants.W_OK)
    return true
  } catch { return false }
}

/** Downloads the zip to `file`, checking its size and sha256; onProgress(bytes, total). */
async function download(asset, file, { fetchImpl = fetch, onProgress = () => {} } = {}) {
  const r = await fetchImpl(asset.url, { headers: { 'User-Agent': 'Storyboard-Assistant-updater' } })
  if (!r.ok || !r.body) throw new Error(`The download failed (${r.status})`)
  const hash = crypto.createHash('sha256')
  const out = fs.createWriteStream(file)
  let got = 0, last = 0
  try {
    for await (const chunk of r.body) {
      hash.update(chunk)
      got += chunk.length
      if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok))
      if (got - last > 1 << 20 || got === asset.size) { last = got; onProgress(got, asset.size) }
    }
  } finally { await new Promise((ok) => out.end(ok)) }
  if (asset.size && got !== asset.size) throw new Error(`The download is incomplete (${got} of ${asset.size} bytes)`)
  if (asset.sha256 && hash.digest('hex') !== asset.sha256) throw new Error('The download is damaged (its checksum does not match): try again')
  return file
}

const run = (cmd, args) => new Promise((ok, fail) => execFile(cmd, args, { maxBuffer: 1 << 24 }, (e, _o, err) => e ? fail(new Error(`${cmd}: ${err || e.message}`)) : ok()))

/** Unpacks the zip into `dir` (macOS: ditto keeps Electron.framework's links; Windows 10+: its own tar reads zips). */
async function extract(zip, dir, platform) {
  fs.mkdirSync(dir, { recursive: true })
  if (platform === 'darwin') await run('ditto', ['-x', '-k', zip, dir])
  else if (platform === 'win32') await run('tar', ['-x', '-f', zip, '-C', dir])
  else await run('unzip', ['-q', zip, '-d', dir])
}

/** The new copy inside the unpacked zip: "Storyboard Assistant-darwin-arm64/Storyboard Assistant.app" or "…-win32-x64". */
function newCopyIn(dir, platform) {
  for (const top of fs.readdirSync(dir)) {
    const t = path.join(dir, top)
    if (!fs.statSync(t).isDirectory()) continue
    if (platform === 'darwin') { const app = path.join(t, `${NAME}.app`); if (fs.existsSync(app)) return app }
    else if (fs.existsSync(path.join(t, `${NAME}.exe`))) return t
  }
  throw new Error('The download does not hold the app')
}

/**
 * Everything up to the swap: download, check, unpack beside the app. Returns what start() needs.
 * Throws (and leaves the app as it is) if anything fails.
 */
async function prepare({ info, execPath, platform, onProgress, fetchImpl }) {
  if (!info?.asset) throw new Error('This release has no download for this computer')
  const install = installOf(execPath, platform)
  if (!install || !canReplace(install)) {
    throw new Error(`The app cannot update itself where it is (${install || execPath}): it needs to be allowed to change that folder. Install this version by hand instead.`)
  }
  const stage = path.join(path.dirname(install), STAGE)
  fs.rmSync(stage, { recursive: true, force: true })
  fs.mkdirSync(stage, { recursive: true })
  try {
    const zip = await download(info.asset, path.join(stage, info.asset.name), { fetchImpl, onProgress })
    await extract(zip, path.join(stage, 'new'), platform)
    fs.rmSync(zip, { force: true })
    return { install, stage, fresh: newCopyIn(path.join(stage, 'new'), platform), exe: path.basename(execPath), version: info.latest }
  } catch (e) {
    fs.rmSync(stage, { recursive: true, force: true })
    throw e
  }
}

/** Starts the script that swaps the copies once this app (pid) has quit; the app must quit right after. */
function start(p, { pid, platform }) {
  const log = path.join(p.stage, 'swap.log')
  const script = path.join(p.stage, platform === 'win32' ? 'swap.ps1' : 'swap.sh')
  fs.writeFileSync(script, platform === 'win32' ? SWAP_PS1 : SWAP_SH, { mode: 0o755 })
  const args = [String(pid), p.install, p.fresh, p.stage, log, p.exe]
  // Windows: PowerShell started straight from here as a detached process has no console and quits at once, so cmd's
  // `start` gives it its own (minimised, then hidden) and it outlives the app. (Paths cannot hold a ".)
  const q = (a) => `"${a}"`
  const child = platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/s', '/c', q(['start', '""', '/min', 'powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-WindowStyle', 'Hidden', '-File', q(script), ...args.map(q)].join(' '))],
    { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, cwd: path.dirname(p.install) })
    : spawn('/bin/bash', [script, ...args], { detached: true, stdio: 'ignore', cwd: path.dirname(p.install) })
  child.unref()
}

// The old copy is moved aside, not deleted, until the new one is in place; if the swap fails it is put back. Either
// way the app is opened again, and the log says what happened (main.cjs reads it on the next start).
const SWAP_SH = `#!/bin/bash
PID="$1"; OLD="$2"; NEW="$3"; STAGE="$4"; LOG="$5"
exec >"$LOG" 2>&1
echo "$(date): waiting for the app ($PID) to quit"
for i in $(seq 1 600); do kill -0 "$PID" 2>/dev/null || break; sleep 0.1; done
xattr -cr "$NEW"
codesign --force --deep --sign - "$NEW" || echo "codesign failed (the zip's own signature is kept)"
BAK="$STAGE/old.app"
if mv "$OLD" "$BAK"; then
  if mv "$NEW" "$OLD"; then echo "UPDATED"; else echo "FAILED: could not move the new copy in"; mv "$BAK" "$OLD"; fi
else
  echo "FAILED: could not move the old copy aside"
fi
open "$OLD"
cd / && rm -rf "$STAGE/new" "$BAK"
`

const SWAP_PS1 = `param([int]$AppPid, [string]$Old, [string]$New, [string]$Stage, [string]$Log, [string]$Exe)
$ErrorActionPreference = 'Stop'
function Say($m) { Add-Content -LiteralPath $Log -Value "$(Get-Date -Format s) $m" }
Set-Content -LiteralPath $Log -Value "$(Get-Date -Format s) waiting for the app ($AppPid) to quit"
try { Wait-Process -Id $AppPid -Timeout 60 } catch {}
$bak = Join-Path $Stage 'old'
$moved = $false
for ($i = 0; $i -lt 40 -and -not $moved; $i++) {
  try { Move-Item -LiteralPath $Old -Destination $bak; $moved = $true } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $moved) { Say 'FAILED: could not move the old copy aside (is the app or one of its files still open?)' }
else {
  try { Move-Item -LiteralPath $New -Destination $Old; Say 'UPDATED' }
  catch { Say "FAILED: could not move the new copy in: $_"; Move-Item -LiteralPath $bak -Destination $Old }
}
Start-Process -FilePath (Join-Path $Old $Exe) -WorkingDirectory $Old
Start-Sleep -Seconds 2
Set-Location -LiteralPath $env:TEMP
foreach ($p in @($bak, (Join-Path $Stage 'new'))) { if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue } }
`

/**
 * What the last update did, read once on the next start: null (none), or { ok, log } (ok false: the swap failed and
 * the old copy was kept). Removes the staging folder.
 */
function lastResult(execPath, platform) {
  const install = installOf(execPath, platform)
  if (!install) return null
  const stage = path.join(path.dirname(install), STAGE)
  const log = path.join(stage, 'swap.log')
  if (!fs.existsSync(log)) return null
  const text = fs.readFileSync(log, 'utf8')
  try { fs.rmSync(stage, { recursive: true, force: true }) } catch { /* (Windows: the script may still be finishing) */ }
  return { ok: /UPDATED/.test(text), log: text }
}

module.exports = { REPO, STAGE, isNewer, zipSuffix, check, installOf, canReplace, download, extract, newCopyIn, prepare, start, lastResult, SWAP_SH, SWAP_PS1 }
