-- FiQuo research backend (Supabase / Postgres)
-- Paste this whole file into Supabase → SQL Editor → New query → Run. It is safe to run again.
--
-- Privacy design:
--  * No names, emails or accounts. Each device makes a random ID (anon_id) and only sends
--    Money Check scores, unit test scores and survey answers, and only if the player opts in.
--  * The public key in the app can ONLY insert rows. Nobody can read raw rows with it.
--    Numbers come out through the functions below, which return totals and averages only.
--  * Class averages are hidden until at least 3 students have results (so no one can be singled out).
--  * forget_me() lets a device delete everything it ever sent.
--  * Survey quotes are never shown publicly until you set approved = true in the Table Editor.
--  * Reviews go public straight away. Links, emails, phone numbers and common swear words are
--    refused, and you can hide any review afterwards on the app's #/reviews/admin page.
--  * A review gets a "Verified learner" badge when the same device also sent a Money Check or a
--    unit test result. Endorsements (named people, e.g. teachers) can only be added with the owner key.

-- ---------- Tables ----------
create table if not exists public.money_checks (
  id bigint generated always as identity primary key,
  anon_id uuid not null,
  phase text not null check (phase in ('pre', 'post')),
  form text not null check (form in ('A', 'B')),
  score smallint not null check (score between 0 and 30),
  total smallint not null check (total between 1 and 30 and score <= total),
  confidence smallint check (confidence between 1 and 5),
  by_cat jsonb check (by_cat is null or pg_column_size(by_cat) < 2000),
  seconds integer check (seconds between 0 and 86400),
  lessons_done smallint check (lessons_done between 0 and 500),
  country text check (char_length(country) <= 2),
  difficulty text check (difficulty in ('easy', 'normal', 'hard')),
  age_band text check (age_band in ('u13', '13-15', '16-17', '18+', 'na')),
  class_code text check (char_length(class_code) <= 12),
  created_at timestamptz not null default now(),
  unique (anon_id, phase)
);

create table if not exists public.test_results (
  id bigint generated always as identity primary key,
  anon_id uuid not null,
  unit text not null check (char_length(unit) <= 24),
  kind text not null check (kind in ('quiz', 'test')),
  pct real not null check (pct between 0 and 1),
  questions smallint check (questions between 1 and 50),
  difficulty text check (difficulty in ('easy', 'normal', 'hard')),
  country text check (char_length(country) <= 2),
  class_code text check (char_length(class_code) <= 12),
  created_at timestamptz not null default now()
);

create table if not exists public.surveys (
  id bigint generated always as identity primary key,
  anon_id uuid not null unique,
  learned smallint check (learned between 1 and 5),
  habits smallint check (habits between 1 and 5),
  nps smallint check (nps between 0 and 10),
  favourite text check (char_length(favourite) <= 40),
  quote text check (char_length(quote) <= 280),
  quote_ok boolean not null default false,
  approved boolean not null default false,
  country text check (char_length(country) <= 2),
  age_band text check (age_band in ('u13', '13-15', '16-17', '18+', 'na')),
  class_code text check (char_length(class_code) <= 12),
  created_at timestamptz not null default now()
);

create table if not exists public.classes (
  code text primary key,
  name text not null check (char_length(name) between 1 and 60),
  key_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.reviews (
  id bigint generated always as identity primary key,
  anon_id uuid not null unique,
  stars smallint not null check (stars between 1 and 5),
  body text not null check (char_length(body) between 10 and 600),
  display_name text check (char_length(display_name) <= 24),
  role text not null default 'student' check (role in ('student', 'parent', 'teacher', 'other')),
  country text check (char_length(country) <= 2),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  owner_reply text check (char_length(owner_reply) <= 400),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Hashes of the owner key(s) that open the review moderation page.
create table if not exists public.owner_keys (
  key_hash text primary key,
  created_at timestamptz not null default now()
);

create index if not exists money_checks_class on public.money_checks (class_code);
create index if not exists test_results_class on public.test_results (class_code);
create index if not exists surveys_class on public.surveys (class_code);

-- ---------- Row level security: the app can insert, never read ----------
alter table public.money_checks enable row level security;
alter table public.test_results enable row level security;
alter table public.surveys enable row level security;
alter table public.classes enable row level security;
alter table public.reviews enable row level security;
alter table public.owner_keys enable row level security;
revoke all on public.reviews, public.owner_keys from anon, authenticated;

revoke all on public.money_checks, public.test_results, public.surveys, public.classes from anon, authenticated;
grant insert on public.money_checks, public.test_results, public.surveys to anon, authenticated;

drop policy if exists "app can insert" on public.money_checks;
create policy "app can insert" on public.money_checks for insert to anon, authenticated with check (true);
drop policy if exists "app can insert" on public.test_results;
create policy "app can insert" on public.test_results for insert to anon, authenticated with check (true);
drop policy if exists "app can insert" on public.surveys;
create policy "app can insert" on public.surveys for insert to anon, authenticated with check (approved = false);
-- classes: no policies, so only the functions below (and you, in the dashboard) can touch it.

-- ---------- Statistics (shared by the public impact page and teacher dashboards) ----------
-- p_code = null → everyone; otherwise one class.
create or replace function public.impact_stats_for(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with mc as (
    select * from money_checks where p_code is null or class_code = p_code
  ),
  -- A fair before/after pair: the "before" check was taken early (3 lessons or fewer)
  -- and the "after" check came later with more lessons done.
  pairs as (
    select a.anon_id,
           a.score::numeric / a.total as pre, b.score::numeric / b.total as post,
           a.confidence as c_pre, b.confidence as c_post,
           a.by_cat as cat_pre, b.by_cat as cat_post
    from mc a join mc b on a.anon_id = b.anon_id and a.phase = 'pre' and b.phase = 'post'
    where b.created_at > a.created_at and a.lessons_done <= 3 and b.lessons_done > a.lessons_done
  ),
  cats as (
    select k as cat,
           avg((p.cat_pre -> k ->> 0)::numeric / nullif((p.cat_pre -> k ->> 1)::numeric, 0)) as pre,
           avg((p.cat_post -> k ->> 0)::numeric / nullif((p.cat_post -> k ->> 1)::numeric, 0)) as post,
           count(*) as n
    from pairs p, jsonb_object_keys(coalesce(p.cat_pre, '{}'::jsonb)) as k
    where p.cat_post ? k
    group by k
  ),
  tr as (select * from test_results where p_code is null or class_code = p_code),
  sv as (select * from surveys where p_code is null or class_code = p_code),
  learners as (
    select anon_id from mc union select anon_id from tr union select anon_id from sv
  )
  select jsonb_build_object(
    'learners', (select count(*) from learners),
    'countries', (select coalesce(jsonb_object_agg(country, n), '{}'::jsonb) from (
        select country, count(distinct anon_id) as n from (
          select anon_id, country from mc union all select anon_id, country from tr union all select anon_id, country from sv
        ) x where country is not null group by country) c),
    'checks_pre', (select count(*) from mc where phase = 'pre'),
    'checks_post', (select count(*) from mc where phase = 'post'),
    'pairs', (select count(*) from pairs),
    'avg_pre', (select round(avg(pre) * 100, 1) from pairs),
    'avg_post', (select round(avg(post) * 100, 1) from pairs),
    'avg_gain', (select round(avg(post - pre) * 100, 1) from pairs),
    'sd_gain', (select round(stddev_samp(post - pre) * 100, 1) from pairs),
    'pct_improved', (select round(avg(case when post > pre then 1 else 0 end) * 100) from pairs),
    'conf_pre', (select round(avg(c_pre), 2) from pairs),
    'conf_post', (select round(avg(c_post), 2) from pairs),
    'by_cat', (select coalesce(jsonb_object_agg(cat, jsonb_build_object('pre', round(pre * 100), 'post', round(post * 100), 'n', n)), '{}'::jsonb) from cats),
    'tests', (select count(*) from tr where kind = 'test'),
    'quizzes', (select count(*) from tr where kind = 'quiz'),
    'avg_test', (select round(avg(pct) * 100) from tr where kind = 'test'),
    'units', (select coalesce(jsonb_object_agg(unit, jsonb_build_object('avg', a, 'n', n)), '{}'::jsonb) from (
        select unit, round(avg(pct) * 100) as a, count(*) as n from tr where kind = 'test' group by unit) u),
    'surveys', (select count(*) from sv),
    'learned_agree', (select round(avg(case when learned >= 4 then 1 else 0 end) * 100) from sv where learned is not null),
    'habits_agree', (select round(avg(case when habits >= 4 then 1 else 0 end) * 100) from sv where habits is not null),
    'nps', (select round((avg(case when nps >= 9 then 1 else 0 end) - avg(case when nps <= 6 then 1 else 0 end)) * 100) from sv where nps is not null),
    'favourites', (select coalesce(jsonb_object_agg(favourite, n), '{}'::jsonb) from (
        select favourite, count(*) as n from sv where favourite is not null group by favourite) f),
    'quotes', (select coalesce(jsonb_agg(jsonb_build_object('q', quote, 'age', age_band, 'country', country)), '[]'::jsonb) from (
        select quote, age_band, country from sv where approved and quote_ok and quote is not null order by created_at desc limit 8) q),
    'updated', now()
  );
$$;
revoke all on function public.impact_stats_for(text) from public, anon, authenticated;

-- Public numbers for the "Our story" page.
create or replace function public.public_stats()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$ select impact_stats_for(null); $$;

-- ---------- Classes (teacher dashboards) ----------
-- Creates a class and returns its join code plus a secret teacher key (shown once).
create or replace function public.create_class(p_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_code text;
  v_key text := replace(gen_random_uuid()::text, '-', '');
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  i int;
begin
  if p_name is null or char_length(trim(p_name)) = 0 or char_length(p_name) > 60 then
    raise exception 'Class name must be 1-60 characters';
  end if;
  loop
    v_code := 'FQ-';
    for i in 1..6 loop
      v_code := v_code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from classes where code = v_code);
  end loop;
  insert into classes (code, name, key_hash) values (v_code, trim(p_name), encode(sha256(convert_to(v_key, 'UTF8')), 'hex'));
  return jsonb_build_object('code', v_code, 'key', v_key, 'name', trim(p_name));
end;
$$;

-- Students check a code before joining. Returns the class name, or null.
create or replace function public.class_name(p_code text)
returns text
language sql
stable
security definer
set search_path = public
as $$ select name from classes where code = upper(trim(p_code)); $$;

-- Teacher dashboard: averages only, and hidden until a class has at least 3 learners with results.
create or replace function public.class_stats(p_code text, p_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c classes%rowtype;
  s jsonb;
begin
  select * into c from classes where code = upper(trim(p_code));
  if not found or c.key_hash <> encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex') then
    raise exception 'Wrong class code or teacher key';
  end if;
  s := impact_stats_for(c.code);
  if (s ->> 'learners')::int < 3 then
    s := jsonb_build_object('learners', s -> 'learners', 'hidden', true);
  elsif (s ->> 'pairs')::int < 3 then
    s := s - 'avg_pre' - 'avg_post' - 'avg_gain' - 'sd_gain' - 'pct_improved' - 'conf_pre' - 'conf_post' - 'by_cat';
  end if;
  return s || jsonb_build_object('name', c.name, 'code', c.code, 'created', c.created_at);
end;
$$;

-- Deletes everything a device has sent (its anon_id is a random secret only that device knows).
create or replace function public.forget_me(p_anon uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare n integer := 0; k integer;
begin
  delete from money_checks where anon_id = p_anon; get diagnostics k = row_count; n := n + k;
  delete from test_results where anon_id = p_anon; get diagnostics k = row_count; n := n + k;
  delete from surveys where anon_id = p_anon; get diagnostics k = row_count; n := n + k;
  delete from reviews where anon_id = p_anon; get diagnostics k = row_count; n := n + k;
  return n;
end;
$$;

revoke all on function public.public_stats(), public.create_class(text), public.class_name(text), public.class_stats(text, text), public.forget_me(uuid) from public;
grant execute on function public.public_stats(), public.create_class(text), public.class_name(text), public.class_stats(text, text), public.forget_me(uuid) to anon, authenticated;

-- ---------- Reviews ----------
-- Text that looks like a link, an email address or a phone number is refused (privacy and spam).
create or replace function public.review_text_ok(p text)
returns boolean
language sql
immutable
as $$
  select p is null or not (p ~* '(https?://|www\.|\m[a-z0-9-]+\.(com|net|org|in|io|co|xyz|ru|info|app)\M|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\+?[0-9][0-9 ()-]{8,}[0-9])');
$$;

-- Common English and Hindi swear words and slurs (kept short to avoid blocking normal words).
-- The same list is in js/reviews.js so people see the message before sending.
create or replace function public.review_words_ok(p text)
returns boolean
language sql
immutable
as $$
  select p is null or not (p ~* '\m(f+u+c+k\w*|motherf\w*|shit(s|ty|head\w*)?|bitch\w*|bastard\w*|assholes?|dickheads?|cunts?|sluts?|whores?|nigg(a|er)s?|fagg?ots?|retard(ed|s)?|chutiy\w*|madarchod\w*|bh?enchod\w*|behenchod\w*|bhosd\w*|gandu\w*)\M');
$$;

-- One review per device, published straight away. Sending again edits it.
-- A review the owner has hidden stays hidden when edited.
create or replace function public.submit_review(p_anon uuid, p_stars int, p_body text, p_name text, p_role text, p_country text)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_body text := trim(coalesce(p_body, ''));
  v_status text;
begin
  if p_anon is null then raise exception 'Missing device ID'; end if;
  if p_stars is null or p_stars < 1 or p_stars > 5 then raise exception 'Pick 1 to 5 stars'; end if;
  if char_length(v_body) < 10 or char_length(v_body) > 600 then raise exception 'Reviews need 10 to 600 characters'; end if;
  if char_length(coalesce(v_name, '')) > 24 then raise exception 'Names can be up to 24 characters'; end if;
  if not review_text_ok(v_body) or not review_text_ok(v_name) then
    raise exception 'Please remove links, email addresses and phone numbers';
  end if;
  if not review_words_ok(v_body) or not review_words_ok(v_name) then
    raise exception 'Please keep it friendly: no swear words';
  end if;
  insert into reviews (anon_id, stars, body, display_name, role, country, status)
  values (p_anon, p_stars, v_body, v_name, coalesce(p_role, 'student'), left(p_country, 2), 'approved')
  on conflict (anon_id) do update
    set stars = excluded.stars, body = excluded.body, display_name = excluded.display_name,
        role = excluded.role, country = excluded.country, owner_reply = null, updated_at = now(),
        status = case when reviews.status = 'rejected' then 'rejected' else 'approved' end
  returning status into v_status;
  return v_status;
end;
$$;

-- True when this device also sent a Money Check or a unit test result: a sign the reviewer really used FiQuo.
create or replace function public.is_learner(p_anon uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$ select exists (select 1 from money_checks where anon_id = p_anon) or exists (select 1 from test_results where anon_id = p_anon); $$;

-- A device can see the status of its own review (its anon_id is a secret only it knows).
create or replace function public.my_review(p_anon uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('stars', stars, 'body', body, 'name', display_name, 'role', role, 'status', status, 'reply', owner_reply, 'date', created_at, 'verified', is_learner(p_anon))
  from reviews where anon_id = p_anon;
$$;

create or replace function public.delete_review(p_anon uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare k integer;
begin
  delete from reviews where anon_id = p_anon;
  get diagnostics k = row_count;
  return k;
end;
$$;

-- Approved reviews only, newest first, with the star summary.
create or replace function public.public_reviews(p_limit int default 20, p_offset int default 0)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'count', (select count(*) from reviews where status = 'approved'),
    'avg', (select round(avg(stars), 1) from reviews where status = 'approved'),
    'dist', (select jsonb_build_object('1', count(*) filter (where stars = 1), '2', count(*) filter (where stars = 2), '3', count(*) filter (where stars = 3), '4', count(*) filter (where stars = 4), '5', count(*) filter (where stars = 5)) from reviews where status = 'approved'),
    'items', (select coalesce(jsonb_agg(r), '[]'::jsonb) from (
      select id, stars, body, display_name as name, role, country, created_at as date, owner_reply as reply, is_learner(anon_id) as verified
      from reviews where status = 'approved'
      order by created_at desc
      limit least(greatest(coalesce(p_limit, 20), 1), 50) offset greatest(coalesce(p_offset, 0), 0)) r)
  );
$$;

-- ---------- Owner moderation ----------
-- Run this ONCE in the SQL Editor:  select create_owner_key();
-- It returns a key; paste it into the app at #/reviews/admin. The app's public key cannot call it.
create or replace function public.create_owner_key()
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare v_key text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  insert into owner_keys (key_hash) values (encode(sha256(convert_to(v_key, 'UTF8')), 'hex'));
  return v_key;
end;
$$;

create or replace function public.is_owner(p_key text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$ select exists (select 1 from owner_keys where key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex')); $$;

create or replace function public.owner_reviews(p_key text, p_status text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not is_owner(p_key) then raise exception 'Wrong owner key'; end if;
  return jsonb_build_object(
    'counts', (select jsonb_build_object('pending', count(*) filter (where status = 'pending'), 'approved', count(*) filter (where status = 'approved'), 'rejected', count(*) filter (where status = 'rejected')) from reviews),
    'items', (select coalesce(jsonb_agg(r), '[]'::jsonb) from (
      select id, stars, body, display_name as name, role, country, status, owner_reply as reply, created_at as date, updated_at as updated, is_learner(anon_id) as verified
      from reviews where status = coalesce(p_status, 'pending') order by updated_at desc limit 200) r)
  );
end;
$$;

create or replace function public.moderate_review(p_key text, p_id bigint, p_status text, p_reply text)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  if not is_owner(p_key) then raise exception 'Wrong owner key'; end if;
  if p_status not in ('pending', 'approved', 'rejected') then raise exception 'Unknown status'; end if;
  if char_length(coalesce(p_reply, '')) > 400 then raise exception 'Replies can be up to 400 characters'; end if;
  update reviews set status = p_status, owner_reply = nullif(trim(coalesce(p_reply, '')), '') where id = p_id;
  if not found then raise exception 'Review not found'; end if;
  return p_status;
end;
$$;

revoke all on function public.review_words_ok(text) from public, anon, authenticated;
revoke all on function public.review_text_ok(text), public.create_owner_key(), public.is_owner(text), public.is_learner(uuid) from public, anon, authenticated;
revoke all on function public.submit_review(uuid, int, text, text, text, text), public.my_review(uuid), public.delete_review(uuid), public.public_reviews(int, int), public.owner_reviews(text, text), public.moderate_review(text, bigint, text, text) from public;
grant execute on function public.submit_review(uuid, int, text, text, text, text), public.my_review(uuid), public.delete_review(uuid), public.public_reviews(int, int), public.owner_reviews(text, text), public.moderate_review(text, bigint, text, text) to anon, authenticated;

-- ---------- Endorsements ----------
-- Named people (teachers, professionals) who agreed in writing to be quoted. Only the owner key can
-- add, edit or remove them. consent_note is private: write down how and when they said yes
-- (e.g. "Email from Ms Rao, 3 Dec 2026") and keep that email.
create table if not exists public.endorsements (
  id bigint generated always as identity primary key,
  full_name text not null check (char_length(full_name) between 2 and 80),
  title text not null check (char_length(title) between 2 and 100),
  org text check (char_length(org) <= 100),
  quote text not null check (char_length(quote) between 10 and 800),
  link text check (link is null or (link ~ '^https://[^[:space:]<>"]+$' and char_length(link) <= 300)),
  consent_note text not null check (char_length(consent_note) between 3 and 300),
  sort smallint not null default 0,
  created_at timestamptz not null default now()
);
alter table public.endorsements enable row level security;
revoke all on public.endorsements from anon, authenticated;

create or replace function public.public_endorsements()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', full_name, 'title', title, 'org', org, 'quote', quote, 'link', link, 'date', created_at) order by sort desc, created_at), '[]'::jsonb)
  from endorsements;
$$;

create or replace function public.owner_endorsements(p_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not is_owner(p_key) then raise exception 'Wrong owner key'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', full_name, 'title', title, 'org', org, 'quote', quote, 'link', link, 'consent', consent_note, 'sort', sort, 'date', created_at) order by sort desc, created_at), '[]'::jsonb) from endorsements);
end;
$$;

-- p_id null adds a new endorsement; otherwise it edits that one.
create or replace function public.save_endorsement(p_key text, p_id bigint, p_name text, p_title text, p_org text, p_quote text, p_link text, p_consent text, p_sort int)
returns bigint
language plpgsql
volatile
security definer
set search_path = public
as $$
declare v_id bigint; v_link text := nullif(trim(coalesce(p_link, '')), '');
begin
  if not is_owner(p_key) then raise exception 'Wrong owner key'; end if;
  if v_link is not null and v_link !~ '^https://[^[:space:]<>"]+$' then raise exception 'The link must start with https://'; end if;
  if char_length(trim(coalesce(p_consent, ''))) < 3 then raise exception 'Write down how they gave permission (e.g. "Email, 3 Dec 2026")'; end if;
  if p_id is null then
    insert into endorsements (full_name, title, org, quote, link, consent_note, sort)
    values (trim(p_name), trim(p_title), nullif(trim(coalesce(p_org, '')), ''), trim(p_quote), v_link, trim(p_consent), coalesce(p_sort, 0))
    returning id into v_id;
  else
    update endorsements set full_name = trim(p_name), title = trim(p_title), org = nullif(trim(coalesce(p_org, '')), ''), quote = trim(p_quote),
      link = v_link, consent_note = trim(p_consent), sort = coalesce(p_sort, 0)
    where id = p_id returning id into v_id;
    if v_id is null then raise exception 'Endorsement not found'; end if;
  end if;
  return v_id;
end;
$$;

create or replace function public.delete_endorsement(p_key text, p_id bigint)
returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare k integer;
begin
  if not is_owner(p_key) then raise exception 'Wrong owner key'; end if;
  delete from endorsements where id = p_id;
  get diagnostics k = row_count;
  return k;
end;
$$;

revoke all on function public.public_endorsements(), public.owner_endorsements(text), public.save_endorsement(text, bigint, text, text, text, text, text, text, int), public.delete_endorsement(text, bigint) from public;
grant execute on function public.public_endorsements(), public.owner_endorsements(text), public.save_endorsement(text, bigint, text, text, text, text, text, text, int), public.delete_endorsement(text, bigint) to anon, authenticated;

-- Reviews now publish straight away, so any still waiting from before go live.
update public.reviews set status = 'approved' where status = 'pending';
