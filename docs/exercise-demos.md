# How-to animations

One silent rep of hyPer's own lifter, in "How to do it" on the phone and in the
guide at thehyper.app/how-to/. This holds the decisions, how to add a movement
and what has to be true before one is released.

## The owner's decisions (2026-12-30)

- One original graphite lifter, made in Blender and exported as short silent
  video. Never footage from another fitness product, bought or copied.
- **The weight is the glass.** The lifter, benches and frames are matte
  graphite; what is lifted is the app's smoked glass. It warms from inside while
  it is lifted and is cool again as the rep settles, because heat here means
  what was just done ([Adaptive](adaptive-training.md)). Never on the body, never
  bright, never copper: copper is a best.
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

The order for the other 24, and why it stops at 27: Romanian Deadlift, Seated
Cable Row, Flat Barbell Bench Press, Dumbbell Romanian Deadlift, Bulgarian Split
Squat, One-Arm Dumbbell Row (9); Flat Dumbbell Bench Press, Pull-Up, Chin-Up,
Push-Up, Incline Barbell Bench Press, Machine Chest Press (15, every opening
lift of the built-in plans); Barbell Deadlift, Overhead Barbell Press, Barbell
Row (18, with the website's examples); Leg Press, Barbell Hip Thrust, Leg
Extension, Seated Leg Curl, Lateral Raise, Standing Calf Raise, Incline Dumbbell
Curl, Overhead Tricep Extension, Hanging Leg Raise (27, two thirds of the
exercise entries in those plans).

## Adding a movement

1. Render it on the machine that holds the art (below), and check the video
   against the movement's own lines in
   [movementHowTo](../src/lib/movementHowTo.ts). Where the two disagree, the lines
   win.
2. Put `light.mp4`, `light.webp`, `dark.mp4` and `dark.webp` in
   `native/assets/demos/<slug>/` and the same four in `site/assets/demos/<slug>/`.
   Git keeps identical files once.
3. Add it to `src/lib/exerciseDemos.ts` and `native/src/lib/demoMedia.ts`.
4. Run `node scripts/exercise-guide.mjs`, which writes the guide's pages.

The tests name whatever is missing, too big, noisy or out of date.

## The files

- 720 × 540, 30 frames a second, H.264, no sound track. About 200 KB a movie
  (300 at most) and 20 KB a still (25 at most), so that all 27 in both looks
  stay near 12 MB on the phone.
- The ground is the page's own colour to the edge: chalk #F2F1ED, black #000000.
- The still is the movie's first frame, and the last frame leads back into it.
  The player goes away at the end, so a still from anywhere else would jump.

## Where the art is

Scenes, the body, the scripts that render and the full-quality frames are on the
owner's Windows PC in `F:\hyper-exercise-art`, never in this repository. Its
README says how to render one. The body is MakeHuman's core mesh (CC0).
Everything else in the picture was made for hyPer.

## Traps

- The phone's player is a native package (expo-video), so the first build with
  it has to be a new one; reloading an older build closes on the movement page.
- The guide fetches a whole movie before it plays, because Safari will not play
  from a host that cannot send part of a file. That suits files this small. If
  they move to a media host of their own, it has to allow the site to read them.
