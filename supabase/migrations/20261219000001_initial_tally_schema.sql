create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  display_name text not null check (char_length(trim(display_name)) between 1 and 60),
  initials text not null check (char_length(trim(initials)) between 1 and 3),
  avatar_variant smallint not null default 0,
  created_at timestamptz not null default now()
);

create table public.lists (
  id bigint generated always as identity primary key,
  slug text not null unique,
  title text not null check (char_length(trim(title)) between 1 and 80),
  invite_code text not null unique default encode(extensions.gen_random_bytes(8), 'hex'),
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index lists_created_by_idx on public.lists (created_by);

create table public.list_members (
  id bigint generated always as identity primary key,
  list_id bigint not null references public.lists (id) on delete cascade,
  user_id uuid references public.profiles (id) on delete cascade,
  invited_email text not null check (position('@' in invited_email) > 1),
  invited_name text,
  joined_at timestamptz not null default now(),
  constraint list_members_list_email_unique unique (list_id, invited_email)
);

create unique index list_members_list_user_uidx
  on public.list_members (list_id, user_id)
  where user_id is not null;
create index list_members_list_id_idx on public.list_members (list_id);
create index list_members_user_id_idx on public.list_members (user_id);
create index list_members_invited_email_idx on public.list_members (invited_email);

create table public.items (
  id bigint generated always as identity primary key,
  list_id bigint not null references public.lists (id) on delete cascade,
  title text not null check (char_length(trim(title)) between 1 and 200),
  url text not null default '' check (url = '' or url ~* '^https?://'),
  domain text not null default '',
  note text not null default '' check (char_length(note) <= 500),
  added_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index items_list_id_created_at_idx on public.items (list_id, created_at desc);
create index items_added_by_idx on public.items (added_by);

create table public.item_completions (
  item_id bigint not null references public.items (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  completed_at timestamptz not null default now(),
  primary key (item_id, user_id)
);

create index item_completions_user_id_idx on public.item_completions (user_id);

create or replace function private.derive_display_name(p_email text, p_explicit_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_clean text := regexp_replace(trim(coalesce(p_explicit_name, '')), '\s+', ' ', 'g');
  v_local text;
  v_words text[];
  v_word text;
  v_out text := '';
begin
  if char_length(v_clean) > 0 then
    return left(v_clean, 60);
  end if;

  v_local := split_part(lower(trim(coalesce(p_email, ''))), '@', 1);
  v_words := regexp_split_to_array(v_local, '[._+-]+');

  for i in 1 .. coalesce(array_length(v_words, 1), 0) loop
    exit when i > 3;
    v_word := v_words[i];
    if char_length(v_word) > 0 then
      if char_length(v_out) > 0 then
        v_out := v_out || ' ';
      end if;
      v_out := v_out || upper(left(v_word, 1)) || substr(v_word, 2);
    end if;
  end loop;

  if char_length(v_out) = 0 then
    return 'Member';
  end if;
  return left(v_out, 60);
end;
$$;

create or replace function private.derive_initials(p_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_parts text[] := regexp_split_to_array(trim(coalesce(p_name, '')), '\s+');
  v_count int := coalesce(array_length(v_parts, 1), 0);
begin
  if v_count = 0 or (v_count = 1 and char_length(v_parts[1]) = 0) then
    return 'MB';
  end if;
  if v_count = 1 then
    return upper(left(v_parts[1], 2));
  end if;
  return upper(left(v_parts[1], 1) || left(v_parts[v_count], 1));
end;
$$;

create or replace function private.is_list_member(p_list_id bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.list_members lm
    where lm.list_id = p_list_id
      and lm.user_id = (select auth.uid())
  );
$$;

create or replace function private.is_item_list_member(p_item_id bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.items i
    join public.list_members lm on lm.list_id = i.list_id
    where i.id = p_item_id
      and lm.user_id = (select auth.uid())
  );
$$;

create or replace function private.shares_list_with(p_other_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.list_members lm1
    join public.list_members lm2 on lm1.list_id = lm2.list_id
    where lm1.user_id = (select auth.uid())
      and lm2.user_id = p_other_user_id
  );
$$;

revoke all on function private.is_list_member(bigint) from public, anon;
revoke all on function private.is_item_list_member(bigint) from public, anon;
revoke all on function private.shares_list_with(uuid) from public, anon;
grant execute on function private.is_list_member(bigint) to authenticated;
grant execute on function private.is_item_list_member(bigint) to authenticated;
grant execute on function private.shares_list_with(uuid) to authenticated;

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(new.email, '')));
  v_explicit_name text := new.raw_user_meta_data ->> 'display_name';
  v_display_name text;
  v_initials text;
  v_variant smallint;
begin
  if v_email = '' then
    return new;
  end if;

  v_display_name := private.derive_display_name(v_email, v_explicit_name);
  v_initials := private.derive_initials(v_display_name);
  v_variant := (abs(hashtext(new.id::text)) % 4)::smallint;

  insert into public.profiles (id, email, display_name, initials, avatar_variant)
  values (new.id, v_email, v_display_name, v_initials, v_variant)
  on conflict (id) do update
    set email = excluded.email,
        display_name = case
          when char_length(trim(coalesce(v_explicit_name, ''))) > 0 then excluded.display_name
          else public.profiles.display_name
        end,
        initials = case
          when char_length(trim(coalesce(v_explicit_name, ''))) > 0 then excluded.initials
          else public.profiles.initials
        end;

  update public.list_members
  set user_id = new.id,
      invited_name = coalesce(invited_name, v_display_name)
  where lower(invited_email) = v_email
    and user_id is null;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

create or replace function private.add_list_creator_as_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_name text;
begin
  select p.email, p.display_name
  into v_email, v_name
  from public.profiles p
  where p.id = new.created_by;

  if v_email is not null then
    insert into public.list_members (list_id, user_id, invited_email, invited_name)
    values (new.id, new.created_by, lower(v_email), v_name)
    on conflict (list_id, invited_email) do update
      set user_id = excluded.user_id,
          invited_name = coalesce(public.list_members.invited_name, excluded.invited_name);
  end if;

  return new;
end;
$$;

drop trigger if exists on_list_created_add_member on public.lists;
create trigger on_list_created_add_member
  after insert on public.lists
  for each row execute function private.add_list_creator_as_member();

create or replace function private.resolve_invited_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile record;
begin
  new.invited_email := lower(trim(new.invited_email));
  if new.user_id is null then
    select id, display_name
    into v_profile
    from public.profiles
    where lower(email) = new.invited_email
    limit 1;

    if v_profile.id is not null then
      new.user_id := v_profile.id;
      new.invited_name := coalesce(new.invited_name, v_profile.display_name);
    elsif new.invited_name is null or char_length(trim(new.invited_name)) = 0 then
      new.invited_name := private.derive_display_name(new.invited_email, null);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists on_list_member_before_insert on public.list_members;
create trigger on_list_member_before_insert
  before insert on public.list_members
  for each row execute function private.resolve_invited_member();

create or replace function public.join_list_by_invite(p_slug text, p_invite_code text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_email text;
  v_name text;
  v_list_id bigint;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select l.id
  into v_list_id
  from public.lists l
  where l.slug = trim(coalesce(p_slug, ''))
    and l.invite_code = trim(coalesce(p_invite_code, ''))
  limit 1;

  if v_list_id is null then
    raise exception 'Invalid or expired invite link';
  end if;

  select p.email, p.display_name
  into v_email, v_name
  from public.profiles p
  where p.id = v_uid;

  if v_email is null then
    select lower(u.email), private.derive_display_name(u.email, u.raw_user_meta_data ->> 'display_name')
    into v_email, v_name
    from auth.users u
    where u.id = v_uid;
  end if;

  insert into public.list_members (list_id, user_id, invited_email, invited_name)
  values (v_list_id, v_uid, lower(v_email), v_name)
  on conflict (list_id, invited_email) do update
    set user_id = excluded.user_id,
        invited_name = coalesce(public.list_members.invited_name, excluded.invited_name);

  return v_list_id;
end;
$$;

revoke all on function public.join_list_by_invite(text, text) from public, anon;
grant execute on function public.join_list_by_invite(text, text) to authenticated;

revoke all on public.profiles, public.lists, public.list_members, public.items, public.item_completions from public, anon;
grant usage on schema public to authenticated;
grant select, insert on public.profiles to authenticated;
grant update (display_name, initials) on public.profiles to authenticated;
grant select, insert, update, delete on public.lists to authenticated;
grant select, insert, delete on public.list_members to authenticated;
grant select, insert, update, delete on public.items to authenticated;
grant select, insert, delete on public.item_completions to authenticated;
grant usage, select on all sequences in schema public to authenticated;

alter table public.profiles enable row level security;
alter table public.lists enable row level security;
alter table public.list_members enable row level security;
alter table public.items enable row level security;
alter table public.item_completions enable row level security;

create policy "profiles_select_shared"
  on public.profiles for select
  to authenticated
  using (
    id = (select auth.uid())
    or (select private.shares_list_with(id))
  );

create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (id = (select auth.uid()));

create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy "lists_select_member"
  on public.lists for select
  to authenticated
  using (
    created_by = (select auth.uid())
    or (select private.is_list_member(id))
  );

create policy "lists_insert_own"
  on public.lists for insert
  to authenticated
  with check (created_by = (select auth.uid()));

create policy "lists_update_creator"
  on public.lists for update
  to authenticated
  using (created_by = (select auth.uid()))
  with check (created_by = (select auth.uid()));

create policy "lists_delete_creator"
  on public.lists for delete
  to authenticated
  using (created_by = (select auth.uid()));

create policy "list_members_select_member"
  on public.list_members for select
  to authenticated
  using ((select private.is_list_member(list_id)));

create policy "list_members_insert_member"
  on public.list_members for insert
  to authenticated
  with check ((select private.is_list_member(list_id)));

create policy "list_members_delete_self_or_creator"
  on public.list_members for delete
  to authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1
      from public.lists l
      where l.id = list_id
        and l.created_by = (select auth.uid())
    )
  );

create policy "items_select_member"
  on public.items for select
  to authenticated
  using ((select private.is_list_member(list_id)));

create policy "items_insert_member"
  on public.items for insert
  to authenticated
  with check (
    added_by = (select auth.uid())
    and (select private.is_list_member(list_id))
  );

create policy "items_update_creator"
  on public.items for update
  to authenticated
  using (
    added_by = (select auth.uid())
    and (select private.is_list_member(list_id))
  )
  with check (
    added_by = (select auth.uid())
    and (select private.is_list_member(list_id))
  );

create policy "items_delete_creator"
  on public.items for delete
  to authenticated
  using (
    added_by = (select auth.uid())
    and (select private.is_list_member(list_id))
  );

create policy "item_completions_select_member"
  on public.item_completions for select
  to authenticated
  using ((select private.is_item_list_member(item_id)));

create policy "item_completions_insert_own"
  on public.item_completions for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select private.is_item_list_member(item_id))
  );

create policy "item_completions_delete_own"
  on public.item_completions for delete
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select private.is_item_list_member(item_id))
  );

alter table public.items replica identity full;
alter table public.item_completions replica identity full;
alter table public.list_members replica identity full;

alter publication supabase_realtime add table public.lists;
alter publication supabase_realtime add table public.list_members;
alter publication supabase_realtime add table public.items;
alter publication supabase_realtime add table public.item_completions;
