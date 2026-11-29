import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('../supabase/functions/fleet-vehicle-photo/index.ts', import.meta.url), 'utf8')
const script = stripTypeScriptTypes(source).replace(/^import[^\n]*\n/gm, '')
const vehicle = '00000000-0000-0000-0000-000000000001'
const photo = '00000000-0000-0000-0000-000000000002'
const path = `vehicle-photos/${vehicle}/${photo}`
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a41sAAAAASUVORK5CYII=', 'base64')

function fixture() {
  const env = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', R2_BUCKET_NAME: 'pedram-files', R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com', R2_ACCESS_KEY_ID: 'id', R2_SECRET_ACCESS_KEY: 'secret' }
  const f = { allowed: true, row: null, object: null, failUpdate: false, calls: [] }

  const from = admin => {
    const filters = []
    let operation = 'read', nextState
    const query = {
      select() { return this },
      eq(key, value) { filters.push(row => row[key] === value); return this },
      in(key, values) { filters.push(row => values.includes(row[key])); return this },
      update({ state }) { assert.ok(admin); operation = 'update'; nextState = state; return this },
      delete() { assert.ok(admin); operation = 'delete'; return this },
      maybeSingle() { return this.then(result => ({ ...result, data: result.data[0] || null })) },
      then(resolve) {
        const row = (admin || f.allowed) && f.row && filters.every(filter => filter(f.row)) ? f.row : null
        if (operation === 'update' && row) {
          if (f.failUpdate) return Promise.resolve(resolve({ data: [], error: { message: 'unavailable' } }))
          row.state = nextState
        }
        if (operation === 'delete' && row) f.row = null
        return Promise.resolve(resolve({ data: row ? [row] : [], error: null }))
      },
    }
    return query
  }
  const createClient = (_url, key) => ({
    from: () => from(key === 'service'),
    auth: { async getUser(token) { return { data: { user: token === 'session' ? { id: vehicle } : null }, error: null } } },
    async rpc(name, args) {
      assert.equal(key, 'anon')
      if (!f.allowed) return { data: null, error: { message: 'ACCESS_DENIED' } }
      if (name === 'start_r2_vehicle_photo_delete') {
        assert.equal(args.p_id, photo)
        f.row.state = 'deleting'
        return { data: path, error: null }
      }
      assert.equal(name, 'reserve_r2_vehicle_photo')
      assert.equal(args.p_vehicle, vehicle)
      f.row ??= { id: args.p_id, storage_provider: 'r2', storage_path: path, state: 'pending', file_size: args.p_size, mime_type: args.p_mime }
      return { data: f.row.state, error: null }
    },
  })
  class AwsClient {
    async sign(url, options) {
      assert.equal(options.method, 'GET')
      f.calls.push('sign')
      return { url: url.toString() }
    }
    async fetch(url, { method, body, headers }) {
      assert.equal(url.pathname, `/pedram-files/${path}`)
      f.calls.push(method)
      if (method === 'PUT') {
        assert.equal(headers['If-None-Match'], '*')
        if (f.object) return new Response(null, { status: 412 })
        f.object = { body, headers: { ...headers, 'Content-Length': body.byteLength } }
        return new Response(null)
      }
      if (method === 'DELETE') { f.object = null; return new Response(null, { status: 204 }) }
      if (!f.object) return new Response(null, { status: 404 })
      return new Response(method === 'HEAD' ? null : f.object.body, { headers: f.object.headers })
    }
  }
  let handler
  runInNewContext(script, { Request, Response, URL, File, TransformStream, crypto, createClient, AwsClient,
    console: { error() {} }, Deno: { env: { get: key => env[key] }, serve: fn => { handler = fn } } })
  f.invoke = (body, token = 'session') => handler(new Request('https://example.supabase.co/function', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
    body: body instanceof FormData ? body : JSON.stringify(body),
  }))
  f.upload = (bytes = png, name = 'vehicle.png') => {
    const form = new FormData()
    form.set('file', new File([bytes], name))
    form.set('vehicle', vehicle)
    form.set('id', photo)
    return f.invoke(form)
  }
  return f
}

test('vehicle photo validates, stores, replays, signs, downloads and deletes the R2 object', async () => {
  const f = fixture()
  assert.equal((await f.upload()).status, 200)
  assert.equal(f.row.state, 'ready')
  assert.equal((await f.upload()).status, 200)
  assert.deepEqual(f.calls, ['PUT'])
  const signed = await (await f.invoke({ action: 'sign', ids: [photo] })).json()
  assert.equal(new URL(signed.urls[photo]).searchParams.get('X-Amz-Expires'), '120')
  const download = await f.invoke({ action: 'download', id: photo })
  assert.equal(download.headers.get('Content-Type'), 'application/octet-stream')
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), png)
  assert.equal((await f.invoke({ action: 'delete', id: photo })).status, 200)
  assert.equal(f.row, null)
  assert.equal(f.object, null)
})

test('invalid images and unauthorized users cannot access or create R2 objects', async () => {
  const f = fixture()
  assert.equal((await f.invoke({ action: 'sign', ids: [photo] }, 'invalid')).status, 401)
  assert.equal((await f.upload('not a PNG')).status, 400)
  assert.equal((await f.upload(new Uint8Array(5 * 1024 * 1024 + 1))).status, 400)
  assert.equal(f.row, null)
  assert.equal((await f.upload()).status, 200)
  f.calls.length = 0
  f.allowed = false
  assert.equal((await f.upload()).status, 403)
  assert.deepEqual(await (await f.invoke({ action: 'sign', ids: [photo] })).json(), { urls: {} })
  assert.equal((await f.invoke({ action: 'download', id: photo })).status, 403)
  assert.equal((await f.invoke({ action: 'delete', id: photo })).status, 403)
  assert.deepEqual(f.calls, [])
})

test('a failed database completion leaves a recoverable pending photo', async () => {
  const f = fixture()
  f.failUpdate = true
  assert.equal((await f.upload()).status, 500)
  assert.equal(f.row.state, 'pending')
  assert.deepEqual(await (await f.invoke({ action: 'sign', ids: [photo] })).json(), { urls: {} })
  assert.equal((await f.invoke({ action: 'download', id: photo })).status, 403)
  f.failUpdate = false
  assert.equal((await f.invoke({ action: 'finish', id: photo })).status, 200)
  assert.equal(f.row.state, 'ready')
  assert.deepEqual(f.calls, ['PUT', 'HEAD'])
})
