import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const { PGlite } = await import(pathToFileURL(process.env.PEDRAM_PGLITE_PATH).href)
const db = new PGlite()
const uid = () => crypto.randomUUID()
const [president, manager, otherManager, traderUser, otherTraderUser, driverUser] = Array.from({length:6},uid)
const call = async (name, args = []) => (await db.query(
  `select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,
  args.map(value=>value && typeof value==='object' ? JSON.stringify(value) : value),
)).rows[0].result
async function signIn(id) {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id])
  await db.exec('set role authenticated')
}

try {
  await db.exec(`
    create schema auth; create schema storage; create role anon; create role authenticated; create role service_role bypassrls;
    create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth,storage to authenticated,service_role;
    grant execute on function auth.uid() to authenticated,service_role;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb default '{}',unique(bucket_id,name));
    alter table storage.objects enable row level security;
    grant select,insert,delete on storage.objects to authenticated;
    grant select on storage.buckets to authenticated;
  `)
  const migrations = new URL('../supabase/migrations/',import.meta.url)
  const commissionMigration = '202611300001_booking_commission_and_fare.sql'
  for (const file of (await readdir(migrations)).filter(name=>name.endsWith('.sql') && name < commissionMigration).sort()) {
    try { await db.exec(await readFile(new URL(file,migrations),'utf8')) }
    catch (cause) { throw new Error(file+': '+cause.message,{cause}) }
  }
  await db.query('insert into auth.users(id) select unnest($1::uuid[])',[[president,manager,otherManager,traderUser,otherTraderUser,driverUser]])
  await db.query("update public.profiles set role='president' where id=$1",[president])
  await db.query("update public.profiles set role='trader' where id in ($1,$2)",[traderUser,otherTraderUser])
  const today = (await db.query("select ((now() at time zone 'Asia/Kabul')::date)::text date")).rows[0].date

  await signIn(president)
  const branch = await call('save_branch_record',[null,uid(),{name:'Border branch',province:'Herat',city:'Herat'},null,null])
  const otherBranch = await call('save_branch_record',[null,uid(),{name:'Other branch',province:'Kabul',city:'Kabul'},null,null])
  const vehicle = await call('save_fleet_record',['vehicle',null,uid(),{plate_number:'KBL-301',vehicle_type:'Truck',capacity_tons:10},null])
  const driver = await call('save_fleet_record',['driver',null,uid(),{full_name:'Afghan Driver',phone:'0700000041',user_id:driverUser},null])
  const trader = await call('save_trader_record',[null,uid(),{first_name:'Trader',phone:'0700000043',address:'Kabul'},null])
  const otherTrader = await call('save_trader_record',[null,uid(),{first_name:'Other trader',phone:'0700000044',address:'Kabul'},null])
  await db.exec('reset role')
  await db.query("update public.profiles set role='branch_manager',branch_id=$1 where id=$2",[branch,manager])
  await db.query("update public.profiles set role='branch_manager',branch_id=$1 where id=$2",[otherBranch,otherManager])
  await db.query('update public.traders set user_id=$1 where id=$2',[traderUser,trader])
  await db.query('update public.traders set user_id=$1 where id=$2',[otherTraderUser,otherTrader])

  const charges = [
    {key:'foreign_freight',amount:'300',currency:'USD'},
    {key:'customs',amount:'5000',currency:'AFN'},
    {key:'afghan_freight',amount:'8000',currency:'AFN'},
    {key:'commission',amount:'2000.25',currency:'AFN'},
    {key:'terminal',amount:'100',currency:'AFN'},
    {key:'labour',amount:'50',currency:'AFN'},
    {key:'other:'+uid(),amount:'20.50',currency:'USD',description:'Loading fee'},
  ]
  const payload = {
    booking_date:today,branch_id:branch,trader_id:trader,trader_first_name:'Trader',trader_phone:'0700000043',trader_address:'Kabul',
    sender_name:'Sender',sender_phone:'0700000045',sender_address:'Origin',
    receiver_name:'Receiver',receiver_phone:'0700000046',receiver_address:'Destination',
    vehicle_id:vehicle,driver_id:driver,origin:'Iran',destination:'Kabul',goods:'Food',quantity_unit:'tons',quantity_amount:'5',service_type:'managed',
    managed_border:{border_location:'Islam Qala',foreign_plate:'Foreign plate',foreign_driver:'Foreign name',foreign_mobile:'0700000047',afghan_waybill:'WB-1'},
    managed_charges:charges,
  }
  const save = (data, request=uid(), id=null, stamp=null) => call('save_booking_record',[id,request,data,stamp])
  const finance = async booking => (await call('booking_finance_rows')).find(row=>row.id===booking)?.managed_transport
  const request = uid()
  await signIn(manager)
  await assert.rejects(save({...payload,managed_border:{}}),/BORDER_REQUIRED/)
  await assert.rejects(save({...payload,managed_charges:[{key:'chaman',amount:'20',currency:'AFN'}]}),/INVALID_MANAGED_CHARGES/)
  const booking = await save(payload,request)
  assert.equal(await save(payload,request),booking)
  let details=await finance(booking)
  assert.equal(details.foreign_plate,'Foreign plate')
  assert.equal(details.balances,null)
  assert.equal(details.charges.length,charges.length)
  const foreign=details.charges.find(row=>row.key==='foreign_freight')
  const customs=details.charges.find(row=>row.key==='customs')
  const commission=details.charges.find(row=>row.key==='commission')
  const payExpense = (charge, account, req=uid()) => call('pay_managed_booking_expense',[req,charge.id,account,today,charge.amount,charge.currency])
  await assert.rejects(payExpense(foreign,otherBranch),/ACCESS_DENIED/)
  await assert.rejects(payExpense(foreign,null),/ACCESS_DENIED/)
  await assert.rejects(payExpense(commission,branch),/MANAGED_EXPENSE_UNAVAILABLE/)
  await assert.rejects(payExpense({...foreign,amount:299},branch),/STALE_RECORD/)
  const expenseReq=uid()
  assert.equal(await payExpense(foreign,branch,expenseReq),expenseReq)
  assert.equal(await payExpense(foreign,branch,expenseReq),expenseReq)
  await assert.rejects(payExpense(foreign,branch),/MANAGED_EXPENSE_ALREADY_PAID/)
  const branchRows = await call('branch_cashbook_rows')
  assert.equal(branchRows.length,1)
  assert.equal(branchRows[0].direction,'out')
  assert.equal(Number(branchRows[0].amount),300)
  assert.equal(branchRows[0].private_activity,false)

  await signIn(otherManager)
  assert.equal(await finance(booking),undefined)
  await assert.rejects(payExpense(customs,otherBranch),/ACCESS_DENIED/)
  await signIn(president)
  const headOfficeExpense=await payExpense(customs,null)
  const ledger=(await db.query('select e.direction,e.booking_id,a.currency,a.branch_id from public.cashbook_entries e join public.cashbook_accounts a on a.id=e.account_id where e.operation_id=$1',[headOfficeExpense])).rows[0]
  assert.deepEqual(ledger,{direction:'out',booking_id:booking,currency:'AFN',branch_id:null})
  const reservation=(await db.query('select departure_date::text,arrival_date::text,onward_vehicle_id,onward_driver_id from public.bookings where id=$1',[booking])).rows[0]
  assert.deepEqual(reservation,{departure_date:today,arrival_date:today,onward_vehicle_id:null,onward_driver_id:null})
  const receipt={branch_id:branch,currency:'USD',direction:'in',amount:'100',date:today,description:'Trader installment',trader_id:trader,booking_id:booking}
  const receiptRequest=uid()
  assert.equal(await call('cashbook_simple_post',[receiptRequest,receipt]),receiptRequest)
  assert.equal(await call('cashbook_simple_post',[receiptRequest,receipt]),receiptRequest)
  await call('cashbook_simple_post',[uid(),{...receipt,currency:'AFN',amount:'1000'}])
  await assert.rejects(call('cashbook_simple_post',[uid(),{...receipt,amount:'221'}]),/MANAGED_PAYMENT_EXCEEDS_BALANCE/)
  await assert.rejects(call('cashbook_simple_post',[uid(),{...receipt,currency:'IRR'}]),/BOOKING_PAYMENT_UNAVAILABLE/)
  const correction=(await db.query('select id from public.cashbook_entries where operation_id=$1',[receiptRequest])).rows[0].id
  await assert.rejects(call('correct_cashbook_amount',[uid(),correction,100,321,'Too high']),/MANAGED_PAYMENT_EXCEEDS_BALANCE/)
  const expenseEntry=(await db.query('select id from public.cashbook_entries where operation_id=$1',[expenseReq])).rows[0].id
  await assert.rejects(call('correct_cashbook_amount',[uid(),expenseEntry,300,250,'Use reversal']),/MANAGED_EXPENSE_LOCKED/)
  const stamp=(await db.query('select updated_at::text from public.bookings where id=$1',[booking])).rows[0].updated_at
  await assert.rejects(save({...payload,managed_charges:charges.slice(1)},uid(),booking,stamp),/MANAGED_EXPENSE_LOCKED/)
  await assert.rejects(save({...payload,managed_charges:charges.map(row=>row.key==='afghan_freight'?{...row,currency:'USD'}:row).filter(row=>row.key!=='commission'&&row.key!=='terminal'&&row.key!=='labour').map(row=>row.key==='customs'?{...row,amount:'1'}:row)},uid(),booking,stamp),/MANAGED_EXPENSE_LOCKED/)
  details=await finance(booking)
  assert.deepEqual(details.balances,[
    {currency:'AFN',charged:15150.25,paid:1000},
    {currency:'USD',charged:320.5,paid:100},
  ])

  await call('reverse_cashbook_entry',[expenseReq,'Expense refund'])
  assert.equal((await finance(booking)).charges.find(row=>row.id===foreign.id).paid_on,null)
  await call('reverse_cashbook_entry',[receiptRequest,'Trader refund'])
  assert.equal((await finance(booking)).balances.find(row=>row.currency==='USD').paid,0)
  const adjusted=charges.map(row=>row.key==='foreign_freight'?{...row,amount:'280'}:row)
  assert.equal(await save({...payload,managed_charges:adjusted},uid(),booking,stamp),booking)
  assert.equal((await finance(booking)).balances.find(row=>row.currency==='USD').charged,300.5)
  assert.equal(Number((await db.query('select amount from public.cashbook_entries where id=$1',[expenseEntry])).rows[0].amount),300)
  await signIn(manager)
  await payExpense({...foreign,amount:280},branch)
  await signIn(traderUser)
  const portal=await call('trader_portal_statement')
  assert.equal(portal.bookings.find(row=>row.id===booking).managed_transport,true)
  assert.equal(portal.charges.filter(row=>row.booking_id===booking).length,charges.length)
  assert.equal(portal.charges.find(row=>row.id===foreign.id).paid_on,today)
  assert.equal(portal.payments.filter(row=>row.booking_id===booking).length,3)
  assert.ok(portal.payments.every(row=>row.receipt_number>0))
  assert.ok(!JSON.stringify(portal).includes('Foreign name'))
  await assert.rejects(payExpense(customs,branch),/ACCESS_DENIED/)
  await signIn(otherTraderUser)
  assert.equal((await call('trader_portal_statement')).bookings.length,0)
  await signIn(driverUser)
  const job=(await call('get_driver_portal')).bookings.find(row=>row.id===booking)
  assert.equal(job.origin,'Islam Qala')
  assert.equal(job.sender_address,'Islam Qala')
  assert.equal(job.destination,'Kabul')
  assert.equal(job.has_handoff,false)
  assert.ok(!JSON.stringify(job).includes('Foreign name'))
  assert.deepEqual((await call('company_expenses',[true,null,today,today])).payments,[])
  assert.equal(await call('company_overview',[true,null,today]),null)
  const detailsFor = (metric,scope=branch,currency='AFN') => call('company_financial_details',[metric,scope===null,scope,currency,today])
  assert.deepEqual(await detailsFor('trader',null),[])
  assert.deepEqual(await detailsFor('incoming',null),[])
  await assert.rejects(call('company_trader_statement',[trader,branch]),/ACCESS_DENIED/)
  await signIn(manager)
  const electricity = [uid(),branch,'electricity','AFN','Office electricity',today,1500]
  assert.equal(await call('save_office_expense',electricity),electricity[0])
  assert.equal(await call('save_office_expense',electricity),electricity[0])
  await assert.rejects(call('save_office_expense',[uid(),null,...electricity.slice(2)]),/ACCESS_DENIED/)
  const rent = [uid(),branch,'rent','AFN','Office rent',today,2000,today]
  await call('save_office_expense',rent)
  const overview = () => call('company_overview',[false,branch,today])
  assert.equal((await overview()).money[0].bills,2000)
  const payment = [uid(),rent[0],today,750]
  await call('pay_office_bill',payment)
  await call('pay_office_bill',payment)
  assert.equal((await overview()).money[0].bills,1250)
  await assert.rejects(call('pay_office_bill',[uid(),rent[0],today,1251]),/INVALID_AMOUNT/)
  const list = () => call('company_expenses',[true,null,today,today])
  assert.equal((await list()).payments.filter(row=>row.operation_id===electricity[0]).length,1)
  assert.ok((await list()).payments.find(row=>row.operation_id===payment[0]).receipt_number>0)
  const electricReceipt = (await list()).payments.find(row=>row.operation_id===electricity[0])
  assert.equal((await detailsFor('outgoing')).find(row=>row.id===electricReceipt.id).number,electricReceipt.receipt_number)
  assert.equal((await call('branch_cashbook_rows')).find(row=>row.id===electricReceipt.id).receipt_number,electricReceipt.receipt_number)
  assert.ok((await detailsFor('incoming')).every(row=>!row.number && !row.label))
  assert.deepEqual(await detailsFor('trader'),[])
  assert.deepEqual(await detailsFor('traderOut',branch,'USD'),[])
  assert.equal((await overview()).money.find(row=>row.currency==='USD').traderOut,null)
  await signIn(otherManager)
  assert.deepEqual((await list()).bills,[])
  assert.deepEqual(await detailsFor('outgoing'),[])
  await assert.rejects(call('pay_office_bill',[uid(),rent[0],today,100]),/ACCESS_DENIED/)
  await signIn(president)
  const balances = (await overview()).money.find(row=>row.currency==='AFN')
  assert.equal((await detailsFor('trader')).find(row=>row.id===trader).amount,balances.trader)
  assert.equal((await detailsFor('outgoing')).reduce((sum,row)=>sum+row.amount,0),balances.outgoing)
  const scopedTrader = await call('company_trader_statement',[trader,branch])
  assert.ok(scopedTrader.charges.some(row=>row.booking_id===booking))
  assert.deepEqual((await call('company_trader_statement',[trader,otherBranch])).charges,[])
  const usdOverview = (await overview()).money.find(row=>row.currency==='USD')
  const freight = await detailsFor('foreignFreight',branch,'USD')
  assert.equal(usdOverview.foreignFreight,280)
  assert.equal(freight.reduce((sum,row)=>sum+(row.direction==='out'?1:-1)*row.amount,0),usdOverview.foreignFreight)
  assert.equal(usdOverview.traderOut,100)
  assert.equal((await detailsFor('traderOut',branch,'USD')).find(row=>row.amount===100).direction,'out')
  const paymentEntry = (await db.query('select id from public.cashbook_entries where operation_id=$1',[payment[0]])).rows[0].id
  await assert.rejects(call('correct_cashbook_amount',[uid(),paymentEntry,750,2001,'Too high']),/INVALID_AMOUNT/)
  await call('reverse_cashbook_entry',[payment[0],'Reverse partial payment'])
  assert.equal((await overview()).money[0].bills,2000)
  assert.equal((await list()).payments.filter(row=>row.expense_id===rent[0]).reduce((total,row)=>total+(row.direction==='out'?1:-1)*row.amount,0),0)
  await signIn(manager)
  const labour = [uid(),branch,'other','AFN','Unloading',today,500,'miscellaneous','  احمد  ']
  await assert.rejects(call('save_paid_office_expense',[...labour.slice(0,-1),' ']),/INVALID_EXPENSE_PAYEE/)
  assert.equal(await call('save_paid_office_expense',labour),labour[0])
  assert.equal(await call('save_paid_office_expense',labour),labour[0])
  await assert.rejects(call('save_paid_office_expense',[...labour.slice(0,-1),'Other person']),/REQUEST_CONFLICT/)
  const miscRows = (await list()).payments.filter(row=>row.operation_id===labour[0])
  assert.equal(miscRows.length,1)
  const [misc] = miscRows
  assert.equal(misc.payee_type,'miscellaneous')
  assert.equal(misc.payee_name,'احمد')
  assert.equal(misc.description,'Unloading')
  const posted = (await call('branch_cashbook_rows')).find(row=>row.id===misc.id)
  assert.equal(posted.description,'متفرقه: احمد · Unloading')
  assert.equal(posted.direction,'out')
  assert.equal(posted.receipt_number,misc.receipt_number)
  const desk = [uid(),branch,'other','AFN','Paper',today,300,'office',null]
  await call('save_paid_office_expense',desk)
  const deskReceipt = (await list()).payments.find(row=>row.operation_id===desk[0])
  assert.equal(deskReceipt.payee_type,'office')
  assert.equal((await call('branch_cashbook_rows')).find(row=>row.id===deskReceipt.id).description,'دفتر · Paper')
  await call('save_paid_office_expense',[uid(),branch,'other','AFN','Misc supplies',today,20])
  const custom = [uid(),branch,'  پارکینگ  ','AFN','Truck parking',today,120]
  await assert.rejects(call('save_custom_office_expense',[uid(),branch,' ',...custom.slice(3)]),/INVALID_EXPENSE_CATEGORY/)
  assert.equal(await call('save_custom_office_expense',custom),custom[0])
  assert.equal(await call('save_custom_office_expense',custom),custom[0])
  await assert.rejects(call('save_custom_office_expense',[...custom.slice(0,2),'Changed',...custom.slice(3)]),/REQUEST_CONFLICT/)
  const customRecords = (await list()).payments.filter(row=>row.operation_id===custom[0])
  assert.equal(customRecords.length,1)
  assert.equal(customRecords[0].custom_category,'پارکینگ')
  assert.equal((await call('branch_cashbook_rows')).find(row=>row.id===customRecords[0].id).receipt_number,customRecords[0].receipt_number)
  const officeMisc = [uid(),branch,'متفرقه','AFN','Small office purchase',today,45,'office',null]
  await call('save_custom_office_expense',officeMisc)
  await call('save_custom_office_expense',officeMisc)
  const officeRows = (await list()).payments.filter(row=>row.operation_id===officeMisc[0])
  assert.equal(officeRows.length,1)
  assert.equal(officeRows[0].custom_category,'متفرقه')
  assert.equal(officeRows[0].payee_type,'office')
  assert.equal(officeRows[0].direction,'out')
  await signIn(otherManager)
  assert.ok(!(await list()).payments.some(row=>row.payee_name==='احمد'))
  assert.ok(!(await list()).payments.some(row=>row.custom_category==='پارکینگ'))
  const {managed_border: borderDetails,...commonBooking} = payload
  const domesticPayload = {...commonBooking,service_type:'domestic',origin:'Kabul',destination:'Mazar',
    sender_name:'',sender_phone:'',sender_address:'',
    departure_date: new Date(Date.parse(today)+86400000).toISOString().slice(0,10),
    arrival_date: new Date(Date.parse(today)+2*86400000).toISOString().slice(0,10),
    managed_charges:[{key:'domestic_freight',amount:'1500',currency:'AFN'},
      {key:'other:'+uid(),amount:'20',currency:'USD',description:'Road toll'}],
  }
  await signIn(manager)
  await assert.rejects(save({...domesticPayload,receiver_phone:''}),/REQUIRED_FIELDS/)
  await assert.rejects(save({...domesticPayload,managed_border:borderDetails}),/BOOKING_TYPE_LOCKED/)
  await assert.rejects(save({...domesticPayload,managed_charges:[]}),/DOMESTIC_FREIGHT_REQUIRED/)
  await assert.rejects(save({...domesticPayload,managed_charges:[...domesticPayload.managed_charges,charges.find(item=>item.key==='labour')]}),/INVALID_MANAGED_CHARGES/)
  const domesticRequest = uid()
  const domestic = await save(domesticPayload,domesticRequest)
  assert.equal(await save(domesticPayload,domesticRequest),domestic)
  const domesticDetails = await finance(domestic)
  const freightCharge = domesticDetails.charges.find(row=>row.key==='domestic_freight')
  assert.equal(freightCharge.description,'کرایه موتر')
  assert.equal(domesticDetails.border_location,null)
  await assert.rejects(payExpense(freightCharge,branch),/MANAGED_EXPENSE_UNAVAILABLE/)
  await signIn(otherManager)
  assert.equal(await finance(domestic),undefined)
  await signIn(president)
  const domesticReceipt = {branch_id:branch,currency:'AFN',direction:'in',amount:'600',date:today,
    description:'Domestic installment',trader_id:trader,booking_id:domestic}
  const domesticPayment = uid()
  await call('cashbook_simple_post',[domesticPayment,domesticReceipt])
  assert.equal(await call('cashbook_simple_post',[domesticPayment,domesticReceipt]),domesticPayment)
  await assert.rejects(call('cashbook_simple_post',[uid(),{...domesticReceipt,amount:'901'}]),/MANAGED_PAYMENT_EXCEEDS_BALANCE/)
  assert.deepEqual((await finance(domestic)).balances,[{currency:'AFN',charged:1500,paid:600},{currency:'USD',charged:20,paid:0}])
  const domesticAccount = await call('trader_account_statement',[trader])
  assert.equal(domesticAccount.bookings.find(row=>row.id===domestic).managed_transport,true)
  assert.equal(domesticAccount.payments.filter(row=>row.booking_id===domestic).length,1)
  const domesticStamp = (await db.query('select updated_at::text from public.bookings where id=$1',[domestic])).rows[0].updated_at
  await assert.rejects(save(payload,uid(),domestic,domesticStamp),/BOOKING_TYPE_LOCKED/)
  await signIn(traderUser)
  const domesticStatement = await call('trader_portal_statement')
  assert.equal(domesticStatement.bookings.find(row=>row.id===domestic).service_type,'domestic')
  assert.equal(domesticStatement.payments.find(row=>row.booking_id===domestic).amount,600)
  assert.equal(domesticStatement.charges.filter(row=>row.booking_id===domestic).length,2)
  await signIn(driverUser)
  const domesticJob = (await call('get_driver_portal')).bookings.find(row=>row.id===domestic)
  assert.equal(domesticJob.origin,'Kabul')
  assert.equal(domesticJob.destination,'Mazar')
  assert.equal(domesticJob.arrival_date,domesticPayload.arrival_date)
  assert.equal(domesticJob.driver_commission,null)
  await assert.rejects(call('receive_trader_booking_payment',[uid(),trader,domestic,'AFN',100,today]),/ACCESS_DENIED/)
  await signIn(president)
  await assert.rejects(call('receive_trader_booking_payment',[uid(),trader,null,'AFN',100,today]),/BOOKING_PAYMENT_UNAVAILABLE/)
  await assert.rejects(call('receive_trader_booking_payment',[uid(),otherTrader,domestic,'AFN',100,today]),/BOOKING_PAYMENT_UNAVAILABLE/)
  await assert.rejects(call('receive_trader_booking_payment',[uid(),trader,domestic,'AFN',901,today]),/MANAGED_PAYMENT_EXCEEDS_BALANCE/)
  const finalInstallment = [uid(),trader,domestic,'AFN',900,today]
  await call('receive_trader_booking_payment',finalInstallment)
  assert.equal(await call('receive_trader_booking_payment',finalInstallment),finalInstallment[0])
  await assert.rejects(call('receive_trader_booking_payment',[uid(),trader,domestic,'AFN',1,today]),/BOOKING_PAYMENT_UNAVAILABLE/)
  const extraPayload = {trader_id:trader,branch_id:branch,currency:'AFN',date:today,amount:300,description:'Storage fee'}
  await assert.rejects(call('record_trader_extra_charge',[uid(),extraPayload,301]),/TRADER_EXTRA_EXCEEDS_BALANCE/)
  const chargeOnly = await call('record_trader_extra_charge',[uid(),{...extraPayload,description:'Extra service'}])
  const extraRequest = [uid(),extraPayload,100]
  const extraCharge = await call('record_trader_extra_charge',extraRequest)
  assert.equal(await call('record_trader_extra_charge',extraRequest),extraCharge)
  const statementWithExtra = await call('company_trader_statement',[trader,branch])
  assert.equal(statementWithExtra.charges.filter(row=>row.description==='Storage fee').length,1)
  assert.ok(statementWithExtra.charges.some(row=>row.id===chargeOnly))
  assert.ok(!statementWithExtra.payments.some(row=>row.extra_charge_id===chargeOnly))
  const firstExtra = statementWithExtra.payments.find(row=>row.extra_charge_id===extraCharge)
  assert.equal(firstExtra.amount,100)
  assert.equal(firstExtra.direction,'in')
  assert.ok(firstExtra.receipt_number>0)
  await assert.rejects(call('receive_trader_extra_payment',[uid(),freightCharge.id,1,today]),/TRADER_EXTRA_CHARGE_UNAVAILABLE/)
  await assert.rejects(call('receive_trader_extra_payment',[uid(),extraCharge,201,today]),/TRADER_EXTRA_EXCEEDS_BALANCE/)
  await assert.rejects(call('void_trader_charge',[extraCharge]),/TRADER_EXTRA_HAS_PAYMENT/)
  const extraPayment = [uid(),extraCharge,200,today]
  await call('receive_trader_extra_payment',extraPayment)
  assert.equal(await call('receive_trader_extra_payment',extraPayment),extraPayment[0])
  await assert.rejects(call('correct_cashbook_amount',[uid(),firstExtra.id,100,101,'Too high']),/TRADER_EXTRA_EXCEEDS_BALANCE/)
  await call('reverse_cashbook_entry',[extraPayment[0],'Reverse extra installment'])
  await signIn(traderUser)
  const extraPortal = await call('trader_portal_statement')
  const extraActivity = extraPortal.payments.filter(row=>row.extra_charge_id===extraCharge)
  assert.deepEqual(extraActivity.map(row=>[row.direction,row.amount]),[['in',100],['in',200],['out',200]])
  assert.ok(extraActivity.every(row=>row.receipt_number>0 && row.booking_id===null))
  await signIn(otherTraderUser)
  assert.ok(!(await call('trader_portal_statement')).payments.some(row=>row.extra_charge_id===extraCharge))
  await db.exec('reset role')
  await db.exec(await readFile(new URL(commissionMigration,migrations),'utf8'))
  await signIn(manager)
  await assert.rejects(save(domesticPayload),/BOOKING_TYPE_UNAVAILABLE/)
  const date = new Date(Date.parse(today)+30*86400000).toISOString().slice(0,10)
  const { managed_charges: _charges, ...arrangementBase } = commonBooking
  const arrangement = {...arrangementBase,service_type:'arrangement',booking_date:date,
    departure_date:date,arrival_date:date,commission_amount:'150.25',commission_currency:'AFN',
    arrangement_fare:'3200',quantity_unit:'cartons',quantity_amount:'8'}
  const arrangementRequest = uid()
  const arranged = await save(arrangement,arrangementRequest)
  assert.equal(await save(arrangement,arrangementRequest),arranged)
  const record = (await db.query('select arrangement_fare,quantity_unit,updated_at::text from public.bookings where id=$1',[arranged])).rows[0]
  assert.equal(Number(record.arrangement_fare),3200)
  assert.equal(record.quantity_unit,'cartons')
  assert.equal(await save({...arrangement,arrangement_fare:'4100'},uid(),arranged,record.updated_at),arranged)
  await db.exec('reset role')
  const receipts = (await db.query('select e.amount,e.direction,e.driver_id,a.branch_id from public.cashbook_entries e join public.cashbook_accounts a on a.id=e.account_id where e.booking_id=$1',[arranged])).rows
  assert.equal(receipts.length,1)
  assert.equal(Number(receipts[0].amount),150.25)
  assert.equal(receipts[0].direction,'in')
  assert.equal(receipts[0].driver_id,driver)
  assert.equal(receipts[0].branch_id,branch)
  await db.exec(await readFile(new URL('202611300002_managed_booking_charges.sql',migrations),'utf8'))
  await signIn(manager)
  const borderDate = new Date(Date.parse(today)+32*86400000).toISOString().slice(0,10)
  const roadCosts = [{key:'transfer_form',amount:'95',currency:'AFN'}]
  const splitPayload = {...payload,booking_date:borderDate,managed_border:{
    finance_mode:'split',foreign_driver:'Ahmad',foreign_province:'ننگرهار',company_commission:'150.50',company_currency:'AFN',road_costs:roadCosts,
  },managed_charges:[{key:'customs',amount:'2000',currency:'AFN'},{key:'crane',amount:'500',currency:'AFN'},
    {key:'foreign_freight',amount:'250',currency:'USD'}]}
  await assert.rejects(save({...splitPayload,managed_charges:[{key:'commission',amount:'150',currency:'AFN'}]}),/INVALID_MANAGED_CHARGES/)
  const splitRequest=uid()
  const splitId=await save(splitPayload,splitRequest)
  assert.equal(await save(splitPayload,splitRequest),splitId)
  const splitStamp=async()=>(await db.query('select updated_at::text from public.bookings where id=$1',[splitId])).rows[0].updated_at
  const splitDetails=await finance(splitId)
  assert.equal(splitDetails.foreign_province,'ننگرهار')
  assert.equal(splitDetails.border_location,null)
  assert.ok(splitDetails.commission_receipt)
  await assert.rejects(payExpense(splitDetails.charges[0],branch),/MANAGED_EXPENSE_UNAVAILABLE/)
  await assert.rejects(save({...splitPayload,managed_border:{...splitPayload.managed_border,company_commission:'100'}},uid(),splitId,await splitStamp()),/MANAGED_COMMISSION_LOCKED/)
  await save({...splitPayload,managed_border:{...splitPayload.managed_border,route_note:'Unloading at warehouse'}},uid(),splitId,await splitStamp())
  assert.equal((await finance(splitId)).route_note,'Unloading at warehouse')
  await db.exec('reset role')
  const splitCash=(await db.query('select e.amount,e.direction,e.driver_id,e.trader_id,a.branch_id from public.cashbook_entries e join public.cashbook_accounts a on a.id=e.account_id where e.booking_id=$1',[splitId])).rows
  assert.equal(splitCash.length,1)
  assert.deepEqual({...splitCash[0],amount:Number(splitCash[0].amount)},{amount:150.50,direction:'in',driver_id:driver,trader_id:null,branch_id:branch})
  await signIn(president)
  assert.deepEqual((await finance(splitId)).balances,[{currency:'AFN',charged:2500,paid:0},{currency:'USD',charged:250,paid:0}])
  await call('receive_trader_booking_payment',[uid(),trader,splitId,'AFN',1000,today])
  await signIn(traderUser)
  const splitPortal=await call('trader_portal_statement')
  assert.deepEqual(splitPortal.bookings.find(row=>row.id===splitId).road_costs,roadCosts)
  assert.equal(splitPortal.charges.filter(row=>row.booking_id===splitId).length,3)
  assert.equal(splitPortal.payments.filter(row=>row.booking_id===splitId).length,1)
  await db.exec('reset role')
  await db.exec(await readFile(new URL('202612010001_booking_expense_payments.sql',migrations),'utf8'))
  await signIn(manager)
  const saveExpenses = (data,request=uid(),id=null,stamp=null)=>call('save_booking_with_expenses',[id,request,data,stamp])
  const newBorder = {...splitPayload.managed_border,expense_posting:'on_save'}
  await saveExpenses({...splitPayload,managed_border:newBorder},uid(),splitId,await splitStamp())
  assert.ok((await finance(splitId)).charges.every(row=>!row.has_receipt))
  const keys=['foreign_freight','customs','crane','labour','transfer_form','road_other']
  const newCharges=keys.map((key,i)=>({key,amount:String(i+1),currency:i===0?'USD':'AFN',...(key==='road_other'?{description:'Storage'}:{})}))
  const newBooking={...splitPayload,booking_date:new Date(Date.parse(today)+36*86400000).toISOString().slice(0,10),
    managed_border:{...newBorder,road_costs:newCharges.map(row=>({...row,amount:'500'}))},managed_charges:newCharges}
  const newRequest=uid()
  const paidBooking=await saveExpenses(newBooking,newRequest)
  assert.equal(await saveExpenses(newBooking,newRequest),paidBooking)
  const paidDetails=await finance(paidBooking)
  assert.equal(paidDetails.road_costs.length,6)
  assert.ok(paidDetails.charges.length===6 && paidDetails.charges.every(row=>row.paid_on && row.receipt_number))
  const paidStamp=async()=>(await db.query('select updated_at::text from public.bookings where id=$1',[paidBooking])).rows[0].updated_at
  await saveExpenses(newBooking,uid(),paidBooking,await paidStamp())
  await assert.rejects(saveExpenses({...newBooking,managed_charges:newCharges.slice(1)},uid(),paidBooking,await paidStamp()),/MANAGED_EXPENSE_LOCKED/)
  await db.exec('reset role')
  const expenseRows=(await db.query("select e.amount,e.trader_id,a.branch_id from public.cashbook_entries e join public.cashbook_accounts a on a.id=e.account_id where booking_id=$1 and direction='out'",[paidBooking])).rows
  assert.equal(expenseRows.length,6)
  assert.ok(expenseRows.every(row=>row.trader_id===null && row.branch_id===branch))
  await signIn(president)
  assert.deepEqual((await finance(paidBooking)).balances,[{currency:'AFN',charged:20,paid:0},{currency:'USD',charged:1,paid:0}])
  await call('receive_trader_booking_payment',[uid(),trader,paidBooking,'AFN',5,today])
  const printedMovements=await call('booking_print_payments',[paidBooking])
  assert.equal(printedMovements.filter(e=>e.direction==='out').length,6)
  assert.equal(printedMovements.filter(e=>e.direction==='in').length,2)
  await db.exec('reset role')
  await db.exec(await readFile(new URL('202612030001_hide_managed_expenses_from_booking_print.sql',migrations),'utf8'))
  await signIn(president)
  assert.deepEqual(await call('booking_print_payments',[paidBooking]),printedMovements.filter(e=>e.direction==='in'))
  await signIn(otherManager)
  assert.deepEqual(await call('booking_print_payments',[paidBooking]),[])
  await signIn(traderUser)
  assert.deepEqual(await call('booking_print_payments',[paidBooking]),[])
  for (const [role,statement,args] of [[president,'trader_account_statement',[trader]],[traderUser,'trader_portal_statement',[]]]) {
    await signIn(role)
    const ledger=await call(statement,args)
    assert.equal(ledger.charges.filter(row=>row.booking_id===paidBooking && row.expense_receipt).length,6)
    assert.deepEqual(ledger.payments.filter(row=>row.booking_id===paidBooking).map(row=>[row.direction,row.amount]),[['in',5]])
  }
  await db.exec('reset role')
  await db.exec(await readFile(new URL('202612050001_office_documents.sql',migrations),'utf8'))
  const reserveOffice = (id,scope,slot=1) => call('reserve_office_document',[id,scope,slot,'office.pdf','application/pdf',100])
  const officeId = uid()
  const branchDocument = uid()
  await signIn(president)
  assert.equal(await reserveOffice(officeId,null),'head-office/'+officeId)
  await assert.rejects(reserveOffice(uid(),null,5),/INVALID_FILE/)
  await assert.rejects(reserveOffice(uid(),branch),/ACCESS_DENIED/)
  await signIn(manager)
  const branchPath = await reserveOffice(branchDocument,branch)
  assert.equal(await reserveOffice(branchDocument,branch),branchPath)
  await assert.rejects(reserveOffice(uid(),otherBranch),/ACCESS_DENIED/)
  await assert.rejects(call('remove_office_document',[officeId]),/ACCESS_DENIED/)
  await assert.rejects(db.query("update public.office_documents set r2_copied=true"),/permission denied/)
  assert.deepEqual((await db.query('select storage_path from public.office_documents')).rows,[{storage_path:branchPath}])
  await signIn(otherManager)
  assert.deepEqual((await db.query('select storage_path from public.office_documents')).rows,[])
  await signIn(traderUser)
  await assert.rejects(reserveOffice(uid(),branch),/ACCESS_DENIED/)
  await signIn(manager)
  await call('remove_office_document',[branchDocument])
  assert.equal((await db.query('select state from public.office_documents')).rows[0].state,'deleting')
  await assert.rejects(reserveOffice(branchDocument,branch),/OFFICE_SLOT_OCCUPIED/)
  console.log('Office documents passed: four-slot bounds, retries and role/branch isolation.')
  await db.exec('reset role')
  await db.exec(await readFile(new URL('202612050002_branch_portal_records.sql',migrations),'utf8'))
  await db.query('update public.traders set branch_id=$1 where id=$2',[branch,trader])
  await signIn(manager)
  const branchTrader=await call('branch_trader_statement',[trader])
  assert.ok(branchTrader.bookings.some(row=>row.id===paidBooking))
  assert.ok(branchTrader.bookings.every(row=>row.branch_id===branch))
  assert.ok((await call('branch_customs_records')).some(row=>row.kind==='charge' && row.description==='گمرک'))
  await signIn(otherManager)
  assert.deepEqual(await call('branch_customs_records'),[])
  await assert.rejects(call('branch_trader_statement',[trader]),/ACCESS_DENIED/)
  await signIn(traderUser)
  await assert.rejects(call('branch_customs_records'),/ACCESS_DENIED/)
  console.log('Booking expenses passed: both payers, matched receipts, installments, historical edits and retries.')
  console.log('Managed transport passed: optional note, driver commission, recoverable border charges, direct road costs and trader installment.')
  console.log('Trader payments passed: booking allocation, extra-charge installments, reversal, receipt visibility and role isolation.')
  console.log('Company overview and expenses passed: one receipt per request, branch isolation, partial payment, corrections and reversal.')
  console.log('Managed bookings passed: structured charges, one fleet pair, mixed currencies, installments, expense receipts, reversals and role isolation.')
} catch(error) {
  console.error(error.message,error.code,error.where)
  process.exitCode=1
} finally {
  await db.close()
}
