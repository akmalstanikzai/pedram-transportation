import { X } from 'lucide-react'
import { currencies } from '../lib/cashbook'
import { borderChargeKeys, roadChargeKeys, managedChargeLabel, managedBookingTotals } from '../lib/managedBookings'
import { reportMoney } from '../lib/financialReports'

export default function TraderBookingCharges({charges, setCharges, language}) {
  const t = (en,fa) => language === 'fa' ? fa : en
  const groups = [
    [t('Trader owes Pedram','تاجر به پدرام می‌پردازد'), borderChargeKeys],
    [t('Trader pays driver','تاجر به راننده می‌پردازد'), roadChargeKeys],
  ]
  const update = (key, patch) => setCharges(rows=>rows.map(row=>row.key===key ? {...row,...patch} : row))
  const totals = managedBookingTotals(charges.filter(row=>borderChargeKeys.includes(row.key)))
  return <div className="wide managed-charge-form">
    <label><span>{t('Add a charge','انتخاب مصرف')}</span>
      <select value="" onChange={event=>{
        const key=event.target.value
        if (key) setCharges(rows=>[...rows,{key,amount:'',currency:'AFN'}])
      }}>
        <option value="">{t('Choose a charge','انتخاب کنید')}</option>
        {groups.map(([title,keys])=><optgroup label={title} key={title}>{keys.map(key=>
          <option key={key} value={key} disabled={charges.some(row=>row.key===key)}>{managedChargeLabel({key},language)}</option>
        )}</optgroup>)}
      </select>
    </label>
    {groups.map(([title,keys])=>{
      const selected=charges.filter(row=>keys.includes(row.key))
      return selected.length>0 && <fieldset key={title} className="booking-charge-group">
        <legend>{title}</legend>
        {selected.map(row=>{
          const label=managedChargeLabel(row,language)
          return <div key={row.key} className="booking-selected-charge">
            <label><span>{label}</span><input aria-label={label+' · '+t('Amount','مبلغ')} required type="number" inputMode="decimal" dir="ltr" min="0.01" max="999999999999.99" step="0.01"
              value={row.amount} onChange={e=>update(row.key,{amount:e.target.value})}/></label>
            <label><span>{t('Currency','واحد پول')}</span><select dir="ltr" value={row.currency}
              onChange={e=>update(row.key,{currency:e.target.value})}>{currencies.map(unit=><option key={unit}>{unit}</option>)}</select></label>
            <button type="button" className="record-icon-button" aria-label={t('Remove','حذف')+' '+label}
              onClick={()=>setCharges(rows=>rows.filter(item=>item.key!==row.key))}><X size={15}/></button>
            {row.key==='road_other' && <label className="wide"><span>{t('Details','تفصیلات')}</span><input maxLength={200} value={row.description??''} onChange={e=>update(row.key,{description:e.target.value})}/></label>}
          </div>
        })}
      </fieldset>
    })}
    {totals.length>0 && <div className="managed-form-totals"><strong>{t('Owed to Pedram','بدهی به پدرام')}</strong>
      {totals.map(({currency,charged})=><bdi key={currency}>{reportMoney(Math.round(charged*100),currency)}</bdi>)}
    </div>}
  </div>
}
