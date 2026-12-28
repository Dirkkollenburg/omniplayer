-- 2026-12-28: lengte van Spotify-fragmenten (30 s, 60 s, 90 s, 2 of 3 minuten)
-- Voer dit één keer uit in de Supabase SQL-editor.

alter table public.clips add column if not exists length_sec int;
