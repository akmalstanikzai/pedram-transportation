begin;

-- Resolve the scope from the signed-in account, never from a URL or request body.
create function pedram_private.portal_branch() returns uuid
language sql stable set search_path='' as $$
  select p.branch_id from public.profiles p join public.branches b on b.id=p.branch_id
  where p.id=auth.uid() and p.role='branch_manager' and p.account_enabled and b.archived_at is null;
$$;
revoke all on function pedram_private.portal_branch() from public, anon, authenticated;

create function public.branch_trader_statement(p_trader uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  branch uuid := pedram_private.portal_branch();
  statement jsonb;
begin
  if branch is null or not exists (
    select 1 from public.traders t where t.id=p_trader and t.branch_id=branch
  ) then raise exception 'ACCESS_DENIED'; end if;

  statement := pedram_private.trader_account_statement(p_trader);
  return pedram_private.trader_statement_payment_references(statement || jsonb_build_object(
    'bookings', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',b.id,'number',b.booking_number,'date',b.booking_date,'branch_id',b.branch_id,
        'origin',b.origin,'destination',b.destination,'service_type',b.service_type,
        'currency',b.commission_currency,'managed_transport',m.booking_id is not null,
        'split_finance',m.split_finance,'road_costs',m.road_costs
      ) order by b.booking_date desc,b.booking_number desc)
      from public.bookings b left join pedram_private.managed_border_bookings m on m.booking_id=b.id
      where b.trader_id=p_trader and b.branch_id=branch and b.deleted_at is null
    ),'[]'::jsonb)
  ));
end;
$$;

create function public.branch_customs_records() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare branch uuid := pedram_private.portal_branch();
begin
  if branch is null then raise exception 'ACCESS_DENIED'; end if;
  return coalesce((select jsonb_agg(to_jsonb(record) order by record.date desc,record.id)
    from (
      select c.id,c.charge_date as date,b.booking_number,c.currency,c.amount,
        c.description,'charge' as kind,null::bigint as receipt
      from public.trader_charges c join public.bookings b on b.id=c.booking_id
      where b.branch_id=branch and c.branch_id=branch and c.managed_charge_key='customs' and c.voided_at is null
      union all
      select f.id,f.fee_date,b.booking_number,f.currency,f.amount,
        a.name || ' · ' || f.description,'fee',null::bigint
      from public.customs_agent_fees f join public.bookings b on b.id=f.booking_id
      join public.customs_agents a on a.id=f.agent_id
      where b.branch_id=branch
      union all
      select e.id,e.entry_date,b.booking_number,a.currency,e.amount,e.description,
        e.direction,o.receipt_number
      from public.cashbook_entries e join public.cashbook_accounts a on a.id=e.account_id
      join public.cashbook_operations o on o.id=e.operation_id
      left join public.customs_agent_payments p on p.entry_id=e.id
      left join public.bookings b on b.id=coalesce(e.booking_id,p.booking_id)
      where a.branch_id=branch and not e.is_transfer and (
        exists(select 1 from public.customs_agent_payments cp
          join public.cashbook_entries original on original.id=cp.entry_id
          where original.operation_id=coalesce(o.reverses_id,o.id))
        or exists(select 1 from pedram_private.managed_expense_receipts r
          join public.trader_charges c on c.id=r.charge_id
          where r.operation_id=coalesce(o.reverses_id,o.id) and c.managed_charge_key='customs')
      ) and (b.branch_id=branch or b.id is null)
    ) record),'[]'::jsonb);
end;
$$;

revoke all on function public.branch_trader_statement(uuid), public.branch_customs_records() from public, anon;
grant execute on function public.branch_trader_statement(uuid), public.branch_customs_records() to authenticated;
commit;
