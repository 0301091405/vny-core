-- VNY verification schema. Run once in the Supabase SQL editor.
-- Safe to re-run: tables are created only if missing, functions are replaced.
-- Only the service key can reach any of this; anon and authenticated get nothing.

create table if not exists public.verify_members (
    user_id text primary key check (user_id ~ '^\d{17,20}$'),
    username text not null,
    global_name text,
    avatar text,
    account_created_at timestamptz not null,
    access_token_enc text,
    refresh_token_enc text,
    token_expires_at timestamptz,
    -- Changes on every token write. Writers match on it so a slow refresh can
    -- never overwrite the newer tokens of a member who just verified again.
    token_rev uuid not null default gen_random_uuid(),
    status text not null default 'active' check (status in ('active', 'revoked')),
    role_state text not null default 'pending' check (role_state in ('pending', 'granted', 'failed', 'removed')),
    role_error text,
    in_guild boolean not null default false,
    left_at timestamptz,
    verified_at timestamptz not null default now(),
    last_verified_at timestamptz not null default now()
);
create index if not exists verify_members_verified_idx on public.verify_members (verified_at desc);
create index if not exists verify_members_expiry_idx on public.verify_members (token_expires_at) where status = 'active';
create index if not exists verify_members_role_idx on public.verify_members (role_state) where role_state = 'pending';

create table if not exists public.verify_blocks (
    user_id text primary key check (user_id ~ '^\d{17,20}$'),
    username text,
    reason text,
    blocked_by text not null,
    created_at timestamptz not null default now()
);

create table if not exists public.verify_settings (
    id int primary key default 1 check (id = 1),
    enabled boolean not null default true,
    role_id text,
    log_channel_id text,
    min_account_age_days int not null default 0 check (min_account_age_days between 0 and 365),
    panel_channel_id text,
    panel_message_id text,
    bot_seen_at timestamptz,
    updated_at timestamptz not null default now()
);
insert into public.verify_settings (id) values (1) on conflict do nothing;

create table if not exists public.verify_events (
    id bigint generated always as identity primary key,
    type text not null,
    user_id text,
    username text,
    actor_id text,
    detail text,
    created_at timestamptz not null default now()
);
create index if not exists verify_events_user_idx on public.verify_events (user_id, id desc);

create table if not exists public.verify_restore_jobs (
    id uuid primary key default gen_random_uuid(),
    target_guild_id text not null,
    target_guild_name text not null,
    role_id text,
    include_left boolean not null default false,
    status text not null default 'pending' check (status in ('pending', 'running', 'done', 'cancelled', 'failed')),
    error text,
    created_by text not null,
    created_at timestamptz not null default now(),
    started_at timestamptz,
    finished_at timestamptz
);
-- One restore at a time.
create unique index if not exists verify_restore_one_active
    on public.verify_restore_jobs ((true)) where status in ('pending', 'running');

create table if not exists public.verify_restore_items (
    job_id uuid not null references public.verify_restore_jobs (id) on delete cascade,
    user_id text not null references public.verify_members (user_id) on delete cascade,
    status text not null default 'pending' check (status in ('pending', 'added', 'already', 'failed')),
    error text,
    updated_at timestamptz,
    primary key (job_id, user_id)
);
create index if not exists verify_restore_items_pending_idx
    on public.verify_restore_items (job_id, user_id) where status = 'pending';

-- Member list for the dashboard. Never returns token columns.
create or replace function public.verify_search(
    p_q text default '', p_filter text default 'all', p_sort text default 'newest',
    p_limit int default 50, p_offset int default 0
) returns jsonb language sql stable set search_path = '' as $$
    with q as (
        select replace(replace(replace(trim(coalesce(p_q, '')), '\', '\\'), '%', '\%'), '_', '\_') as pat
    ), hits as (
        select m.user_id, m.username, m.global_name, m.avatar, m.account_created_at, m.status,
               m.role_state, m.role_error, m.in_guild, m.left_at, m.verified_at, m.last_verified_at,
               (b.user_id is not null) as blocked
        from public.verify_members m
        left join public.verify_blocks b on b.user_id = m.user_id
        cross join q
        where (q.pat = '' or m.user_id = q.pat
               or m.username ilike '%' || q.pat || '%' or m.global_name ilike '%' || q.pat || '%')
          and case p_filter
                when 'in_guild' then m.in_guild
                when 'left' then not m.in_guild
                when 'revoked' then m.status = 'revoked'
                when 'role_issue' then m.role_state in ('pending', 'failed') and m.in_guild
                when 'new_account' then m.account_created_at > m.verified_at - interval '30 days'
                when 'blocked' then b.user_id is not null
                else true end
    ), page as (
        select * from hits
        order by
            case when p_sort = 'newest' then verified_at end desc,
            case when p_sort = 'oldest' then verified_at end asc,
            case when p_sort = 'name' then lower(username) end asc,
            case when p_sort = 'youngest' then account_created_at end desc,
            user_id
        limit least(greatest(p_limit, 1), 1000) offset greatest(p_offset, 0)
    )
    select jsonb_build_object(
        'total', (select count(*) from hits),
        'rows', coalesce((select jsonb_agg(to_jsonb(page)) from page), '[]'::jsonb));
$$;

create or replace function public.verify_stats(p_days int default 30, p_tz text default 'Europe/Istanbul')
returns jsonb language sql stable set search_path = '' as $$
    with days as (
        select generate_series((now() at time zone p_tz)::date - (p_days - 1), (now() at time zone p_tz)::date, interval '1 day')::date as d
    ), per_day as (
        select (verified_at at time zone p_tz)::date as d, count(*) as n
        from public.verify_members
        where verified_at > now() - make_interval(days => p_days + 1)
        group by 1
    )
    select jsonb_build_object(
        'total', count(*),
        'in_guild', count(*) filter (where m.in_guild),
        'restorable', count(*) filter (where m.status = 'active' and m.access_token_enc is not null and b.user_id is null),
        'restorable_present', count(*) filter (where m.status = 'active' and m.access_token_enc is not null and b.user_id is null and m.in_guild),
        'revoked', count(*) filter (where m.status = 'revoked'),
        'role_issue', count(*) filter (where m.role_state in ('pending', 'failed') and m.in_guild),
        'last7', count(*) filter (where m.verified_at > now() - interval '7 days'),
        'prev7', count(*) filter (where m.verified_at <= now() - interval '7 days' and m.verified_at > now() - interval '14 days'),
        'blocked', (select count(*) from public.verify_blocks),
        'series', (select jsonb_agg(jsonb_build_object('day', days.d, 'n', coalesce(per_day.n, 0)) order by days.d)
                   from days left join per_day on per_day.d = days.d))
    from public.verify_members m left join public.verify_blocks b on b.user_id = m.user_id;
$$;

-- Removes everything tied to one person. The block list is separate on purpose.
create or replace function public.verify_forget(p_user text)
returns boolean language plpgsql set search_path = '' as $$
declare gone int;
begin
    delete from public.verify_events where user_id = p_user;
    delete from public.verify_members where user_id = p_user;
    get diagnostics gone = row_count;
    return gone > 0;
end $$;

create or replace function public.verify_restore_create(
    p_guild text, p_guild_name text, p_role text, p_include_left boolean, p_by text
) returns jsonb language plpgsql set search_path = '' as $$
declare job uuid; n int;
begin
    insert into public.verify_restore_jobs (target_guild_id, target_guild_name, role_id, include_left, created_by)
    values (p_guild, p_guild_name, nullif(p_role, ''), p_include_left, p_by) returning id into job;

    insert into public.verify_restore_items (job_id, user_id)
    select job, m.user_id from public.verify_members m
    where m.status = 'active' and m.access_token_enc is not null
      and (p_include_left or m.in_guild)
      and not exists (select 1 from public.verify_blocks b where b.user_id = m.user_id);
    get diagnostics n = row_count;
    if n = 0 then raise exception 'no_members'; end if;
    return jsonb_build_object('id', job, 'total', n);
end $$;

create or replace function public.verify_restore_list(p_limit int default 20)
returns jsonb language sql stable set search_path = '' as $$
    select coalesce(jsonb_agg(row order by row ->> 'created_at' desc), '[]'::jsonb) from (
        select to_jsonb(j) || c.counts as row
        from (select * from public.verify_restore_jobs order by created_at desc limit p_limit) j
        cross join lateral (
            select jsonb_build_object(
                'total', count(*),
                'pending', count(*) filter (where i.status = 'pending'),
                'added', count(*) filter (where i.status = 'added'),
                'already', count(*) filter (where i.status = 'already'),
                'failed', count(*) filter (where i.status = 'failed')) as counts
            from public.verify_restore_items i where i.job_id = j.id
        ) c
    ) s;
$$;

-- Texts and switches changed in the dashboard, see lib/custom.js.
alter table public.verify_settings add column if not exists custom jsonb not null default '{}';

-- People the owners let into the dashboard. Owners come from AUTHORIZED_USERS.
create table if not exists public.verify_admins (
    user_id text primary key check (user_id ~ '^\d{17,20}$'),
    username text not null,
    global_name text,
    avatar text,
    added_by text not null,
    created_at timestamptz not null default now()
);

-- Store orders already used for the Customer role. The primary key decides who
-- was first when two people send the same order, and it survives a bot restart.
create table if not exists public.order_claims (
    order_id uuid primary key,
    user_id text not null,
    claimed_at timestamptz not null default now()
);

-- Settings and records of the bot itself (tickets, warnings, giveaways, ...).
-- One row. owner is the running bot that may write, see src/remoteStore.js.
create table if not exists public.bot_store (
    id text primary key default 'main' check (id = 'main'),
    data jsonb not null default '{}' check (jsonb_typeof(data) = 'object'),
    owner uuid,
    updated_at timestamptz not null default now()
);
insert into public.bot_store (id) values ('main') on conflict do nothing;

do $$
declare t text; f text;
begin
    foreach t in array array['verify_members', 'verify_blocks', 'verify_settings', 'verify_events', 'verify_restore_jobs', 'verify_restore_items', 'verify_admins', 'order_claims', 'bot_store'] loop
        execute format('alter table public.%I enable row level security', t);
        execute format('revoke all on public.%I from public, anon, authenticated', t);
        execute format('grant all on public.%I to service_role', t);
    end loop;
    foreach f in array array[
        'verify_search(text, text, text, int, int)', 'verify_stats(int, text)', 'verify_forget(text)',
        'verify_restore_create(text, text, text, boolean, text)', 'verify_restore_list(int)'
    ] loop
        execute format('revoke all on function public.%s from public, anon, authenticated', f);
        execute format('grant execute on function public.%s to service_role', f);
    end loop;
end $$;

notify pgrst, 'reload schema';
