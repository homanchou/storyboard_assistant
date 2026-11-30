# Storyboard Assistant

A local-first proof of concept for a storyboard mutation workflow. Import an artist-drawn frame, attach visual references, paint redline or mask corrections, add a short direction, compare four fast candidates, and add a selected take to a contact sheet.

## Run it

```bash
pnpm install
pnpm dev
```

Open `http://127.0.0.1:4317`. Vite serves the React UI and a local Node service on port 4318 owns filesystem access. On first run, choose one projects directory; the app creates one self-contained folder per project beneath it.

## Desktop app

```bash
pnpm package:win   # release/Storyboard-Assistant-<version>-win-x64.zip
pnpm package:mac   # release/Storyboard-Assistant-<version>-mac-arm64.zip (Apple silicon)
```

Both build from Linux/WSL, macOS or Windows (the first run downloads that platform's Electron). The app runs the same
local service inside itself on a free port and serves the built pages from it (`electron/main.cjs`); app data stays in
`~/.storyboard-assistant`. Windows: unzip and run `Storyboard Assistant.exe`. Mac: the zip's `READ ME FIRST.txt` says
to run its `install.sh`, which copies the app to Applications and signs it ad hoc so macOS opens it.
`pnpm desktop` opens the Electron window on the Vite dev server instead.

Releases: pushing a tag like `v0.2.0` runs `.github/workflows/release.yml`, which builds both zips on GitHub's Windows
and Apple-silicon Mac machines and attaches them to that GitHub release (the Mac one signed ad hoc there).

## Test it

```bash
pnpm test
pnpm build
```

## What is real in this slice

- Pressure-aware pointer capture and normalized correction strokes
- Imported frame and multiple reference images
- Immutable-feeling frame branches: accepting a candidate creates a child frame
- Short natural-language camera intent (push/pull, pan, tilt)
- Four instant local candidate proofs
- Reorderable contact sheet and JPG export
- Browser-first React UI backed by a local Node filesystem service
- One configurable projects directory and an in-app project launcher
- Self-contained project folders with imported artwork copied into the project
- Electron shell retained as a sandboxed packaging adapter
- Persistent frame/reference workspace metadata
- All generated proof candidates written to timestamped job folders

The candidate generator is intentionally a local 2D composition proof engine. It recrops, scales, adjusts contrast, and includes redlines; it does not change acting or move a 3D camera. The boundary lives in `src/lib/generator.ts`; the next slice can replace it with provider adapters while retaining the same `Variant[]` result.
