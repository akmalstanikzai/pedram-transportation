import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { AwsClient } from 'npm:aws4fetch@1.0.20'

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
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

const tables = {
  'fleet-documents': 'vehicle_documents',
  'employee-files': 'employee_files',
  'branch-manager-files': 'branch_manager_files',
  'customs-agent-files': 'customs_agent_files',
  'office-documents': 'office_documents',
} as const
type Bucket = keyof typeof tables
const maxSize = 5 * 1024 * 1024
const reply = (body: object, status = 200) => Response.json(body, { headers, status })
const hash = async (bytes: ArrayBuffer) => Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0'),
).join('')

function validPath(path: unknown): path is string {
  return typeof path === 'string' && path.length < 1024 &&
    path.split('/').every(part => part && part !== '.' && part !== '..' && !part.includes('\\'))
}

function mimeMatches(type: string, bytes: ArrayBuffer) {
  const b = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 32))
  const matches = (position: number, signature: number[]) => signature.every((byte, offset) => b[position + offset] === byte)
  const ascii = new TextDecoder().decode(b)
  switch (type) {
    case 'image/jpeg': return matches(0, [255, 216, 255])
    case 'image/png': return matches(0, [137, 80, 78, 71, 13, 10, 26, 10])
    case 'image/webp': return ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP'
    case 'image/tiff': return matches(0, [73, 73, 42, 0]) || matches(0, [77, 77, 0, 42])
    case 'image/heic':
    case 'image/heif': return ascii.slice(4, 8) === 'ftyp' && /heic|heix|hevc|hevx|mif1|msf1/.test(ascii.slice(8))
    case 'application/pdf': return ascii.startsWith('%PDF-')
    default: return false
  }
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return reply({ error: 'METHOD_NOT_ALLOWED' }, 405)
  try {
    const authorization = request.headers.get('Authorization')
    if (!authorization?.startsWith('Bearer ')) return reply({ error: 'ACCESS_DENIED' }, 401)
    const auth = { autoRefreshToken: false, persistSession: false }
    const url = requiredEnv('SUPABASE_URL')
    const caller = createClient(url, requiredEnv('SUPABASE_ANON_KEY'), { auth, global: { headers: { Authorization: authorization } } })
    const { data: { user }, error: authenticationError } = await caller.auth.getUser(authorization.slice(7))
    if (authenticationError || !user) return reply({ error: 'ACCESS_DENIED' }, 401)

    const params = new URL(request.url).searchParams
    const upload = request.headers.get('Content-Type') === 'application/octet-stream'
    const input = upload ? { action: 'upload', bucket: params.get('bucket'), path: params.get('path') } : await request.json()
    if (typeof input?.bucket !== 'string' || !Object.hasOwn(tables, input.bucket)) return reply({ error: 'INVALID_FILE' }, 400)
    const bucket: Bucket = input.bucket
    const table = tables[bucket]
    const store = objectStore()
    const target = (path: string) => {
      if (!validPath(path)) throw new RequestError('INVALID_FILE', 400)
      return store.url(`${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`)
    }
    const admin = () => createClient(url, requiredEnv('SUPABASE_SERVICE_ROLE_KEY'), { auth })
    const save = async (path: string, state: string, bytes: ArrayBuffer, mime: string) => {
      const sha = await hash(bytes)
      const object = target(path)
      const put = await store.aws.fetch(object, { method: 'PUT', body: bytes, headers: {
        'Content-Type': mime, 'Cache-Control': 'private, no-store', 'If-None-Match': '*', 'x-amz-meta-sha256': sha,
      } })
      await put.body?.cancel()
      if (!put.ok && put.status !== 412) throw new RequestError('DOCUMENT_STORAGE_WRITE', 502)
      const stored = await store.aws.fetch(object)
      if (!stored.ok || await hash(await stored.arrayBuffer()) !== sha) throw new RequestError('DOCUMENT_STORAGE_VERIFY', 409)
      const { data, error } = await admin().from(table).update({ r2_copied: true, state: 'ready' })
        .eq('storage_path', path).eq('state', state).select('storage_path').maybeSingle()
      if (error) throw error
      if (!data) {
        const { data: existing, error: lookupError } = await admin().from(table).select('state,r2_copied')
          .eq('storage_path', path).maybeSingle()
        if (lookupError) throw lookupError
        if (!existing?.r2_copied || existing.state !== 'ready') {
          if (bucket === 'office-documents') {
            const deleted = await store.aws.fetch(object, { method: 'DELETE' })
            if (!deleted.ok) throw new RequestError('DOCUMENT_STORAGE_DELETE', 502)
            await deleted.body?.cancel()
          }
          throw new RequestError('REQUEST_CONFLICT', 409)
        }
      }
    }

    if (input.action === 'copy' || input.action === 'audit') {
      const { data: president, error: roleError } = await caller.rpc('is_president_user')
      if (roleError || !president) return reply({ error: 'ACCESS_DENIED' }, 403)
      const audit = input.action === 'audit'
      if (bucket === 'office-documents' && !audit) return reply({ error: 'INVALID_FILE' }, 400)
      const columns = 'storage_path,mime_type,file_size,r2_copied'
      const query = caller.from(table).select(bucket === 'fleet-documents' ? columns + ',storage_provider' : columns)
        .eq('state', 'ready').order('storage_path').limit(1)
      if (!audit) {
        query.eq('r2_copied', false)
        if (bucket === 'fleet-documents') query.eq('storage_provider', 'supabase')
      }
      if (input.after != null) {
        if (!validPath(input.after)) return reply({ error: 'INVALID_FILE' }, 400)
        query.gt('storage_path', input.after)
      }
      const { data: row, error } = await query.maybeSingle()
      if (error) throw error
      if (!row) return reply({ done: true })
      if (audit) {
        const vehiclePhoto = 'storage_provider' in row && row.storage_provider === 'r2'
        if (!vehiclePhoto && !row.r2_copied) {
          return reply({ next: row.storage_path, copied: false, error: 'SUPABASE_ONLY' })
        }
        const object = vehiclePhoto ? store.url(row.storage_path) : target(row.storage_path)
        const response = await store.aws.fetch(object, { method: 'HEAD' })
        const error = response.status === 404 ? 'R2_FILE_MISSING'
          : !response.ok ? 'R2_CHECK_FAILED'
          : row.file_size != null && response.headers.get('Content-Length') !== String(row.file_size) ? 'SIZE_MISMATCH'
          : null
        return reply({ next: row.storage_path, copied: !error, error })
      }
      const { data: file, error: downloadError } = await caller.storage.from(bucket).download(row.storage_path)
      if (downloadError) return reply({ next: row.storage_path, copied: false, error: 'SOURCE_UNAVAILABLE' })
      try {
        const mime = row.mime_type || file.type || 'application/octet-stream'
        await save(row.storage_path, 'ready', await file.arrayBuffer(), mime)
        return reply({ next: row.storage_path, copied: true })
      } catch {
        return reply({ next: row.storage_path, copied: false, error: 'COPY_NOT_VERIFIED' })
      }
    }

    if (input.action === 'sign') {
      const paths = input.paths
      if (!Array.isArray(paths) || !paths.length || paths.length > 100 || !paths.every(validPath)) {
        return reply({ error: 'INVALID_FILE' }, 400)
      }
      const { data: rows, error } = await caller.from(table).select('storage_path').in('storage_path', paths)
        .eq('state', 'ready').eq('r2_copied', true)
      if (error) throw error
      const entries = await Promise.all(rows.map(async row => {
        const object = target(row.storage_path)
        object.searchParams.set('X-Amz-Expires', input.thumbnail === true ? '3600' : '120')
        const signed = await store.aws.sign(object, { method: 'GET', aws: { signQuery: true } })
        return [row.storage_path, signed.url]
      }))
      return reply({ urls: Object.fromEntries(entries) })
    }

    if (!validPath(input.path)) return reply({ error: 'INVALID_FILE' }, 400)
    const { data: row, error } = await caller.from(table)
      .select('storage_path,state,r2_copied,mime_type,file_size').eq('storage_path', input.path).maybeSingle()
    if (error) throw error
    if (!row) return reply({ error: 'ACCESS_DENIED' }, 403)

    if (input.action === 'upload') {
      if (row.state === 'ready' && row.r2_copied) return reply({ saved: true })
      if (row.state !== 'pending' || !(row.file_size > 0 && row.file_size <= maxSize)) {
        return reply({ error: 'REQUEST_CONFLICT' }, 409)
      }
      const reader = request.body?.getReader()
      if (!reader) return reply({ error: 'INVALID_FILE' }, 400)
      const contents = new Uint8Array(row.file_size)
      let size = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (size + value.byteLength > contents.byteLength) {
          await reader.cancel()
          return reply({ error: 'INVALID_FILE' }, 413)
        }
        contents.set(value, size)
        size += value.byteLength
      }
      if (size !== contents.byteLength || !mimeMatches(row.mime_type, contents.buffer)) return reply({ error: 'INVALID_FILE' }, 400)
      await save(row.storage_path, 'pending', contents.buffer, row.mime_type)
      return reply({ saved: true })
    }
    if (input.action === 'download' && row.state === 'ready' && row.r2_copied) {
      const response = await store.aws.fetch(target(row.storage_path))
      if (!response.ok) return reply({ error: 'DOCUMENT_STORAGE_READ' }, 502)
      return new Response(response.body, { headers: { ...headers, 'Content-Type': 'application/octet-stream' } })
    }
    if (input.action === 'delete' && (bucket === 'fleet-documents' || bucket === 'office-documents') && row.state === 'deleting') {
      // Also clean up an object written immediately before an interrupted completion.
      const response = await store.aws.fetch(target(row.storage_path), { method: 'DELETE' })
      if (!response.ok) return reply({ error: 'DOCUMENT_STORAGE_DELETE' }, 502)
      await response.body?.cancel()
      if (bucket === 'office-documents') {
        const { error: deletionError } = await admin().from(table).delete()
          .eq('storage_path', row.storage_path).eq('state', 'deleting')
        if (deletionError) throw deletionError
      }
      return reply({ deleted: true })
    }
    return reply({ error: 'ACCESS_DENIED' }, 403)
  } catch (error) {
    if (error instanceof RequestError) return reply({ error: error.message }, error.status)
    console.error('Document storage request failed')
    return reply({ error: 'DOCUMENT_STORAGE_ERROR' }, 500)
  }
})

