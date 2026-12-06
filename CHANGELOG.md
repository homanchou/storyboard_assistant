# Changelog

What changed in each release of Storyboard Assistant. The release build copies a version's section here into its GitHub release notes, so keep each bullet on one line (GitHub shows a line break as a break).

## v0.1.4 (not released yet)

### 3D Scout: the camera

- **Every move follows the camera's own direction.** Dolly goes along the lens and truck along the camera's sideways line, also after panning, tilting or arcing, and also with the mouse wheel and the Blender / Maya mouse moves. Before, dolly and truck slid off sideways after a few other moves.
- **Two cameras.** The story camera is the one the timeline and exports use, one per frame, as before. The new admin camera is one camera for the whole project: it stays where you left it from frame to frame and never shows in the timeline. Tabs over the view switch between Story, Admin and Both (side by side, both live). The admin view shows the story camera as a camera shape with its view cone, moving live as the story camera moves.
- **Blender / Maya orbit keeps its distance.** Middle-drag (Blender) or Alt + left-drag circles the picked object (the middle of the outlined ones), else what is in the middle of the frame, at the same distance all the way round; before, it turned around a point that could be far off, so the camera crept forwards and back. A middle-drag that starts on the gizmo orbits too, instead of doing nothing.

### 3D Scout: moving objects

- **Move one object of a set** (the anvil, a wall) with the same arrows used to pick what the camera circles: click it, drag its arrows; click its arrows without dragging for rings to turn it. Esc lets go; Undo takes it back.
- **Shift-click to move several objects together**: Shift-click adds an object to the ones selected, or takes it away again; the arrows and rings move and turn them all at once, as one Undo.
- A move changes this frame only (the usual way: duplicate a frame, then move things in the copy). A bar under the view then offers **Also in the other frames**, without stopping you: keep moving, and earlier moves stay in its list to carry over later.
- The player glides moved objects from one frame to the next.

### Storyboarding: filters

- **Radial blur (spin / zoom)**, like Photoshop's: Spin smears along circles round a centre, Zoom along lines out from it; use either or both. Click or drag on the preview to put the centre (Middle puts it back). With a lasso selection it blurs inside the selection only, centred on the selection.
- **Every filter starts at nothing** (blur 0, spin and zoom 0, sharpen 0, desaturate 0, edge lines 0), not at the last settings used: dial each one in from the original.

## v0.1.3 (2026-12-03)

### 3D Scout: the camera

- **Click something to circle it.** With Arc / Crane picked, click a piece of the set, the floor or a stand-in in the view: Arc and Crane then circle that spot (marked with a ring, the piece outlined), not the middle of the frame. The button shows the arm's length and what is circled; click empty space, or × on the button, to go back. A click picks the one piece, not the whole set.
- Dragging on a move's button also picks that move.
- Truck, pedestal and dolly go about half as far per drag in the view.

## v0.1.2 (2026-12-02)

### Updates

- **Check for updates.** The app can update itself: click Check for updates… on the first screen (it reads Update to … when there is a newer version), or in the project menu or the About box. It shows what changed, then Download and install downloads the new version, checks it, closes the app, swaps the new version in and opens it again. No Terminal and no install script; projects and settings are kept. If the app cannot change the folder it is installed in, it says so and nothing changes.

### 3D Scout: the camera

- **Arc and Crane circle what is in the middle of the frame**, also after panning, trucking or dollying: the first thing drawn there (clipped and hidden pieces are skipped), else the floor ahead. The Arc / Crane button shows the crane arm's length.
- **Drag on a move's button to jog it finely**: 0.1″ or 0.1° a pixel (Shift: a quarter of that). A click still picks the move.
- A drag in the view moves the camera about twice as far as before, and a quick steady drag a little further; each step is still limited, so a pen flick cannot throw the camera. With a mouse, the pointer is held while dragging, so a drag can go past the edge of the view.

## v0.1.1 (2026-12-02)

### 3D Scout: the camera

- **Choose how the mouse moves the camera.** The Controls menu at the top of the Camera tab offers Camera buttons (the default), Maya or Blender. With Camera buttons, pick a move (Pan / Tilt, Truck / Pedestal, Arc / Crane, Dolly, Zoom, Dutch), then drag in the view; Shift drags finely, and double-clicking a move resets it. With Maya or Blender, the view takes that program's mouse and keys, and the move buttons are turned off.
- **No more limit on how far the camera goes.** Dolly, truck, pedestal, the scroll wheel and panning could stop short (for example at 39′ of dolly in a big scene), and dollying through a room stopped before its far wall. Only the speed is limited now: a pen flick or a missed mouse release still moves the camera one small step, never across the scene.
- **Frame scene** (at the bottom of the Camera tab) points the camera back at the whole scene.
- With Camera buttons, Alt + drag no longer sets off camera moves by accident.
- The help bubble (ⓘ beside Controls) matches the controls picked, and calls a move of the camera in or out a dolly; only the Zoom move and the focal length zoom the lens.

### 3D Scout: seeing inside a closed set

- **Near clip.** Nothing nearer the camera than this distance is drawn, so you can see past a wall into the room. It starts at 5 ft. Type a distance (0 turns it off), or press the drag bar and drag left or right to move it a tenth of an inch per pixel (Shift: a fortieth); the arrow keys nudge it an inch. The target button sets it for you: click it, then a wall in the view, and the near clip goes just past that wall, short of what is behind it. Each frame keeps its own near clip.
- **Hide objects.** If a model is made of separate pieces (walls, ceiling, furniture), click Hide objects… in the Camera tab, then click pieces in the view to hide them in this frame. The **Hidden** tab lists what is hidden in the frame, with Show and Show all. Hidden pieces are saved with the frame and can be undone.

### Frames and sets

- **A new project starts with a frame.** 3D sets are looked at inside a frame, so each frame keeps its camera, near clip and hidden pieces. Clicking a 3D asset no longer opens it on its own: drag it onto a frame, or right-click it and choose Add to the frame, or New frame with this set.
- The 3D Scout panel always opens on the Camera tab, also when a set is added or another frame opens.
- **Drop an asset anywhere in the Layers panel** to add it to the frame (the panel is outlined while you drag over it). Dropped on a layer, it still goes just above or below that layer.

### Importing a model

- The scale figure in the scale dialog stays visible even when it is inside a closed model (it shows through the walls).

## v0.1.0 (2026-11-29)

- First release: Windows (x64) and Mac (Apple silicon) builds.
