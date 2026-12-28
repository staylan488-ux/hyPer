-- A person can change and hide the exercises they made. Shared rows and other
-- people's stay read-only, and nobody gains a delete: sets, programs, saved
-- workout plans and quick starts all point at the row, so hiding one (the
-- existing retired_at) takes it out of the lists and leaves the past whole.
--
-- The policies already on this table still apply on top of this one: approved
-- accounts only, and no connected assistant. Safe to run twice.
DROP POLICY IF EXISTS "Users can update own exercises" ON public.exercises;
CREATE POLICY "Users can update own exercises" ON public.exercises FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()) AND btrim(name) <> '');

-- Only what the app edits. An exercise cannot change owner, id or age.
REVOKE UPDATE ON public.exercises FROM anon, authenticated;
GRANT UPDATE (name, muscle_group, muscle_group_secondary, equipment, retired_at) ON public.exercises TO authenticated;
