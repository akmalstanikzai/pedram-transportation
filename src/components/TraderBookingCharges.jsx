import { X } from 'lucide-react'
import { currencies } from '../lib/cashbook'
import { bookingExpenseKeys, managedChargeLabel, managedBookingTotals } from '../lib/managedBookings'
import { reportMoney } from '../lib/financialReports'

export default function TraderBookingCharges({charges, setCharges, language}) {
  const t = (en,fa) => language === 'fa' ? fa : en
  const groups = [
    ['pedram', t('Trader owes Pedram','قابل پرداخت به پدرام'), t('Saving a new expense records Money Out.','مصرف جدید با ثبت بار نامه در پول رفت روزنامچه درج می‌شود.')],
    ['driver', t('Trader pays driver','تاجر به راننده می‌پردازد'), t('Shown in booking details only.','فقط در تفصیلات بار نامه درج می‌شود.')],
  ]
  const totals = managedBookingTotals(charges.filter(row=>row.payer==='pedram'))
  return <div className="wide managed-charge-form">
    {groups.map(([payer,title,hint])=>{
      const selected=charges.filter(row=>row.payer===payer)
      const matches=(row,key)=>row.payer===payer && row.key===key
      const update=(key,patch)=>setCharges(rows=>rows.map(row=>matches(row,key)?{...row,...patch}:row))
      return <fieldset key={payer} className="booking-charge-group" data-payer={payer}>
        <legend>{title}</legend>
        <label><span>{t('Add expense','افزودن مصرف')}</span>
          <select aria-label={title} value="" onChange={event=>{
            const key=event.target.value
            if (key) setCharges(rows=>rows.some(row=>matches(row,key)) ? rows : [...rows,{payer,key,amount:'',currency:'AFN'}])
          }}>
            <option value="">{t('Choose an expense','انتخاب مصرف')}</option>
            {bookingExpenseKeys.map(key=><option key={key} value={key} disabled={selected.some(row=>row.key===key)}>{managedChargeLabel({key},language)}</option>)}
          </select>
        </label>
        <small>{hint}</small>
        {selected.map(row=>{
          const label=managedChargeLabel({key:row.key},language)
          const locked=!!row.has_receipt
          return <div key={row.key} className="booking-selected-charge">
            <label><span>{label}</span><input aria-label={label+' · '+t('Amount','مبلغ')} required disabled={locked} type="number" inputMode="decimal" dir="ltr" min="0.01" max="999999999999.99" step="0.01"
              value={row.amount} onChange={e=>update(row.key,{amount:e.target.value})}/></label>
            <label><span>{t('Currency','واحد پول')}</span><select dir="ltr" disabled={locked} value={row.currency}
              onChange={e=>update(row.key,{currency:e.target.value})}>{currencies.map(unit=><option key={unit}>{unit}</option>)}</select></label>
            {!locked && <button type="button" className="record-icon-button" aria-label={t('Remove','حذف')+' '+label}
              onClick={()=>setCharges(rows=>rows.filter(item=>!matches(item,row.key)))}><X size={15}/></button>}
            {row.key==='road_other' && <label className="wide"><span>{t('Details','تفصیلات')}</span><input disabled={locked} maxLength={200} value={row.description??''} onChange={e=>update(row.key,{description:e.target.value})}/></label>}
            {row.id && payer==='pedram' && <small className="wide">{row.paid_on ? t('Cashbook receipt','رسید روزنامچه')+' #'+row.receipt_number : t('No active expense receipt','بدون رسید فعال مصرف')}</small>}
          </div>
        })}
      </fieldset>
    })}
    {totals.length>0 && <div className="managed-form-totals"><strong>{t('Owed to Pedram','قابل پرداخت به پدرام')}</strong>
      {totals.map(({currency,charged})=><bdi key={currency}>{reportMoney(Math.round(charged*100),currency)}</bdi>)}
    </div>}
  </div>
}
