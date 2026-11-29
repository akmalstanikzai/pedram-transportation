import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const { PGlite } = await import(pathToFileURL(process.env.PEDRAM_PGLITE_PATH).href)
const db = new PGlite()
const uid = () => crypto.randomUUID()
const [president, manager, otherManager, trader, driver] = Array.from({ length: 5 }, uid)
const call = async (name, args) => (await db.query(
  `select public.${name}(${args.map((_, index) => `$${index + 1}`).join(',')}) as result`,
  args.map(value => value && typeof value === 'object' ? JSON.stringify(value) : value),
)).rows[0].result
async function signIn(id) {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id])
  await db.exec('set role authenticated')
}

try {
  await db.exec(`
    create schema auth; create schema storage;
    create role anon; create role authenticated; create role service_role bypassrls;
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
  const migrations = new URL('../supabase/migrations/', import.meta.url)
  const files = (await readdir(migrations)).filter(file => file.endsWith('.sql')).sort()
  const r2Migration = '202611290001_r2_vehicle_photos.sql'
  for (const file of files.filter(file => file < r2Migration)) {
    try { await db.exec(await readFile(new URL(file, migrations), 'utf8')) }
    catch (cause) { throw new Error(`${file}: ${cause.message}`, { cause }) }
  }
  await db.query('insert into auth.users(id) select unnest($1::uuid[])', [[president, manager, otherManager, trader, driver]])
  await db.query("update public.profiles set role='president' where id=$1", [president])
  await db.query("update public.profiles set role='trader' where id=$1", [trader])
  await signIn(president)
  const branch = await call('save_branch_record', [null, uid(), { name: 'Home branch', province: 'Kabul', city: 'Kabul' }, null, null])
  const otherBranch = await call('save_branch_record', [null, uid(), { name: 'Other branch', province: 'Herat', city: 'Herat' }, null, null])
  const makeVehicle = (plate, branchId) => call('save_fleet_record', ['vehicle', null, uid(), { plate_number: plate, vehicle_type: 'Truck', branch_id: branchId }, null])
  const vehicle = await makeVehicle('KBL 111', branch)
  const shared = await makeVehicle('KBL 222', null)
  const legacy = uid()
  const oldPath = await call('reserve_fleet_document', [legacy, 'vehicle', vehicle, 'profile_photo', 'old.png', 'image/png', 68, null])
  await db.query("insert into storage.objects(bucket_id,name) values('fleet-documents',$1)", [oldPath])
  await call('complete_fleet_document', [legacy])

  await db.exec('reset role')
  await db.exec(await readFile(new URL(r2Migration, migrations), 'utf8'))
  await db.exec(await readFile(new URL('202611290002_r2_document_storage.sql', migrations), 'utf8'))
  await db.exec(await readFile(new URL('202611290003_require_r2_document_uploads.sql', migrations), 'utf8'))
  await db.query("update public.profiles set role='branch_manager',branch_id=$1 where id=$2", [branch, manager])
  await db.query("update public.profiles set role='branch_manager',branch_id=$1 where id=$2", [otherBranch, otherManager])
  await signIn(manager)
  const visible = async () => (await db.query('select id,storage_provider,state from public.vehicle_documents order by storage_provider')).rows
  assert.deepEqual(await visible(), [{ id: legacy, storage_provider: 'supabase', state: 'ready' }])
  const blocked = await call('reserve_fleet_document', [uid(), 'vehicle', vehicle, 'profile_photo', 'blocked.png', 'image/png', 68, null])
  await assert.rejects(db.query("insert into storage.objects(bucket_id,name) values('fleet-documents',$1)", [blocked]), /row-level security/)
  await call('remove_fleet_document', [blocked.split('/').at(-1).split('.')[0], true])
  const photoId = uid()
  const path = `vehicle-photos/${vehicle}/${photoId}`
  const reserve = (target, id, size = 68) => call('reserve_r2_vehicle_photo', [id, target, 'vehicle.png', 'image/png', size, null])
  assert.equal(await reserve(vehicle, photoId), 'pending')
  assert.equal(await reserve(vehicle, photoId), 'pending')
  await assert.rejects(reserve(vehicle, photoId, 70), /REQUEST_CONFLICT/)
  await assert.rejects(reserve(vehicle, uid(), 5242881), /INVALID_FILE/)
  await assert.rejects(reserve(shared, uid()), /ACCESS_DENIED/)
  await assert.rejects(call('complete_fleet_document', [photoId]), /ACCESS_DENIED/)
  await assert.rejects(call('remove_fleet_document', [photoId, true]), /ACCESS_DENIED/)
  await assert.rejects(db.query("insert into storage.objects(bucket_id,name) values('fleet-documents',$1)", [path]), /row-level security/)
  await assert.rejects(db.query("update public.vehicle_documents set state='ready' where id=$1", [photoId]), /permission denied/)

  await db.exec('reset role; set role service_role')
  await db.query("update public.vehicle_documents set state='ready' where id=$1 and storage_provider='r2'", [photoId])
  await db.query("update public.vehicle_documents set r2_copied=true where id=$1", [legacy])
  for (const account of [otherManager, trader, driver]) {
    await signIn(account)
    assert.deepEqual(await visible(), [])
    await assert.rejects(reserve(vehicle, uid()), /ACCESS_DENIED/)
    await assert.rejects(call('start_r2_vehicle_photo_delete', [photoId]), /ACCESS_DENIED/)
  }
  await signIn(president)
  assert.deepEqual(await visible(), [
    { id: photoId, storage_provider: 'r2', state: 'ready' },
    { id: legacy, storage_provider: 'supabase', state: 'ready' },
  ])
  await signIn(manager)
  assert.equal(await call('start_r2_vehicle_photo_delete', [photoId]), path)
  assert.equal((await visible())[0].state, 'deleting')
  await db.exec('reset role; set role service_role')
  await db.query("delete from public.vehicle_documents where id=$1 and storage_provider='r2' and state='deleting'", [photoId])
  await signIn(manager)
  await call('remove_fleet_document', [legacy, false])
  await db.query("delete from storage.objects where bucket_id='fleet-documents' and name=$1", [oldPath])
  await call('remove_fleet_document', [legacy, true])
  assert.deepEqual(await visible(), [])
  console.log('R2 photo migration, branch access, retry, service lifecycle and legacy photos passed.')
} finally {
  await db.close()
}
