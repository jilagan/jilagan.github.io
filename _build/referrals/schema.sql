-- Referrals app. Everything lives in its own schema, which the Supabase REST API does not expose.
-- Only the `referrals` edge function reads or writes it.
create schema if not exists referrals;
revoke all on schema referrals from public;

create table referrals.settings (
  id int primary key default 1 check (id = 1),
  google_client_id text not null default '',
  student_invite_only boolean not null default true,
  mail_enabled boolean not null default false,
  mail_sender text not null default '',
  mail_client_id text not null default ''
);
insert into referrals.settings (id) values (1);

create table referrals.people (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  name text not null default '',
  role text not null check (role in ('admin','poster','student')),
  active boolean not null default true,
  google_sub text unique,
  vouch_note text not null default '',
  organization text not null default '',
  headline text not null default '',
  bio text not null default '',
  link text not null default '',
  cv bytea,
  cv_name text,
  notify_posts boolean not null default true,
  notify_messages boolean not null default true,
  invited_by uuid references referrals.people(id) on delete set null,
  created_at timestamptz not null default now(),
  first_login_at timestamptz,
  last_seen_at timestamptz
);

create table referrals.sessions (
  token_hash text primary key,
  person_id uuid not null references referrals.people(id) on delete cascade,
  expires_at timestamptz not null
);
create index on referrals.sessions (person_id);

create table referrals.opportunities (
  id uuid primary key default gen_random_uuid(),
  poster_id uuid not null references referrals.people(id) on delete cascade,
  kind text not null check (kind in ('job','internship','project')),
  title text not null,
  company text not null,
  location text not null default '',
  setup text not null default '' check (setup in ('','onsite','hybrid','remote')),
  pay text not null default '',
  description text not null,
  link text not null default '',
  expires_on date not null,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on referrals.opportunities (poster_id);
create index on referrals.opportunities (expires_on);

create table referrals.seeks (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references referrals.people(id) on delete cascade,
  kind text not null check (kind in ('job','internship','project')),
  title text not null,
  location text not null default '',
  availability text not null default '',
  description text not null,
  expires_on date not null,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on referrals.seeks (student_id);

-- One private conversation per student and opportunity, or per poster and student "looking for" post.
create table referrals.threads (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid references referrals.opportunities(id) on delete cascade,
  seek_id uuid references referrals.seeks(id) on delete cascade,
  student_id uuid not null references referrals.people(id) on delete cascade,
  poster_id uuid not null references referrals.people(id) on delete cascade,
  applied_at timestamptz,
  status text check (status in ('applied','shortlisted','accepted','declined','withdrawn')),
  created_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  check ((opportunity_id is null) <> (seek_id is null)),
  check ((applied_at is null) = (status is null)),
  unique (opportunity_id, student_id),
  unique (seek_id, poster_id)
);
create index on referrals.threads (student_id);
create index on referrals.threads (poster_id);

create table referrals.messages (
  id bigint generated always as identity primary key,
  thread_id uuid not null references referrals.threads(id) on delete cascade,
  sender_id uuid not null references referrals.people(id) on delete cascade,
  kind text not null default 'message' check (kind in ('message','application','status')),
  body text not null,
  created_at timestamptz not null default now()
);
create index on referrals.messages (thread_id, id);
create index on referrals.messages (sender_id, created_at);

create table referrals.reads (
  thread_id uuid not null references referrals.threads(id) on delete cascade,
  person_id uuid not null references referrals.people(id) on delete cascade,
  message_id bigint not null,
  primary key (thread_id, person_id)
);
create index on referrals.reads (person_id);

create table referrals.mail_queue (
  id bigint generated always as identity primary key,
  person_id uuid references referrals.people(id) on delete cascade,
  subject text not null,
  html text not null default '',
  bulk boolean not null default false,
  urgent boolean not null default false,
  tries int not null default 0,
  at timestamptz not null default now(),
  taken_at timestamptz,
  sent_at timestamptz
);
create index on referrals.mail_queue (person_id);
create index on referrals.mail_queue (id) where sent_at is null;

-- Every request for a sign-in code. code_hash stays null when the address is not on the list.
create table referrals.login_codes (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  ip text,
  code_hash text,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index on referrals.login_codes (email, created_at);
create index on referrals.login_codes (created_at);

-- Second lock: no policies, so API roles get nothing even if the schema is ever exposed.
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'referrals' loop
    execute format('alter table referrals.%I enable row level security', t);
  end loop;
end $$;
