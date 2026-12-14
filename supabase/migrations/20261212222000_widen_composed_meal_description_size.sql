-- Widen public.foods.description size limit for composed meal JSON payloads.
--
-- Composed meals serialize their ingredient snapshot into foods.description
-- with the prefix 'hyper:meal-composition:v1:'. The 4000-character free-text
-- limit added in 20261111120000 rejects meals with more than ~8–10 ingredients.
-- Allow up to 65536 characters for composed meal payloads while keeping the
-- 4000-character cap for ordinary text descriptions.
--
-- Safe to run more than once. NOT VALID preserves any pre-existing rows while
-- enforcing the check on every new or updated row.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'foods'
      AND column_name = 'description'
  ) THEN
    ALTER TABLE public.foods
      DROP CONSTRAINT IF EXISTS foods_description_size;
    ALTER TABLE public.foods
      ADD CONSTRAINT foods_description_size
      CHECK (
        CASE
          WHEN description LIKE 'hyper:meal-composition:v1:%'
            THEN char_length(description) <= 65536
          ELSE char_length(description) <= 4000
        END
      ) NOT VALID;
  END IF;
END
$$;
