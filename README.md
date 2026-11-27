# Storyboard Assistant

A local-first proof of concept for a storyboard mutation workflow. Import an artist-drawn frame, attach visual references, paint redline or mask corrections, add a short direction, compare four fast candidates, and add a selected take to a contact sheet.

## Run it

```bash
pnpm install
pnpm dev
```

Open `http://127.0.0.1:4317`. Vite serves the React UI and a local Node service on port 4318 owns filesystem access. On first run, choose one projects directory; the app creates one self-contained folder per project beneath it.

Optional: **Insert tween … with AI guide** (timeline) draws a rough middle frame with a local RIFE model ([Practical-RIFE](https://github.com/hzwer/Practical-RIFE), MIT), not part of the app. Put Practical-RIFE's `model/` folder and a release's `train_log/` (`IFNet_HDv3.py`, `flownet.pkl`; 4.26 heavy was tested) in `~/ai/rife` (or set `RIFE_DIR`), with a Python that has PyTorch and Pillow at `~/miniconda3/envs/rife/bin/python` (or set `RIFE_PYTHON`). Without it, tweens are made without the guide.

Optional: **Insert tween … AI redraw** draws a new middle frame with OpenAI's image model (`POST /v1/images/edits`, both frames as input images; a cloud service, about 15–20 s and a few cents per tween). Put an OpenAI API key in `~/.storyboard-assistant/openai-key` (outside the repo) or set `OPENAI_API_KEY` for the app's service; `OPENAI_IMAGE_MODEL` (default `gpt-image-2.6-sunburst`) and `OPENAI_IMAGE_QUALITY` (default `medium`) choose the model.

Electron is now a packaging adapter rather than the primary development loop. Use `pnpm desktop` only when validating native dialogs, app packaging, or platform behavior.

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
