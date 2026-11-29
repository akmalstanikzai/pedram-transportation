import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarDays, Check, Download, Eye, RefreshCw, Trash2, Upload } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { rpc, explain } from '../lib/operations'
import { kabulToday } from '../lib/cashbook'
import { IconButton, Modal } from './RecordTools'
import SolarHijriDateInput from './SolarHijriDateInput'
import { formatSolarHijri } from '../lib/solarHijri'
import { requestVehiclePhoto, uploadVehiclePhoto } from '../lib/fleetPhotos'

const types={vehicle:[['profile_photo','Profile photo','عکس پروفایل'],['photos','Photos','عکس‌ها'],['permit','Road permit','جواز سیر'],['card','Card','کارت'],['booklet','Booklet','کتابچه'],['other','Other','سایر'],['international','International certificate','سرتفیکت بین المللی']],owner:[['profile_photo','Person Photo','عکس شخص'],['identity','Tazkira / CNIC','تذکره']],driver:[['profile_photo','Photo of Driver','عکس راننده'],['identity','Tazkira / CNIC','تذکره'],['passport','Passport','پاسپورت'],['licence','Licence','لایسنس'],['health','Health card','کارت صحت'],['other','Other Document','اسناد دیگر'],['contract','Contract','قرارداد']]}
const mimes={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',heic:'image/heic',heif:'image/heif',tif:'image/tiff',tiff:'image/tiff'}
export default function DocumentsPanel({kind,parentId,language,archived=false,onChanged}){
 const t=(en,fa)=>language==='fa'?fa:en
 const [rows,setRows]=useState([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[category,setCategory]=useState(types[kind][0][0]),[expires,setExpires]=useState(''),[pendingDelete,setPendingDelete]=useState(null),[editExpiry,setEditExpiry]=useState(null),[expiryValue,setExpiryValue]=useState(''),[files,setFiles]=useState([])
 const uploadIds=useRef(new WeakMap())
 const load=useCallback(async()=>{const {data,error}=await supabase.from('vehicle_documents').select('*').eq(`${kind}_id`,parentId).order('created_at');if(error)throw error;setRows(data||[])},[kind,parentId])
 useEffect(()=>{void Promise.resolve().then(load).catch(e=>setError(explain(e,language)))},[load,language])
 async function act(fn){setBusy(true);setError('');try{await fn();await load();await onChanged?.()}catch(e){setError(explain(e,language))}finally{setBusy(false)}}
 async function upload(file,resume){
  const ext=file.name.split('.').pop().toLowerCase(),mime=mimes[ext]
  const type=resume?.document_type||category
  if(!mime||file.size<=0||file.size>5242880||(type==='profile_photo'&&!['image/png','image/jpeg','image/webp'].includes(mime)))throw new Error('INVALID_FILE')
  if(resume&&(resume.file_name!==file.name||resume.file_size!==file.size||resume.mime_type!==mime))throw new Error('INVALID_FILE')
  const expiry=resume ? resume.expires_on : expires||null
  if(kind==='vehicle'&&type==='profile_photo'&&(!resume||resume.storage_provider==='r2')) {
   return uploadVehiclePhoto(parentId,file,{id:resume?.id,expires:expiry})
  }
  const id=resume?.id||uploadIds.current.get(file)||crypto.randomUUID()
  uploadIds.current.set(file,id)
  const path=await rpc('reserve_fleet_document',{p_id:id,p_kind:kind,p_parent:parentId,p_type:type,p_name:file.name,p_mime:mime,p_size:file.size,p_expires:expiry})
  // If the upload committed but its response was lost, completion can recover it.
  try{await rpc('complete_fleet_document',{p_id:id});return}catch{/* A pending upload still needs its file. */}
  const {error}=await supabase.storage.from('fleet-documents').upload(path,file,{contentType:mime,upsert:false})
  if(error){try{await rpc('complete_fleet_document',{p_id:id});return}catch{throw error}}
  await rpc('complete_fleet_document',{p_id:id})
 }
 async function send(){await act(async()=>{const batch=[...files];for(let i=0;i<batch.length;i++){const file=batch[i];try{const pending=rows.find(r=>r.state==='pending'&&r.file_name===file.name&&r.file_size===file.size&&r.document_type===category);await upload(file,pending)}catch(e){setFiles(batch.slice(i));await load();throw e}}setFiles([])})}
 async function open(row,download){await act(async()=>{
  const isR2=row.storage_provider==='r2'
  const bucket=supabase.storage.from('fleet-documents')
  const a=document.createElement('a')
  if(download){
   const {data,error}=isR2?{data:await requestVehiclePhoto({action:'download',id:row.id})}:await bucket.download(row.storage_path)
   if(error)throw error
   const url=URL.createObjectURL(data)
   a.href=url;a.download=row.file_name
   setTimeout(()=>URL.revokeObjectURL(url),30000)
  }else{
   const {data,error}=isR2?{data:await requestVehiclePhoto({action:'sign',ids:[row.id]})}:await bucket.createSignedUrl(row.storage_path,120)
   if(error)throw error
   const url=isR2?data.urls[row.id]:data.signedUrl
   if(!url)throw new Error('ACCESS_DENIED')
   a.href=url;a.target='_blank';a.rel='noopener noreferrer'
  }
  document.body.appendChild(a);a.click();a.remove()
 })}
 async function remove(row){
  if(row.storage_provider==='r2')return requestVehiclePhoto({action:'delete',id:row.id})
  await rpc('remove_fleet_document',{p_id:row.id,p_finish:false})
  const {error}=await supabase.storage.from('fleet-documents').remove([row.storage_path])
  if(error)throw error
  await rpc('remove_fleet_document',{p_id:row.id,p_finish:true})
 }
 function finish(row){
  return row.storage_provider==='r2'?requestVehiclePhoto({action:'finish',id:row.id}):rpc('complete_fleet_document',{p_id:row.id})
 }
 return <section className="documents-panel"><h3><Upload size={20}/>{t('Documents','اسناد')}</h3>{error&&<p className="registry-notice error" role="alert">{error}</p>}
 {!archived&&<div className="document-upload"><label><span>{t('Type','نوع')}</span><select value={category} onChange={e=>{setCategory(e.target.value);setFiles([])}} disabled={busy}>{types[kind].map(([id,en,fa])=><option key={id} value={id}>{t(en,fa)}</option>)}</select></label><label><span>{t('Expiry (optional)','تاریخ ختم (اختیاری)')}</span><SolarHijriDateInput language={language} value={expires} onChange={setExpires} disabled={busy} ariaLabel={t('Expiry (optional)','تاریخ ختم (اختیاری)')}/></label><label><span>{category==='profile_photo'?t('Photo · up to 5 MB','عکس · تا 5 MB'):t('Files · up to 5 MB each','فایل‌ها · هر فایل تا 5 MB')}</span><input type="file" multiple={category!=='profile_photo'} accept={category==='profile_photo'?'.png,.jpg,.jpeg,.webp':'.pdf,.png,.jpg,.jpeg,.webp,.heic,.heif,.tif,.tiff'} disabled={busy} onChange={e=>setFiles(Array.from(e.target.files||[]))}/></label><button type="button" className="registry-primary" disabled={busy||!files.length} onClick={send}><Upload size={18}/>{t('Upload','آپلود')}</button></div>}
 <p className="booking-help">{t('If an upload stops, use Retry with the same file, or Finish if the file already uploaded.','اگر آپلود متوقف شد، با همان فایل دوباره کوشش کنید یا اگر فایل آپلود شده است، تکمیل را بزنید.')}</p>
 {!rows.length&&<p>{t('No documents yet.','هنوز سندی ثبت نشده است.')}</p>}
 {rows.map(row=>{const label=types[kind].find(([id])=>id===row.document_type);return <article className="document-row" key={row.id}><div><strong>{row.file_name}</strong><small>{label?t(label[1],label[2]):row.document_type} · {row.file_size?`${(row.file_size/1024).toFixed(0)} KB`:''}</small>{row.expires_on&&<small className={row.expires_on<kabulToday()?'document-expired':''}>{t('Expiry','تاریخ ختم')}: {formatSolarHijri(row.expires_on)}{row.expires_on<kabulToday()?` · ${t('Expired','منقضی')}`:''}</small>}<small>{row.state==='pending'?t('Upload incomplete','آپلود ناتکمیل'):row.state==='deleting'?t('Deletion incomplete','حذف ناتکمیل'):''}</small></div><div className="record-tools">{row.state==='ready'?<><IconButton icon={Eye} label={t('View','دیدن')} disabled={busy} onClick={()=>open(row,false)}/><IconButton icon={Download} label={t('Download','دانلود')} disabled={busy} onClick={()=>open(row,true)}/><IconButton icon={CalendarDays} label={t('Change expiry','تغییر تاریخ ختم')} disabled={busy} onClick={()=>{setEditExpiry(row);setExpiryValue(row.expires_on||'')}}/></>:row.state==='pending'&&<><IconButton icon={Check} label={t('Finish upload','تکمیل آپلود')} disabled={busy} onClick={()=>act(()=>finish(row))}/><label className="document-retry" title={t('Retry same file','آپلود مجدد همان فایل')}><RefreshCw size={18}/><input type="file" aria-label={t('Retry same file','آپلود مجدد همان فایل')} disabled={busy} onChange={e=>{if(e.target.files?.[0])void act(()=>upload(e.target.files[0],row))}}/></label></>}<IconButton icon={Trash2} label={t('Delete document permanently','حذف دایمی سند')} disabled={busy} onClick={()=>setPendingDelete(row)}/></div></article>})}
 {pendingDelete&&<Modal title={t('Delete document','حذف سند')} onClose={()=>setPendingDelete(null)} busy={busy}><div className="record-modal-body"><p>{t('Permanently delete this file? This cannot be undone.','این فایل برای همیشه حذف شود؟ قابل بازیابی نیست.')}</p><p>{pendingDelete.file_name}</p>{error&&<p role="alert" className="registry-notice error">{error}</p>}<button type="button" className="registry-primary" disabled={busy} onClick={()=>act(async()=>{await remove(pendingDelete);setPendingDelete(null)})}>{t('Delete permanently','حذف دایمی')}</button></div></Modal>}
 {editExpiry&&<Modal title={t('Document expiry','تاریخ ختم سند')} onClose={()=>setEditExpiry(null)} busy={busy}><form className="registry-form" onSubmit={e=>{e.preventDefault();void act(async()=>{await rpc('set_fleet_document_expiry',{p_id:editExpiry.id,p_expires:expiryValue||null});setEditExpiry(null)})}}><label><span>{t('Expiry date (blank = no expiry)','تاریخ ختم (خالی = بدون تاریخ ختم)')}</span><SolarHijriDateInput language={language} value={expiryValue} onChange={setExpiryValue} ariaLabel={t('Expiry date','تاریخ ختم')}/></label>{error&&<p className="wide registry-notice error" role="alert">{error}</p>}<button className="registry-primary" disabled={busy}>{t('Save','ثبت')}</button></form></Modal>}
 </section>
}
