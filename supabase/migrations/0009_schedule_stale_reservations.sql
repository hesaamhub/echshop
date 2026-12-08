-- =============================================================================
-- 0009 schedule stale-reservation release with pg_cron
--
-- `app.release_stale_reservations()` frees inventory held by unpaid orders after
-- 2 hours. Running it from Vercel Cron is awkward (Hobby plan allows only daily
-- jobs), so schedule it inside Postgres instead — no extra moving parts.
-- =============================================================================

create extension if not exists pg_cron with schema extensions;

-- Idempotent: cron.schedule upserts by job name.
select cron.schedule(
  'release-stale-reservations',
  '*/10 * * * *',
  $$select app.release_stale_reservations();$$
);
