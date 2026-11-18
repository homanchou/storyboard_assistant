# Storyboard Assistant

A local-first proof of concept for a storyboard mutation workflow. Import an artist-drawn frame, attach visual references, paint redline or mask corrections, add a short direction, compare four fast candidates, and add a selected take to a contact sheet.

## Run it

```powershell
pnpm install
pnpm desktop
```

The Electron app opens in its own window. Choose a project folder; Storyboard Assistant creates `Artwork`, `References`, and `Storyboard Assistant` subfolders without modifying existing PSD files.

For browser-only interface development, run `pnpm dev` and open `http://127.0.0.1:4317`.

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
- Electron desktop shell with sandboxed renderer IPC
- Native project-folder selection and recent-project restore
- Watched project folder and visible project-file inbox
- Persistent frame/reference workspace metadata
- All generated proof candidates written to timestamped job folders

The candidate generator is intentionally a local proof engine. It applies camera-like transforms so the complete product loop is testable without credentials or waiting on an image API. The boundary lives in `src/lib/generator.ts`; the next slice can replace it with provider adapters while retaining the same `Variant[]` result.
