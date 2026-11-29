import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { AwsClient } from 'npm:aws4fetch@1.0.20'

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
}
const maxSize = 5 * 1024 * 1024
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const mimeByExtension: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
}

class RequestError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

function requiredEnv(name: string) {
  const value = Deno.env.get(name)?.trim()
  if (!value) throw new RequestError('VEHICLE_PHOTO_CONFIGURATION', 503)
  return value
}

function objectStore() {
  const endpoint = new URL(requiredEnv('R2_ENDPOINT'))
  if (endpoint.protocol !== 'https:' || !endpoint.hostname.endsWith('.r2.cloudflarestorage.com') ||
      endpoint.pathname !== '/' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.port) {
    throw new RequestError('VEHICLE_PHOTO_CONFIGURATION', 503)
  }
  const bucket = requiredEnv('R2_BUCKET_NAME')
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new RequestError('VEHICLE_PHOTO_CONFIGURATION', 503)
  }
  const aws = new AwsClient({
    accessKeyId: requiredEnv('R2_ACCESS_KEY_ID'),
    secretAccessKey: requiredEnv('R2_SECRET_ACCESS_KEY'),
    service: 's3', region: 'auto', retries: 1,
  })
  return {
    aws,
    url(path: string) { return new URL(`${bucket}/${path}`, endpoint) },
  }
}

function imageMatches(mime: string, bytes: Uint8Array) {
  const matches = (start: number, signature: number[]) => signature.every((byte, offset) => bytes[start + offset] === byte)
  if (mime === 'image/jpeg') return matches(0, [255, 216, 255])
  if (mime === 'image/png') return matches(0, [137, 80, 78, 71, 13, 10, 26, 10])
  return mime === 'image/webp' && matches(0, [82, 73, 70, 70]) && matches(8, [87, 69, 66, 80])
}

async function readUpload(request: Request) {
  let size = 0
  const body = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > maxSize + 8192) throw new RequestError('INVALID_FILE', 413)
      controller.enqueue(chunk)
    },
  }))
  try {
    return await new Response(body, { headers: { 'Content-Type': request.headers.get('Content-Type')! } }).formData()
  } catch (error) {
    if (error instanceof RequestError) throw error
    throw new RequestError('INVALID_FILE', 400)
  }
}

function check(error: { message: string } | null) {
  if (!error) return
  if (error.message === 'ACCESS_DENIED') throw new RequestError('ACCESS_DENIED', 403)
  if (error.message === 'REQUEST_CONFLICT') throw new RequestError('REQUEST_CONFLICT', 409)
  if (error.message === 'INVALID_FILE') throw new RequestError('INVALID_FILE', 400)
  throw new Error('Vehicle photo database request failed')
}

function checkStorage(response: Response) {
  if (response.ok) return
  if (response.status === 401 || response.status === 403) throw new RequestError('VEHICLE_PHOTO_CONFIGURATION', 503)
  throw new RequestError('VEHICLE_PHOTO_STORAGE', 502)
}

const json = (body: object, status = 200) => Response.json(body, { status, headers })

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405)
  try {
    const authorization = request.headers.get('Authorization')
    if (!authorization?.startsWith('Bearer ')) return json({ error: 'ACCESS_DENIED' }, 401)
    const url = requiredEnv('SUPABASE_URL')
    const auth = { autoRefreshToken: false, persistSession: false }
    const caller = createClient(url, requiredEnv('SUPABASE_ANON_KEY'), { auth, global: { headers: { Authorization: authorization } } })
    const { data: { user }, error: authError } = await caller.auth.getUser(authorization.slice(7))
    if (authError || !user) return json({ error: 'ACCESS_DENIED' }, 401)

    const readPhotos = () => caller.from('vehicle_documents').select('id,storage_path,state,mime_type,file_size')
      .eq('storage_provider', 'r2')
    const adminPhotos = () => createClient(url, requiredEnv('SUPABASE_SERVICE_ROLE_KEY'), { auth }).from('vehicle_documents')

    if (request.headers.get('Content-Type')?.startsWith('multipart/form-data')) {
      const form = await readUpload(request)
      const file = form.get('file'), id = form.get('id'), vehicle = form.get('vehicle'), expires = form.get('expires')
      const mime = file instanceof File ? mimeByExtension[file.name.split('.').pop()?.toLowerCase() || ''] : null
      if (!(file instanceof File) || !mime || file.size < 1 || file.size > maxSize || file.name.length > 255 ||
          typeof id !== 'string' || !uuid.test(id) || typeof vehicle !== 'string' || !uuid.test(vehicle) ||
          (expires !== null && (typeof expires !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(expires)))) {
        throw new RequestError('INVALID_FILE', 400)
      }
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (!imageMatches(mime, bytes)) throw new RequestError('INVALID_FILE', 400)
      const store = objectStore()
      const { data: state, error } = await caller.rpc('reserve_r2_vehicle_photo', {
        p_id: id, p_vehicle: vehicle, p_name: file.name, p_mime: mime, p_size: file.size, p_expires: expires,
      })
      check(error)
      if (state === 'ready') return json({ id })

      const object = store.url(`vehicle-photos/${vehicle}/${id}`)
      const checksum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
      const put = await store.aws.fetch(object, {
        method: 'PUT', body: bytes,
        headers: { 'Content-Type': mime, 'Cache-Control': 'private, no-store', 'If-None-Match': '*', 'x-amz-meta-sha256': checksum },
      })
      if (put.status === 412) {
        const stored = await store.aws.fetch(object, { method: 'HEAD' })
        checkStorage(stored)
        if (stored.headers.get('x-amz-meta-sha256') !== checksum) throw new RequestError('REQUEST_CONFLICT', 409)
      } else {
        checkStorage(put)
      }
      await put.body?.cancel()

      const { data: updated, error: updateError } = await adminPhotos().update({ state: 'ready' })
        .eq('storage_provider', 'r2').eq('id', id).eq('state', 'pending').select('id').maybeSingle()
      check(updateError)
      if (!updated) {
        const { data: current, error: readError } = await adminPhotos().select('state')
          .eq('storage_provider', 'r2').eq('id', id).maybeSingle()
        check(readError)
        if (current?.state !== 'ready') {
          checkStorage(await store.aws.fetch(object, { method: 'DELETE' }))
          throw new RequestError('ACCESS_DENIED', 403)
        }
      }
      return json({ id })
    }

    const data = await request.json().catch(() => null)
    if (data?.action === 'sign') {
      const { ids } = data
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || ids.some(id => typeof id !== 'string' || !uuid.test(id))) {
        throw new RequestError('INVALID_FILE', 400)
      }
      const { data: rows, error } = await readPhotos().eq('state', 'ready').in('id', ids)
      check(error)
      const store = objectStore()
      const urls = await Promise.all((rows || []).map(async row => {
        const target = store.url(row.storage_path)
        target.searchParams.set('X-Amz-Expires', data.thumbnail === true ? '3600' : '120')
        const signed = await store.aws.sign(target, { method: 'GET', aws: { signQuery: true } })
        return [row.id, signed.url]
      }))
      return json({ urls: Object.fromEntries(urls) })
    }

    const id = data?.id
    if (typeof id !== 'string' || !uuid.test(id) || !['delete', 'download', 'finish'].includes(data.action)) {
      throw new RequestError('INVALID_FILE', 400)
    }
    const { data: row, error } = await readPhotos().eq('id', id).maybeSingle()
    check(error)
    if (!row || row.state === 'deleting' && data.action !== 'delete') throw new RequestError('ACCESS_DENIED', 403)
    const store = objectStore()
    const object = store.url(row.storage_path)
    if (data.action === 'delete') {
      const { error } = await caller.rpc('start_r2_vehicle_photo_delete', { p_id: id })
      check(error)
      checkStorage(await store.aws.fetch(object, { method: 'DELETE' }))
      const { error: deleteError } = await adminPhotos().delete().eq('storage_provider', 'r2').eq('id', id).eq('state', 'deleting')
      check(deleteError)
      return json({ id })
    }
    if (data.action === 'finish') {
      if (row.state === 'ready') return json({ id })
      const stored = await store.aws.fetch(object, { method: 'HEAD' })
      if (stored.status === 404 || stored.ok && (Number(stored.headers.get('Content-Length')) !== row.file_size ||
          stored.headers.get('Content-Type') !== row.mime_type || !stored.headers.get('x-amz-meta-sha256'))) {
        throw new RequestError('VEHICLE_PHOTO_INCOMPLETE', 409)
      }
      checkStorage(stored)
      const { error: updateError } = await adminPhotos().update({ state: 'ready' })
        .eq('storage_provider', 'r2').eq('id', id).eq('state', 'pending')
      check(updateError)
      return json({ id })
    }
    if (row.state !== 'ready') throw new RequestError('ACCESS_DENIED', 403)
    const response = await store.aws.fetch(object, { method: 'GET' })
    checkStorage(response)
    return new Response(response.body, { headers: { ...headers, 'Content-Type': 'application/octet-stream' } })
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status)
    console.error('Fleet vehicle photo request failed')
    return json({ error: 'VEHICLE_PHOTO_STORAGE' }, 500)
  }
})
