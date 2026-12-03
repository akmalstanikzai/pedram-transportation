create or replace function public.booking_print_payments(p_booking uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object(
  'date',e.entry_date,'receipt',o.receipt_number,'description',e.description,
  'direction',e.direction,'amount',e.amount,'currency',a.currency
 ) order by e.entry_date,o.receipt_number),'[]'::jsonb)
 from public.bookings b join public.cashbook_entries e on e.booking_id=b.id
 join public.cashbook_operations o on o.id=e.operation_id
 join public.cashbook_accounts a on a.id=e.account_id
 where b.id=p_booking and not e.is_transfer and public.operations_access(b.branch_id)
   and public.cashbook_access(a.branch_id)
   and not exists (
     select 1 from pedram_private.managed_expense_receipts r
     where r.operation_id=coalesce(o.reverses_id,o.id) and b.service_type='managed'
   )
   and exists(select 1 from public.profiles p where p.id=auth.uid() and p.account_enabled and p.role in ('president','branch_manager'));
$$;
