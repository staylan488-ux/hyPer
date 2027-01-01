# How-to animations

One rep by hyPer's own lifter: drawn live in "How to do it" on the phone, to turn
and come close to, and a silent movie in the guide at thehyper.app/how-to/. This
holds the decisions, how to add a movement and what has to be true before one is
released.

## The owner's decisions (2026-12-30)

- One original graphite lifter, made in Blender. Never footage from another
  fitness product, bought or copied.
- **In the app it is live 3D, and no video** (2026-12-31): "it just doesnt make a
  lot of sense to me to even have a video in the app at all". It opens at the
  angle that shows the lift best, so left alone it is as good as one. It may not
  look worse than a rendered video. The squat went first and was approved on the
  phone, look and form, on 2027-01-01. The web keeps its videos.
- **The weight is the glass.** The lifter, benches and frames are matte
  graphite; what is lifted is the app's smoked glass. It warms from inside while
  it is lifted and is cool again as the rep settles, because heat here means
  what was just done ([Adaptive](adaptive-training.md)). Never on the body, never
  bright, never copper: copper is a best. So a push-up or a pull-up, where the
  weight is the lifter, is graphite alone.
- One tap is one rep. Nothing plays by itself, repeats, or starts again after it
  was stopped. Lists stay still.
- The web gets a small public guide for the movements that have an animation,
  linked from the sample workout.
- The owner checks the lifting form personally. No movement is released before
  that.

## Which exercise gets one

Only a shared exercise, by its exact stored name and equipment
([the list](../src/lib/exerciseDemos.ts)). The written lines match typed and
near names too; a picture must not, because nearly the right lift is the wrong
one. An exercise without its own animation keeps its words, and is never lent a
similar one.

The first 15 are every opening lift of the built-in plans. The order for the next
12, and why it stops at 27: Barbell Deadlift, Overhead Barbell Press, Barbell Row
(18, with the website's examples); Leg Press, Barbell Hip Thrust, Leg Extension,
Seated Leg Curl, Lateral Raise, Standing Calf Raise, Incline Dumbbell Curl,
Overhead Tricep Extension, Hanging Leg Raise (27, two thirds of the exercise
entries in those plans).

## Adding a movement

1. Build it on the machine that holds the art (below), and check it against the
   movement's own lines in [movementHowTo](../src/lib/movementHowTo.ts). Where the
   two disagree, the lines win. Export it there; `ADD_A_LIFT.md` beside the art
   says how.
2. `node native/scripts/lift-take.mjs <export folder>` puts it in
   `native/modules/hyper-glass-field/ios/Resources/<slug>.bin`, with how its studio
   was set up. Hold it against Blender's pictures and true points with
   `native/scripts/lift-shots/run.sh`, and look at it from every side, and close
   up where cloth meets skin.
   The push-up and the split squat open from a place that was set in their files
   here: exported again, they need it again.
3. Run `node native/scripts/lift-media.mjs <slug>`, which makes the phone's two
   stills and the guide's movies with the app's own renderer.
4. Add it to `src/lib/exerciseDemos.ts` and `native/src/lib/demoStills.ts`.
5. Run `node scripts/exercise-guide.mjs`, which writes the guide's pages.

The tests name whatever is missing, too big, noisy or out of date.

## The files

- `lifter.bin` holds the lifter every lift shares, and one file for each lift adds
  what moves and what is lifted: 550 to 900 KB each, 750 KB at most on average.
- The phone's stills stand there until the lift is drawn, and where it cannot be.
  They are drawn by the same code from the same place, or the handover shows.
- The guide's movies are 720 × 540, 30 frames a second, H.264, no sound track,
  300 KB at most, and their stills 25 KB. The ground is the page's own colour to
  the edge: chalk #F2F1ED, black #000000. A movie's still is its first frame, and
  its last leads back into it.

## The lifts drawn live

The app draws them with its own Metal code
([LiftWorld](../native/modules/hyper-glass-field/ios/LiftWorld.swift)), not
SceneKit, which Apple has retired, or RealityKit, which cannot light it like the
renders. The studio, the graphite and the glass are the Blender scenes' own
numbers. Change them there and here together.

`native/scripts/lift-shots/run.sh` draws a lift on the Mac with the same code,
without building the app. The squat was within 3 brightness steps of 255 of
Blender's renders on average, and half its points within 0.12 mm (the worst 1.2).

Light and shade are worked out at a part's points and spread between them. So a
long tube needs points along its length, or it takes the dark of its two joints,
and a glass plate needs rings of points across its face, or it takes the dark of
its hole and shows no glow.

## Where the art is

Scenes, the body, the scripts that render and the full-quality frames are on the
owner's Windows PC in `F:\hyper-exercise-art`, never in this repository. Its
README says how to render one. The body is MakeHuman's core mesh (CC0).
Everything else in the picture was made for hyPer.

## Traps

- Numbers pass a lift that is wrong. The first pulldown sat with its back to the
  weights and met every check: look at it as someone who lifts would.
- A hanging lifter with a bar of the stand under their feet looks like someone
  standing on it. Keep clear floor under the soles from the opening angle.
- The guide fetches a whole movie before it plays, because Safari will not play
  from a host that cannot send part of a file. That suits files this small. If
  they move to a media host of their own, it has to allow the site to read them.
