-- Enforce that checklist creators cannot opt out of their own checklists
-- (only creators delete checklists via lists_delete_creator), while non-creator
-- members can only delete their own membership row (opt out) and have their
-- per-list completions cleaned up automatically.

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
  end if;
  return old;
end;
$$;

revoke all on function private.cleanup_member_completions_on_leave() from public, anon, authenticated;

drop trigger if exists on_list_member_after_delete on public.list_members;
create trigger on_list_member_after_delete
  after delete on public.list_members
  for each row execute function private.cleanup_member_completions_on_leave();

drop policy if exists "list_members_delete_self_or_creator" on public.list_members;
drop policy if exists "list_members_delete_non_creator_or_other" on public.list_members;

create policy "list_members_delete_non_creator_or_other"
  on public.list_members for delete
  to authenticated
  using (
    (
      user_id = (select auth.uid())
      and not exists (
        select 1
        from public.lists l
        where l.id = list_id
          and l.created_by = (select auth.uid())
      )
    )
    or (
      user_id is distinct from (select auth.uid())
      and exists (
        select 1
        from public.lists l
        where l.id = list_id
          and l.created_by = (select auth.uid())
      )
    )
  );
