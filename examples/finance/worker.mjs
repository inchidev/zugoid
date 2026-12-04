const DAY = 86_400_000

function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const time = Date.parse(value)
  return Number.isFinite(time) && iso(time / DAY) === value ? time / DAY : null
}

const iso = value => new Date(value * DAY).toISOString().slice(0, 10)
const integer = (value, max) => Number.isInteger(value) && value > 0 && value <= max ? value : null
const currencyCode = value => typeof value === 'string' && /^[A-Z]{3}$/.test(value.trim().toUpperCase()) ? value.trim().toUpperCase() : null

function monthAfter(start, count) {
  const source = new Date(start * DAY)
  const year = source.getUTCFullYear()
  const month = source.getUTCMonth() + count
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return Date.UTC(year, month, Math.min(source.getUTCDate(), lastDay)) / DAY
}

function dataRows(sources, name) {
  return sources.filter(source => source.database === 'Finance · ' + name).flatMap(source => source.records.map(record => ({
    title: record.title,
    fields: Object.fromEntries(source.fields.map(field => [field.name, record.values[field.id]])),
  })))
}

export function forecast(input, sources) {
  const today = day(input?.today)
  if (today === null) throw new Error('Укажите дату расчёта.')
  const horizon = integer(input.days, 366) ?? 90
  const end = today + horizon - 1
  const delay = input.delay ?? 0
  if (!Number.isInteger(delay) || delay < 0 || delay > 90) throw new Error('Укажите задержку от 0 до 90 дней.')

  const accounts = dataRows(sources, 'Accounts')
  const income = dataRows(sources, 'Income').filter(row => !row.fields.Received)
  const debts = dataRows(sources, 'Debts')
  const recurring = dataRows(sources, 'Recurring').filter(row => row.fields.Active === true)
  const purchases = dataRows(sources, 'Purchases').filter(row => !row.fields.Purchased)
  const transactions = dataRows(sources, 'Transactions')
  const all = [...accounts, ...income, ...debts, ...recurring, ...purchases, ...transactions]
  const currencies = [...new Set(all.map(row => currencyCode(row.fields.Currency)).filter(Boolean))].sort()
  const currency = currencyCode(input.currency) ?? currencies[0]
  const empty = { currencies, currency, end: iso(end), issues: [], events: [], history: [] }
  if (!currency) return { ...empty, status: 'empty' }

  const precision = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits
  const scale = 10 ** precision
  function money(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    const units = Math.sign(value) * Math.round(Math.abs(value) * scale)
    return Number.isSafeInteger(units) && Math.abs(units) < 1e13 ? units : null
  }
  const price = input.price == null ? null : money(input.price)
  const userReserve = input.reserve == null ? null : money(input.reserve)
  if ((input.price != null && (price === null || price <= 0)) || (input.reserve != null && (userReserve === null || userReserve < 0))) {
    throw new Error('Проверьте цену покупки и резерв.')
  }

  const matches = row => currencyCode(row.fields.Currency) === currency
  const issues = [...accounts, ...income, ...debts, ...recurring, ...purchases]
    .filter(row => !currencyCode(row.fields.Currency)).map(row => row.title + ' — укажите валюту')
  const balanceRows = accounts.filter(matches)
  if (!balanceRows.length) return { ...empty, status: 'empty', issues }
  const accountNames = balanceRows.map(row => row.title)
  if (new Set(accountNames).size !== accountNames.length) issues.push('Проверьте дубли названий счетов')

  let balance = 0
  let reserve = 0
  for (const row of balanceRows) {
    const opening = money(row.fields.Balance)
    const asOf = day(row.fields['Balance date'])
    if (opening === null || (asOf !== null && asOf > today)) {
      issues.push(row.title + ' — проверьте остаток и дату')
      continue
    }
    balance += opening
    reserve += Math.max(0, money(row.fields.Reserve) ?? 0)
    if (asOf === null) continue
    for (const transaction of transactions.filter(matches)) {
      const date = day(transaction.fields.Date)
      if (transaction.fields.Account === row.title && date !== null && date > asOf && date <= today) {
        balance += money(transaction.fields.Amount) ?? 0
      }
    }
  }
  reserve = userReserve ?? reserve
  const events = []
  function event(row, date, amount, kind) {
    if (date === null || amount === null || amount <= 0) {
      issues.push(row.title + ' — укажите сумму и дату')
      return
    }
    if (date > end) return
    events.push({ title: row.title, date: iso(Math.max(date, today)), due: iso(date), amount: kind === 'income' ? amount : -amount, kind })
  }

  for (const row of income.filter(matches)) {
    const date = day(row.fields['Expected date'])
    if (date !== null && date < today) {
      issues.push(row.title + ' — обновите ожидаемую дату поступления')
      continue
    }
    event(row, date === null ? null : date + delay, money(row.fields.Amount), 'income')
  }
  for (const row of debts.filter(matches)) {
    const due = day(row.fields['Due date'])
    if (row.fields.Receivable) {
      if (row.fields.Outstanding === 0) continue
      if (due !== null && due < today) {
        issues.push(row.title + ' — обновите дату возврата долга')
        continue
      }
      event(row, due === null ? null : due + delay, money(row.fields.Outstanding), 'income')
      continue
    }
    const regularPayment = money(row.fields['Monthly payment'])
    const count = integer(row.fields['Payments remaining'], 600)
    if (row.fields['Payments remaining'] === 0) continue
    if (row.fields['Monthly payment'] == null && row.fields['Payments remaining'] == null) {
      if (row.fields.Outstanding === 0) continue
      event(row, due, money(row.fields.Outstanding), 'debt')
      continue
    }
    if (due === null || !count || !regularPayment || regularPayment <= 0) {
      issues.push(row.title + ' — проверьте график кредита')
      continue
    }
    for (let index = 0; index < count; index++) {
      const date = monthAfter(due, index)
      if (date > end) break
      const amount = index === count - 1 && row.fields['Final payment'] != null ? money(row.fields['Final payment']) : regularPayment
      event(row, date, amount, 'debt')
    }
  }
  for (const row of recurring.filter(matches)) {
    const next = day(row.fields['Next date'])
    const amount = money(row.fields.Amount)
    const frequency = String(row.fields.Frequency ?? '').trim().toLowerCase()
    const weekly = ['weekly', 'еженедельно'].includes(frequency)
    const months = ['yearly', 'annually', 'ежегодно'].includes(frequency) ? 12
      : ['monthly', 'ежемесячно'].includes(frequency) ? 1 : 0
    if (next === null || amount === null || amount <= 0 || (!weekly && !months)) {
      issues.push(row.title + ' — укажите следующую дату, сумму и частоту')
      continue
    }
    if (today - next > 366) {
      issues.push(row.title + ' — обновите следующую дату платежа')
      continue
    }
    for (let index = 0; ; index++) {
      const date = weekly ? next + 7 * index : monthAfter(next, months * index)
      if (date > end) break
      event(row, date, amount, 'recurring')
    }
  }
  for (const row of purchases.filter(matches)) event(row, day(row.fields['Target date']), money(row.fields.Budget), 'purchase')
  events.sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount || a.title.localeCompare(b.title))

  const history = transactions.filter(matches).flatMap(row => {
    const amount = money(row.fields.Amount)
    const date = day(row.fields.Date)
    return date !== null && date <= today && amount !== null ? [{ title: row.title, date: iso(date), amount }] : []
  }).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30)

  const flows = Array.from({ length: horizon }, () => ({ in: 0, out: 0 }))
  for (const item of events) flows[day(item.date) - today][item.amount > 0 ? 'in' : 'out'] += item.amount
  let cash = balance
  const series = flows.map((flow, index) => {
    const low = cash + flow.out
    cash = low + flow.in
    if (!Number.isSafeInteger(low) || !Number.isSafeInteger(cash)) throw new Error('Суммы слишком велики для расчёта.')
    return { date: iso(today + index), low, balance: cash }
  })
  let minimum = Infinity
  let earliest = null
  if (price !== null && !issues.length) {
    for (let index = series.length - 1; index >= 0; index--) {
      const point = series[index]
      if (Math.min(point.balance, minimum) >= price + reserve) earliest = point.date
      minimum = Math.min(minimum, point.low)
    }
  }
  const afterIncome = earliest !== null && series[day(earliest) - today].low < price + reserve
  return {
    ...empty, status: issues.length ? 'incomplete' : 'ready', issues, balance: balance / scale, reserve: reserve / scale, earliest, afterIncome,
    events: events.map(item => ({ ...item, amount: item.amount / scale })),
    history: history.map(item => ({ ...item, amount: item.amount / scale })),
    series: series.map(point => ({ date: point.date, balance: point.balance / scale })),
  }
}

export default {
  async fetch(request) {
    try {
      const { input, sources } = await request.json()
      return Response.json(forecast(input, sources))
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : 'Расчёт не завершён.' })
    }
  },
}
