# Research: a 3D pose from a drawing (future work)

Status: parked (2026-11-28). A record of where the prototype got to and what a full build would take.

## Goal

From a rough drawn figure, get a 3D pose that matches the drawing's composition, orientation, scale and pose, and that
a person could plausibly hold.

## Where the prototype stands

The prototype is a set of scratch scripts, not in this repo. Its results and models are under `~/ai/tests/results/pose/`
and `~/ai/pose/`.

- **Detection:** RTMW finds 2D joints and RTMW3D gives a first 3D lift.
  - Joints the detector can't see get piled at the panel edge.
  - A fake face (the back of a head) scores low, so it can be told apart from a real one.
- **Segmentation:** SAM ViT-H finds each character's outline.
  - It's prompted with that character's joints as positive points and the other characters' joints as negative points.
  - Good on full figures; it leaks onto the floor or the whole frame on close-ups.
- **Fitting:** a 21-joint dummy is fitted in a differentiable render.
  - It's a complete figure with capsules and a soft depth test, about 37 parameters, including camera tilt, head size and
    torso length.
  - 96 starts (12 starting poses × 8 turns) run with Adam, about 25–30 s per character on an RTX 4090.
- **Loss terms:**
  - joints (Cauchy loss);
  - outline coverage, no figure on empty paper, outline along drawn lines;
  - face turned away or hidden when none is drawn;
  - undrawn hands and feet off the frame or behind something;
  - joint limits; a neutral pose; upright; floor contact; balance;
  - body rules from the artist's notes: favour forward bends, limbs in front of the chest, knees bending forward.
- **The line clue:** a near-horizontal stroke across a body part (eye line, shoulder line, waistline) is an arc of a ring
  around it.
  - Its sagitta over its half-chord is the sine of the part's tilt toward or away from the viewer.
  - Straight means level, a smile means seen from above, a frown means seen from below.
  - The eye line sets the head's tilt.
- **Results:** standing and walking figures come out grounded and upright. Sitting and kneeling figures are close.
- **Weak spots:**
  - a forward bend read as a side-on stand;
  - close-up panels;
  - no per-character proportions (a dwarf gets adult proportions).

## Proposed architecture

1. Find each character's outline.
2. Make a first 3D estimate.
3. Check it against hand-drawn landmarks: head, chest and pelvis orientation from the drawn lines, then elbows, hands,
   knees and feet.
4. Guess the overall pose type (standing, walking, sitting, kneeling), then fix known failure cases such as sitting on the
   heels or bending forward.
5. Fit to a skeleton whose bends are limited to what a body can do.
6. Return several candidate poses and let the artist resolve what the drawing leaves open.

Steps 1–5 are roughly what the prototype does. What's missing is a **learned pose prior** in place of the hand-written
body rules, and the **artist's choice among candidates**.

## Prior art

- **Cascadeur AutoPosing:** a chain of about 12 small networks.
  - The first takes 6 points (wrists, ankles, pelvis, neck) and predicts all 43. Later networks take 15, 20 and 28
    points.
  - Physics checks run between levels, and separate small networks decide which way the character faces and how the
    pelvis bends.
  - It works from 3D points placed by an animator, not from a drawing. It's closed and can't be embedded.
  - The staged design is worth copying.
  - Sources: [Cascadeur blog](https://cascadeur.com/blog/general/how-to-use-deep-learning-in-character-posing) and
    [80.lv](https://80.lv/articles/autoposing-in-cascadeur-neural-network-nesting).
- **Lifting 2D points to 3D, including incomplete sets:**

| Model | What it does | Licence notes |
|---|---|---|
| RTMW3D (used now) | 2D joints and a 3D lift | Code Apache-2.0; check the terms of the data the weights were trained on |
| [GFPose](https://github.com/Embracing/GFPose) (CVPR 2023) | Fills in missing joints and samples many possible poses from 2D points | Trained on Human3.6M (research only); repo licence unconfirmed |
| VPoser | Pose prior for SMPL-X | Trained on AMASS: non-commercial |
| [NRDF](https://virtualhumans.mpi-inf.mpg.de/nrdf) (CVPR 2024) | Scores how plausible a pose is | No code licence found; trained on AMASS |
| SMPL-X | The body model | Non-commercial; a commercial licence is available through Meshcapade |

## Licensing

- Every strong learned prior is trained on AMASS, whose [licence](https://amass.is.tue.mpg.de/license.html) forbids
  commercial use without a separate agreement.
- CMU mocap terms are unclear. Some sources say it's free for any use, but the lab's own FBX conversion is
  [CC BY-NC](https://data.4tu.nl/datasets/0448aab2-3332-449f-a8e2-d208cb58c7df). Have this checked before relying on it.
- A product would need a prior trained on data we own or license, in our own skeleton.

## Suggested path

1. **Research test:** add VPoser, or a GMM fitted to AMASS, as a loss term in the fitter. Measure whether it fixes the
   weak cases better than the hand-written rules. Non-commercial use only. You have to download VPoser yourself from the
   MPI site after registering.
2. **If it helps:** train our own small prior Cascadeur-style, as a network that completes the pose from a few points,
   on commercially usable data.
3. **Speed:** start from the RTMW3D lift with about 12 starts instead of 96, then finish with a few L-BFGS steps. The
   target is 2–5 s per character. SAM adds about 0.5 s per character.
4. **Integration:** run it as a local Python service next to the app's existing local service.
   - The app sends the panel, plus any landmarks the artist placed or pinned.
   - The service returns the top 3 poses as joint rotations, the camera, and a score for each.
   - three.js retargets the chosen pose to the rig.
   - Running it in the browser isn't practical: SAM-huge is too heavy, and porting the fitter to WebGPU is a large job.
5. **Artist controls:**
   - pick from the candidates;
   - flip a limb toward or away from the camera, since the depth is ambiguous;
   - drag a joint and refit with it pinned.
6. **Proportions:** set bone lengths per character (a dwarf, a child), so the fitter solves only the pose.
