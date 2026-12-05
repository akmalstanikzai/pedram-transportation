import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { initialBranchForm } from '../src/lib/branchForm.js'
import { vehicleWeightsFromRow } from '../src/lib/capacity.js'
import { driverFormFromRow } from '../src/lib/driverForm.js'
import { ownerFormFromRow } from '../src/lib/ownerForm.js'
import { recordReturnRoute, withRecordReturn } from '../src/lib/recordRoutes.js'

test('branch navigation and direct Branches URL never render branch management controls', async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' })
  const previousWindow = globalThis.window
  try {
    globalThis.window = { location: { hash: '#/branches', pathname: '/', search: '' } }
    const { default: Dashboard } = await server.ssrLoadModule('/src/pages/DashboardPage.jsx')
    const { default: Branches } = await server.ssrLoadModule('/src/pages/BranchesPage.jsx')
    const profile = { id: 'test-user', role: 'branch_manager', branch_id: 'test-branch', account_enabled: true, full_name: 'Branch user' }
    const html = renderToStaticMarkup(React.createElement(Dashboard, { language: 'en', profile, session: { user: {} }, onLanguageChange() {}, onSignOut() {} }))
    assert.equal((html.match(/class="module-card"/g) || []).length, 7)
    assert.match(html, /class="header-actions"[^>]*>[\s\S]*?dashboard-documents-trigger[^>]*aria-label="Documents"/)
    assert.doesNotMatch(html, /data-module="office-documents"/)
    assert.match(html, /data-module="company"/)
    assert.doesNotMatch(html, /data-module="expenses"/)
    assert.ok(html.indexOf('data-module="company"') < html.indexOf('data-module="cashbook"'))
    assert.doesNotMatch(html, />Branches<|Add Branch|Create branch and account/)
    assert.match(html, /Fleet availability|Operations overview/)
    assert.match(html, /data-module="traders"/)
    assert.match(html, /data-module="customs"/)
    assert.match(html, /Branch Overview/)
    assert.doesNotMatch(html, /Traders with overdue balances/)
    globalThis.window.location.hash = '#/expenses'
    const expensePage = renderToStaticMarkup(React.createElement(Dashboard, { language: 'fa', profile, session: { user: {} } }))
    assert.match(expensePage, /<h1>دفتر<\/h1>/)
    assert.doesNotMatch(expensePage, /ثبت پول رفت/)
    assert.doesNotMatch(expensePage, /value="miscellaneous"|value="office"|نام شخص/)
    assert.doesNotMatch(expensePage, /ثبت بل پرداخت‌نشده|پرداخت بل/)
    globalThis.window.location.hash = '#/expenses?view=history&currency=USD&period=today'
    const expenseHistory = renderToStaticMarkup(React.createElement(Dashboard, { language: 'en', profile, session: { user: {} } }))
    assert.match(expenseHistory, /Expense history/)
    assert.match(expenseHistory, /value="USD" selected/)
    assert.doesNotMatch(expenseHistory, /Save Money Out/)
    const overviewOrigin = '#/company?tab=operations&period=month&currency=USD'
    globalThis.window.location.hash = withRecordReturn('#/expenses?view=payees',overviewOrigin)
    const payeePage = renderToStaticMarkup(React.createElement(Dashboard,{language:'fa',profile,session:{user:{}}}))
    assert.match(payeePage,/<h1>دفتر<\/h1>/)
    assert.doesNotMatch(payeePage,/ثبت پول رفت/)
    globalThis.window.location.hash = overviewOrigin
    const overview = renderToStaticMarkup(React.createElement(Dashboard,{language:'fa',profile,session:{user:{}}}))
    assert.match(overview.match(/<button aria-pressed="true"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '',/عملیات/)
    assert.match(overview,/company-payee-link[^>]*view=office/)
    assert.match(overview,/دفتر/)
    assert.equal(recordReturnRoute('https://example.test'),null)
    const payeesOrigin = withRecordReturn('#/expenses?view=payees',overviewOrigin)
    const receiptLink = withRecordReturn('#/cashbook?receipt=5',payeesOrigin)
    assert.equal(new URLSearchParams(receiptLink.split('?')[1]).get('return'),payeesOrigin)
    globalThis.window.location.hash = '#/trader-accounts'
    const traderUrl = renderToStaticMarkup(React.createElement(Dashboard, { language: 'en', profile }))
    assert.match(traderUrl, /Search traders/)
    assert.doesNotMatch(traderUrl, /Add trader|Register trader/)
    assert.equal(renderToStaticMarkup(React.createElement(Branches, { language: 'en', profile })), '')
    const presidentHtml = renderToStaticMarkup(React.createElement(Branches, { language: 'en', profile: { ...profile, role: 'president' } }))
    assert.match(presidentHtml, /Add Branch/)
    globalThis.window.location.hash = '#/branches'
    const presidentBranches = renderToStaticMarkup(React.createElement(Dashboard, { language: 'en', profile: { ...profile, role: 'president' }, session: { user: {} } }))
    assert.match(presidentBranches, /module-page branches-module/)
    assert.match(presidentBranches.split('<header class="branches-heading">')[1].split('</header>')[0], /module-back branches-back.*Back<\/button>/)
    assert.doesNotMatch(presidentBranches, /Use the branch icon to assign a record/)
    assert.equal(renderToStaticMarkup(React.createElement(Branches, { language: 'en', profile: { ...profile, role: 'president', account_enabled: false } })), '')
    const { BranchDetailsFields, BranchInformation } = await server.ssrLoadModule('/src/pages/BranchesPage.jsx')
    const branchDetail = { id:'branch',name:'Branch',code:'05',province:'Kabul',city:'District',address:'Location text',phone:'hidden-branch-phone',manager:{ first_name:'Ahmad',surname:'Ahmadi',father_name:'Father',phone:'0700000000',national_id:'hidden-national-id',address:'Home text' } }
    for (const language of ['en','fa']) {
      const information = renderToStaticMarkup(React.createElement(BranchInformation,{ language,details:branchDetail,files:{ 'branch:identity':{url:'https://example.test/id',file_name:'tazkira.pdf'} } }))
      assert.doesNotMatch(information,/hidden-branch-phone|hidden-national-id|Branch phone|شماره شعبه|نمبر تذکره/)
      for (const value of ['05','Kabul','District','Location text','Ahmad','Ahmadi','Father','0700000000','Home text','tazkira.pdf']) assert.ok(information.includes(value),value)
      assert.equal((information.match(/class="record-details branch-information-grid"/g)||[]).length,2)
    }
    const branchFields = renderToStaticMarkup(React.createElement(BranchDetailsFields, { language: 'fa', form: initialBranchForm, update() {}, setSelectedFiles() {} }))
    for (const label of ['نام شعبه','کد شعبه','ولایت','ولسوالی','موقعیت','نام','تخلص','نام پدر','موبایل','قریه','عکس مدیر','تذکره','سی وی','سند تحصیلی','قرارداد','اسناد دیگر']) assert.ok(branchFields.includes(label), label)
    assert.doesNotMatch(branchFields, /شهر یا ولسوالی|آدرس کامل|شماره شعبه|شماره تماس مدیر|نمبر تذکره|سند ۱|سند ۲/)
    const provinceLists = [...branchFields.matchAll(/<datalist[^>]*>([\s\S]*?)<\/datalist>/g)]
    assert.equal(provinceLists.length,2)
    assert.ok(provinceLists.every(list=>(list[1].match(/<option /g) || []).length===34))
    const documentSection = branchFields.match(/data-section="documents"[\s\S]*?<\/section>/)?.[0]
    assert.ok(documentSection)
    assert.equal((documentSection.match(/type="file"/g) || []).length, 6)
    const legacyFields = renderToStaticMarkup(React.createElement(BranchDetailsFields, { language: 'en', form: initialBranchForm, update() {}, setSelectedFiles() {}, editing: { id: 'old' }, files: { 'old:doc1': { file_name: 'existing.pdf', url: 'https://example.test/file' } } }))
    assert.match(legacyFields, /existing.pdf/)
    const { VehicleRegistrationFields, CapacityField } = await server.ssrLoadModule('/src/pages/VehiclesPage.jsx')
    const { default: DriverRegistrationFields } = await server.ssrLoadModule('/src/components/DriverRegistrationFields.jsx')
    const { default: OwnerRegistrationFields } = await server.ssrLoadModule('/src/components/OwnerRegistrationFields.jsx')
    const { default: VehicleUploads } = await server.ssrLoadModule('/src/components/VehicleUploads.jsx')
    const { default: VehicleOwnerForm } = await server.ssrLoadModule('/src/components/VehicleOwnerForm.jsx')
    for (const language of ['en','fa']) {
      const ownerFields = renderToStaticMarkup(React.createElement(OwnerRegistrationFields, { language, form: ownerFormFromRow(null), onChange() {}, onFilesChange() {} }))
      const ownerFromVehicle = renderToStaticMarkup(React.createElement(VehicleOwnerForm, { language, branchId: null, onCreated() {}, onCancel() {}, onDone() {}, onBusyChange() {} }))
      assert.ok(ownerFromVehicle.replace(/_R_[\w-]+_/g,'_id_').includes(ownerFields.replace(/_R_[\w-]+_/g,'_id_')),'vehicle owner creation must use the exact Fleet owner fields')
      const uploads = renderToStaticMarkup(React.createElement(VehicleUploads, { language, photo: null, files: {}, onPhotoChange() {}, onFilesChange() {} }))
      assert.equal((uploads.match(/type="file"/g)||[]).length,5)
      assert.doesNotMatch(uploads,/optional|اختیاری/)
      assert.match(uploads,/جواز سیر|Road permit/)
      assert.equal((ownerFields.match(/type="file"/g)||[]).length, 2)
      assert.equal((ownerFields.match(/type="tel"/g)||[]).length, 1)
      assert.match(ownerFields, /class="owner-address-row wide"/)
      assert.doesNotMatch(ownerFields, /<legend>|optional|اختیاری/)
      assert.doesNotMatch(ownerFields, /Profile photo|Tazkira number|عکس پروفایل|نمبر تذکره/)
      const ownerLabels = language === 'en' ? ['Name','Surname','Father name','Mobile','Province','District','Village','Notes','Person Photo','Tazkira'] : ['نام','تخلص','نام پدر','موبایل','ولایت','ولسوالی','قریه','ملاحظات','عکس شخص','تذکره']
      for (let i=1;i<ownerLabels.length;i++) assert.ok(ownerFields.indexOf(ownerLabels[i-1]) < ownerFields.indexOf(ownerLabels[i]), `${ownerLabels[i-1]} before ${ownerLabels[i]}`)
      const driverFields = renderToStaticMarkup(React.createElement(DriverRegistrationFields, { language, form: driverFormFromRow(null), onChange() {}, onFilesChange() {} }))
      assert.equal((driverFields.match(/type="tel"/g)||[]).length, 1)
      assert.equal((driverFields.match(/type="file"/g)||[]).length, 6)
      assert.doesNotMatch(driverFields, /National ID|Tazkira number|Licence number|Previous company|Profile photo|نمبر تذکره|نمبر لایسنس|شرکت قبلی|عکس پروفایل/)
      assert.match(driverFields, /class="driver-address-row wide"/)
      assert.doesNotMatch(driverFields, /<legend>|Second mobile|موبایل دوم|optional|اختیاری/)
      const driverLabels = language === 'en' ? ['Name','Surname','Father name','Mobile','Province','District','Village','Photo of Driver','Tazkira','License','Passport','Health Card','Other Document'] : ['نام','تخلص','نام پدر','موبایل','ولایت','ولسوالی','قریه','عکس راننده','تذکره','لایسنس','پاسپورت','کارت صحت','اسناد دیگر']
      for (let i=1;i<driverLabels.length;i++) assert.ok(driverFields.indexOf(driverLabels[i-1]) < driverFields.indexOf(driverLabels[i]), `${driverLabels[i-1]} before ${driverLabels[i]}`)
      const vehicleFields = renderToStaticMarkup(React.createElement(VehicleRegistrationFields, { language, form: {}, capacity: vehicleWeightsFromRow(null), onChange() {}, onCapacityChange() {} }))
      assert.match(vehicleFields,/value="__new_owner__"/)
      assert.doesNotMatch(vehicleFields,/class="vehicle-choice-field wide"/)
      assert.match(vehicleFields, /Owner \(optional\)|مالک \(اختیاری\)/)
      assert.match(vehicleFields, /<option value=""[^>]*>(Optional|اختیاری)</)
      assert.doesNotMatch(vehicleFields.split('</select>')[0], /required/)
      assert.doesNotMatch(vehicleFields, /VIN|نمبر شاسی|Model year|سال ساخت|Permit number|نمبر جواز/)
      const fieldLabels = language === 'en' ? ['Plate number','Province','Foreign plate','Vehicle type','Body style','Model','Color','Capacity'] : ['نمبر پلیت','ولایت','پلیت خارجی','نوعیت','حالت','ماډل','رنگ','ظرفیت']
      const vehicleLabels = [...vehicleFields.matchAll(/<(?:span|legend)>([^<]+)<\/(?:span|legend)>/g)].map(match=>match[1])
      const positions = fieldLabels.map(label=>vehicleLabels.findIndex(visibleLabel=>visibleLabel.startsWith(label)))
      for (let i=0;i<positions.length;i++) assert.ok(positions[i]>=0 && (i===0||positions[i]>positions[i-1]), `${fieldLabels[i]} in form order`)
      const capacityFields = renderToStaticMarkup(React.createElement(CapacityField, { language, value: vehicleWeightsFromRow({ gross_weight_kg: 53000, empty_weight_kg: 15000 }), onChange() {} }))
      assert.doesNotMatch(capacityFields, /<button|>Number<|>Fraction<|>عدد<|>کسر</)
      assert.match(capacityFields, /<legend>(Capacity|ظرفیت)<\/legend>/)
      assert.doesNotMatch(capacityFields, /<span|<label|<p/)
      assert.equal((capacityFields.match(/type="number"/g)||[]).length, 2)
      assert.match(capacityFields, /value="53000"/)
      assert.match(capacityFields, /value="15000"/)
      assert.match(capacityFields, /inputMode="decimal"/)
    }
    const { default: Cashbook } = await server.ssrLoadModule('/src/pages/CashbookPage.jsx')
    globalThis.window.location.hash = '#/cashbook'
    for (const language of ['en','fa']) {
      for (const role of ['president', 'branch_manager']) {
        const page = renderToStaticMarkup(React.createElement(Dashboard, { language, profile: { ...profile, role }, session: { user: {} } }))
        const heading = page.split('<header class="cashbook-heading">')[1].split('</header>')[0]
        assert.equal((page.match(/class="module-back\b/g) || []).length, 1)
        assert.match(heading, /cashbook-back[^>]*>.*(?:Back|بازگشت)<\/button>/)
      }
      const branchCashbook = renderToStaticMarkup(React.createElement(Cashbook, { language, profile }))
      const toolbar = branchCashbook.split('cashbook-filters')[1].split('<form')[0]
      assert.ok(toolbar.indexOf('cashbook-account-display') < toolbar.indexOf('solar-date-picker'))
      assert.doesNotMatch(branchCashbook, /value="admin"|Admin account|حساب مرکزی|Edit amount|Reverse receipt|data-kind="(?:employee|driver|trader)"|cashbook-customs-button/)
      assert.match(branchCashbook, /data-kind="payee"/)
      assert.match(branchCashbook, language==='fa' ? /دفتر<\/button>/ : /Office<\/button>/)
      assert.match(branchCashbook, /value="in"/)
      assert.match(branchCashbook, /value="out"/)
      assert.match(toolbar, /value="custom"/)
      assert.match(toolbar, /Print \/ Save PDF|چاپ \/ ذخیره PDF/)
      assert.match(toolbar, /solar-date-icon-trigger/)
      if (language === 'fa') assert.match(toolbar, /مشاهده قبلی/)
      const presidentCashbook = renderToStaticMarkup(React.createElement(Cashbook, { language, profile: { ...profile, role: 'president' } }))
      const presidentToolbar = presidentCashbook.split('cashbook-filters')[1].split('<form')[0]
      assert.ok(presidentToolbar.indexOf('value="admin"') < presidentToolbar.indexOf('solar-date-picker'))
      assert.match(presidentCashbook, /cashbook-customs-button/)
      assert.match(presidentCashbook, /data-kind="trader"[\s\S]*data-kind="payee"/)
    }
    globalThis.window.location.hash = '#/vehicles'
    for (const role of ['president', 'branch_manager']) {
      const fleetPage = renderToStaticMarkup(React.createElement(Dashboard, { language: 'en', profile: { ...profile, role }, session: { user: {} } }))
      assert.match(fleetPage, /class="module-page fleet-module"/)
      assert.match(fleetPage.split('<header class="fleet-heading">')[1].split('</header>')[0], /module-back fleet-back.*Back<\/button>/)
      assert.doesNotMatch(fleetPage, /Use the branch icon to assign a record/)
    }
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
    await server.close()
  }
})
