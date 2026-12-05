begin;

create table public.office_documents (
  id uuid primary key,
  branch_id uuid references public.branches(id),
  slot smallint not null check (slot between 1 and 4),
  file_name text not null,
  mime_type text not null,
  file_size integer not null,
  storage_path text not null unique,
  state text not null default 'pending' check (state in ('pending','ready','deleting')),
  r2_copied boolean not null default false,
  unique nulls not distinct (branch_id, slot)
);
alter table public.office_documents enable row level security;
revoke all on public.office_documents from public, anon, authenticated;
grant select on public.office_documents to authenticated;
grant select, update, delete on public.office_documents to service_role;

create function public.office_document_access(p_branch uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.profiles p where p.id=auth.uid() and p.account_enabled
      and ((p.role='president' and p_branch is null)
        or (p.role='branch_manager' and p.branch_id=p_branch
          and exists (select 1 from public.branches b where b.id=p_branch and b.archived_at is null)))
  );
$$;
revoke all on function public.office_document_access(uuid) from public, anon;
grant execute on function public.office_document_access(uuid) to authenticated;
create policy office_document_scope on public.office_documents for select to authenticated
  using (public.office_document_access(branch_id));

create function public.reserve_office_document(
  p_id uuid, p_branch uuid, p_slot smallint, p_name text, p_mime text, p_size integer
) returns text language plpgsql security definer set search_path='' as $$
declare
  path text := coalesce(p_branch::text,'head-office') || '/' || p_id::text;
  existing public.office_documents;
begin
  if not public.office_document_access(p_branch) then raise exception 'ACCESS_DENIED'; end if;
  if p_id is null or p_slot is null or p_slot not between 1 and 4
    or coalesce(char_length(btrim(p_name)),0) not between 1 and 240
    or p_mime is null or p_mime not in ('application/pdf','image/jpeg','image/png','image/webp')
    or p_size is null or p_size not between 1 and 5242880
  then raise exception 'INVALID_FILE'; end if;
  insert into public.office_documents(id,branch_id,slot,file_name,mime_type,file_size,storage_path)
  values(p_id,p_branch,p_slot,p_name,p_mime,p_size,path)
  on conflict (branch_id,slot) do nothing;
  select * into existing from public.office_documents where branch_id is not distinct from p_branch and slot=p_slot;
  if not found or existing.state='deleting'
    or (existing.file_name,existing.mime_type,existing.file_size) is distinct from (p_name,p_mime,p_size)
    or (existing.state='ready' and existing.id<>p_id)
  then raise exception 'OFFICE_SLOT_OCCUPIED'; end if;
  return existing.storage_path;
end;
$$;

create function public.remove_office_document(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  update public.office_documents set state='deleting'
  where id=p_id and public.office_document_access(branch_id);
  if not found then raise exception 'ACCESS_DENIED'; end if;
end;
$$;
revoke all on function public.reserve_office_document(uuid,uuid,smallint,text,text,integer), public.remove_office_document(uuid) from public, anon;
grant execute on function public.reserve_office_document(uuid,uuid,smallint,text,text,integer), public.remove_office_document(uuid) to authenticated;

commit;
