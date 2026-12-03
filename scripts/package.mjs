// Builds the desktop app as a zip in release/: `node scripts/package.mjs win` (Windows x64) or `mac` (macOS on Apple
// silicon, arm64). Run `pnpm build` first (the package:* scripts do). The app is only electron/, server/ and dist/: the
// service uses Node's own modules, so no node_modules ship. Works from Linux/WSL, macOS or Windows.
//
// The Mac app is not signed with an Apple Developer ID. Its zip holds install.sh, which copies it to Applications,
// clears the download quarantine and signs it ad hoc (macOS's own codesign), so it opens without Gatekeeper's block.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { packager } from '@electron/packager'

const ROOT = path.resolve(import.meta.dirname, '..')
const NAME = 'Storyboard Assistant'
const target = process.argv[2]
const TARGETS = { win: { platform: 'win32', arch: 'x64' }, mac: { platform: 'darwin', arch: 'arm64' } }
if (!TARGETS[target]) throw new Error('Usage: node scripts/package.mjs win|mac')
if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('No dist/: run pnpm build first')

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const keep = /^\/(package\.json|electron(\/.*)?|server(\/.*)?|dist(\/.*)?)$/
const out = path.join(ROOT, 'release')
const { platform, arch } = TARGETS[target]

const [appDir] = await packager({
  dir: ROOT,
  name: NAME,
  platform,
  arch,
  out,
  overwrite: true,
  asar: false,
  prune: false,
  ignore: (p) => { p = p.replace(/\\/g, '/'); return p !== '' && (!keep.test(p) || /\.test\.mjs$/.test(p)) },
  appVersion: pkg.version,
  appBundleId: 'local.storyboard-assistant',
  appCategoryType: 'public.app-category.graphics-design',
  win32metadata: { CompanyName: NAME, ProductName: NAME, FileDescription: NAME },
})

const zipName = `${NAME.replace(/ /g, '-')}-${pkg.version}-${target}-${arch}.zip`
const zip = path.join(out, zipName)
fs.rmSync(zip, { force: true })
if (target === 'mac') {
  fs.writeFileSync(path.join(appDir, 'install.sh'), INSTALL_SH(), { mode: 0o755 })
  fs.writeFileSync(path.join(appDir, 'READ ME FIRST.txt'), README_MAC())
  for (const f of ['LICENSE', 'LICENSES.chromium.html', 'version']) fs.rmSync(path.join(appDir, f), { force: true })
  // built on a Mac (the release workflow): signed ad hoc here too, so it also opens without install.sh
  if (process.platform === 'darwin') execFileSync('codesign', ['--force', '--deep', '--sign', '-', path.join(appDir, `${NAME}.app`)], { stdio: 'inherit' })
}
// -y keeps the symbolic links inside Electron.framework (macOS will not run the app without them)
if (process.platform === 'win32') execFileSync('tar', ['-a', '-c', '-f', zip, '-C', out, path.basename(appDir)], { stdio: 'inherit' })
else execFileSync('zip', ['-qry', zip, path.basename(appDir)], { cwd: out, stdio: 'inherit' })
console.log(`${zip} (${(fs.statSync(zip).size / 1e6).toFixed(0)} MB)`)

function INSTALL_SH() {
  return `#!/bin/bash
# Installs Storyboard Assistant into Applications and lets macOS open it (it is not signed by an Apple developer).
set -e
cd "$(dirname "$0")"
APP="/Applications/${NAME}.app"
osascript -e 'quit app "${NAME}"' 2>/dev/null || true
rm -rf "$APP"
cp -R "${NAME}.app" "$APP"
xattr -cr "$APP"
codesign --force --deep --sign - "$APP"
echo "Installed: $APP"
open "$APP"
`
}

function README_MAC() {
  return `Storyboard Assistant ${pkg.version} for Mac (Apple silicon: M1 or later)

To install or update:
1. Open Terminal (Applications > Utilities > Terminal).
2. Type "bash " (with the space), drag install.sh from this folder into the Terminal window, then press Return.

It copies the app into Applications and opens it. Your projects and settings are kept when you update.
From then on, open it from Applications or the Dock like any app.

Later versions: in the app, click Check for updates… (on the first screen, or in the project menu).
It downloads and installs the new version itself, with no Terminal.
`
}
