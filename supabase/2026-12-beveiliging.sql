-- Omniplayer: beveiliging aanscherpen (december 2026). Eenmalig uitvoeren op het BESTAANDE project.
-- Plak dit in Supabase > SQL Editor en klik op Run. Je gegevens blijven staan.

-- 1. Bestandsopslag: alleen audio, maximaal 50 MB per bestand
update storage.buckets
set file_size_limit = 52428800, allowed_mime_types = array['audio/*']
where id = 'clips';

-- 2. Een fragment mag alleen in een categorie van dezelfde gebruiker staan
alter table public.categories
  add constraint categories_id_user_unique unique (id, user_id);
alter table public.clips
  drop constraint if exists clips_category_id_fkey;
alter table public.clips
  add constraint clips_categorie_van_zelfde_gebruiker
  foreign key (category_id, user_id) references public.categories (id, user_id) on delete cascade;

-- 3. Regels alleen voor ingelogde gebruikers (niet-ingelogde bezoekers krijgen niets).
--    De regels voor bestanden blijven zoals ze zijn: die zijn al per account afgeschermd.
alter policy "eigen categorieen" on public.categories to authenticated;
alter policy "eigen fragmenten" on public.clips to authenticated;
alter policy "eigen startpunten" on public.start_points to authenticated;

-- Controle: deze regel moet één rij geven met 52428800 en {audio/*}
select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'clips';
