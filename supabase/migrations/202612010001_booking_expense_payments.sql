begin;

create or replace function pedram_private.save_managed_border_finance(p_booking uuid,p_details jsonb,p_charges jsonb)
returns void language plpgsql set search_path='' as $$
declare b public.bookings; line record; prior public.trader_charges; key text; amount numeric; description text;
 previous pedram_private.managed_border_bookings;
 split boolean := p_details->>'finance_mode' is not distinct from 'split';
 cash_amount numeric; cash_currency text; receipt uuid; new_charge_id uuid; road jsonb; cost jsonb;
begin
 if jsonb_typeof(p_details) is distinct from 'object' or jsonb_typeof(p_charges) is distinct from 'array'
    or jsonb_array_length(p_charges)>40 then raise exception 'INVALID_MANAGED_CHARGES'; end if;
 select * into strict b from public.bookings where id=p_booking;
 select * into previous from pedram_private.managed_border_bookings where booking_id=p_booking;
 if b.service_type='managed' and (previous.booking_id is null and not split
    or previous.booking_id is not null and previous.split_finance<>split)
 then raise exception 'BOOKING_FINANCE_MODE'; end if;
 if b.service_type='domestic' then
  if p_details<>'{}'::jsonb or not exists(
   select 1 from jsonb_array_elements(p_charges) item where item->>'key'='domestic_freight'
  ) then raise exception 'DOMESTIC_FREIGHT_REQUIRED'; end if;
 end if;
 if split then
  if p_details->>'expense_posting' is distinct from 'on_save' then raise exception 'BOOKING_FINANCE_MODE'; end if;
  if exists(select 1 from jsonb_array_elements(p_charges) item
     where coalesce(item->>'key','') not in ('foreign_freight','customs','labour','crane','transfer_form','road_other'))
  then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  road:=coalesce(p_details->'road_costs','[]'::jsonb);
  if jsonb_typeof(road) is distinct from 'array' or jsonb_array_length(road)>6 then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  if (select count(distinct item->>'key') from jsonb_array_elements(road) item)<>jsonb_array_length(road)
  then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  for cost in select value from jsonb_array_elements(road) loop
   if coalesce(cost->>'key','') not in ('foreign_freight','customs','labour','crane','transfer_form','road_other')
      or coalesce(cost->>'amount','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
      or (cost->>'amount')::numeric<=0 or coalesce(cost->>'currency','') not in ('AFN','USD','PKR','IRR')
      or jsonb_typeof(cost->'description') not in ('null','string')
      or char_length(coalesce(cost->>'description',''))>200 then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  end loop;
  if nullif(p_details->>'company_commission','') is not null then
   if (p_details->>'company_commission') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$' then raise exception 'INVALID_AMOUNT'; end if;
   cash_amount:=(p_details->>'company_commission')::numeric;
   cash_currency:=p_details->>'company_currency';
   if cash_amount<=0 or coalesce(cash_currency,'') not in ('AFN','USD','PKR','IRR') then raise exception 'INVALID_AMOUNT'; end if;
  end if;
  if previous.commission_receipt is not null and (cash_amount,cash_currency,b.driver_id) is distinct from
     (previous.company_commission,previous.company_currency,previous.paying_driver)
  then raise exception 'MANAGED_COMMISSION_LOCKED'; end if;
 end if;
 insert into pedram_private.managed_border_bookings(booking_id,border_location,foreign_plate,foreign_driver,foreign_mobile,afghan_waybill)
 values(p_booking,coalesce(previous.border_location,nullif(btrim(p_details->>'border_location'),'')),nullif(btrim(p_details->>'foreign_plate'),''),
  nullif(btrim(p_details->>'foreign_driver'),''),nullif(btrim(p_details->>'foreign_mobile'),''),nullif(btrim(p_details->>'afghan_waybill'),''))
 on conflict(booking_id) do update set border_location=excluded.border_location,foreign_plate=excluded.foreign_plate,
  foreign_driver=excluded.foreign_driver,foreign_mobile=excluded.foreign_mobile,afghan_waybill=excluded.afghan_waybill;

 if split and cash_amount is not null and previous.commission_receipt is null then
  receipt:=gen_random_uuid();
  perform pedram_private.cashbook_simple_post(receipt,jsonb_build_object(
   'branch_id',b.branch_id,'currency',cash_currency,'direction','in','amount',cash_amount,
   'date',(now() at time zone 'Asia/Kabul')::date,'description','کمیشن شرکت · #'||b.booking_number,
   'managed_commission_booking_id',b.id,'commission_driver_id',b.driver_id));
  update public.cashbook_entries set booking_id=b.id,driver_id=b.driver_id where operation_id=receipt;
 end if;
 update pedram_private.managed_border_bookings set
  route_note=case when p_details ? 'route_note' then nullif(btrim(p_details->>'route_note'),'') else previous.route_note end,
  foreign_province=case when p_details ? 'foreign_province' then nullif(btrim(p_details->>'foreign_province'),'') else previous.foreign_province end,
  split_finance=split, road_costs=coalesce(road,'[]'::jsonb), company_commission=cash_amount, company_currency=cash_currency,
  commission_receipt=coalesce(previous.commission_receipt,receipt), paying_driver=case when cash_amount is not null then b.driver_id end
 where booking_id=p_booking;

 if (select count(*) from jsonb_array_elements(p_charges)) <>
    (select count(distinct item->>'key') from jsonb_array_elements(p_charges) item)
 then raise exception 'INVALID_MANAGED_CHARGES'; end if;
 if exists(
  select 1 from public.trader_charges c join pedram_private.managed_expense_receipts r on r.charge_id=c.id
  where c.booking_id=p_booking and not exists(select 1 from jsonb_array_elements(p_charges) x where x->>'key'=c.managed_charge_key)
 ) then raise exception 'MANAGED_EXPENSE_LOCKED'; end if;

 delete from public.trader_charges c where c.booking_id=p_booking and c.managed_charge_key is not null
  and not exists(select 1 from jsonb_array_elements(p_charges) x where x->>'key'=c.managed_charge_key);

 for line in select value as item from jsonb_array_elements(p_charges) loop
  key:=line.item->>'key';
  description:=nullif(btrim(line.item->>'description'),'');
  if key not in ('transfer_form','road_other','crane','foreign_freight','customs','afghan_freight','commission','terminal','labour','domestic_freight')
    and key !~ '^other:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  if (key in ('crane','transfer_form','road_other') and not split) or (b.service_type='domestic' and key<>'domestic_freight' and key not like 'other:%')
    or (b.service_type<>'domestic' and key='domestic_freight')
    then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  if line.item->>'amount' is null or (line.item->>'amount') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
    or coalesce(line.item->>'currency','') not in ('AFN','USD','PKR','IRR')
    or (key like 'other:%' and description is null) or char_length(description)>200
    then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  amount:=(line.item->>'amount')::numeric;
  if amount<=0 then raise exception 'INVALID_AMOUNT'; end if;
  description:=case key
    when 'domestic_freight' then 'کرایه موتر'
    when 'foreign_freight' then 'کرایه موتر خارجی' when 'customs' then 'گمرک'
    when 'afghan_freight' then 'کرایه موتر افغانی' when 'commission' then 'کمیشن'
    when 'transfer_form' then 'فورم انتقال' when 'road_other' then coalesce(description,'مصارف دیگر')
    when 'crane' then 'کرینگ' when 'terminal' then 'پایانه' when 'labour' then 'کاریگر' else description end;

  select * into prior from public.trader_charges c where c.booking_id=p_booking and c.managed_charge_key=key;
  if found and (prior.amount,prior.currency,prior.description) is distinct from (amount,line.item->>'currency',description)
     and exists(select 1 from pedram_private.managed_expense_receipts r where r.charge_id=prior.id and (split or exists(select 1 from pedram_private.managed_paid_expenses p where p.charge_id=r.charge_id)))
    then raise exception 'MANAGED_EXPENSE_LOCKED'; end if;
  insert into public.trader_charges(booking_id,trader_id,branch_id,charge_date,description,currency,amount,managed_charge_key)
  values(p_booking,b.trader_id,b.branch_id,b.booking_date,description,line.item->>'currency',amount,key)
  on conflict(booking_id,managed_charge_key) where managed_charge_key is not null
   do update set amount=excluded.amount,currency=excluded.currency,description=excluded.description,charge_date=excluded.charge_date
   returning id into new_charge_id;

  -- Only a newly selected Pedram expense moves cash. Older debt-only rows,
  -- ordinary edits and reversed receipts never cause a second payment.
  if split and prior.id is null then
   receipt:=gen_random_uuid();
   perform pedram_private.cashbook_simple_post(receipt,jsonb_build_object(
    'branch_id',b.branch_id,'currency',line.item->>'currency','direction','out','amount',amount,
    'date',(now() at time zone 'Asia/Kabul')::date,'description','بار نامه #'||b.booking_number||' · '||description,
    'managed_expense_id',new_charge_id,'managed_booking_id',b.id));
   update public.cashbook_entries set booking_id=b.id where operation_id=receipt;
   insert into pedram_private.managed_expense_receipts(operation_id,charge_id) values(receipt,new_charge_id);
  end if;
 end loop;
 if exists(select 1 from pedram_private.managed_booking_balances(p_booking) f where f.paid>f.charged)
   then raise exception 'MANAGED_PAYMENT_EXCEEDS_BALANCE'; end if;
end; $$;

create or replace function pedram_private.trader_statement_payment_references(p_statement jsonb)
returns jsonb language sql stable set search_path='' as $$
 select p_statement || jsonb_build_object('charges',coalesce((
  select jsonb_agg(c.item||jsonb_build_object('paid_on',p.paid_on,'expense_receipt',p.receipt_number,
    'managed_charge_key',tc.managed_charge_key) order by c.position)
  from jsonb_array_elements(p_statement->'charges') with ordinality c(item,position)
  left join public.trader_charges tc on tc.id=(c.item->>'id')::uuid
  left join pedram_private.managed_paid_expenses p on p.charge_id=tc.id
 ),'[]'::jsonb),'payments',coalesce((
  select jsonb_agg(p.item||jsonb_build_object('extra_charge_id',r.charge_id,'receipt_number',o.receipt_number) order by p.position)
  from jsonb_array_elements(p_statement->'payments') with ordinality p(item,position)
  left join public.cashbook_entries e on e.id=(p.item->>'id')::uuid
  left join public.cashbook_operations o on o.id=e.operation_id
  left join pedram_private.trader_extra_receipts r on r.operation_id=coalesce(o.reverses_id,o.id)
 ),'[]'::jsonb));
$$;

-- A versioned entry point prevents a new client from reporting a successful
-- cash posting against an older database which only records a receivable.
create function public.save_booking_with_expenses(p_id uuid,p_request uuid,p_data jsonb,p_expected timestamptz default null)
returns uuid language sql security invoker set search_path='' as $$
 select public.save_booking_record(p_id,p_request,p_data,p_expected);
$$;
revoke all on function public.save_booking_with_expenses(uuid,uuid,jsonb,timestamptz) from public,anon;
grant execute on function public.save_booking_with_expenses(uuid,uuid,jsonb,timestamptz) to authenticated;

create function public.booking_print_payments(p_booking uuid)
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
   and exists(select 1 from public.profiles p where p.id=auth.uid() and p.account_enabled and p.role in ('president','branch_manager'));
$$;
revoke all on function public.booking_print_payments(uuid) from public,anon;
grant execute on function public.booking_print_payments(uuid) to authenticated;

commit;
