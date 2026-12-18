import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { chromium } from 'playwright'
import finance, { forecast } from './worker.mjs'

function source(name, entries) {
  const names = [...new Set(entries.flatMap(([, values]) => Object.keys(values)))]
  return { database: 'Finance · ' + name, fields: names.map(name => ({ id: name, name })), records: entries.map(([title, values]) => ({ title, values })) }
}

const accounts = source('Accounts', [['Основной счёт', { Balance: 1200, Currency: 'USD', Reserve: 200 }]])
const income = source('Income', [['Зарплата', { Amount: 1000, Currency: 'USD', 'Expected date': '2026-12-10' }]])
const debt = source('Debts', [['Банк X', { Currency: 'USD', 'Due date': '2026-12-23', 'Monthly payment': 150, 'Payments remaining': 2 }]])
const visits = source('Purchases', [
  ['Визаран', { Budget: 500, Currency: 'USD', 'Target date': '2026-12-05' }],
  ['Поездка', { Budget: 300, Currency: 'USD', 'Target date': '2026-12-14' }],
])
const usd = { today: '2026-12-03', days: 30, currency: 'USD', price: 1000 }
const sources = [accounts, income, debt, visits]

test('the purchase date follows income and leaves enough for the 23rd and reserve', () => {
  assert.equal(forecast(usd, sources).earliest, '2026-12-10')
  assert.equal(forecast(usd, sources).afterIncome, true)
  assert.equal(forecast({ ...usd, delay: 4 }, sources).earliest, '2026-12-14')
  assert.equal(forecast({ ...usd, price: 1100 }, sources).earliest, null)
  assert.deepEqual(forecast({ ...usd, days: 62 }, sources).events.filter(item => item.kind === 'debt').map(item => item.due), ['2026-12-23', '2027-01-23'])
})

test('preview distinguishes empty ledgers and blocks incomplete plans', () => {
  assert.equal(forecast(usd, []).status, 'empty')
  const missing = source('Debts', [['Банк Y', { Currency: 'USD', 'Monthly payment': 100 }]])
  const result = forecast(usd, [...sources, missing])
  assert.equal(result.status, 'incomplete')
  assert.equal(result.earliest, null)
})

test('Playwright exercises the iframe and Finance backend at phone and desktop widths', async () => {
  const app = await readFile(new URL('./index.html', import.meta.url), 'utf8')
  const host = createServer(async (request, response) => {
    if (request.url === '/finance') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; sandbox allow-scripts")
      response.end(app)
      return
    }
    if (request.url === '/run' && request.method === 'POST') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const input = JSON.parse(Buffer.concat(chunks).toString())
      const result = await finance.fetch(new Request('https://fixture.invalid/run', {
        method: 'POST', body: JSON.stringify({ input, sources }),
      }))
      response.end(await result.text())
      return
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>App</title>
      <iframe title="Finance" sandbox="allow-scripts" width="100%" height="1950" style="border:0" src="/finance"></iframe>
      <script>document.querySelector('iframe').addEventListener('load', event => {
        const channel = new MessageChannel()
        channel.port1.onmessage = async ({data}) => {
          const response = await fetch('/run', {method:'POST', body: JSON.stringify(data.input)})
          channel.port1.postMessage({id: data.id, result: await response.json()})
        }
        event.target.contentWindow.postMessage({type:'zugoid-app-connect'}, '*', [channel.port2])
      });</script>`)
  })
  await new Promise((resolve) => host.listen(0, '127.0.0.1', resolve))
  let browser
  try {
    browser = await chromium.launch({ executablePath: process.env.FINANCE_TEST_CHROMIUM || undefined })
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 850 }, timezoneId: 'Asia/Ho_Chi_Minh' })
      await page.clock.setFixedTime(new Date('2026-12-03T03:00:00Z'))
      await page.goto('http://127.0.0.1:' + host.address().port)
      const frame = page.frameLocator('iframe')
      await frame.getByText('Визаран', { exact: true }).waitFor()
      await frame.getByLabel('Цена покупки').fill('1000')
      await frame.getByLabel('Горизонт').selectOption('30')
      await frame.getByRole('button', { name: 'Посчитать' }).click()
      await frame.getByText(/^10 декабря 2026/).waitFor({ timeout: 3000 }).catch(async (error) => {
        throw new Error(await frame.locator('#result').innerText() + ': ' + await frame.locator('#result-detail').innerText(), { cause: error })
      })
      await frame.getByLabel('Задержка доходов, дней').fill('4')
      await frame.getByRole('button', { name: 'Посчитать' }).click()
      await frame.getByText(/^14 декабря 2026/).waitFor({ timeout: 3000 })
      await frame.getByText('Банк X', { exact: true }).waitFor()
      assert.equal(await frame.locator('html').evaluate(node => node.scrollWidth <= node.clientWidth), true)
      if (process.env.FINANCE_TEST_SHOTS) {
        await page.screenshot({ path: process.env.FINANCE_TEST_SHOTS + '/finance-' + width + '.png' })
      }
      await page.close()
    }
  } finally {
    await browser?.close()
    await new Promise(resolve => host.close(resolve))
  }
})

test('portable Finance separates currencies, sorts signed transactions and recomputes after trash', async () => {
  const { financePackage } = await import('./package.mjs')
  const { html } = await financePackage()
  const browser = await chromium.launch({ executablePath: process.env.FINANCE_TEST_CHROMIUM || undefined })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 850 }, timezoneId: 'Asia/Ho_Chi_Minh' })
    page.setDefaultTimeout(5000)
    await page.route('https://finance.test/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
    await page.goto('https://finance.test/')
    await page.clock.setFixedTime(new Date('2026-12-03T03:00:00Z'))
    await page.evaluate(() => {
      const store = {
        accounts: [
          { title: 'Card', values: { Balance: 100, 'Balance date': '2026-12-01', Currency: 'USD' } },
          { title: 'Wallet', values: { Balance: 500, Currency: 'VND' } },
        ],
        transactions: [{ id: 'old', title: 'Book', version: 1, values: { Account: 'Card', Amount: -10, Date: '2026-12-02', Currency: 'USD' } }],
      }
      window.zugoid = {
        read(source) {
          const records = store[source] ?? []
          return { total: records.length, records, nextPage: null }
        },
        call(input) {
          if (input.action === 'create') store[input.source].push({ ...input, id: input.requestId, version: 1 })
          else if (input.action === 'trash') store[input.source] = store[input.source].filter(row => row.id !== input.recordId)
        },
      }
    })
    await page.setContent(html)
    await page.locator('#balance').getByText(/90,00/).waitFor()
    await page.locator('#book summary').click()
    await page.locator('#kind').selectOption('5')
    await page.locator('#title').fill('Coffee')
    await page.locator('[name="Amount"]').fill('-2.50')
    await page.locator('[name="Account"]').selectOption('Card')
    await page.locator('#save').click()
    await page.locator('#balance').getByText(/87,50/).waitFor()
    assert.deepEqual(await page.locator('#history b').allTextContents(), ['Coffee', 'Book'])
    await page.locator('#currency').selectOption('VND')
    await page.locator('#balance').getByText(/500/).waitFor()
    assert.equal(await page.locator('#history li').count(), 0)
    await page.locator('#currency').selectOption('USD')
    await page.locator('#book summary').click()
    await page.locator('#row').selectOption({ label: 'Coffee' })
    await page.locator('#remove').click()
    await page.locator('#balance').getByText(/90,00/).waitFor()
    assert.deepEqual(await page.locator('#history b').allTextContents(), ['Book'])
  } finally { await browser.close() }
})
