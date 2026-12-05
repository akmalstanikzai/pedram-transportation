import { useEffect, useRef, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, Building2, ChevronRight, ClipboardList, HandCoins, Receipt, Truck, Wallet } from 'lucide-react'
import { allRows, currencies, kabulToday, payees, payeeTitleDari } from '../lib/cashbook'
import { formatSolarHijri, solarHijriToISODate, solarHijriToday } from '../lib/solarHijri'
import { rpc } from '../lib/operations'
import { supabase } from '../lib/supabase'
import { payrollMonthLabel } from '../lib/payroll'
import { cashbookRecordLink, followRecordLink, recordLink, recordQuery, recordReturnRoute, withRecordReturn } from '../lib/recordRoutes'
import SolarHijriDateInput from '../components/SolarHijriDateInput'
import { Modal } from '../components/RecordTools'
import Icon from '../components/Icon'
import './CompanyPages.css'

const categories = {
  food:['Food','خوراک'], electricity:['Electricity','بل برق'], rent:['Office rent','کرایه دفتر'],
  fuel:['Fuel','تیل'], maintenance:['Maintenance','ترمیم و نگهداری'], internet:['Internet and phone','انترنت و تلفن'],
  supplies:['Office supplies','لوازم دفتر'], labour:['Labour','کاریگر'], other:['Other','سایر'], salary:['Salary','معاش'],
  shipment:['Shipment costs','مصارف محموله'],
}
const amounts = {
  cash:['Cash balance','بیلانس'], incoming:['Money in','آمد'], outgoing:['Money out','رفت'],
  trader:['Traders owe','طلب از تاجران'], driver:['Driver commissions due','کمیسیون رانندگان'],
  customs:['Customs fees due','مبلغ قابل پرداخت به کمیشن‌کاران'], payroll:['Remaining payroll','معاش باقی‌مانده'],
  bills:['Outstanding bills','بل‌های پرداخت‌نشده'], expenses:['Total expenses paid','مجموع مصارف پرداخت‌شده'],
  foreignFreight:['Foreign freight paid','کرایه پرداخت‌شده موتر خارجی'], traderOut:['Paid to traders','پرداخت به تاجران'],
}
const operations = [
  ['waiting','Waiting to start','منتظر حرکت','bookings',{status:'confirmed'}],
  ['road','On the road','در راه','bookings',{status:'in_transit'}],
  ['delivery','Awaiting delivery confirmation','تحویل‌های منتظر تأیید','bookings',{attention:'deliveries'}],
  ['drivers','Active drivers','رانندگان فعال','vehicles',{drivers:1}],
  ['availableDrivers','Drivers available today','رانندگان آماده امروز','availability',{drivers:1}],
  ['availableVehicles','Vehicles available today','وسایط آماده امروز','availability'],
]
const money = value => Number(value).toLocaleString('en-US', {minimumFractionDigits:2,maximumFractionDigits:2})

function useCompanyData(name,args,revision=0) {
  const request = JSON.stringify(args)
  const [result,setResult] = useState(null)
  useEffect(()=>{
    let active = true
    rpc(name,JSON.parse(request)).then(data=>{
      if(active) setResult({request,revision,data})
    }).catch(()=>{
      if(active) setResult({request,revision,error:true})
    })
    return ()=>{active = false}
  },[name,request,revision])
  return result?.request===request && result.revision===revision ? result : null
}

function RecordLink({href,returnTo,className,children}) {
  return <a className={className} href={withRecordReturn(href,returnTo)} onClick={event=>followRecordLink(event,returnTo)}>{children}</a>
}

function Details({metric,scope,branch,t,currency,start,language,branchName,onClose,origin,initialPage}) {
  const [page,setPage] = useState(initialPage)
  const [revision,retry] = useState(0)
  const result = useCompanyData('company_financial_details',{
    p_metric:metric,p_all:scope==='all',p_branch:branch,p_currency:currency,p_start:start,p_offset:page*20,
  },revision)
  const payout = metric==='foreignFreight' || metric==='traderOut'
  const returnTo = origin+'&detail='+metric+(page ? '&page='+page : '')
  function link(row) {
    if (metric==='trader') return recordLink('traders',{trader:row.id,currency,account:scope==='all' ? null : scope})
    if (metric==='driver') return recordLink('bookings',{booking:row.id})
    if (metric==='payroll') return recordLink('employees',{payroll:1,row:row.id,year:row.year,month:row.month})
    if (metric==='customs') return recordLink('customs',{agent:row.related_id,fee:row.id})
    return cashbookRecordLink(row,currency)
  }
  return <Modal title={t(...amounts[metric])+' · '+currency} onClose={onClose} className="company-details-modal">
    <div className="company-details-body">
      {!result && <p role="status">{t('Loading…','در حال بارگیری…')}</p>}
      {result?.error && <p role="alert">{t('Could not load details.','جزئیات بارگیری نشد.')} <button onClick={()=>retry(i=>i+1)}>{t('Retry','تلاش دوباره')}</button></p>}
      {metric==='traderOut' && <p>{t('Includes recorded refunds to traders.','بازپرداخت‌های ثبت‌شده به تاجران نیز شامل است.')}</p>}
      {result?.data?.length===0 && <p>{t('No matching records.','معامله مطابق یافت نشد.')}</p>}
      {result?.data?.slice(0,20).map(row=>{
        const meta = [
          row.year && payrollMonthLabel(row.year,row.month,language),
          row.date && formatSolarHijri(row.date), row.number && '#'+row.number,
          row.direction && branchName(row.branch_id),
        ].filter(Boolean).join(' · ')
        const name = row.label || (row.direction==='opening' ? t('Opening balance','موجودی قبلی') : t('Cashbook activity','گردش روزنامچه'))
        return <RecordLink className="company-record" key={row.id} href={link(row)} returnTo={returnTo}>
          <span><strong>{name}</strong>{meta && <small>{meta}</small>}</span>
          <bdi dir="ltr">{((metric==='cash' && row.direction==='out') || (payout && row.direction==='in')) ? '−' : ''}{money(row.amount)}</bdi><ChevronRight size={16} aria-hidden="true"/>
        </RecordLink>
      })}
      {(page>0 || result?.data?.length>20) && <div className="company-pagination">
        <button className="registry-secondary" disabled={!page} onClick={()=>setPage(n=>n-1)}>{t('Previous','قبلی')}</button>
        <button className="registry-secondary" disabled={!(result?.data?.length>20)} onClick={()=>setPage(n=>n+1)}>{t('Next','بعدی')}</button>
      </div>}
    </div>
  </Modal>
}

function SummaryGroup({title,icon:GroupIcon,tone,children}) {
  return <section className="company-block" data-tone={tone}>
    <h2><span className="company-group-icon"><GroupIcon size={17} aria-hidden="true"/></span>{title}</h2>
    <ul>{children}</ul>
  </section>
}

function SummaryRow({label,value,href,onClick,returnTo}) {
  const content = <><span>{label}</span><bdi dir="ltr">{value}</bdi>{(href||onClick) && <ChevronRight size={14} aria-hidden="true"/>}</>
  return <li>{href ? <RecordLink href={href} returnTo={returnTo}>{content}</RecordLink> : onClick ? <button type="button" onClick={onClick}>{content}</button> : <div>{content}</div>}</li>
}

export default function CompanyPages({language,profile,onBack}) {
  const t = (en,fa) => language==='fa' ? fa : en
  const destination = recordQuery()
  const president = profile.role==='president'
  const legacyLink = window.location.hash.split('?')[0]==='#/expenses'
  const legacyBills = destination.has('bills')
  const totalsHistory = !legacyBills && destination.get('view')==='history'
  const officeView = !legacyBills && !totalsHistory && (legacyLink || ['office','payees'].includes(destination.get('view')))
  const historyView = legacyBills || officeView || totalsHistory
  const defaultScope = president ? destination.get('account') || 'all' : profile.branch_id
  const [scope,setScope] = useState(defaultScope)
  const [period,setPeriod] = useState(()=>['today','month','all'].includes(destination.get('period'))
    ? destination.get('period') : historyView ? 'all' : 'month')
  const [currency,setCurrency] = useState(()=>currencies.includes(destination.get('currency'))
    ? destination.get('currency') : historyView ? '' : 'AFN')
  const [branches,setBranches] = useState([])
  const [tab,setTab] = useState(()=>!historyView && destination.get('tab')==='operations' ? 'operations' : 'money')
  const restoredMetric = destination.get('detail')
  const [detail,setDetail] = useState(()=>!historyView && tab==='money' && Object.hasOwn(amounts,restoredMetric) &&
    restoredMetric!=='bills' && restoredMetric!=='expenses' ? {metric:restoredMetric,page:Math.max(0,parseInt(destination.get('page'),10)||0)} : null)
  const [revision,refresh] = useState(0)
  const today = kabulToday()
  const {year,month} = solarHijriToday()
  const start = period==='today' ? today : period==='month' ? solarHijriToISODate(year,month,1) : '0001-01-01'
  const all = scope==='all'
  const branch = all || scope==='admin' ? null : scope ?? null
  const args = {p_all:all,p_branch:branch,p_start:start}
  const result = useCompanyData(historyView ? 'company_expenses' : 'company_overview',historyView ? {...args,p_end:today} : args,revision)
  const data = result?.data
  const branchName = id => branches?.find(row=>row.id===id)?.name ?? (id ? t('Branch','شعبه') : t('Head office','دفتر مرکزی'))
  const branchOptions = branches?.filter(row=>!row.archived_at).map(row=><option key={row.id} value={row.id}>{row.name}</option>)
  const currencyRow = data?.money?.find(row=>row.currency===currency)
  useEffect(()=>{
    let active = true
    if (president) allRows(supabase,'branches','id,name,archived_at').then(rows=>{
      if(active) setBranches(rows)
    }).catch(()=>{if(active)setBranches(null)})
    return ()=>{active = false}
  },[president])

  function recordSaved(account,selectedCurrency,date) {
    setScope(current=>current==='all' ? current : account)
    if (currency && currency!==selectedCurrency) setCurrency(selectedCurrency)
    if (date<start) setPeriod('all')
    refresh(n=>n+1)
  }

  const scopedDestination = {account:president && !all ? scope : null,currency,period}
  const origin = recordLink('company',{...scopedDestination,tab:tab==='operations' ? tab : null,
    view:officeView ? 'office' : totalsHistory ? 'history' : null,bills:legacyBills ? 1 : null,return:recordReturnRoute(destination.get('return'))})
  const summaryRow = (metric,href) => currencyRow?.[metric]!=null && <SummaryRow key={metric} label={t(...amounts[metric])}
    value={money(currencyRow[metric])} href={href} returnTo={origin} onClick={href ? undefined : ()=>setDetail({metric,page:0})}/>
  function closeDetails() {
    if (recordQuery().has('detail')) window.history.replaceState(window.history.state,'',origin)
    setDetail(null)
  }
  return <section className="registry-page company-page">
    <header className="company-header">
      {onBack && <button className="module-back" onClick={onBack}><Icon name="back" size={16}/>{t('Back','بازگشت')}</button>}
      <h1>{officeView ? t('Office',payeeTitleDari) : totalsHistory ? t('Expense history','تاریخچه مصارف') : legacyBills ? t('Outstanding bills','بل‌های پرداخت‌نشده') : (president ? t('Company overview','خلاصه شرکت') : t('Branch overview','خلاصه شعبه'))}</h1>
    </header>
    {!historyView && <div className="company-switcher">
      <div className="company-tabs" role="group" aria-label={t('Overview','خلاصه')}>
        <button aria-pressed={tab==='money'} onClick={()=>setTab('money')}><Wallet size={16} aria-hidden="true"/>{t('Money','مالی')}</button>
        <button aria-pressed={tab==='operations'} onClick={()=>setTab('operations')}><ClipboardList size={16} aria-hidden="true"/>{t('Operations','عملیات')}</button>
      </div>
      <RecordLink className="company-payee-link" href={recordLink('company',{account:scopedDestination.account,view:'office'})} returnTo={origin}>
        <HandCoins size={17} aria-hidden="true"/>{t('Office',payeeTitleDari)}
      </RecordLink>
    </div>}
    <div className="company-filters">
      {president && <label>{t('Account','حساب')}<select value={scope} onChange={e=>setScope(e.target.value)}>
        <option value="all">{t('All branches','همه شعبه‌ها')}</option><option value="admin">{branchName(null)}</option>{branchOptions}
      </select></label>}
      {!legacyBills && tab==='money' && <>
        <label>{t('Period','دوره')}<select value={period} onChange={e=>setPeriod(e.target.value)}>
          <option value="today">{t('Today','امروز')}</option><option value="month">{t('This month','این ماه')}</option><option value="all">{t('All dates','همه تاریخ‌ها')}</option>
        </select></label>
        <label>{t('Currency','واحد پول')}<select value={currency} onChange={e=>setCurrency(e.target.value)}>
          {historyView && <option value="">{t('All','همه')}</option>}{currencies.map(c=><option key={c} value={c}>{c}</option>)}
        </select></label>
      </>}
    </div>
    {branches===null && <p role="alert">{t('Could not load branches.','شعبه‌ها بارگیری نشد.')}</p>}
    {!result && <p role="status">{t('Loading…','در حال بارگیری…')}</p>}
    {result?.error && <p role="alert">{t('Could not load records.','ریکاردها بارگیری نشد.')} <button onClick={()=>refresh(n=>n+1)}>{t('Retry','تلاش دوباره')}</button></p>}
    {(officeView || totalsHistory) && data && <OfficeHistory rows={data.payments} {...{t,currency,branchName,officeView}} returnTo={origin} key={scope+period+currency}/>}
    {legacyBills && data && <OutstandingBills {...{t,language,branchName,today,data}} onSaved={recordSaved}/>}
    {!historyView && data && (tab==='operations' ? <div className="company-blocks">
      <SummaryGroup tone="blue" icon={ClipboardList} title={t('Bookings','بار نامه')}>
        {operations.slice(0,3).map(([id,en,fa,page,params])=><SummaryRow key={id} label={t(en,fa)} value={data.operations[id]}
          href={recordLink(page,{...params,scope:all ? null : branch || 'head-office'})} returnTo={origin}/>)}
      </SummaryGroup>
      <SummaryGroup tone="green" icon={Truck} title={t('Fleet','وسایط و رانندگان')}>
        {operations.slice(3).map(([id,en,fa,page,params])=><SummaryRow key={id} label={t(en,fa)} value={data.operations[id]}
          href={recordLink(page,params)} returnTo={origin}/>)}
      </SummaryGroup>
      <SummaryGroup tone="violet" icon={Building2} title={t('Branches','شعبه‌ها')}>
        <SummaryRow label={t('Active branches','شعبه‌های فعال')} value={data.operations.branches}
          href={president ? recordLink('branches') : null} returnTo={origin}/>
      </SummaryGroup>
    </div> : <div className="company-blocks">
      <SummaryGroup tone="blue" icon={Wallet} title={t('Cashbook','روزنامچه')}>
        {['cash','incoming','outgoing'].map(id=>summaryRow(id))}
      </SummaryGroup>
      {(currencyRow?.trader!=null || currencyRow?.driver!=null) && <SummaryGroup tone="green" icon={ArrowDownLeft} title={t('Owed to Pedram','طلب شرکت')}>
        {['trader','driver'].map(id=>summaryRow(id))}
      </SummaryGroup>}
      {(currencyRow?.customs!=null || currencyRow?.payroll!=null || Number(currencyRow?.bills)>0) && <SummaryGroup tone="amber" icon={ArrowUpRight} title={t('Pedram owes','مبالغ قابل پرداخت شرکت')}>
        {['customs','payroll'].map(id=>summaryRow(id))}
        {Number(currencyRow?.bills)>0 && summaryRow('bills',recordLink('company',{...scopedDestination,bills:1}))}
      </SummaryGroup>}
      <SummaryGroup tone="violet" icon={Receipt} title={t('Expenses','مصارف')}>
        {summaryRow('expenses',recordLink('company',{...scopedDestination,view:'history'}))}
        {summaryRow('foreignFreight')}
        {summaryRow('traderOut')}
      </SummaryGroup>
    </div>)}
    {detail && <Details key={detail.metric} metric={detail.metric} initialPage={detail.page}
      {...{scope,branch,t,currency,start,language,branchName,origin}} onClose={closeDetails}/>}
  </section>
}

function ExpenseHistoryRow({row,t,branchName,returnTo}) {
  const payee = payees[row.payee_type] && (row.payee_name || t(...payees[row.payee_type]))
  const title = row.custom_category || (categories[row.category] ? t(...categories[row.category]) : row.category)
  return <RecordLink className="company-record" href={cashbookRecordLink(row)} returnTo={returnTo}>
    <span>
      <strong>{title}{row.direction==='in' && ' · '+t('Reversal','معکوس')}</strong>
      {title!==row.description && <small>{row.description}</small>}
      <small>{payee && payee!==payeeTitleDari && row.payee_name ? payee+' · ' : ''}
        <bdi>{formatSolarHijri(row.entry_date)}</bdi> · {branchName(row.branch_id)}</small>
    </span>
    <span className="company-record-money">
      <bdi dir="ltr">{row.direction==='in'?'−':''}{money(row.amount)} {row.currency}</bdi>
      <small>{t('Receipt','رسید')} <bdi dir="ltr">#{row.receipt_number}</bdi></small>
    </span>
    <ChevronRight size={16} aria-hidden="true"/>
  </RecordLink>
}

function OfficeHistory({rows,t,currency,branchName,returnTo,officeView}) {
  const [limit,setLimit] = useState(20)
  const records = rows.filter(row=>(!officeView || row.expense_id) && (!currency || row.currency===currency))
  return <section className="company-block company-payee-group" data-tone="green">
    {officeView && <h2><span className="company-group-icon"><Building2 size={17} aria-hidden="true"/></span>{t('Office expenses','مصارف دفتر')}</h2>}
    {!records.length && <p>{t('No expenses for this selection.','مصرفی در این انتخاب ثبت نشده است.')}</p>}
    {records.slice(0,limit).map(row=><ExpenseHistoryRow key={row.id} {...{row,t,branchName,returnTo}}/>)}
    {records.length>limit && <button type="button" className="registry-secondary company-more"
      onClick={()=>setLimit(n=>n+20)}>{t('See more','مشاهده بیشتر')}</button>}
  </section>
}

function OutstandingBills({t,language,branchName,today,data,onSaved}) {
  const [bill,setBill] = useState(null)
  const [date,setDate] = useState(today)
  const [amount,setAmount] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const pending = useRef(null)
  async function save(event) {
    event.preventDefault()
    if (busy || !bill) return
    const args = {p_bill:bill.id,p_date:date,p_amount:amount}
    const signature = JSON.stringify(args)
    if (pending.current?.signature!==signature) pending.current={signature,id:crypto.randomUUID()}
    setBusy(true)
    setError('')
    try {
      await rpc('pay_office_bill',{p_request:pending.current.id,...args})
      pending.current=null
      setBill(null)
      onSaved(bill.branch_id || 'admin',bill.currency,date)
      window.dispatchEvent(new Event('pedram:cashbook-changed'))
    } catch {
      setError(t('Could not confirm the payment. Check the details and try again.','پرداخت تأیید نشد. معلومات را بررسی کرده دوباره کوشش کنید.'))
    } finally {
      setBusy(false)
    }
  }
  return <section className="company-history">
    {bill && <form className="company-expense-form" onSubmit={save}>
      <h2>{t('Pay bill','پرداخت بل')} · {bill.description}</h2>
      <fieldset disabled={busy}>
        <div className="company-fields">
          <div className="company-field">{t('Date','تاریخ')}<SolarHijriDateInput required ariaLabel={t('Payment date','تاریخ پرداخت')}
            min={bill.recorded_on} max={today} language={language} value={date} onChange={setDate}/></div>
          <label>{t('Amount','مبلغ')} · {bill.currency}<input required type="number" min="0.01" max={bill.remaining} step="0.01"
            value={amount} onChange={e=>setAmount(e.target.value)}/></label>
        </div>
        <button className="registry-primary">{t('Save Money Out','ثبت پول رفت')}</button>
        <button className="registry-secondary" type="button" onClick={()=>setBill(null)}>{t('Cancel','انصراف')}</button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>}
    {!data.bills.length && <p>{t('No outstanding bills.','بل پرداخت‌نشده وجود ندارد.')}</p>}
    {data.bills.map(row=><div className="company-record" key={row.id}>
      <span><strong>{row.description}</strong><small>{branchName(row.branch_id)} · {formatSolarHijri(row.due_on)}</small></span>
      <bdi dir="ltr">{money(row.remaining)} {row.currency}</bdi>
      <button className="registry-secondary" disabled={busy} onClick={()=>{
        setBill(row);setDate(today);setAmount(row.remaining);setError('')
      }}>{t('Pay','پرداخت')}</button>
    </div>)}
  </section>
}
