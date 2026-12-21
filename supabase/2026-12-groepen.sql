-- Omniplayer: groepen binnen een categorie (december 2026). Eenmalig uitvoeren op het BESTAANDE project.
-- Plak dit in Supabase > SQL Editor en klik op Run. Je gegevens blijven staan.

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

-- Een knop kan in een groep staan; bij verwijderen van de groep wordt de knop losse knop
alter table public.clips
  add column group_id uuid references public.groups (id) on delete set null;

alter table public.groups enable row level security;

create policy "eigen groepen" on public.groups
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Controle: deze query moet de kolom group_id teruggeven
select column_name from information_schema.columns where table_name = 'clips' and column_name = 'group_id';
