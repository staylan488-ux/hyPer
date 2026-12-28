# Weekly sets per muscle: what the numbers rest on

The rules live in `src/lib/muscleVolume.ts` (counting, bands, the program's
week, done of planned, the usual week) and `src/lib/volumeSuggestions.ts`
(one-tap fixes for a program). This note says where each number comes from.
Read 2026-11-12.

## Sources

- **Pelland et al.**, "The Resistance Training Dose-Response: Meta-Regressions
  Exploring the Effects of Weekly Volume and Frequency on Muscle Hypertrophy
  and Strength Gain", Sports Medicine,
  <https://doi.org/10.1007/s40279-025-02344-w>. The published article is behind
  a login; the full text read here is the open preprint, SportRxiv 460 v2
  (last modified September 2024):
  <https://sportrxiv.org/index.php/server/preprint/view/460>. 67 studies,
  2,058 participants. If the published numbers differ, the published ones win.
- **Remmert et al.**, "Is There Too Much of a Good Thing? Meta-Regressions of
  the Effect of Per-Session Volume on Hypertrophy and Strength", the same
  group's companion analysis, SportRxiv 537 (last modified March 2025):
  <https://sportrxiv.org/index.php/server/preprint/view/537>.
- The app's own research notes, `src/lib/evidence/snapshot.ts` (imported from
  Chris Beardsley's articles). The ones used here:
  `volume-track-volume-as-the-number-of-sets-taken-close-enough-to-fai` (count
  hard sets), `volume-do-not-add-weekly-volume-sets-unless-you-have-stopped-progre`
  (more sets is not a default) and
  `volume-expect-different-muscles-e-g-quads-vs-side-delts-to-have-dif`.

## Counting: 1 for the main muscle, 0.5 for the second

Pelland et al. counted every study three ways: indirect (synergist) sets as 1
("total"), 0.5 ("fractional") or 0 ("direct"). For hypertrophy the fractional
count fit best, with strong evidence over total and very strong evidence over
direct (2 × log Bayes factor 9.48 and 10.29; section 4.4 of the preprint). The
app already counted this way (`computeWeeklyVolume`), and the new rules keep it.

A press filed under `shoulders` with `front_delts` second is one muscle, so it
counts once, not 1.5.

## The three bands

Same edges for every muscle, in fractional sets a week:

| Band | Sets a week | Rests on |
|---|---|---|
| Low | under 4 | Table 2A of Pelland et al.: 4 fractional sets is the minimum effective dose, the smallest weekly volume whose predicted growth passes the smallest detectable effect (2.05%). |
| Solid | 4 to 10 | The "higher efficiency" tier, 5 to 10 sets, where about 6 more sets buy one more detectable step of growth. |
| High | above 10 | From 11 sets each further step costs more sets: about 8.5 (11 to 18), 10.75 (19 to 29), 12.5 (30 to 42). Growth still rises. |

The brief started from "solid from 4, high above about 12". The paper's own
tier boundary is between 10 and 11, so high starts above 10. The median study
volume was 10.5 fractional sets a week, so "solid" covers what most of the
research actually tested.

**No upper limit.** The best-fitting hypertrophy model was a square-root curve:
diminishing returns, no plateau and no inverted U (section 5.4: "no clear
plateau"). Few studies went past about 25 sets, so the top end is uncertain,
but nothing supports a maximum. "High" is therefore a plain description, never
a warning and never red. The old maximum (MRV) numbers came from a coaching
convention, not from this data.

**The same edges for every muscle.** The app's research notes expect muscles
to differ in how much they can recover from, but no paper here gives
per-muscle numbers, so the bands do not pretend to.

## Where the bands are used

Only on a program's design: every day of a program done once. A person's own
weeks are counted (this week as done of planned, the usual week as a plain
average) and never given a band word. Training fewer sessions than the plan is
not graded anywhere (owner decision, 2026-11-12).

## Suggestions

Made only for the main muscles (chest, back, quads, hamstrings, glutes, side
delts, biceps, triceps) when the program's week puts one in the low band, under
4 sets. That is the only time the editor speaks up, so a solid program is
never nagged.

A suggestion aims past the floor (audit of 2026-11-13). In Table 2A of Pelland
et al., 4 sets a week is the least that produces growth you can detect, and
each tier after it is one more detectable step: about 10 sets earns the
second. So 4 is a floor and about 10 (`VOLUME_AIM`) is the aim. One tap adds
what one movement can take toward it:

- First, raise a movement the program already has for that muscle, never past
  5 sets. Both papers find more sets keep helping inside one session too
  (Remmert et al. put the point where more sets stop being detectably better at
  about 11 fractional sets per muscle per session), so a few more sets on an
  existing movement is the smallest change that works.
- Otherwise, add 2 or 3 sets of a staple from the library to the day with the
  fewest sets that already trains that half of the body, preferring equipment
  the program already uses. Pelland et al. found frequency adds little once
  sets are equal, so the day is chosen for room, not for spreading.
- The research note "do not add weekly volume unless you have stopped
  progressing" is about adding past what a program already gives. These
  suggestions only speak up under the minimum effective dose.

## The program builder

The guided builder (`src/lib/programFill.ts`) brings every main muscle to the
floor inside the session's set cap, taking sets from muscles with the most to
spare when a day is full. Its suggestions stop at the floor so room goes round
every muscle, and it does not add to a plan that is already solid. How far
past the floor a plan goes is decided where the plan is designed, not in the
fill: a flat aim added afterwards would undo choices the design makes muscle
by muscle.

A rebuild that keeps the person's own movements is not the designer's plan
any more, so it gets one more step, `topUpToAim`: each main muscle is taken
toward the designer's own aim for the answers, by the designer's limits. See
[program-design.md](program-design.md), "A program that keeps your own
movements".

## Add opens on what fits

Adding a movement or a superset to a live workout leads the list with up to
three movements (`src/lib/addSuggestions.ts`, built 2026-11-18). Everything
below is a judgment; the only numbers shown are counts.

- **Which muscles.** Only the eight main muscles, as every suggestion. On a
  planned day, the ones that day's movements train, first or second muscle.
  In a flexible session, the main muscles of the half of the body it has
  started on, or all eight when it is empty. For a superset, the main muscles
  of the paired movement's half that it does not train.
- **Most open first.** A muscle's room is its planned sets for the week less
  its finished sets and the sets today still holds for it; with no plan for
  the muscle, about 10 (`VOLUME_AIM`) less the same. A muscle with less than
  one set of room is left out, and with none left the list opens as it always
  did.
- **One movement each.** From the person's own program first, then the
  muscle's staples (`SUGGESTED_MOVEMENTS`), less for a movement of the same
  kind as one already in the session, so a leg curl day gets a Romanian
  deadlift before a second curl. A superset partner never shares a muscle
  with the paired movement and never loads the lower back when that one does.
- **The line.** The muscle and its week: "Hamstrings · 3 of 8 sets so far
  this week", the same done and planned Progress shows (finished sets in the
  week's other workouts, read once when the workout opens on Train, plus this
  workout's own). With no plan: "4 sets so far this week" or "none yet this
  week".

It states a count and stops (owner decision, 2026-11-12). No line says
behind, missed or short, nothing counts days, and the rows exist only on a
list the person opened to add something. A search or a muscle chip puts the
plain list back. If the week's read has not landed or failed, the list opens
plain and nothing moves afterwards.

A superset partner in a program is chosen the same way with one difference:
there is no week in progress, so nothing is left out for being full. A pair is
about what alternates well, and a program may already hold enough of it. The
muscle with the fewest planned sets comes first and the line says that count.

## Muscle tags

Counts are only as good as the tags on each movement. The audit of
2026-11-13 found four that distorted them (the adductor machine under glutes,
back extensions and the barbell deadlift under back, a row with no second
muscle); `supabase/migrations/20261113120000_fix_muscle_tags.sql` corrects
them, and adductors and lower back became muscles the app names. Each
movement still names one main muscle and one second muscle, so a press gives
side delts nothing and a squat gives adductors nothing. That is harmless
while suggestions are made only for the eight main muscles.

## Frequency

Pelland et al.: with weekly sets equal, more sessions a week made little
difference to growth (posterior probability of a positive slope 91.3%, "compatible
with negligible effects"). This is why a muscle's sets a week, not how often it
is trained, is what the app counts.
