create extension if not exists pgcrypto;

create table if not exists public.story_sessions (
  id uuid primary key default gen_random_uuid(),
  session_id text unique not null,
  memory_json jsonb not null default '{}'::jsonb,
  turn_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.story_records (
  id uuid primary key default gen_random_uuid(),
  session_id text not null,
  title text not null,
  summary text not null default '',
  category text not null default '其他',
  cost text not null default '',
  tags jsonb not null default '[]'::jsonb,
  story_json jsonb not null default '{}'::jsonb,
  allow_anonymous_reuse boolean not null default false,
  allow_aigc_rewrite boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.story_sessions enable row level security;
alter table public.story_records enable row level security;

create index if not exists story_records_session_id_idx on public.story_records (session_id);
