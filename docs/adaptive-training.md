# Adaptive in hyPer

Both hyPer (`app.hyper.mobile`) and hyPer Native (`app.hyper.native`) use Adaptive by default. For a comparison build, set `EXPO_PUBLIC_HYPER_ADAPTIVE=0` before bundling. This [switch](../native/src/lib/adaptive.ts) changes the layout without changing the account or the app identifier.

## A day in the app

| Where | First glance | More detail |
| --- | --- | --- |
| Today | The workout, first movement and Start, or the current movement and Resume | The title opens Train. After training, the next session has its own line. On rest days Fuel leads unless the person has arranged the groups. |
| Train | Start beside the plan, then the movements. During a workout, the set being logged | When the next set changes movements, Workout names the next one. After training, tap the next session to preview its movements. This never starts a workout. |
| Rest | Saved set, countdown, next set | Tap the saved line to correct it, the clock to pause or the next lift for its sets. Reorder opens the workout list with the countdown at the top. |
| Fuel | Tide shows calorie progress alongside the remaining calories, protein and Log food. Whole Day summarizes each part of the day. | Tap a period for its entries, the totals for targets and the week, or the date for the calendar. Older days show intake. |
| Log food | Search, camera, barcode and Build a meal appear above up to four suggestions. | Recent and Saved open the full lists. In a meal, a checkmark removes the ingredient from the draft. Review lets you edit portions and log one entry. |
| You | Body weight, trend and Log weight | Tap the weight or trend for history. Preferences reveals food, connections and app settings. |

The main action moves below its reading at larger text sizes. The summaries take the space their text needs. Reserve vertical space for the working set and rest timer, where the keyboard and the next movement share the same screen.

The four tabs are destinations. Editors and option lists open full screen with a way back. Changes to a recipe, weigh-in or workout keep their existing dismissal and data safeguards. iOS permission requests and confirmation alerts still apply.

## Whole Day

Whole Day shows Late night, Evening, Afternoon and Morning in that order, skipping empty periods. The two largest portions by calories lead longer summaries. Open a period to see every entry, most recent first.

Late night covers local midnight through 3:59 AM. This grouping only affects the display. A snack logged to Yesterday at 12:30 AM still counts toward Yesterday, with the time preserved. There is no automatic change of diary date.

## Rest length

Minus and plus change just this rest by 30 seconds. Minus dims with 30 seconds
or less left so only End rest can cut the countdown short. Tap the time to
pause or resume. To save a length for the movement, choose Rest timer from
the workout menu. Time already rested counts toward the new length. If that
time covers the new length, the rest is over.

## Changing what comes next

During rest, tap Reorder beside the next movement. Hold and drag a row to
change this workout's order, or tap another available movement to do it next.
Each drop saves immediately. Supersets move together. The countdown stays
visible and tapping it here returns to rest. When time runs out, the list
stays open and the back button returns to the workout. Finish workout is in
the list's menu.

## Editing

Edit numbers in place using the iOS keyboard. Typing the first digit replaces it, Backspace clears it and leaving without typing keeps it. In Train, Next moves to reps and Cancel restores both numbers and effort from before that keyboard visit. Drag across one figure for small adjustments. VoiceOver retains native text editing. Names, searches and notes keep ordinary iOS text selection.

A saved set contracts into a confirmation and the next lift rises from its preview. Reduce Motion substitutes fades. The rest timer continues when correcting a set. A failed save keeps the draft and never starts rest.

## Simulator checks

Use the Debug app with EXPO_PUBLIC_HYPER_PREVIEW=1. The in-memory sample user starts in a workout. Use -hyperRoute /today or /train and -hyperAction beforeWorkout, restDay or flexibleDay to check the plan. On /train, adaptiveLoop logs a sample set and ends the rest. previewMovement opens its details. previewSession starts a fresh sample session, checks a saved 87.5 lb × 9 and finishes it. These scenarios require sample data.

Check a slow drag up and a quick flick in both directions on every tab, including Today on cold launch. Check the bounce in a recording. The shared Metal background presents with UIKit's transaction so it can keep moving while the scroll view returns. Adaptive uses the native scroll view's release offset to request a refresh and shows progress in the title. VoiceOver keeps the system refresh control. Check both a short summary and a full diary, including the last row above the tabs.

On the gym build entries save to the signed-in account. Check the keyboard, haptics and the transition from a saved set to the timer on the actual phone.
