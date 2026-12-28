---
name: blanc-native
description: Build or change hyPer's React Native app in native/ with the approved Blanc design, the shared ../src logic, and its simulator checks.
---

# Blanc native app

`native/` (Expo, Expo Router) is hyPer's iPhone app. Blanc is its current
design. Look for a new direction only when the owner asks for one.

This file holds what the code cannot tell you: the owner's decisions, traps
that have cost time before, and how to check work in the simulator. For how a
feature works, read its code and tests. Do not add feature descriptions here.

## Architecture

- Reuse, don't copy. Stores, data access, nutrition and training rules come from
  `../src` through `@/…` ([Metro config](../../../native/metro.config.js)); native
  code imports its own files as `~/…`. `src` holds no UI. Before rebuilding a
  flow, read the shared rule in `src/lib` it uses and the tests that cover it.
- [Platform swaps](../../../native/src/platform/) replace the shared modules that
  need the phone. Add a swap rather than importing React Native into `src`,
  mirror it in `native/tsconfig.json` paths, and keep the shared file's exports.
- Shared code that reacts to the app coming back or going away uses
  `@/lib/appVisibility`, never `document`.
- Kept from the Capacitor app so the 2.0 update lost nothing: the sign-in
  session's Keychain items (service `<bundle ID>.auth`), the run recorder's
  UserDefaults keys and the `hyper-theme` key. Do not rename them.
- The launch copy ([launchSnapshot](../../../native/src/lib/launchSnapshot.ts))
  draws a cold start from the last saved data. It never sets a store's loaded
  marker, never feeds a widget or adaptive-target write, never keeps the live
  workout and never runs in preview. Bump `LAUNCH_SNAPSHOT_VERSION` when a
  kept type changes in a way a screen reads.
- The React Compiler (app.json) memoizes every component it can compile. A value
  read during render from outside React (`new Date()`, `today()`, `isToday`) is
  kept with the component's other values, so a screen left open past midnight
  keeps yesterday. Read the day through `useCurrentDayKey` or `useAccountDay`
  ([accountData](../../../native/src/lib/accountData.ts)) and derive dates from
  that key. A ref written inline in JSX drops the memo around it; write it
  through a stable callback.
- Preview mode is the default in development builds: the shared stores run on
  the in-memory sample backend. `EXPO_PUBLIC_HYPER_PREVIEW=0` with
  `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` uses the real
  project. A Release build uses the real project unless the flag is `1`.
- Two builds of one app ([app.config.js](../../../native/app.config.js)): the
  test app by default (`app.hyper.native`, installed beside the released app)
  and, with `HYPER_APP=release`, the released app (`app.hyper.mobile`).
- Prebuilds, widgets, Live Activities and native modules:
  [native validation](../ship-ios/references/native-validation.md).
- Notifications are local only: `enableRemoteNotifications: false` keeps push
  out of the entitlements.
- The run screen draws its own top bar. A modal that shows and hides iOS's
  header is rebuilt, which drops the run.
- WHOOP's return address is `app.hyper.mobile://settings`, the only one the
  whoop-oauth function accepts.
- Barcode scanning (VisionKit) and the camera are unavailable in the simulator.
  Pod install needs `LANG=en_US.UTF-8`.

## Design

- hyPer shouldn't feel like work: not "a list, a form, a markdown file, or a
  spreadsheet" (Sinan, December 2026). A main screen opens on one thing to look
  at, made of the same smoked glass, with a few words and the next action beside
  it. A list is right where someone came to find or pick something. Tuck
  things away without making a maze, and never lose a feature on the way.
- The glass stays quietly alive at rest and is never candy: white or silver
  bands turning in the red made the Fuel orb look like a peppermint. Heat is
  what was just done, and copper marks a best. Why each piece is what it is:
  [Adaptive](../../../docs/adaptive-training.md).
- Keep a busy day as calm to scan as an empty one (Sinan, 2026-12-16). Offer an
  editable answer from the plan and history; the person decides what to log.
- Never present a popup card (Sinan, 2026-12-16): no bottom sheet, `formSheet`,
  card-style modal or overlay that looks like one, with or without the grabber.
  Edit small values in place and push full screens with native swipe-back.
- No cards at rest either: "cheap excuses for a bad UI". They appear only while a
  group on Today is held to be moved, his idea. No scroll bars.
- Numbers use the iOS keyboard. The first digit replaces the old value, with no
  caret, selection highlight or handles, and the keyboard stays up between
  related fields.
- System font only, through the roles in
  [blanc.ts](../../../native/src/theme/blanc.ts). Text fields take `field` or
  `fieldLines`, never body: iOS draws a reused field's placeholder with the
  last one's letter spacing otherwise. Fraunces is for the red italic P alone.
- Colours come from `useBlanc()`: chalk ground (true black in dark), black ink,
  graphite for secondary text. Outside the glass, red is only for live state,
  errors, over-limit and the P. Switches are ink, never iOS green.
- Sentence case, a 16 pt gutter, touch targets of at least 44 pt, weeks that
  start on Monday. No zeros, placeholders or repeated figures. Counts come first:
  "2 bests · Bench Press 185 lb × 6".
- Use the app's own components (Section, Label, Row, SwipeRow, HoldMenu, Capsule,
  RollingText) and iOS's native controls before making new ones.
- "This should work, and it does" (the owner): what can be removed swipes left,
  what has more to do offers it on a long press, a value that looks editable
  opens when tapped, and server data pulls to refresh. A small destructive
  button with no swipe behind it asks first.
- VoiceOver, every text size up to AX5, Increase Contrast and Reduce Motion all
  work, and nothing changes at iOS's default settings: large layouts go behind
  `useLargeText()`. Gestures also exist as custom actions, and visible status
  changes are announced.
- Haptics: a light tap on every control (iOS's tab bar and header items are
  silent, so wire them), select for value changes, success or error for saves,
  none for typing or scrolling.
- Another brand is inspiration for a quality, never something to copy.

## The owner's decisions

Settled; do not reopen or "improve" them without being asked.

- Past target: protein is never red. While bulking or lean bulking nothing
  past target is red; otherwise calories, carbs and fat past target are
  (`warnsOverTarget`). The Monday check-in shows nothing past target in red,
  and the Fuel reminder never mentions being past a target.
- Log food: Photo opens the camera at once, with no chooser first; the barcode
  camera opens only when Scan barcode is tapped. Describe puts the cursor in
  Your meal. Nothing is estimated until Analyze meal; only Snap a meal estimates
  on its own. No food list carries a kcal heading.
- Close the gap opens from one row on Fuel, not a list of foods, which read as
  one more meal. The row says where the picks take the day ("3 of your usuals
  reach 2,411 kcal"), never their sum.
- Food AI defaults to Gemini. While an analysis runs, show the function's
  own steps. Never invent a step or a timed message.
- Train: a movement's set count goes from 1 to 12 whatever the program says.
  Skip is for this workout only and stays on the set page. Reorder is in place.
  Warm-up rows are never logged. Corrections never celebrate.
- Set targets (approved 2026-11-11): Train fills each set with its target
  (one weight for the movement) and one line says only why, never the
  figures; a note takes that line. After a log it says "Target hit" or
  "Beat target · +1 rep", and a missed target says nothing. A target is a
  floor: on a movement's last set the line opens "Target, or more". Rules and
  sources: [set targets](../../../docs/set-targets.md).
- A movement never trained before: its line opens "First time". With a close
  relative in his history set 1 starts light from it and the line names it;
  otherwise the line asks for a weight he could do the top of the range with.
  Each later set follows the set before it. A start is not a target. Never
  start a movement from a machine's numbers.
- "How to do it" starts open for a movement done fewer than three times and
  folded after that; his own fold or open stands until the app restarts. A
  study is named only where it is the reason for a cue. Lines and sources:
  [how to do a movement](../../../docs/movement-how-to.md).
- Add a movement and Add a superset on a live workout open on up to three rows,
  "Fits today" or "Pairs well", each with its muscle's week as a count ("3 of 8
  sets so far this week") and nothing else. A superset in the program editor
  opens on "Pairs well" too, counted in the program's planned sets. Past workouts
  and adding to a program keep the plain list. Rules: [training volume](../../../docs/training-volume.md).
- Sets are rated in reps in reserve by default (Sinan, 2026-11-13), stored
  as RPE (2 in reserve = RPE 8); RPE is a per-phone choice in You › App. A
  rating is never carried over from another set: only a tap saves one.
- A finished workout names new records and "N targets hit" (Sinan's pick,
  2026-11-12, over "N of M"); with no targets, "N sets beat last time".
- Editing targets: a new calorie figure carries carbs and fat with it;
  protein never moves.
- Today fits one screen. The recap and each muscle's sets are one tap away.
- Attendance is never graded (2026-11-12, after the app told him he trains
  3 of 6 planned days: "i only train 3 because ive been lacking hard"):
  - The plan is the plan. The app never works out how many days he "really"
    trains, never says it, and never offers to shrink the plan.
  - It says what is done and what is next, never what was missed: no
    "behind", "missed", "only", "low" or "under" about his own weeks, no count
    of skipped sessions, no red, no finished week set against its plan.
  - Band words (low, solid, high; `src/lib/muscleVolume`) describe a
    program's design only, never his own weeks.
  - A skipped day changes nothing: the schedule picks up where he left off
    (`plannedDayForDate`).
- The molten glass behind the four tabs
  ([GlassField](../../../native/src/components/GlassField.tsx)), judged on his
  phone on 2026-11-09, and the rule for anything else that moves behind the app:
  it must feel rendered in the app, never "like a video playing in the
  background" (the display's full rate, one field shared by all tabs); quiet,
  "something that you notice"; and light on the battery, fading out 15 s after
  the last touch, never frozen on screen. Reduce Motion holds it still.

## Traps

- The touch that swipes a row also lifts as a press on the row under it, so a
  row's tap and long press start with `if (closeOpenSwipeRow()) return;` (Row
  does).
- Rest starts only after a set saves; a failed save keeps the numbers and the
  button becomes Retry. Once the signal is back it goes up by itself, unless its
  numbers were changed. With no signal a load fails at once, not after the
  client's seconds of trying again, so every load needs a way back: a page that
  says it could not load passes its Retry to
  [useRetryWhenBack](../../../src/hooks/useRetryWhenBack.ts), and one that fails
  without a word runs again on `useSignalReturns`. Never take a failed load for
  an empty answer: a food logged on one went into no meal.
- A screen with unsaved edits uses `useLeaveGuard`
  ([leaveGuard](../../../native/src/lib/leaveGuard.ts)). Never re-dispatch the
  held action straight from `usePreventRemove`'s callback; the guard is still
  on and asks again forever.
- A sideways swipe on a pushed screen is iOS's swipe-back. Horizontal paging
  there uses a paging ScrollView, which iOS lets win, never a gesture-handler
  fling.
- Never scroll a large-title screen programmatically to "the top": it fights
  the title and short pages snap back.
- An animated style that Reanimated parses from a string (a shadow, a colour)
  writes its numbers with fixed decimals, as
  [liftShadow](../../../native/src/lib/liftShadow.ts) does: near 0 JavaScript
  writes "1.6e-7", Reanimated's parser throws, and a release build closes. Its
  resting value is written out too, never `undefined`, or the view keeps the
  last value it drew.
- `accessibilityLiveRegion` does nothing on iOS, and a test forbids it.
  `onMagicTap` does not fire on React Native 0.88's New Architecture.
- An animation marked `ReduceMotion.Never` needs its own plain fade.
- The simulator hides what matters about the glass: its screen is 60 Hz, and
  its tab bar never switches between light and dark glass. Judge smoothness,
  tab changes and the tab bar on the phone, early. Frame rate from the phone:
  `xcrun devicectl device process launch --console --terminate-existing
  --device <id> app.hyper.native -- -hyperGlassStats YES` (ending that command
  ends the app, and the owner must keep the app in front).
- Give a view under the tab bar no native background colour of its own. iOS
  reads it for the bar's light or dark glass even when something opaque covers
  it; one left over from the other appearance turned the bar white on one tab
  until a relaunch.
- A SwiftUI `Host` sized by `matchContents` takes `ignoreSafeArea="all"`, or
  a picker sticks under a sheet's header while the sheet scrolls.
- iOS only shrinks the tab bar on pages that scroll well past the screen; tab
  root pages use TabScroll, which gives any scrolling page enough travel.
  Re-measure its insets if iOS changes its bars.

## Checks

- `cd native && npx tsc --noEmit`. It also type-checks the shared code the app imports.
- Simulator: `node native/scripts/sim-app.mjs <udid>` puts the current app on a
  booted simulator, then start Metro (`cd native && npx expo start --port 8081`)
  and open the app. It reuses an app any checkout on this Mac already built and
  compiles (CocoaPods required) only when Swift, app config, the widgets or a
  package changed, so run it instead of xcodebuild or `expo run:ios`. A
  TypeScript change needs neither: reload. Prefer this development build over
  Expo Go: links opened with `xcrun simctl openurl` stop at an "Open in …?"
  prompt that a script cannot answer.
- Motion: record a cold launch with `xcrun simctl io <udid> recordVideo`, slice it
  with ffmpeg and check the frames; a still screenshot cannot show a handover
  jump or a stutter.
- Debug builds accept launch arguments for headless checks
  ([devLaunch](../../../native/src/platform/devLaunch.ts)), for example
  `xcrun simctl launch <udid> app.hyper.native -hyperRoute /train -hyperAction logSet`,
  then `xcrun simctl io <udid> screenshot <file>`. Check light and dark
  (`xcrun simctl ui <udid> appearance dark`). devLaunch lists every
  action.
  `-hyperGlassLevel off|faint|soft|full` compares the glass's strengths and
  `-hyperGlassStats YES` logs its frame rate.
- Several screens, or one after an edit: don't launch again and sleep. With the
  Debug app open, `curl 'localhost:8081/hyper/go?route=/train/history'` opens a
  screen and answers when it is still, in about a second; take the screenshot
  then. After a launch, the same address without a route answers once the app is
  up. The glass and the liquid keep drifting, and a `-hyperAction` runs on its
  own timer: wait for those. An answer that names an error means it isn't there.
- Accessibility: `xcrun simctl ui <udid> content_size accessibility-extra-extra-extra-large`
  shows AX5 (`large` is the default) and `xcrun simctl ui <udid> increase_contrast enabled`
  the contrast palette. A script can't drive VoiceOver in the simulator: use
  Accessibility Inspector on the Mac, or the phone.
- Lock screen and Dynamic Island: a UI test presses Home
  (`XCUIDevice.shared.press(.home)`) or locks the simulator with the private
  `pressLockButton` selector, then saves `XCUIScreen.main.screenshot()`. A card's
  buttons are SpringBoard elements. iOS can redraw a card late, so a rest that
  ran out with the app away may read 0:00 until the app returns.
- Runs: start a route with `xcrun simctl location <udid> start --speed=3.4
  --interval=1 <lat,lon> <lat,lon> …` and pick Real GPS on the run screen;
  `simctl location <udid> clear` afterwards.
- Sign-in and real data: never test against production without the owner's
  approval. Run a local backend with `supabase start` from a scratch workdir
  holding `supabase/schema.sql` as its one migration, grant table access to the
  `authenticated` role there (newer local stacks no longer do), create a test
  user through the local auth admin API, and point Metro at it with
  `EXPO_PUBLIC_HYPER_PREVIEW=0`, `EXPO_PUBLIC_SUPABASE_URL` and the local anon key.
- TestFlight: [the release guide](../ship-ios/references/release.md).
- Real-account phone builds: `native/scripts/build-phone.sh [device-id]` builds
  Release against production and, with a device id (`xcrun devicectl list
  devices`), installs and opens it; `HYPER_APP=release` replaces the released
  app instead of the test app. Ask the owner before installing. A locked phone
  refuses the launch, but the install lands. Run `use-rn-core.sh Debug` before
  the next simulator build.
- A simulator run does not prove device behaviour, haptics or performance.
