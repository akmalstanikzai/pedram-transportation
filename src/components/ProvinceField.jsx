import { useId, useState } from 'react'

const provinces = [
  ['Badakhshan','بدخشان'], ['Badghis','بادغیس'], ['Baghlan','بغلان'], ['Balkh','بلخ'],
  ['Bamyan','بامیان'], ['Daykundi','دایکندی'], ['Farah','فراه'], ['Faryab','فاریاب'],
  ['Ghazni','غزنی'], ['Ghor','غور'], ['Helmand','هلمند'], ['Herat','هرات'],
  ['Jawzjan','جوزجان'], ['Kabul','کابل'], ['Kandahar','کندهار'], ['Kapisa','کاپیسا'],
  ['Khost','خوست'], ['Kunar','کنر'], ['Kunduz','کندز'], ['Laghman','لغمان'],
  ['Logar','لوگر'], ['Maidan Wardak','میدان وردک'], ['Nangarhar','ننگرهار'], ['Nimroz','نیمروز'],
  ['Nuristan','نورستان'], ['Paktia','پکتیا'], ['Paktika','پکتیکا'], ['Panjshir','پنجشیر'],
  ['Parwan','پروان'], ['Samangan','سمنگان'], ['Sar-e Pol','سرپل'], ['Takhar','تخار'],
  ['Uruzgan','ارزگان'], ['Zabul','زابل'],
]

const normalize = value => value.trim().toLowerCase().replaceAll('ي','ی').replaceAll('ك','ک')

export default function ProvinceField({language, value = '', required, onChange}) {
  const id = useId()
  const [original] = useState(value)
  const dari = language === 'fa'
  const name = dari ? 1 : 0
  const match = text => provinces.find(pair => pair.some(label => normalize(label) === normalize(text)))
  return <label>
    <span>{dari ? 'ولایت' : 'Province'}{required ? ' *' : ''}</span>
    <input list={id} autoComplete="off" required={required} value={value ?? ''} onChange={event => {
      const text = event.target.value
      event.target.setCustomValidity(!text || text === original || match(text) ? '' :
        dari ? 'یک ولایت را از فهرست انتخاب کنید.' : 'Choose a province from the list.')
      onChange(text)
    }} onBlur={() => {
      const selected = match(value || '')
      if (selected && value !== original && value !== selected[name]) onChange(selected[name])
    }}/>
    <datalist id={id}>{provinces.map(pair => <option key={pair[0]} value={pair[name]} label={pair[1-name]}/>)}</datalist>
  </label>
}
