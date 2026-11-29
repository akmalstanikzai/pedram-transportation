import { supabase } from './supabase'
import { rpc } from './operations'

const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }
const passportMime = { ...mime, pdf: 'application/pdf' }
const vehiclePhotoRequests = new WeakMap()

export async function requestVehiclePhoto(body) {
  const { data, error } = await supabase.functions.invoke('fleet-vehicle-photo', { body })
  if (!error) return data
  const detail = await error.context?.json?.().catch(() => null)
  if (error.context?.status === 404) throw new Error('VEHICLE_PHOTO_CONFIGURATION')
  throw new Error(detail?.error || 'VEHICLE_PHOTO_STORAGE')
}

export async function uploadVehiclePhoto(vehicleId, file, { id, expires } = {}) {
  const ext = file.name.split('.').pop()?.toLowerCase()
  if (!mime[ext] || !file.size || file.size > 5 * 1024 * 1024) throw new Error('INVALID_FILE')
  const previous = vehiclePhotoRequests.get(file)
  const requestId = id || (previous?.vehicleId === vehicleId && previous?.expires === expires ? previous.id : crypto.randomUUID())
  vehiclePhotoRequests.set(file, { vehicleId, expires, id: requestId })
  const body = new FormData()
  body.set('vehicle', vehicleId)
  body.set('id', requestId)
  body.set('file', file)
  if (expires) body.set('expires', expires)
  return requestVehiclePhoto(body)
}

export async function uploadFleetPhoto(kind, parentId, file) {
  if (kind === 'vehicle') return uploadVehiclePhoto(parentId, file)
  const ext = file.name.split('.').pop()?.toLowerCase()
  if (!mime[ext] || !file.size || file.size > 5 * 1024 * 1024) throw new Error('INVALID_FILE')
  const id = crypto.randomUUID()
  const path = await rpc('reserve_fleet_document', { p_id: id, p_kind: kind, p_parent: parentId, p_type: 'profile_photo', p_name: file.name, p_mime: mime[ext], p_size: file.size, p_expires: null })
  const { error } = await supabase.storage.from('fleet-documents').upload(path, file, { contentType: mime[ext], upsert: false })
  if (error) throw error
  await rpc('complete_fleet_document', { p_id: id })
}

export async function uploadDriverPassport(parentId, file) {
  return uploadDriverDocument(parentId, 'passport', file)
}

export async function uploadOwnerIdentity(parentId, file) {
  const ext = file.name.split('.').pop()?.toLowerCase()
  if (!passportMime[ext] || !file.size || file.size > 5 * 1024 * 1024) throw new Error('INVALID_FILE')
  const id = crypto.randomUUID()
  const path = await rpc('reserve_fleet_document', { p_id: id, p_kind: 'owner', p_parent: parentId, p_type: 'identity', p_name: file.name, p_mime: passportMime[ext], p_size: file.size, p_expires: null })
  const { error } = await supabase.storage.from('fleet-documents').upload(path, file, { contentType: passportMime[ext], upsert: false })
  if (error) throw error
  await rpc('complete_fleet_document', { p_id: id })
}

export async function uploadDriverDocument(parentId, category, file) {
  if (!['identity', 'licence', 'passport', 'health', 'other'].includes(category)) throw new Error('INVALID_FILE')
  const ext = file.name.split('.').pop()?.toLowerCase()
  if (!passportMime[ext] || !file.size || file.size > 5 * 1024 * 1024) throw new Error('INVALID_FILE')
  const id = crypto.randomUUID()
  const path = await rpc('reserve_fleet_document', { p_id: id, p_kind: 'driver', p_parent: parentId, p_type: category, p_name: file.name, p_mime: passportMime[ext], p_size: file.size, p_expires: null })
  const { error } = await supabase.storage.from('fleet-documents').upload(path, file, { contentType: passportMime[ext], upsert: false })
  if (error) throw error
  await rpc('complete_fleet_document', { p_id: id })
}

export async function uploadVehicleDocument(parentId, category, file) {
  const ext = file.name.split('.').pop()?.toLowerCase()
  if (!passportMime[ext] || !file.size || file.size > 5 * 1024 * 1024) throw new Error('INVALID_FILE')
  const id = crypto.randomUUID()
  const path = await rpc('reserve_fleet_document', { p_id: id, p_kind: 'vehicle', p_parent: parentId, p_type: category, p_name: file.name, p_mime: passportMime[ext], p_size: file.size, p_expires: null })
  const { error } = await supabase.storage.from('fleet-documents').upload(path, file, { contentType: passportMime[ext], upsert: false })
  if (error) throw error
  await rpc('complete_fleet_document', { p_id: id })
}

export async function loadFleetPhotos() {
  const data = []
  for (let offset = 0; ; offset += 500) {
    const { data: page, error } = await supabase.from('vehicle_documents').select('id,vehicle_id,owner_id,driver_id,storage_path,storage_provider').eq('document_type', 'profile_photo').eq('state', 'ready').order('created_at', { ascending: false }).order('id').range(offset, offset + 499)
    if (error) throw error
    data.push(...page)
    if (page.length < 500) break
  }
  const latest = new Map()
  for (const row of data || []) {
    const id = row.vehicle_id || row.owner_id || row.driver_id
    if (id && !latest.has(id)) latest.set(id, row)
  }
  const legacy = [...latest].filter(([, row]) => row.storage_provider !== 'r2')
  const r2 = [...latest].filter(([, row]) => row.storage_provider === 'r2')
  const urls = {}
  for (let offset = 0; offset < legacy.length; offset += 100) {
    const batch = legacy.slice(offset, offset + 100)
    const { data: signed } = await supabase.storage.from('fleet-documents').createSignedUrls(batch.map(([, row]) => row.storage_path), 3600)
    if (signed) batch.forEach(([id], index) => { if (signed[index]?.signedUrl) urls[id] = signed[index].signedUrl })
  }
  for (let offset = 0; offset < r2.length; offset += 100) {
    const batch = r2.slice(offset, offset + 100)
    const signed = await requestVehiclePhoto({ action: 'sign', thumbnail: true, ids: batch.map(([, row]) => row.id) }).catch(() => null)
    if (signed) batch.forEach(([id, row]) => { if (signed.urls[row.id]) urls[id] = signed.urls[row.id] })
  }
  return urls
}
