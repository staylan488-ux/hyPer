# Adaptive in hyPer

Both hyPer (`app.hyper.mobile`) and hyPer Native (`app.hyper.native`) use Adaptive by default. For a comparison build, set `EXPO_PUBLIC_HYPER_ADAPTIVE=0` before bundling. This [switch](../native/src/lib/adaptive.ts) changes the layout without changing the account or the app identifier.

## A day in the app

| Where | First glance | More detail |
| --- | --- | --- |
| Today | The workout's glass beside what comes first and Start, or the current movement and Resume. Tide beside the calories left and Log food. The week's workouts on a shelf | A title or its object opens Train or Fuel. After training, the block opens the summary and a line names the next session. On rest days Fuel leads unless the person has arranged the groups. |
| Train | The first lift with its target and Start, then the rest of the day as one sentence. During a workout, the set being logged | Edit, or a tap on the sentence, opens the movements in place. Other days, Program and Schedule sit at the foot. Skip sits beside effort and Plates and says how many sets it drops. When the next set changes movements, Workout names the next one. After training, the next session is named with its movements; tapping it opens it to look at or change and never starts a workout. |
| Rest | The workout's glass, saved set, countdown, next set | Tap the saved line to correct it, the clock to pause or the next lift for its sets. Reorder opens the workout list with the countdown at the top. Skip drops the next movement, or what is left of it, and ends the rest when nothing follows. |
| Fuel | Tide shows calorie progress alongside the remaining calories, protein and Log food. Whole Day summarizes each part of the day. | Tap a period for its entries, the totals for targets and the week, or the date for the calendar. Older days show intake. |
| Log food | Search, camera, barcode and Build a meal appear above up to four suggestions. | Recent and Saved open the full lists. In a meal, a checkmark removes the ingredient from the draft. Review lets you edit portions and log one entry. |
| You | Body weight, trend and Log weight | Tap the weight or trend for history. Preferences reveals food, connections and app settings. |

The main action moves below its reading at larger text sizes. The summaries take the space their text needs. Reserve vertical space for the working set and rest timer, where the keyboard and the next movement share the same screen.

The four tabs are destinations. Editors and option lists open full screen with a way back. Changes to a recipe, weigh-in or workout keep their existing dismissal and data safeguards. iOS permission requests and confirmation alerts still apply.

## Whole Day

Whole Day shows Late night, Evening, Afternoon and Morning in that order, skipping empty periods. The two largest portions by calories lead longer summaries. Open a period to see every entry, most recent first.

Late night covers local midnight through 3:59 AM. This grouping only affects the display. A snack logged to Yesterday at 12:30 AM still counts toward Yesterday, with the time preserved. There is no automatic change of diary date.

## Tide

Tide is the day's calories in the same smoked glass as the workout's block. The
food logged last glows at the surface and the heat soaks down through the
layers under it as the day fills, so a fuller orb is a hotter one. The whole
orb is lit just before the target, and reaching it presses the P into the glass
for a moment. Its fire (`ember` in
[TideShaders](../native/modules/hyper-glass-field/ios/TideShaders.swift)) is a
deeper version of the block's in
[PourShaders](../native/modules/hyper-glass-field/ios/PourShaders.swift): a set
glows for seconds, the orb all day. Avoid white or silver bands turning in the
red, which made the orb look like a peppermint.

## The workout's glass

A workout is a block of glass, built one logged set at a time
([WorkoutGlass](../native/src/components/WorkoutGlass.tsx),
[pourModel](../native/src/lib/pourModel.ts) and `HyperPour` in
native/modules/hyper-glass-field). The saved set contracts into it and pours in
as a molten layer. That layer cools as the rest runs down, holds its heat while
the rest is paused and has set when the time is up. Each movement has its own
smoky tone, and layers stay in the order they were logged, even when a set is
corrected later.

The block is as tall as the sets left to do, so skipping makes it shorter and
a workout cut short still ends whole. A flexible workout keeps room for more.
The last set starts no rest: its layer pours on All sets logged and sets in a
few seconds. Light then drifts through the finished block, so it stays alive
the way Tide does.

Logging never waits for the glass. Coming back to it never pours a set twice.
It draws at the screen's full rate for a pour, slows after 15 seconds and stops
once the glass has set or a pause has lasted 15 seconds. The finished block's
light comes to rest after three minutes, because the screen stays on during a
workout, and moves again when you come back. Reduce Motion shows the new layer
in place and keeps the light still. Larger text puts the timer first. VoiceOver reads it as
the sets done. An older binary leaves it out. `-hyperGlassStats YES` logs its
frame rate and GPU time as `[pour]`.

## Today

Each part of the day is a few words and one action beside the thing being made
([DayScene](../native/src/components/DayScene.tsx)). Fuel's own page uses the
same layout, so an orb looks and reads the same in both places.

- **Before training** the block is empty, with the sets to do etched into it in
  each movement's tone (`ahead`, from `aheadOf`). Changes made on Train show
  here too. A rest day, or a day with nothing planned, is only words.
- **During a workout** the block stands at its level and cools with the rest.
  The etching shows what is left. A set that poured on Train is not poured
  again here.
- **After training** the finished block stays, with its records lit while the
  saved sets still match them.

[WeekShelf](../native/src/components/WeekShelf.tsx) stands each finished
workout on its day as a small block, taller for more sets. Those blocks are
drawn once and then cost nothing. Today and the planned days after it keep an
empty place; a day that passed without training shows nothing. The shelf takes
no room until there is something to put on it. If the sets cannot be read, a
trained day is a plain filled shape.

Short phones tighten the space around each part so the week stays above the tab
bar. Larger text puts each object under its words and leaves out the shelf.

## The finished piece

Finish ends on the same block ([FinishedPiece](../native/src/components/FinishedPiece.tsx)).
If the glass was on screen, it holds still while the page fades in behind it,
then grows into its place, closes over the sets that were never logged and
cools. Finished from a set, or from Today, it fades in where it belongs. Train
keeps its page up underneath until then (`useLeaving` in finishWorkout).

Each movement's words sit level with its layers, first trained at the floor. A
set that broke a record keeps a warm vein in its layer, and the line beside it
says which record. Under the block come the targets hit, the weight lifted and
the time. A workout left short says "5 of 9 sets", never complete. Larger text
lists the movements under the block. Without the glass (an older binary), the
words stand by themselves. The earlier layout keeps its receipt.

## Progress

Progress opens on the week as a body of the same smoked glass, front and back
([WeekBody](../native/src/components/WeekBody.tsx)). A muscle turns from clear
to solid as its planned sets are done; past the plan it is simply solid, never a
warning. With nothing planned each set adds a little less than the one before.
Muscles trained today are warm: hot for half an hour, cooling over ten, with a
low glow until the day is out, and cold by the next day
([bodyGlass](../native/src/lib/bodyGlass.ts)). Only sets logged as they were
done warm it, not a past workout filled in later.

Tap a muscle for its sets, its plan and what trained it. The rest step back and
nothing on the page moves. Tap it again, or beside the body, to let go. All
muscles opens the full list, at the chosen muscle if there is one, with the
program's week and the usual one behind each row. VoiceOver has the body as one
adjustable element. The previous layout and older binaries keep the flat figure.

The glass is drawn from the app's own muscle shapes, baked once into
`body.bin`. After changing a shape in
[anatomy](../native/src/lib/anatomy.ts), run
`node native/scripts/bake-body.mjs` and build again; a test fails until it has
been. [BodyShaders](../native/modules/hyper-glass-field/ios/BodyShaders.swift)
lights it. It moves as slowly as Tide at rest, answers a touch at the display's
full rate, holds still with Reduce Motion and stops when Progress is not in front.

Training time is one row: this week's hours, or last week's until this week has
some. It opens the eight-week chart.

Nutrition is the seven days before today as small orbs of Fuel's glass, cooled
([WeekOrbs](../native/src/components/WeekOrbs.tsx)). Each is as full as its day
came to the calorie target. A day that reached it glows all the way up, one past
it where that is a warning glows red and so does its weekday, and one with
nothing logged is clear. The words give the average of the logged days. Tap a
day, or hold and slide across them, for its calories and protein. Calories and
protein opens the bar charts, for a week to three months. The row fills one day
after another the first time it scrolls into sight.

The body and the orbs share one view for their pacing
([LiveGlassView](../native/modules/hyper-glass-field/ios/LiveGlassView.swift)).
New still-life glass should start from it.

## You

You opens on the latest weigh-in over its trend, drawn as the lit top of a bed of
layered glass ([WeightHero](../native/src/components/WeightHero.tsx)). It is hot
where it is newest and cools to grey going back; the specks are the weigh-ins
themselves. Gaining and losing look alike, and it never cools for a missed
weigh-in. Tap anywhere on it for Body weight. Log weight sits under it.

The line is data, so it never moves on its own: only the light and the layers
below do. [weightGlass](../native/src/lib/weightGlass.ts) gives it the same three
months, range and left-out mis-reads as the small chart it replaced, so a steady
weight stays nearly level. It settles into shape the first time it is seen, and a
weigh-in just logged flares and moves it to its new shape. With one weigh-in it
lies level and lit, with none level and cold. The previous layout and older
binaries keep the small chart.

Body weight is the latest weigh-in, its chart and three rows: All weigh-ins,
Units and Apple Health. It doesn't list the recent ones again, since the chart
shows them and All weigh-ins holds them all. A mistyped one is deleted by
holding the latest, or by swiping it in All weigh-ins.

## Program

It opens on the day that is up next, as a block of glass: a layer for every set
planned, the first movement on top, each movement's name and targets beside its
own layers. The other days stand small in a row along the bottom. Flick
sideways, or tap one there.

Tap a movement, or its layers, and it lights up while the rest dim. Its sets and
reps take the row's place, with Swap, Superset, Set range and Remove under them,
and a set added is a layer that grows. Nothing asks to be saved. A change saves
itself a moment after the last tap, and at once when the page or the app is
left; a removal waits for its Undo. A save that fails says so under the day's
name, keeps the change on this device and tries again when tapped or when the
app comes back. Changes an earlier visit could not save are offered there too.

The last place in the row is the week: the glass body, solid where a full week
of the program gives a muscle about ten sets. Tap a muscle for its sets and what
trains it. One left low is named with the quickest fix and an Add button. All
muscles keeps the full list.

The program's name in the bar switches programs or starts a new one. The bar's
menu has the day in front (also on a hold), adding a day, the full editor, the
schedule, Adaptive schedule, the training mode and Delete program. In Flexible
the quick starts take the days' places, each with its Start, and there is no
week.

One Metal view (HyperPlanView) draws every block. programDays.ts says where
each stands and programEdits.ts does the saving, on the same edit store as the
full editor, so the exercise picker and the reorder sheet work on it too. At the
largest text sizes the words go under the glass. The old layout and older
binaries keep the list.

## Targets

A full day as one orb: Fuel's orb when it is full, in cool glass, since heat is
food eaten. Protein, carbs and fat are its layers, each as big as its share of
the calories, with its number beside it. The calories stand over it with why
they are what they are ("Maintain, right at your daily burn"), which opens Daily
burn.

Tap a layer or its number and it lights up while the rest dim. Drag its edge or
use minus and plus, and the others make room so the day still adds up: carbs and
fat keep their split when protein moves, carbs and fat trade with each other,
and protein stays put when the calories change. Tap the calories to change
those; the page says how far they are from the daily burn. Exact numbers are
typed from the bar's menu.

A change saves itself, as Program's do, and makes the targets set by hand, which
stops the weekly update. The page says so with an Undo, one change at a time,
and the first Undo of a visit puts back how the targets were kept as well. "Let
them adapt" hands them back to the weekly update, and has an Undo too. One line
under the orb carries whatever is news: a save that failed, a change to take
back, this week's change, an offer, macros that don't add up, or how the targets
are kept. Macros that come to less than the calories leave the top of the orb
empty.

HyperSharesView draws the orb. targetGlass.ts holds the sums and words,
targetEdits.ts the saving and Undo, targetResume.ts the way back to adapting. At
the largest text sizes the numbers go under the orb. The old layout and older
binaries keep the list. Calculate and the coach are still forms.

## History

It opens on the month as shelves, one for each week: a workout is a block of
glass, taller for more sets, with a layer for each movement, and a run or swim
is a pebble, longer for more time. Several pebbles in a day are piled up.
Today's workout is still warm, and one under way leads back to Train. A week
with nothing on it is only its days.

Tap a piece and it lifts off its shelf until it fills the screen, now with a
layer for each set, while the rest fold into a strip along the bottom. Flick
sideways or slide along the strip for another, past either end for the next
month. Pull down or go back to put it on its shelf. Tap it to open it, hold it
(there or on its shelf) to edit, merge or delete. An empty day opens too, with
Add activity. The bar's plus adds to the day in front, or to today from the
shelves.

A layer burns copper where that day set a best, by the finish page's rules
(recordsOnTheDay in src/lib/movementHistory.ts). Each session is held only
against earlier ones, so a best beaten since is still that day's. The shelves
show first and the copper follows once every set has been read. When it cannot
be, nothing is marked. The words count first: "2 bests · Bench Press 185 lb × 6".

One Metal view (HyperShelfView) draws every piece, so they can all move at
once: historyShelves.ts says where each stands, historyMotion.ts how they move.
It rests at 30 frames a second. While a piece is up close the shelves under it
take no taps and drop a hold already under way: one that got through offered to
delete another day's workout. With Reduce Motion the two fade. Older binaries
and the old layout keep the calendar and its list.

## Run

Before a run, the way ahead is a path of glass. A long run is one unbroken path
with your last run's distance beside it. Splits cut it into stones, each as long
as its split, and every length is in one row over Start: 100, 200, 400, 1600, a
distance you type, or By hand, where only the first stone is cut because you cut
the rest as you go. Light drifts through the glass and now and then a glint sets
off down it.

Start sends heat up the path from your feet, and the run's numbers come in over
it. The clock starts with the tap, not with the numbers. An interrupted run lies
whole and still warm at your feet, and Resume sends the heat on from there. With
Reduce Motion, VoiceOver or large text the numbers come at once. What stops a
run from starting, location being off or a distance that can't be a split, is
said under the title and the path moves down to make room. During a run and
after it, the pages are as they were.

HyperPathView draws the path, and only marches through the glass between where a
line of sight enters and leaves it, which keeps it as light as the other pieces.
runPath.ts holds where it stands and what the page says, runSetup.ts what a run
is set up with (shared with the old layout, which older binaries keep), and
RunAhead.tsx the page. The page covers the screen, so a choice asked from it is
presented with `presentChoices(…, true)`; without that it opens underneath,
where nobody can see it.

## Rest length

Minus and plus change just this rest by 30 seconds. Minus dims with 30 seconds
or less left so only End rest can cut the countdown short. Tap the time to
pause or resume. To save a length for the movement, choose Rest timer from
the workout menu. Time already rested counts toward the new length. If that
time covers the new length, the rest is over.

## Changing a workout before it starts

Open the movements on Train to reorder them by hold and drag, or tap one to
swap, skip or see its history. Add brings in another. Changes are for the next
time that day is trained: they are kept on this phone for under a week, saved
with the workout when it starts, and dropped if the day is edited in Program.
Undo changes puts the day back as planned. Today shows the changed day.

Start keeps the first lift and its numbers where they already are.

## Changing what comes next

The workout's name or Workout at the foot opens the day, as does Reorder during
rest. It is the run of movements from the page before Start: finished ones with
what was lifted, the one up now largest, and the rest as planned. Tap a movement
for its choices: do it now (next, while resting), swap, skip, or its sets and
note. A finished one opens its sets. Hold and drag to change this workout's
order. Each drop saves immediately. Supersets move together. The countdown stays
visible and tapping it here returns to rest. When time runs out, the list
stays open and the back button returns to the workout. Finish workout is in
the list's menu.

## Editing

Edit numbers in place using the iOS keyboard. Typing the first digit replaces it, Backspace clears it and leaving without typing keeps it. In Train, Next moves to reps and Cancel restores both numbers and effort from before that keyboard visit. Drag across one figure for small adjustments. VoiceOver retains native text editing. Names, searches and notes keep ordinary iOS text selection.

A saved set contracts into the workout's glass and the next lift rises from its preview. Reduce Motion substitutes fades. The rest timer continues when correcting a set. A failed save keeps the draft and never starts rest.

## Simulator checks

Use the Debug app with EXPO_PUBLIC_HYPER_PREVIEW=1. The in-memory sample user starts in a workout. Use -hyperRoute /today or /train and -hyperAction beforeWorkout, restDay or flexibleDay to check the plan. On /train, adaptiveLoop logs a sample set and ends the rest. previewMovement opens its details. previewSession starts a fresh sample session, checks a saved 87.5 lb × 9 and finishes it. These scenarios require sample data.

Check a slow drag up and a quick flick in both directions on every tab, including Today on cold launch. Check the bounce in a recording. The shared Metal background presents with UIKit's transaction so it can keep moving while the scroll view returns. Adaptive uses the native scroll view's release offset to request a refresh and shows progress in the title. VoiceOver keeps the system refresh control. Check both a short summary and a full diary, including the last row above the tabs.

On the gym build entries save to the signed-in account. Check the keyboard, haptics and the transition from a saved set to the timer on the actual phone.
