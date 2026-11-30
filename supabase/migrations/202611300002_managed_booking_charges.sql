begin;

alter table pedram_private.managed_border_bookings
 drop constraint managed_booking_border_fields_check,
 add column route_note text check (char_length(route_note)<=200),
 add column foreign_province text check (char_length(foreign_province)<=100),
 add column split_finance boolean not null default false,
 add column company_commission numeric(14,2),
 add column company_currency text,
 add column paying_driver uuid references public.drivers(id),
 add column commission_receipt uuid unique references public.cashbook_operations(id),
 add column road_costs jsonb not null default '[]'::jsonb;

-- The public booking RPC calls this inside its role, branch, stale-write and retry checks.
-- Existing charges and receipts retain their original treatment.
create or replace function pedram_private.save_managed_border_finance(p_booking uuid,p_details jsonb,p_charges jsonb)
returns void language plpgsql set search_path='' as $$
declare b public.bookings; line record; prior public.trader_charges; key text; amount numeric; description text;
 previous pedram_private.managed_border_bookings;
 split boolean := p_details->>'finance_mode' is not distinct from 'split';
 cash_amount numeric; cash_currency text; receipt uuid; road jsonb; cost jsonb;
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
  if exists(select 1 from jsonb_array_elements(p_charges) item
     where coalesce(item->>'key','') not in ('foreign_freight','customs','labour','crane'))
  then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  road:=coalesce(p_details->'road_costs','[]'::jsonb);
  if jsonb_typeof(road) is distinct from 'array' or jsonb_array_length(road)>2 then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  if (select count(distinct item->>'key') from jsonb_array_elements(road) item)<>jsonb_array_length(road)
  then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  for cost in select value from jsonb_array_elements(road) loop
   if coalesce(cost->>'key','') not in ('transfer_form','road_other')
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
  if key not in ('crane','foreign_freight','customs','afghan_freight','commission','terminal','labour','domestic_freight')
    and key !~ '^other:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    then raise exception 'INVALID_MANAGED_CHARGES'; end if;
  if (key='crane' and not split) or (b.service_type='domestic' and key<>'domestic_freight' and key not like 'other:%')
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
    when 'crane' then 'کرینگ' when 'terminal' then 'پایانه' when 'labour' then 'کاریگر' else description end;

  select * into prior from public.trader_charges c where c.booking_id=p_booking and c.managed_charge_key=key;
  if found and (prior.amount,prior.currency,prior.description) is distinct from (amount,line.item->>'currency',description)
     and exists(select 1 from pedram_private.managed_paid_expenses r where r.charge_id=prior.id)
    then raise exception 'MANAGED_EXPENSE_LOCKED'; end if;
  insert into public.trader_charges(booking_id,trader_id,branch_id,charge_date,description,currency,amount,managed_charge_key)
  values(p_booking,b.trader_id,b.branch_id,b.booking_date,description,line.item->>'currency',amount,key)
  on conflict(booking_id,managed_charge_key) where managed_charge_key is not null
   do update set amount=excluded.amount,currency=excluded.currency,description=excluded.description,charge_date=excluded.charge_date;
 end loop;
 if exists(select 1 from pedram_private.managed_booking_balances(p_booking) f where f.paid>f.charged)
   then raise exception 'MANAGED_PAYMENT_EXCEEDS_BALANCE'; end if;
end; $$;

create or replace function public.pay_managed_booking_expense(
 p_request uuid,p_charge uuid,p_account_branch uuid,p_date date,p_expected_amount numeric,p_expected_currency text
)
returns uuid language plpgsql security definer set search_path='' as $$
declare booking uuid; b public.bookings; c public.trader_charges; prior uuid;
 input jsonb:=jsonb_build_object('charge',p_charge,'branch',p_account_branch,'date',p_date,
  'amount',p_expected_amount,'currency',p_expected_currency);
begin
 if not exists(select 1 from public.profiles p where p.id=auth.uid() and p.account_enabled and p.role in ('president','branch_manager'))
  then raise exception 'ACCESS_DENIED'; end if;
 prior:=pedram_private.request_result(p_request,'managed-expense',input);
 if prior is not null then return prior; end if;

 select booking_id into booking from public.trader_charges where id=p_charge and managed_charge_key is not null;
 select * into b from public.bookings where id=booking for update;
 if not found or b.deleted_at is not null or not public.operations_access(b.branch_id) or not public.cashbook_access(p_account_branch)
   or (p_account_branch is not null and not exists(select 1 from public.branches where id=p_account_branch and archived_at is null))
   then raise exception 'ACCESS_DENIED'; end if;
 select * into c from public.trader_charges where id=p_charge and managed_charge_key is not null
   and managed_charge_key<>'commission' and voided_at is null;
 if not found or b.service_type='domestic' or exists(
  select 1 from pedram_private.managed_border_bookings m where m.booking_id=b.id and m.split_finance
 ) then raise exception 'MANAGED_EXPENSE_UNAVAILABLE'; end if;
 if (c.amount,c.currency) is distinct from (p_expected_amount,p_expected_currency) then raise exception 'STALE_RECORD'; end if;
 if exists(select 1 from pedram_private.managed_paid_expenses where charge_id=p_charge)
   then raise exception 'MANAGED_EXPENSE_ALREADY_PAID'; end if;

 perform pedram_private.cashbook_simple_post(p_request,jsonb_build_object(
  'branch_id',p_account_branch,'currency',c.currency,'direction','out','amount',c.amount,
  'date',p_date,'description','بار نامه #'||b.booking_number||' · '||c.description,
  'managed_expense_id',c.id,'managed_booking_id',b.id
 ));
 update public.cashbook_entries set booking_id=b.id where operation_id=p_request;
 insert into pedram_private.managed_expense_receipts(operation_id,charge_id) values(p_request,c.id);
 perform pedram_private.remember(p_request,'managed-expense',input,p_request);
 return p_request;
end; $$;

create or replace function pedram_private.trader_portal_statement() returns jsonb
language plpgsql security definer set search_path='' as $$
declare t public.traders;
begin
 select * into t from public.traders where user_id=auth.uid() and archived_at is null;
 if not found or not exists(select 1 from public.profiles where id=auth.uid() and role='trader' and account_enabled) then raise exception 'ACCESS_DENIED'; end if;
 return jsonb_build_object(
  'trader',jsonb_build_object('name',t.full_name,'phone',t.phone,'address',t.address),
  'charges',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'booking_id',c.booking_id,'date',c.charge_date,'description',c.description,'currency',c.currency,'amount',c.amount,'voided_at',c.voided_at,'managed_charge_key',c.managed_charge_key,'paid_on',expense.paid_on) order by c.charge_date,c.created_at) from public.trader_charges c left join pedram_private.managed_paid_expenses expense on expense.charge_id=c.id where c.trader_id=t.id),'[]'::jsonb),
  'payments',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'booking_id',e.booking_id,'date',e.entry_date,'description',e.description,'currency',a.currency,'amount',e.amount,'direction',e.direction,'receipt_number',o.receipt_number) order by e.entry_date,o.receipt_number) from public.cashbook_entries e join public.cashbook_accounts a on a.id=e.account_id join public.cashbook_operations o on o.id=e.operation_id where e.trader_id=t.id and not e.is_transfer),'[]'::jsonb),
  'bookings',coalesce((select jsonb_agg(jsonb_build_object('id',b.id,'number',b.booking_number,'date',b.booking_date,'origin',b.origin,'destination',b.destination,'goods',b.goods,'quantity',b.quantity,'status',b.status,'service_type',b.service_type,'currency',b.commission_currency,'road_costs',border.road_costs,'split_finance',border.split_finance,'managed_transport',border.booking_id is not null,'commission',case when m.booking_id is null then b.commission_amount end,'freight',b.freight_amount,'vehicle_cost',b.carrier_cost,'other_expenses',b.other_expenses) order by b.booking_date,b.booking_number) from public.bookings b left join pedram_private.managed_border_bookings border on border.booking_id=b.id left join pedram_private.driver_booking_commissions m on m.booking_id=b.id where b.trader_id=t.id and b.deleted_at is null),'[]'::jsonb)
 );
end; $$;

commit;
