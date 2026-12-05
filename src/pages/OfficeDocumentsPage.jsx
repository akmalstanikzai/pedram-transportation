import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight, Eye, FileText, RefreshCw, Trash2, Upload } from 'lucide-react'
import { Modal } from '../components/RecordTools'
import { documentAction, documentUrl, uploadDocument } from '../lib/documentStorage'
import { explain, rpc } from '../lib/operations'
import { supabase } from '../lib/supabase'
import './OfficeDocumentsPage.css'

const bucket = 'office-documents'
const types = {pdf:'application/pdf', jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp'}

export default function OfficeDocumentsPage({ language, profile, onBack }) {
  const t = (en,fa) => language==='fa' ? fa : en
  const branch = profile.role==='president' ? null : profile.branch_id
  const eligible = profile.role==='president' || !!branch
  const [rows,setRows] = useState([])
  const [loading,setLoading] = useState(true)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [removing,setRemoving] = useState(null)
  const requests = useRef(new Map())

  const load = useCallback(async () => {
    if (!eligible) { setLoading(false); return }
    const {data,error} = await supabase.from('office_documents')
      .select('id,slot,file_name,state,storage_path,r2_copied').order('slot')
    if (error) throw error
    setRows(data)
    setLoading(false)
  },[eligible])

  useEffect(() => {
    void Promise.resolve().then(load).catch(() => {
      setError(language==='fa' ? 'اسناد بارگیری نشد. دوباره کوشش کنید.' : 'Documents could not load. Try again.')
    })
  },[load,language])

  async function act(action) {
    setBusy(true)
    setError('')
    try { await action() }
    catch (error) {
      setError(error.message==='OFFICE_SLOT_OCCUPIED'
        ? t('This slot already has a file. Refresh the list or remove the file first.','در این خانه سندی موجود است. فهرست را تازه کنید یا ابتدا سند را حذف کنید.')
        : explain(error,language))
      await load().catch(()=>{})
    } finally { setBusy(false) }
  }

  async function upload(slot,file,row) {
    const mime = types[file.name.split('.').pop()?.toLowerCase()]
    if (!mime || !file.size || file.size>5242880) throw new Error('INVALID_FILE')
    const previous = requests.current.get(slot)
    const id = row?.id || (previous?.name===file.name && previous?.size===file.size ? previous.id : crypto.randomUUID())
    requests.current.set(slot,{id,name:file.name,size:file.size})
    const path = await rpc('reserve_office_document',{
      p_id:id,p_branch:branch,p_slot:slot,p_name:file.name,p_mime:mime,p_size:file.size,
    })
    await uploadDocument(bucket,path,file)
    requests.current.delete(slot)
    await load()
  }

  function view(row) {
    const tab = window.open('','_blank')
    if (!tab) { setError(t('Allow pop-ups to view the document.','برای دیدن سند اجازهٔ باز شدن پنجره را بدهید.')); return }
    tab.opener = null
    void act(async () => {
      try { tab.location.replace(await documentUrl(bucket,row)) }
      catch (error) { tab.close(); throw error }
    })
  }

  async function remove() {
    await rpc('remove_office_document',{p_id:removing.id})
    await documentAction('delete',bucket,removing.storage_path)
    requests.current.delete(removing.slot)
    setRemoving(null)
    await load()
  }

  return <section className="office-documents">
    <button type="button" className="module-back" onClick={onBack}><ChevronRight size={16}/>{t('Back','بازگشت')}</button>
    <header><FileText size={24} aria-hidden="true"/><h1>{branch ? t('Branch documents','اسناد شعبه') : t('Head office documents','اسناد دفتر مرکزی')}</h1></header>
    <p>{t('PDF, JPG, PNG or WebP · Up to 5 MB per file','PDF، JPG، PNG یا WebP · هر فایل تا ۵ مگابایت')}</p>
    {error && <p className="registry-notice error" role="alert">{error}</p>}
    {!eligible ? <p>{t('Your account needs an assigned branch.','برای حساب شما باید شعبه تعیین شود.')}</p> :
      loading ? (error
        ? <button type="button" className="registry-secondary" disabled={busy} onClick={()=>act(load)}><RefreshCw size={16}/>{t('Refresh','تازه‌سازی')}</button>
        : <p role="status">{t('Loading documents…','اسناد در حال بارگیری است…')}</p>) :
      <ol className="office-documents-grid" aria-busy={busy}>
        {[1,2,3,4].map(slot=>{
          const row = rows.find(item=>item.slot===slot)
          return <li key={slot}>
            <div><strong>{t('Document','سند')} {slot.toLocaleString(language==='fa'?'fa-AF':'en')}</strong>
              {row && <bdi className="office-filename">{row.file_name}</bdi>}
              {row?.state==='pending' && <small>{t('Upload incomplete','آپلود ناتکمیل')}</small>}
            </div>
            <div className="office-document-actions">
              {row?.state==='ready' && <button type="button" className="registry-secondary" disabled={busy} onClick={()=>view(row)}><Eye size={16}/>{t('View','دیدن')}</button>}
              {(!row || row.state==='pending') && <label className="registry-secondary office-upload">
                <Upload size={16}/>{row ? t('Retry','کوشش دوباره') : t('Upload','آپلود')}
                <input type="file" aria-label={t('Upload document','آپلود سند')+' '+slot} accept=".pdf,.jpg,.jpeg,.png,.webp"
                  disabled={busy} onChange={event=>{
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (file) void act(()=>upload(slot,file,row))
                  }}/>
              </label>}
              {row && <button type="button" className="record-icon-button" disabled={busy} onClick={()=>setRemoving(row)} aria-label={t('Remove document','حذف سند')+' '+slot}><Trash2 size={17}/></button>}
            </div>
          </li>
        })}
      </ol>}
    {removing && <Modal title={t('Remove document?','سند حذف شود؟')} busy={busy} onClose={()=>setRemoving(null)}>
      <div className="record-modal-body"><p><bdi>{removing.file_name}</bdi></p>
        {error && <p role="alert" className="registry-notice error">{error}</p>}
        <button type="button" className="registry-primary" disabled={busy} onClick={()=>act(remove)}>{t('Remove','حذف')}</button>
      </div>
    </Modal>}
  </section>
}
