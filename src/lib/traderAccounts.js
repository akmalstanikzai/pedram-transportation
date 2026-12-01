import { cents } from './cashbook.js'
export function traderBalance(charges,payments,currency){
 const charged=charges.filter(c=>c.currency===currency&&!c.voided_at).reduce((sum,c)=>sum+cents(c.amount),0)
 const received=payments.filter(p=>p.currency===currency).reduce((sum,p)=>sum+(p.direction==='in'?cents(p.amount):-cents(p.amount)),0)
 return {charged,received,owed:Math.max(0,charged-received),credit:Math.max(0,received-charged)}
}

export function bookingBalances({ bookings, charges, payments }, currency) {
  const amounts = new Map(bookings.map(booking => [booking.id, { charged: 0, paid: 0 }]))
  for (const charge of charges) {
    const booking = amounts.get(charge.booking_id)
    if (booking && charge.currency === currency && !charge.voided_at) booking.charged += cents(charge.amount)
  }
  for (const payment of payments) {
    const booking = amounts.get(payment.booking_id)
    if (booking && payment.currency === currency) booking.paid += (payment.direction === 'in' ? 1 : -1) * cents(payment.amount)
  }
  return bookings.map(booking => {
    const { charged, paid } = amounts.get(booking.id)
    return { ...booking, charged, paid, remaining: Math.max(0, charged - paid) }
  })
}

export function groupBookingActivity(bookings, activity, language) {
  const groups = new Map()
  const numbers = new Map(bookings.map(row=>[row.id,row.number]))
  for (const row of activity) {
    const id = row.booking_id || ''
    if (!groups.has(id)) {
      const number = numbers.get(id) ?? row.booking_number
      const title = id ? (language==='fa' ? 'بار نامه' : 'Booking') + (number ? ' #'+number : '')
        : language==='fa' ? 'سایر معاملات' : 'Other transactions'
      groups.set(id,{id,title,rows:[]})
    }
    groups.get(id).rows.push(row)
  }
  return [...groups.values()]
}

export function extraChargeBalances({charges,payments}, currency) {
  const received = new Map()
  for (const payment of payments) {
    if (!payment.extra_charge_id || payment.currency!==currency) continue
    const net = cents(payment.amount) * (payment.direction==='in' ? 1 : -1)
    received.set(payment.extra_charge_id,(received.get(payment.extra_charge_id)??0)+net)
  }
  return charges.filter(charge=>!charge.booking_id && !charge.voided_at && charge.currency===currency).map(charge=>{
    const charged = cents(charge.amount)
    const paid = received.get(charge.id)??0
    return {...charge,charged,paid,remaining:Math.max(0,charged-paid)}
  })
}
