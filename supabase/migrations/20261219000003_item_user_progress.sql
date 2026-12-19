-- Add per-user progress notes per checklist item (separate from completion checkboxes)
-- and clean up a departing member's progress notes alongside completions.

create table if not exists public.item_progress (
  item_id bigint not null references public.items (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  progress_text text not null default '' check (char_length(progress_text) <= 500),
  updated_at timestamptz not null default now(),
  primary key (item_id, user_id)
);

create index if not exists item_progress_user_id_idx on public.item_progress (user_id);

create or replace function private.touch_item_progress_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.touch_item_progress_updated_at() from public, anon, authenticated;

drop trigger if exists on_item_progress_touch on public.item_progress;
create trigger on_item_progress_touch
  before insert or update on public.item_progress
  for each row execute function private.touch_item_progress_updated_at();

create or replace function private.cleanup_member_completions_on_leave()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.user_id is not null then
    delete from public.item_completions ic
    using public.items i
    where ic.item_id = i.id
      and i.list_id = old.list_id
      and ic.user_id = old.user_id;

    delete from public.item_progress ip
    using public.items i
    where ip.item_id = i.id
      and i.list_id = old.list_id
      and ip.user_id = old.user_id;
  end if;
  return old;
end;
$$;

revoke all on public.item_progress from public, anon;
grant select, insert, update, delete on public.item_progress to authenticated;

alter table public.item_progress enable row level security;

create policy "item_progress_select_member"
  on public.item_progress for select
  to authenticated
  using ((select private.is_item_list_member(item_id)));

create policy "item_progress_insert_own"
  on public.item_progress for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select private.is_item_list_member(item_id))
  );

create policy "item_progress_update_own"
  on public.item_progress for update
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select private.is_item_list_member(item_id))
  )
  with check (
    user_id = (select auth.uid())
    and (select private.is_item_list_member(item_id))
  );

create policy "item_progress_delete_own"
  on public.item_progress for delete
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select private.is_item_list_member(item_id))
  );

alter table public.lists replica identity full;
alter table public.item_progress replica identity full;
alter publication supabase_realtime add table public.item_progress;
