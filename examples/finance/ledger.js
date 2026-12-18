export function createLedger() {
  /* global element, resources, zugoid, day, today, iso, pending:writable, calculate, render, forecast, answer */
  // Bundled inside the Finance sandbox. Forecasts and real transfers have separate forms.
  const names = ['Счета', 'Доходы', 'Долги', 'Регулярные платежи', 'Покупки', 'Операции']
  const captions = {
    Balance: 'Остаток', Currency: 'Валюта', 'Balance date': 'Остаток на конец дня', Reserve: 'Резерв',
    'Expected date': 'Дата поступления', Amount: 'Сумма', Received: 'Получено', 'Due date': 'Следующий платёж',
    Outstanding: 'Остаток долга', Receivable: 'Мне должны', 'Monthly payment': 'Ежемесячно',
    'Payments remaining': 'Осталось платежей', 'Final payment': 'Последний платёж', 'Next date': 'Следующая дата',
    Frequency: 'Частота', Active: 'Активно', 'Target date': 'Дата покупки', Budget: 'Бюджет',
    Purchased: 'Куплено', Date: 'Дата', Account: 'Счёт',
  }
  document.querySelector('.head').insertAdjacentHTML('afterend',
    '<details id="book" class="simulator" style="margin-top:1rem"><summary style="cursor:pointer;font-weight:650">Записи и операции</summary>' +
    '<form id="entry"><label>Раздел<select id="kind"></select></label><label>Запись<select id="row"></select></label>' +
    '<label>Название<input id="title" required maxlength="100"></label><div id="fields" style="display:contents"></div>' +
    '<button id="save" type="button">Сохранить</button><button type="button" id="remove" hidden>В корзину</button></form>' +
    '<p class="hint" role="status" id="note"></p></details>')
  const kind = element('kind'), row = element('row'), form = element('entry')
  kind.replaceChildren(...names.map((label, i) => new Option(label, i)))
  const current = () => resources[kind.selectedIndex]
  const rows = new Map()
  const note = text => { element('note').textContent = text }
  let requestId, lastBody
  function edit() {
    const r = current(), saved = rows.get(r.key)?.find(item => item.id === row.value)
    element('title').value = saved?.title ?? ''
    element('remove').hidden = !saved || zugoid.preview
    element('save').disabled = zugoid.preview
    element('fields').replaceChildren(...r.fields.map(({ name, type }) => {
      const label = document.createElement('label')
      label.textContent = captions[name]
      const choices = name === 'Frequency' ? [['weekly', 'Каждую неделю'], ['monthly', 'Ежемесячно'], ['yearly', 'Ежегодно']]
        : name === 'Account' ? (rows.get('accounts') ?? []).map(a => [a.title, a.title + ' · ' + a.values.Currency]) : null
      const field = document.createElement(choices ? 'select' : 'input')
      if (choices) field.replaceChildren(new Option('Выбрать', ''), ...choices.map(([value, title]) => new Option(title, value)))
      else field.type = type === 'boolean' ? 'checkbox' : type
      field.name = name
      field.required = !['boolean'].includes(type) && !['Final payment', 'Outstanding', 'Reserve', 'Payments remaining', 'Monthly payment'].includes(name)
      if (type === 'number') field.step = 'any'
      if (name === 'Currency') field.pattern = '[A-Za-z]{3}'
      if (type === 'boolean') field.checked = saved?.values[name] ?? name === 'Active'
      else field.value = saved?.values[name] ?? (name === 'Currency' ? element('currency').value || 'USD'
        : name === 'Balance date' ? iso(day(today()) - 1) : type === 'date' ? today() : '')
      label.append(field)
      return label
    }))
    note(zugoid.preview ? 'В предпросмотре только примеры.' : r.key === 'transactions' ? 'Расходы вводи со знаком минус. В остаток попадут операции после даты баланса и до сегодня включительно.' : '')
  }
  function options() {
    const entries = rows.get(current().key) ?? []
    row.replaceChildren(new Option('Новая запись', ''), ...entries.map(item => new Option(item.title, item.id)))
    edit()
  }
  kind.onchange = options
  row.onchange = edit
  async function save(remove) {
    if (pending || (!remove && !form.reportValidity())) return
    const r = current(), saved = rows.get(r.key)?.find(item => item.id === row.value)
    if (remove && !saved) return
    const values = Object.fromEntries(r.fields.map(({ name, type }) => {
      const f = form.elements.namedItem(name)
      return [name, type === 'boolean' ? f.checked : !f.value ? null : type === 'number' ? f.valueAsNumber
        : name === 'Currency' ? f.value.toUpperCase() : f.value.trim()]
    }))
    if (!remove && r.key === 'transactions' && !rows.get('accounts').some(a => a.title === values.Account && a.values.Currency.toUpperCase() === values.Currency)) {
      note('Проверь счёт и валюту операции.')
      return
    }
    const body = { source: r.key, title: element('title').value, values }
    const signature = JSON.stringify(body)
    if (signature !== lastBody) requestId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
    lastBody = signature
    element('save').disabled = element('remove').disabled = true
    try {
      await zugoid.call(saved ? { ...body, action: remove ? 'trash' : 'update', recordId: saved.id, version: saved.version }
        : { ...body, action: 'create', requestId })
      lastBody = null
      element('book').open = false
      calculate()
    } catch (error) { note(error.message) }
    finally { element('save').disabled = element('remove').disabled = false }
  }
  form.onsubmit = e => { e.preventDefault(); save(false) }
  element('save').onclick = () => save(false)
  element('remove').onclick = () => save(true)
  const transport = {
    async postMessage({ input }) {
      try {
        const sources = []
        for (const resource of resources) {
          const records = []
          let page = 1
          while (page) {
            const data = await zugoid.read(resource.key, page)
            if (data.total > 10000) throw new Error('Выберите представление с не более чем 10 000 записей для расчёта.')
            records.push(...data.records)
            page = data.nextPage
          }
          if (resource.key === 'transactions') records.sort((a, b) => String(b.values.Date).localeCompare(String(a.values.Date)))
          rows.set(resource.key, records)
          sources.push({ database: 'Finance · ' + resource.label, fields: resource.fields.map(f => ({ ...f, id: f.name })), records })
        }
        render(forecast(input, sources))
        if (!element('book').open || !row.options.length) options()
      } catch (error) { answer('Прогноз недоступен', error.message) }
      finally { pending = undefined; element('calculate').disabled = false }
    },
  }
  return transport
}
