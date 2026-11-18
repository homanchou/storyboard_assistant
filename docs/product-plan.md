# Storyboard Assistant product plan

## Decisions we are carrying forward

### Product role

Storyboard Assistant is a local storyboard project manager and AI-assisted mutation workspace. Photoshop remains the artist's primary drawing environment. Storyboard Assistant owns the relationships between source artwork, references, generated candidates, revisions, and the selected storyboard sequence.

### Non-destructive project model

- Every imported or generated asset remains in project history.
- A generation job retains all candidates, its source frame, instruction, correction strokes, mask, references, provider metadata, and timestamp.
- Selecting a candidate links it into the timeline; it does not delete sibling candidates.
- Removing an item from the timeline removes only the link. It does not delete artwork.
- Contact sheets are exports of the selected timeline.
- External files that disappear are marked offline, never silently removed.

### Folder-backed projects

The artist chooses a normal project folder. Storyboard Assistant stores generated artwork in visible subfolders and keeps relative pointers so the project can move as a unit.

```text
Project/
  Artwork/
  References/
Storyboard Assistant/
    Generated/
    Previews/
    Contact Sheets/
    project.json          # prototype; migrate to SQLite/WASM when needed
```

Storyboard Assistant must not overwrite, rename, move, or delete artist-owned PSD files. Generated images are written as new files. Writing PSD files is out of scope initially; generated PNGs can be opened in Photoshop and saved as PSDs by the artist.

### Reference catalog

References are labeled project entities, not anonymous attachments. Initial reference types are character, location/background, prop, vehicle, costume, and style. A reference has a name, aliases, description, and one or more source files. Frames explicitly select the characters, location, props, and style references in the scene.

### Desktop and distribution

- Develop and test on Windows first.
- Package the React interface in an Electron desktop shell.
- Keep the implementation cross-packageable by preferring TypeScript, pure-JavaScript libraries, WebAssembly, Electron built-ins, and target-platform prebuilt binaries. Avoid native Node add-ons that require compilation on the target platform.
- For private Mac testing, use `@electron/packager` on Windows to assemble an unsigned `darwin-arm64` app from Electron's prebuilt runtime, then distribute a ZIP through GitHub Releases.
- The artist uses macOS Privacy & Security > Open Anyway once for the trusted private prototype.
- A public release may later use Apple signing, notarization, and conventional Electron whole-app updates.

### Dynamic updates

The private prototype uses a stable Electron shell plus dynamically downloadable application bundles.

- The shell owns filesystem access, folder watching, local persistence, secrets, update verification, and a narrow versioned IPC API.
- The bundle owns the React UI, timeline behavior, prompt construction, reference workflows, provider adapters, and most business logic.
- Bundles are downloaded from GitHub, cryptographically verified, installed side by side, activated after restart, and automatically rolled back if startup health checks fail.
- The update manifest declares bundle version, minimum shell version, download URL, digest, and signature.
- Electron-runtime changes, native dependencies, entitlements, and shell API changes require a manual shell update during the unsigned prototype phase.

## Next vertical slice: persistent desktop project

The next slice turns the current ephemeral workflow mockup into a local project that survives restarts and interoperates with Photoshop.

### Test journey

1. Launch Storyboard Assistant as an Electron app on Windows.
2. Create or open a project folder.
3. Add an existing PNG, JPEG, or PSD from the project folder.
4. See the asset in a persistent library; PSDs receive a cached flattened preview when possible.
5. Label reference images with type, name, aliases, and description.
6. Assign characters and a location to a frame.
7. Run the existing four-candidate proof generator.
8. Confirm that all four candidates, the instruction, and correction data are written to a new generation-job folder.
9. Add any candidate to the timeline without losing the other candidates.
10. Add or remove manual and generated artwork from the timeline, reorder it, and export a contact sheet.
11. Restart Storyboard Assistant and confirm that the library, history, references, and timeline are unchanged.
12. Save a new image into the watched project folder and confirm that Storyboard Assistant offers it in an inbox without modifying it.

### Explicit non-goals for this slice

- Semantic acting changes from a real image-generation provider
- Writing or modifying PSD files
- Mac packaging
- Dynamic bundle updates
- Blender integration
- Collaboration or cloud sync

The following slice connects one real image-edit provider and evaluates localized acting, head-turn, and camera-change mutations against the persistent project history created here.
