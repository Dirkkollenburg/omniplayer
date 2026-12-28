-- Omniplayer: tabellen, opslag en Row Level Security voor Supabase.
-- Alleen voor een NIEUW Supabase-project. Plak dit in Supabase > SQL Editor en klik op Run.
-- Bestaat het project al, gebruik dan de losse bestanden met een datum (bijvoorbeeld 2026-12-beveiliging.sql).
--
-- Daarnaast in het dashboard instellen (kan niet met SQL):
-- - Authentication > Sign In / Providers: "Allow new users to sign up" UIT.
--   Accounts maak je zelf aan via Authentication > Users > Add user.
-- - Authentication > URL Configuration: Site URL en Redirect URL https://top2000omniplayer.netlify.app/

create table public.categories (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  name text not null,
  position int not null default 0,
  created_at timestamptz not null default now(),
  -- nodig zodat een fragment alleen naar een categorie van dezelfde gebruiker kan verwijzen
  constraint categories_id_user_unique unique (id, user_id)
);

create table public.clips (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  category_id uuid not null,
  kind text not null default 'file' check (kind in ('file', 'spotify')),
  track_id text,     -- alleen bij Spotify-knoppen
  start_sec int,     -- alleen bij Spotify-knoppen
  length_sec int,    -- alleen bij Spotify-knoppen: lengte van het fragment in seconden
  name text not null,
  position int not null default 0,
  mime_type text,
  size_bytes bigint,
  created_at timestamptz not null default now(),
  constraint clips_categorie_van_zelfde_gebruiker
    foreign key (category_id, user_id) references public.categories (id, user_id) on delete cascade
);

create table public.start_points (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  track_id text not null,
  start_sec int not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, track_id)
);

-- Iedereen ziet en wijzigt alleen zijn eigen gegevens; niet-ingelogde bezoekers niets
alter table public.categories enable row level security;
alter table public.clips enable row level security;
alter table public.start_points enable row level security;

create policy "eigen categorieen" on public.categories
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "eigen fragmenten" on public.clips
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "eigen startpunten" on public.start_points
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Bestandsopslag: privé-bucket, alleen audio tot 50 MB, elk account alleen in de eigen map (<user_id>/...)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('clips', 'clips', false, 52428800, array['audio/*']);

create policy "eigen bestanden lezen" on storage.objects
  for select to authenticated using (bucket_id = 'clips' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "eigen bestanden uploaden" on storage.objects
  for insert to authenticated with check (bucket_id = 'clips' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "eigen bestanden bijwerken" on storage.objects
  for update to authenticated using (bucket_id = 'clips' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "eigen bestanden verwijderen" on storage.objects
  for delete to authenticated using (bucket_id = 'clips' and (storage.foldername(name))[1] = auth.uid()::text);

-- Groepen binnen een categorie (zie ook 2026-12-groepen.sql)
create table public.groups (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  category_id uuid not null,
  name text not null,
  position int not null default 0,
  created_at timestamptz not null default now(),
  constraint groups_categorie_van_zelfde_gebruiker
    foreign key (category_id, user_id) references public.categories (id, user_id) on delete cascade
);
alter table public.clips add column group_id uuid references public.groups (id) on delete set null;
alter table public.groups enable row level security;
create policy "eigen groepen" on public.groups
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
