-- Shared exercise data only. Keep every id and stored name, including old
-- spellings, retired rows and names that also belong to a private exercise.
-- A private name must neither block a shared addition nor inherit its tags.
WITH additions(name, muscle_group, muscle_group_secondary, equipment, is_compound) AS (VALUES
  -- Presses and pulls. Weighted reps use the existing bodyweight movements.
  ('Dumbbell Floor Press', 'chest', 'triceps', 'dumbbells', true),
  ('Assisted Dip', 'triceps', 'chest', 'machine', true),
  ('Assisted Pull-Up', 'back', 'biceps', 'machine', true),
  ('Inverted Row', 'back', 'biceps', 'bodyweight', true),
  ('Seated Machine Row', 'back', 'biceps', 'machine', true),
  ('Chest-Supported Dumbbell Row', 'back', 'biceps', 'dumbbells', true),
  ('T-Bar Row', 'back', 'biceps', 'machine', true),
  ('Machine Lat Pulldown', 'back', 'biceps', 'machine', true),
  ('Machine Pullover', 'back', NULL, 'machine', false),
  ('Seated Back Extension', 'lower_back', NULL, 'machine', false),
  ('Barbell Shrug', 'traps', NULL, 'barbell', false),
  ('Dumbbell Shrug', 'traps', NULL, 'dumbbells', false),
  ('Push Press', 'shoulders', 'triceps', 'barbell', true),
  -- Arms
  ('Dumbbell Preacher Curl', 'biceps', NULL, 'dumbbells', false),
  ('Dumbbell Skull Crushers', 'triceps', NULL, 'dumbbells', false),
  ('Single-Arm Triceps Pushdown', 'triceps', NULL, 'cable', false),
  ('Dumbbell Wrist Curl', 'forearms', NULL, 'dumbbells', false),
  ('Reverse Dumbbell Wrist Curl', 'forearms', NULL, 'dumbbells', false),
  -- Legs and hips
  ('Bodyweight Squat', 'quads', 'glutes', 'bodyweight', true),
  ('Split Squat', 'quads', 'glutes', 'dumbbells', true),
  ('Reverse Lunge', 'quads', 'glutes', 'dumbbells', true),
  ('Single-Leg Press', 'quads', 'glutes', 'machine', true),
  ('Single-Leg Romanian Deadlift', 'hamstrings', 'glutes', 'dumbbells', true),
  ('Smith Machine Romanian Deadlift', 'hamstrings', 'glutes', 'smith machine', true),
  ('Good Morning', 'hamstrings', 'glutes', 'barbell', true),
  ('Nordic Hamstring Curl', 'hamstrings', NULL, 'bodyweight', false),
  ('Power Clean', 'glutes', 'quads', 'barbell', true),
  ('Cable Pull-Through', 'glutes', 'hamstrings', 'cable', true),
  ('Machine Hip Thrust', 'glutes', NULL, 'machine', true),
  ('Smith Machine Hip Thrust', 'glutes', NULL, 'smith machine', true),
  ('Glute Bridge', 'glutes', NULL, 'bodyweight', true),
  ('Hip Adduction Machine', 'adductors', NULL, 'machine', false),
  ('Cable Hip Abduction', 'glutes', NULL, 'cable', false),
  ('Seated Calf Raise', 'calves', NULL, 'machine', false),
  -- Core
  ('Sit-Up', 'core', NULL, 'bodyweight', false),
  ('Lying Leg Raise', 'core', NULL, 'bodyweight', false),
  ('Cable Woodchop', 'core', NULL, 'cable', false)
), existing AS (
  -- Ignore case, spaces, hyphens and the common plural spellings. Some older
  -- libraries have a different active name for the same setup. A retired
  -- alias cannot supply a visible movement. An exact retired name is still
  -- reserved by the shared index and is never brought back by this update.
  SELECT regexp_replace(regexp_replace(lower(name), '[^a-z0-9]', '', 'g'), '(?<=ss)es$|(?<!s)s$', '') AS key,
         lower(trim(equipment)) AS equipment
  FROM public.exercises WHERE user_id IS NULL AND retired_at IS NULL
)
INSERT INTO public.exercises (name, muscle_group, muscle_group_secondary, equipment, is_compound, category, user_id)
SELECT a.name, a.muscle_group, a.muscle_group_secondary, a.equipment, a.is_compound, 'gym', NULL
FROM additions a
WHERE NOT EXISTS (
  SELECT 1 FROM existing e
  WHERE e.key = regexp_replace(regexp_replace(lower(a.name), '[^a-z0-9]', '', 'g'), '(?<=ss)es$|(?<!s)s$', '')
     OR (a.name = 'Seated Machine Row' AND (e.key IN ('machinerow', 'chestsupportedmachinerow')
         OR (e.key = 'chestsupportedrow' AND e.equipment = 'machine')))
     OR (a.name = 'Chest-Supported Dumbbell Row' AND (e.key = 'dumbbellchestsupportedrow'
         OR (e.key = 'chestsupportedrow' AND e.equipment IN ('dumbbell', 'dumbbells'))))
     OR (a.name = 'Inverted Row' AND e.key = 'australianpullup')
     OR (a.name = 'Machine Hip Thrust' AND e.key IN ('hipthrustmachine', 'glutedrivemachine'))
     OR (a.name = 'Machine Lat Pulldown' AND e.key IN ('latpulldownmachine', 'machinepulldown'))
     OR (a.name = 'Seated Back Extension' AND e.key IN ('lumbarextension', 'machinebackextension', 'backextensionmachine'))
     OR (a.name = 'Hip Adduction Machine' AND e.key IN ('adductormachine', 'machinehipadduction'))
     OR (a.name = 'Nordic Hamstring Curl' AND e.key = 'nordiccurl')
     OR (a.name = 'Single-Arm Triceps Pushdown' AND e.key IN ('onearmtriceppushdown', 'onearmtricepspushdown', 'singlearmtriceppushdown'))
)
ON CONFLICT (name) WHERE user_id IS NULL DO NOTHING;

-- One secondary muscle earns half a set. Only correct known gym rows with
-- the expected equipment and previous tags. Null-safe comparison matters for
-- Hammer Curl, whose obsolete brachialis tag was cleared in November.
WITH corrections(name, equipment, primary_muscle, old_secondary, new_secondary) AS (VALUES
  ('Cable Fly', 'cable', 'chest', NULL, 'front_delts'),
  ('Pec Deck / Machine Fly', 'machine', 'chest', NULL, 'front_delts'),
  ('Dumbbell Fly', 'dumbbells', 'chest', NULL, 'front_delts'),
  ('Incline Dumbbell Fly', 'dumbbells', 'chest', NULL, 'front_delts'),
  ('Rear Delt Fly', 'dumbbells', 'rear_delts', NULL, 'traps'),
  ('Reverse Pec Deck', 'machine', 'rear_delts', NULL, 'traps'),
  ('Cable Rear Delt Fly', 'cable', 'rear_delts', NULL, 'traps'),
  ('Hammer Curl', 'dumbbells', 'biceps', NULL, 'forearms'),
  ('Hammer Curl', 'dumbbells', 'biceps', 'brachialis', 'forearms'),
  ('Rope Hammer Curl', 'cable', 'biceps', NULL, 'forearms'),
  ('Reverse Curl', 'barbell', 'biceps', NULL, 'forearms'),
  ('Hip Thrust', 'barbell', 'glutes', 'hamstrings', NULL)
)
UPDATE public.exercises e SET muscle_group_secondary = c.new_secondary
FROM corrections c
WHERE e.user_id IS NULL AND e.retired_at IS NULL
  AND (e.category IS NULL OR e.category = 'gym')
  AND e.name = c.name AND e.muscle_group = c.primary_muscle
  AND (lower(e.equipment) = c.equipment OR (c.equipment = 'dumbbells' AND lower(e.equipment) = 'dumbbell'))
  AND e.muscle_group_secondary IS NOT DISTINCT FROM c.old_secondary;
