-- Junef App — Komplettes Supabase-Setup (UUID-sicher, inkl. Tabellen, Storage, RLS & Realtime)
create extension if not exists pgcrypto;

create table if not exists public.app_settings (
  key text primary key,
  value text,
  updated_at timestamptz default now()
);

create table if not exists public.profiles (
  id uuid primary key,
  name text not null default '',
  email text default '',
  birthdate text,
  phone text default '',
  address text default '',
  is_driver boolean default false,
  seats integer default 3,
  role text default 'member',
  approval_status text default 'pending',
  avatar_url text default '',
  approval_token text default '',
  created_at timestamptz default now()
);
alter table public.profiles add column if not exists avatar_url text default '';
alter table public.profiles add column if not exists approval_token text default '';

create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text default '',
  icon text default 'JH',
  is_public boolean default true,
  created_by text,
  created_at timestamptz default now()
);

do $$
begin
  if not exists (select 1 from public.groups where is_public = true or lower(name) like '%jugend hennef%') then
    insert into public.groups (id, name, description, icon, is_public)
    values ('00000000-0000-0000-0000-000000000001', 'Jugend Hennef (Alle)', 'Hauptgruppe für alle Jugendlichen', 'JH', true)
    on conflict do nothing;
  end if;
end $$;

create table if not exists public.group_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  user_id uuid not null,
  member_role text default 'member',
  created_at timestamptz default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  sender_id uuid,
  sender_name text,
  content text,
  poll_data jsonb,
  attachment_name text,
  created_at timestamptz default now()
);

create table if not exists public.fast_chats (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid,
  sender_name text,
  image_url text,
  caption text default '',
  expires_at timestamptz,
  created_at timestamptz default now()
);

create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  event_date text not null,
  event_time text default '19:30',
  location text default 'Jugendetage',
  description text default '',
  source text default 'junef',
  group_id uuid,
  rsvps jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);
alter table public.events add column if not exists group_id uuid;
alter table public.events add column if not exists rsvps jsonb default '{}'::jsonb;

create table if not exists public.event_notes (
  id uuid primary key default gen_random_uuid(),
  event_id text not null,
  author_id uuid,
  author_name text,
  content text not null,
  created_at timestamptz default now()
);

create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  name text unique not null,
  category text default 'Organisation',
  lead_name text default '',
  contact text default '',
  team_members jsonb default '[]'::jsonb,
  schedule text default '',
  info text default '',
  created_at timestamptz default now()
);

create table if not exists public.driver_checkins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  slot_label text,
  driver_name text,
  route text,
  total_seats integer default 3,
  passengers jsonb default '[]'::jsonb,
  confirmed_at timestamptz default now()
);

create table if not exists public.songs (
  id uuid primary key default gen_random_uuid(),
  song_number text default '',
  title text not null,
  language text default 'DE',
  musical_key text default '',
  lyrics text not null,
  created_at timestamptz default now()
);

create table if not exists public.quiz_duels (
  id uuid primary key default gen_random_uuid(),
  duel_code text,
  mode text default 'quiz',
  seed text,
  challenger_name text,
  opponent_name text,
  challenger_score integer,
  challenger_time_sec integer,
  opponent_score integer,
  opponent_time_sec integer,
  status text default 'pending',
  winner_name text,
  created_at timestamptz default now()
);

create table if not exists public.quiz_rankings (
  user_name text primary key,
  wins integer default 0,
  duels_played integer default 0,
  total_points integer default 0,
  updated_at timestamptz default now()
);

create table if not exists public.app_feedback (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid,
  sender_name text,
  category text default 'Idee',
  message text not null,
  created_at timestamptz default now()
);

insert into storage.buckets (id, name, public)
values ('fast-chats', 'fast-chats', true)
on conflict (id) do update set public = true;

drop policy if exists "junef_storage_all" on storage.objects;
create policy "junef_storage_all"
on storage.objects for all
using (bucket_id = 'fast-chats')
with check (bucket_id = 'fast-chats');

do $$
declare tbl text;
begin
  foreach tbl in array array[
    'app_settings','profiles','groups','group_members','messages',
    'fast_chats','events','event_notes','services','driver_checkins',
    'songs','quiz_duels','quiz_rankings','app_feedback'
  ] loop
    if to_regclass('public.' || tbl) is not null then
      execute format('alter table public.%I enable row level security;', tbl);
      execute format('drop policy if exists "junef_all_access" on public.%I;', tbl);
      execute format('create policy "junef_all_access" on public.%I for all using (true) with check (true);', tbl);
    end if;
  end loop;
end $$;

do $$
declare tbl text;
begin
  foreach tbl in array array[
    'app_settings','profiles','groups','group_members','messages',
    'fast_chats','events','event_notes','services','driver_checkins',
    'songs','quiz_duels','quiz_rankings','app_feedback'
  ] loop
    if to_regclass('public.' || tbl) is not null then
      begin
        execute format('alter publication supabase_realtime add table public.%I;', tbl);
      exception when duplicate_object then null;
      end;
    end if;
  end loop;
end $$;

-- Zusätzliche Spalten-Absicherung (z. B. Geburtsdatum, Telefon, Adresse)
alter table public.profiles add column if not exists birthdate text;
alter table public.profiles add column if not exists phone text default '';
alter table public.profiles add column if not exists address text default '';
alter table public.profiles add column if not exists is_driver boolean default false;
alter table public.profiles add column if not exists seats integer default 3;
alter table public.profiles add column if not exists avatar_url text default '';
alter table public.profiles add column if not exists approval_token text default '';

-- Echte Web-Push-Benachrichtigungen: Öffentlichen VAPID-Schlüssel in app_settings hinterlegen
-- (Hinweis: Der PRIVATE Key gehört NICHT in die SQL-Tabelle, sondern in Supabase -> Edge Functions -> Secrets!)
insert into public.app_settings (key, value, updated_at)
values (
  'web_push_vapid_public_key',
  'BPU1rt4X8WtN5t48BXaIYtoRBpZpjMzzRWWlLk0xQzPxf3ozAkc6feFXCTwTJuNU92UL4SV4L1OdyKb6fNgleBY',
  now()
)
on conflict (key) do update
set value = excluded.value,
    updated_at = now();

-- Admin-E-Mail als Standard setzen (falls noch nicht vorhanden)
insert into public.app_settings (key, value, updated_at)
values (
  'admin_email',
  'Ckopp720@gmail.com',
  now()
)
on conflict (key) do nothing;
