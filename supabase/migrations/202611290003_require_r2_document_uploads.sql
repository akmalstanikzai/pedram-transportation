begin;

-- Keep the recovery copies readable and prevent outdated clients from adding new ones.
create policy document_uploads_require_r2 on storage.objects
  as restrictive for insert to anon, authenticated
  with check (bucket_id not in ('fleet-documents', 'employee-files', 'branch-manager-files', 'customs-agent-files'));

commit;
