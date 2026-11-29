import { supabase } from './supabase'

export const documentBuckets = ['fleet-documents', 'employee-files', 'branch-manager-files', 'customs-agent-files']

async function invoke(name, options) {
  const { data, error } = await supabase.functions.invoke(name, options)
  if (!error) return data
  const detail = await error.context?.json?.().catch(() => null)
  throw new Error(detail?.error || 'DOCUMENT_STORAGE_ERROR')
}

export async function uploadDocument(bucket, path, file) {
  const query = new URLSearchParams({ bucket, path })
  await invoke(`document-storage?${query}`, {
    body: await file.arrayBuffer(),
    headers: { 'Content-Type': 'application/octet-stream' },
  })
}

export async function documentAction(action, bucket, path) {
  return invoke('document-storage', { body: { action, bucket, path } })
}

export async function processNextDocument(action, bucket, after) {
  return invoke('document-storage', { body: { action, bucket, after } })
}

export async function documentUrls(bucket, rows, seconds = 120) {
  const urls = new Map()
  for (const copied of [false, true]) {
    const group = rows.filter(row => !!row.r2_copied === copied)
    for (let offset = 0; offset < group.length; offset += 100) {
      const paths = group.slice(offset, offset + 100).map(row => row.storage_path)
      if (copied) {
        const result = await invoke('document-storage', { body: { action: 'sign', bucket, paths, thumbnail: seconds > 120 } })
        for (const [path, url] of Object.entries(result.urls)) urls.set(path, url)
      } else {
        const { data, error } = await supabase.storage.from(bucket).createSignedUrls(paths, seconds)
        if (error) throw error
        data.forEach((row, index) => urls.set(paths[index], row.signedUrl))
      }
    }
  }
  return urls
}

export async function documentUrl(bucket, row) {
  const url = (await documentUrls(bucket, [row])).get(row.storage_path)
  if (!url) throw new Error('ACCESS_DENIED')
  return url
}
