begin;

alter table public.bookings
  add column arrangement_fare numeric(14,2) check (arrangement_fare >= 0 and arrangement_fare < 'Infinity'::numeric);
grant select (arrangement_fare) on public.bookings to authenticated;

alter table public.bookings drop constraint bookings_quantity_unit_check;
alter table public.bookings add constraint bookings_quantity_unit_check
  check (quantity_unit in ('tons','pieces','m3','envelopes','sacks','baskets','cartons','packages'));

do $migration$
declare
 definition text := pg_get_functiondef('public.save_booking_record(uuid,uuid,jsonb,timestamptz)'::regprocedure);
 posting text := 'perform public.receive_driver_booking_commission(gen_random_uuid(),result,first_driver,received_now,(now() at time zone ''Asia/Kabul'')::date);';
 registration text := 'if p_id is null then insert into pedram_private.driver_booking_commissions(booking_id) values(result); end if;';
 scope_start text := 'bid:=nullif(p_data->>''branch_id'','''')::uuid;';
begin
 if strpos(definition,posting)=0 or strpos(definition,'''tons'',''pieces'',''m3''')=0
    or strpos(definition,'if driver_billed then')=0 or strpos(definition,registration)=0
    or strpos(definition,scope_start)=0 then
   raise exception 'Apply the domestic bookings migration before this update';
 end if;
 definition:=replace(definition,'''tons'',''pieces'',''m3''','''tons'',''pieces'',''m3'',''envelopes'',''sacks'',''baskets'',''cartons'',''packages''');
 definition:=replace(definition,'p_data->>''quantity_unit''=''pieces''','p_data->>''quantity_unit'' in (''pieces'',''envelopes'',''sacks'',''baskets'',''cartons'',''packages'')');
 definition:=replace(definition,'if driver_billed then',$sql$
 if p_data->>'service_type'='arrangement' and p_data ? 'arrangement_fare' then
   update public.bookings set arrangement_fare=nullif(p_data->>'arrangement_fare','')::numeric where id=result;
 end if;
 if driver_billed then
$sql$);
 definition:=replace(definition,scope_start,$sql$
 if p_id is null and p_data->>'service_type'='domestic' then
   raise exception 'BOOKING_TYPE_UNAVAILABLE';
 end if;
 $sql$||scope_start);
 definition:=replace(definition,registration,
   'if p_id is null then insert into pedram_private.driver_booking_commissions(booking_id) values(result); received_now:=amount_due; end if;');
 definition:=replace(definition,posting,$sql$
   declare receipt uuid := gen_random_uuid();
   begin
    perform pedram_private.cashbook_simple_post(receipt,jsonb_build_object(
      'branch_id',bid,'currency',p_data->>'commission_currency','direction','in','amount',received_now,
      'date',(now() at time zone 'Asia/Kabul')::date,
      'description','Booking #'||(select booking_number from public.bookings where id=result)||' driver commission',
      'driver_commission_booking_id',result,'commission_driver_id',first_driver
    ));
    update public.cashbook_entries set booking_id=result,driver_id=first_driver where operation_id=receipt;
   end;
$sql$);
 execute definition;
end;
$migration$;

commit;
