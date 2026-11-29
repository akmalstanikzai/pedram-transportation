import { uploadDocument, documentUrls } from './documentStorage'
import { supabase } from './supabase'
import { rpc } from './operations'

const mime={pdf:'application/pdf',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'}

export async function uploadBranchManagerFile(branchId,type,file){
  const ext=file.name.split('.').pop()?.toLowerCase()
  if(!mime[ext]||type==='photo'&&ext==='pdf'||file.size>5242880||file.size<=0)throw new Error('Use a JPG, PNG, WebP or PDF file up to 5 MB. Photos must be images.')
  const id=crypto.randomUUID()
  const path=await rpc('reserve_branch_manager_file',{p_id:id,p_branch:branchId,p_type:type,p_name:file.name,p_mime:mime[ext],p_size:file.size})
  await uploadDocument('branch-manager-files', path, file)
}

export async function loadBranchManagerFiles(){
  const {data,error}=await supabase.from('branch_manager_files').select('branch_id,document_type,file_name,storage_path,r2_copied,created_at').eq('state','ready').order('created_at',{ascending:false})
  if(error)throw error
  const latest=new Map()
  for(const row of data||[]){const key=`${row.branch_id}:${row.document_type}`;if(!latest.has(key))latest.set(key,row)}
  const files=[...latest.values()]
  if(!files.length)return {}
  const signed=await documentUrls('branch-manager-files',files,3600)
  return Object.fromEntries(files.map(row=>[row.branch_id+':'+row.document_type,{...row,url:signed.get(row.storage_path)}]))
}
