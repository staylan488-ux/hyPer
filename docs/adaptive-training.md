# Adaptive in hyPer

Adaptive is the default layout in both hyPer (`app.hyper.mobile`) and hyPer
Native (`app.hyper.native`). For a comparison build, set
`EXPO_PUBLIC_HYPER_ADAPTIVE=0` before bundling: this
[switch](../native/src/lib/adaptive.ts) changes the layout, never the account or
the app identifier. The previous layout and binaries without the newer glass
keep the earlier views, so both must go on working.

This holds the reasons behind the screens. How they work is in the code and its
tests; don't describe it here.

## Glass

Every piece is the same smoked glass, so heat and height mean one thing
throughout.

- **Heat is what was just done.** A logged set glows for seconds and cools with
  the rest, food glows all day, and a muscle trained today is warm until the day
  is out. Targets is cool glass, since heat is food eaten.
- **It never blames.** A workout's block is as tall as the sets left to do, so
  skipping shortens it and one cut short still ends whole. A muscle past its plan
  is simply solid. Gaining and losing weight look alike, and the weight glass
  never cools for a missed weigh-in. A day that passed without training shows
  nothing.
- **Data never moves on its own.** The weight line and a day's level hold still;
  only the light and the layers under them drift.
- **Copper is a best**, held only against earlier sessions, so one beaten since is
  still that day's. When the sets can't be read, nothing is marked.
- **Logging never waits for the glass**, and coming back never pours a set twice.
- **It stops when it can.** Glass slows once touches end and draws nothing out of
  sight. Every piece rests after three minutes without a touch, because the
  screen stays on during a workout. Reduce Motion keeps the light still. New
  still-life glass starts from
  [LiveGlassView](../native/modules/hyper-glass-field/ios/LiveGlassView.swift).
  `-hyperGlassStats YES` logs frame rate and GPU time.
- **No white or silver bands turning in the red**: they made the Fuel orb look
  like a peppermint.

After changing a muscle's shape in [anatomy](../native/src/lib/anatomy.ts), run
`node native/scripts/bake-body.mjs` and build again; a test fails until then.

## Traps

- Program and Targets save each change by themselves. A removal waits for its
  Undo, and a save that fails says so, keeps the change on the phone and can be
  tried again. Changing a target by hand stops the weekly update, so the first
  Undo of a visit also puts back how the targets were kept.
- In History, the shelves under a piece that is up close take no taps and drop a
  hold already under way. One that got through offered to delete another day's
  workout.
- The run page covers the screen, so a choice asked from it needs
  `presentChoices(…, true)`. Without that it opens underneath, where nobody can
  see it. Start begins acquiring GPS. The run clock and the first split start at GPS lock.
- Changes made to a workout before it starts are kept on this phone for under a
  week, saved with the workout, and dropped if the day is edited in Program.
- A set shows as logged at the tap and saves behind it. The rest starts only
  once the save is confirmed, counted from the tap. A failed set save puts the
  set back, keeps the draft and never starts the rest.

## Decisions

- Late night is local midnight to 3:59 AM, for display only. A snack logged to
  Yesterday at 12:30 AM still counts toward Yesterday with its time kept, and the
  diary date never changes by itself.
- Minus and plus change only this rest, by 30 seconds. Minus dims with 30 seconds
  or less left, so only End rest can cut it short. The movement's saved length
  sits under them and opens its choices in place; once a rest runs to another
  length, Save beside it keeps that one. +30 s alone never saves, since it is
  often tapped on the lock screen or while distracted. Time already rested
  counts toward a new length, and changing one movement's never moves a rest
  that follows another.
- Older days in Fuel show what was eaten, not what was left.
- Calculate and the coach are still forms.

## Simulator checks

Use the Debug app with `EXPO_PUBLIC_HYPER_PREVIEW=1`. The sample user starts in a
workout. `-hyperRoute /today` or `/train` with `-hyperAction beforeWorkout`,
`restDay` or `flexibleDay` checks the plan. On `/train`, `adaptiveLoop` logs a
sample set and ends the rest, `previewMovement` opens its details, and
`previewSession` starts a fresh sample session, checks a saved 87.5 lb × 9 and
finishes it.

Check a slow drag up and a quick flick both ways on every tab, including Today on
a cold launch, and judge the bounce from a recording. Check a short summary and a
full diary, including the last row above the tabs. The keyboard, haptics, frame
rate and the step from a saved set to the timer need the actual phone, where
entries save to the signed-in account.
