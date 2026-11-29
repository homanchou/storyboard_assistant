# Plan: one shared scene, and three workspaces

Two changes:
- Part A: frames become keyframes of one scene.
- Part B: the editor splits into three tabs: **3D Scout**, **Storyboarding** and **Preview**.

They don't depend on each other. B is interface only, so it goes first: it is lower risk, and it gives A a home, the 3D Scout tab.

---

## Part A: frames as keyframes of one shared scene

### What was decided
- **Moving or turning an object changes only this frame.** Every frame keeps its own placement of each object. Nothing carries over to later frames, so reordering frames never changes what a frame shows.
- **A new set, character or prop shows only in the frame it was added to.** It exists in the whole project, but is hidden in every other frame until you show it there.

### What "one scene" means then
An object (a set piece, character or prop) exists **once for the project**. Each frame records only its own **keyframe** for that object:
- whether it is in the frame (visible or not);
- where it stands and which way it faces;
- for a character: its stance;
- its opacity.

Everything else about the object is **shared**:
- its name and its asset;
- a set's object edits and lights;
- a character's build (height, colour, head size and so on);
- a prop's box size.

| Today | After |
|---|---|
| Each frame holds a full copy of every object | Each frame holds a keyframe per object; the object is defined once |
| Changing a character's height in one frame changes only that frame | Changing a character's height changes it in every frame |
| An object in one frame doesn't exist for the others | Every frame's 3D Scout Layers lists all of the project's objects; the ones not in this frame are greyed, and their eye brings them in |
| Switching frames may reload sets | The live 3D view keeps the project's sets loaded; switching frames only places, shows and hides them |
| Tweens guess | A tween can move each object smoothly from one keyframe to the next, matched by identity |

Drawn layers stay per frame, as now. That includes the ones inside a character or prop, which move with it.

### Storage (the `.sba` file)
- **New table `objects`:** `id`, `kind` (set | char | prop), `name`, `asset`, `shared` (JSON: edits and lights, or the character's build, or the prop's size), `created`, `updated`.
- **A frame's smart layer for an object** stores `{ kind, object: <id>, pos, yaw, stance? }` plus the layer's usual `visible` and `opacity`. The shared fields are no longer copied into it.
- **A frame with no layer for an object** simply doesn't have it, which counts as hidden there.
- `SCHEMA` goes from 1 to 2.

### Upgrading existing projects (testing2, test3, test4, …)
- The project file is copied to `<name>.sba.v1-backup` before anything changes.
- Duplicating a frame already keeps its layers' ids, so copies of an object across frames share an id. The upgrade groups each frame's set, character and prop layers by that id into one object.
- If the copies differ in a shared field (say a character's height was changed in only one frame), they become **separate objects**, so no frame's picture changes in the upgrade.
- After the upgrade, every frame must render exactly as before. A test checks this on a copy of a real project before the upgrade is switched on.

### Behaviour details
- **Showing an object in a frame that doesn't have it:** it starts where it stood in the nearest earlier frame on the timeline that has it. Failing that, the nearest later frame; failing that, the set's origin or in front of the camera. It's a starting point only; nothing stays linked.
- **Changing a shared field** (character build, prop size, set edits or lights) updates every frame. Frames whose saved 3D picture is now out of date get redrawn: the open one at once, the others in the background or when opened. Their timeline thumbnails follow.
- **Undo:**
  - A placement change is an undo step in that frame, as now.
  - A shared change is one project-wide undo step that puts the old value back everywhere.
- **Deleting:**
  - Deleting an object's layer in a frame removes it from that frame only.
  - "Delete from the project" (in its menu) removes it from every frame, after asking. Its drawn layers go to the Trash.
- **Copy and paste between projects:** a pasted object becomes a new object in the target project.

### Order of work for Part A
1. `objects` table, the schema 2 upgrade with its backup, and the server API. Includes the render-identical upgrade test.
2. Client: load the objects; smart layers resolve their shared fields from the object; saving writes placements to the frame and shared fields to the object.
3. 3D Scout Layers: the project's other objects, greyed, with the eye bringing them in; "Delete from the project".
4. The live view keeps all of the project's sets loaded and only places, shows and hides them per frame.
5. Tweens move objects by identity between the two keyframes.

### As built (steps 1–3)
- **Storage, deliberately different from the plan above:** there is no `objects` table. Each frame still keeps its full smart layer, and the copies are kept the same by sharing on save. When a frame is saved with an object's shared part changed, every other frame that has the object takes the change, is redrawn and is saved (`shareOut` in Editor.tsx).
  - This is safer: older builds can still read upgraded projects, and no frame's picture depends on another table.
- **Identity:** an object is its layer id, which a duplicated frame keeps, or `smart.object` when set (`src/editor/objects.ts`). Duplicating a layer makes a new object.
- **Schema 2 upgrade** (`toObjects` in server/editor-store.mjs):
  - The project file is first backed up to `<name>.sba.v1-backup`.
  - Copies that differ in a shared part get an object of their own. Copies that are alike stay one object, and the frame first on the timeline keeps the original id.
  - Tested on copies of testing2, test3 and test4: no frame changed, and none needed splitting.
  - A made-up split (Bob taller in frames 3–4) became one second object for those two frames.
- **`GET /api/ed/objects`** lists each object and the frames it is in.
- **3D Scout Layers:**
  - "In other frames" lists the project's objects that this frame lacks. An object's eye brings it in where it stands in the nearest earlier frame, else the nearest later one.
  - "Delete from every frame…" appears on a picked set, character or prop.
- **A shared change asks first:** "Change in all N frames" redraws and saves the other frames; "Only this frame" (or closing the question) makes this frame's copy a new object of its own.
- **Undo:** a shared change is undone in the open frame only. Undoing it saves again, which asks again.

### As built (steps 4–5)
- **Sets stay loaded:**
  - The live 3D view keeps every set piece it has loaded, parked out of the scene by its file.
  - Opening another frame takes the pieces from there and only places them, applies their edits and shows them. It doesn't load the file again.
  - The project's other sets are loaded in the background when 3D Scout opens.
- **Tweens by identity:** Insert tween puts each set piece, character and prop that both frames have halfway between its two places and turns, matched by object. The camera goes halfway when it moved. This works whether or not the camera moved.

---

## Part B: three tabs — 3D Scout, Storyboarding, Preview

The tabs sit at the top, in this order, after the project menu. They replace today's **Preview** menu and the camera tool.

### 3D Scout: laying out the 3D scene for each frame
- **Left:** the camera pane:
  - the Maya or Blender mouse setting and its help;
  - the crew moves;
  - the lens.

  When a project asset is clicked, it shows the asset viewer's Objects and Style tabs.
- **Centre:** the live 3D view of the open frame, with the move-and-turn gizmo on the picked object.
- **Right:**
  - **Layers**, with smart layers emphasised. Drawn layers still show, but picking one switches to Storyboarding.
  - **Project assets:** import, rename and delete them, and drag them in as sets. Adding characters and props is here too.
- **Bottom:** the timeline. Switching frames stays in 3D Scout.

### Storyboarding: drawing on each frame
- **Left:**
  - the drawing tools: brush, eraser, dodge and burn, move and transform, lasso, fill, colour;
  - brush settings.

  The camera tool is removed from this palette.
- **Centre:** the frame's picture, with its saved 3D view underneath the drawings.
- **Right:** Layers. Project assets are hidden here.
- **Top bar:** the Image menu (adjustments and filters) shows only in this tab.
- **Bottom:** the timeline, with onion skins and Insert tween.

### Animatic (was Preview, then Bulk): work on every frame at once (as built)
- **The list:** every shot on the timeline, each with its picture, its dialogue and its action, typed straight in.
  - "Only shots without dialogue" keeps the shots that had none when it was ticked.
  - Clicking a picture opens that frame in Storyboarding.
  - Under each picture, a slider sets the shot's length (0.2 to 10 seconds).
- **Play:** opens the player over the editor (Animatic or Previz), from the open shot.
- **Show stand-ins:** applies to playback, exports and the list's pictures.
- Tone fill moved to the Image menu as "Auto-fill character tone", for the picked stroke layer. Its fill is a layer right under that stroke layer, shown inside it in Layers, and it moves and deletes with it.
- **Export.**

### Drawing and 3D never mix (as built)
- 3D Scout lets go of a drawn layer. Moving the camera moves everything, and picking a 3D object (in the view or in Layers) puts the gizmo on it.
- Storyboarding lets go of a set, character or prop, and picks the top drawn layer.
- Picking a drawn layer from 3D Scout goes to Storyboarding.

### Switching rules
- **Picking a layer:**
  - a set, character or prop (in Layers or in the view) → 3D Scout;
  - a drawn layer, or a picture-asset layer (a flat image placed by its corners) → Storyboarding.
- **Switching frames keeps the tab you're in.**
- **Preview never switches on its own.**
- The last tab is remembered per project.
- **Keys:** Ctrl+1, Ctrl+2 and Ctrl+3 for the three tabs. (Today's tool keys keep working within Storyboarding.)

### Order of work for Part B
1. The tab bar with the switching rules. 3D Scout takes over the camera tool's code, and the camera tool comes out of the palette.
2. Each tab's panels: assets only in 3D Scout, the Image menu only in Storyboarding.
3. The Preview tab: the player moves out of its pop-up, plus shot notes, the stand-ins switch and Export.
4. A browser test of each tab and of the switching rules, in a scratch project.

---

### Today's menus (confirmed)
- **The Preview menu becomes part of the Preview tab.** Its choices, Animatic and Previz, are the player's mode switch, and the menu button leaves the top bar.
- **The Image menu becomes part of the Storyboarding tab.** Adjustments and filters show there only, and its button leaves the top bar.

## Assumptions to confirm
- Shot notes (dialogue and action) move to Preview only, so they no longer sit under the frame in the other two tabs.
- Export moves to Preview.
- Adding characters and props happens only in 3D Scout.
