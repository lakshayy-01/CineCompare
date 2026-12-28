-- CineCompare PostgreSQL 16+ Schema — Migration 008 (Provider Inventory Readiness)
-- Non-destructive evolution preserving all existing demo/provider rows, composite
-- foreign keys, and pricing invariants:
--   1. Widens showtimes.format CHECK allowlist to preserve real cinema formats
--      such as '3D', '3D IMAX', 'ScreenX', 'Onyx', and 'ICE' instead of collapsing
--      them into '2D'.
--   2. Widens showtimes.availability CHECK allowlist to include 'sold_out' and
--      'unknown' so providers never fabricate 'available' seat status.
--   3. Applied exactly once via server/db/migrate.mjs (SHA-256 tracked in schema_migrations).

-- Dynamically drop any single-column CHECK constraints on showtimes.format and
-- showtimes.availability (PostgreSQL auto-names the inline constraints from Migration 001
-- as showtimes_format_check and showtimes_availability_check).
DO $$
DECLARE
  con RECORD;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_attribute a
      ON a.attrelid = c.conrelid
     AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = 'showtimes'::regclass
      AND c.contype = 'c'
      AND array_length(c.conkey, 1) = 1
      AND a.attname IN ('format', 'availability')
  LOOP
    EXECUTE format('ALTER TABLE showtimes DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE showtimes
  DROP CONSTRAINT IF EXISTS showtimes_format_chk,
  DROP CONSTRAINT IF EXISTS showtimes_availability_chk;

ALTER TABLE showtimes
  ADD CONSTRAINT showtimes_format_chk
    CHECK (
      format IN (
        '2D',
        '3D',
        'IMAX',
        '3D IMAX',
        'Dolby Atmos',
        '4DX',
        'Laser',
        'Gold Class',
        'ScreenX',
        'Onyx',
        'ICE'
      )
    ),
  ADD CONSTRAINT showtimes_availability_chk
    CHECK (
      availability IN ('available', 'filling_fast', 'limited', 'sold_out', 'unknown')
    );
