begin;

alter table public.vehicle_documents add column if not exists r2_copied boolean not null default false;
alter table public.employee_files add column if not exists r2_copied boolean not null default false;
alter table public.branch_manager_files add column if not exists r2_copied boolean not null default false;
alter table public.customs_agent_files add column if not exists r2_copied boolean not null default false;

grant select, update on public.vehicle_documents, public.employee_files,
  public.branch_manager_files, public.customs_agent_files to service_role;

commit;
