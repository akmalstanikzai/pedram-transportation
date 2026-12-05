import { useEffect, useState } from 'react'
import { Stamp } from 'lucide-react'
import CompactTable from '../components/CompactTable'
import Icon from '../components/Icon'
import { explain, rpc } from '../lib/operations'
import { formatSolarHijri } from '../lib/solarHijri'

export default function BranchCustomsPage({ language, onBack }) {
  const t = (en,fa) => language==='fa' ? fa : en
  const [result,setResult] = useState(null)
  const [revision,setRevision] = useState(0)
  useEffect(()=>{
    let active=true
    rpc('branch_customs_records',{}).then(rows=>{ if (active) setResult({rows}) })
      .catch(error=>{ if (active) setResult({error}) })
    return ()=>{ active=false }
  },[revision])
  const types = {
    charge:t('Booking charge','مصرف بار نامه'), fee:t('Agent fee','حق‌الزحمه کمیشن کار'),
    out:t('Money Out','پول رفت'), in:t('Money In','پول آمد'),
  }
  return <section className="registry-page customs-page">
    <div className="booking-page-header customs-page-heading">
      <div className="customs-title">
        <button type="button" className="module-back" onClick={onBack}><Icon name="back" size={16}/>{t('Back','بازگشت')}</button>
        <Stamp size={22} aria-hidden="true"/><h1>{t('Branch customs','گمرک شعبه')}</h1>
      </div>
      <button type="button" className="registry-secondary" disabled={!result} onClick={()=>{setResult(null);setRevision(value=>value+1)}}>
        {t('Refresh','تازه‌سازی')}
      </button>
    </div>
    {!result ? <p role="status">{t('Loading…','در حال بارگیری…')}</p> :
      result.error ? <p role="alert" className="registry-notice error">{explain(result.error,language)}</p> :
      <CompactTable label={t('Customs records','سوابق گمرک')} columns={[
        {label:t('Date / booking','تاریخ / بار نامه'),width:'25%'},
        {label:t('Details','تفصیلات')}, {label:t('Amount','مبلغ'),width:'26%'},
      ]}>
        {result.rows.length ? result.rows.map(row=><tr key={row.kind+row.id}>
          <th scope="row"><bdi>{formatSolarHijri(row.date)}</bdi>{row.booking_number && <small><bdi>#{row.booking_number}</bdi></small>}</th>
          <td>{row.description}<small>{types[row.kind]}{row.receipt ? ' · #'+row.receipt : ''}</small></td>
          <td><bdi>{Number(row.amount).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})} {row.currency}</bdi></td>
        </tr>) : <tr><td colSpan={3}>{t('No customs records for this branch.','برای این شعبه سابقهٔ گمرکی ثبت نشده است.')}</td></tr>}
      </CompactTable>}
  </section>
}
