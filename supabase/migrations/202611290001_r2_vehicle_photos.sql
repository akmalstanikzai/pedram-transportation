begin;

alter table public.vehicle_documents
  add column storage_provider text not null default 'supabase',
  add constraint vehicle_documents_storage_provider check (
    storage_provider = 'supabase' or (
      storage_provider = 'r2' and vehicle_id is not null and document_type = 'profile_photo'
      and storage_path = 'vehicle-photos/' || vehicle_id::text || '/' || id::text
    )
  );

-- An R2 document row does not authorize an object at the same path in Supabase Storage.
create policy fleet_r2_objects_guard on storage.objects as restrictive for all to authenticated
  using (bucket_id <> 'fleet-documents' or split_part(name, '/', 1) <> 'vehicle-photos')
  with check (bucket_id <> 'fleet-documents' or split_part(name, '/', 1) <> 'vehicle-photos');

-- The caller's existing Fleet document permissions determine who can reserve a photo.
create function public.reserve_r2_vehicle_photo(
  p_id uuid, p_vehicle uuid, p_name text, p_mime text, p_size integer, p_expires date
) returns text language plpgsql security definer set search_path = '' as $$
declare
  vehicle_branch uuid;
  photo public.vehicle_documents;
  object_path text := 'vehicle-photos/' || p_vehicle::text || '/' || p_id::text;
begin
  select branch_id into vehicle_branch from public.vehicles
  where id = p_vehicle and archived_at is null for share;
  if not found or not public.operations_access(vehicle_branch) then
    raise exception 'ACCESS_DENIED';
  end if;
  if p_id is null or p_name is null or length(p_name) not between 1 and 255
    or p_mime is null or p_mime not in ('image/jpeg', 'image/png', 'image/webp')
    or p_size is null or p_size not between 1 and 5242880 then
    raise exception 'INVALID_FILE';
  end if;

  insert into public.vehicle_documents(
    id, vehicle_id, document_type, file_name, storage_path, mime_type,
    file_size, expires_on, state, uploaded_by, storage_provider
  ) values (
    p_id, p_vehicle, 'profile_photo', p_name, object_path, p_mime,
    p_size, p_expires, 'pending', auth.uid(), 'r2'
  ) on conflict (id) do nothing;

  select * into photo from public.vehicle_documents where id = p_id;
  if photo.id is null or photo.storage_provider <> 'r2' or photo.storage_path <> object_path
    or photo.file_name <> p_name or photo.mime_type <> p_mime or photo.file_size <> p_size
    or photo.expires_on is distinct from p_expires or photo.state = 'deleting' then
    raise exception 'REQUEST_CONFLICT';
  end if;
  return photo.state;
end;
$$;

-- Route R2 deletion through the Edge Function. It removes the object before its row.
create function public.start_r2_vehicle_photo_delete(p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare photo public.vehicle_documents;
begin
  select * into photo from public.vehicle_documents where id = p_id for update;
  if not found or photo.storage_provider <> 'r2' or not public.document_path_access(photo.storage_path) then
    raise exception 'ACCESS_DENIED';
  end if;
  update public.vehicle_documents set state = 'deleting' where id = p_id;
  return photo.storage_path;
end;
$$;

revoke all on function public.reserve_r2_vehicle_photo(uuid, uuid, text, text, integer, date),
  public.start_r2_vehicle_photo_delete(uuid) from public, anon;
grant execute on function public.reserve_r2_vehicle_photo(uuid, uuid, text, text, integer, date),
  public.start_r2_vehicle_photo_delete(uuid) to authenticated;
grant select, update, delete on public.vehicle_documents to service_role;

create or replace function public.complete_fleet_document(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.vehicle_documents;
begin
  select * into d from public.vehicle_documents where id = p_id for update;
  if not found or d.storage_provider <> 'supabase' or d.state = 'deleting'
    or not public.document_path_access(d.storage_path) then raise exception 'ACCESS_DENIED'; end if;
  if not exists(select 1 from storage.objects where bucket_id = 'fleet-documents' and name = d.storage_path)
    then raise exception 'INVALID_FILE'; end if;
  update public.vehicle_documents set state = 'ready' where id = p_id;
end;
$$;

create or replace function public.remove_fleet_document(p_id uuid, p_finish boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.vehicle_documents;
begin
  select * into d from public.vehicle_documents where id = p_id for update;
  if not found then return; end if;
  if d.storage_provider <> 'supabase' or not public.document_path_access(d.storage_path)
    then raise exception 'ACCESS_DENIED'; end if;
  if p_finish then
    if exists(select 1 from storage.objects where bucket_id = 'fleet-documents' and name = d.storage_path)
      then raise exception 'RECORD_IN_USE'; end if;
    delete from public.vehicle_documents where id = p_id;
  else
    update public.vehicle_documents set state = 'deleting' where id = p_id;
  end if;
end;
$$;

commit;
