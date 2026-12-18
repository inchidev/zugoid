import { createLedger } from './ledger.js'
import { readFile, writeFile } from 'node:fs/promises'
const file = name => readFile(new URL(name, import.meta.url), 'utf8')
const text = 'text', number = 'number', date = 'date', boolean = 'boolean'
const Currency = text, Amount = number
const tables = {
  Accounts: { Balance: number, Currency, 'Balance date': date, Reserve: number },
  Income: { 'Expected date': date, Amount, Currency, Received: boolean },
  Debts: { 'Due date': date, Outstanding: number, Receivable: boolean, Currency, 'Monthly payment': number, 'Payments remaining': number, 'Final payment': number },
  Recurring: { 'Next date': date, Amount, Currency, Frequency: text, Active: boolean },
  Purchases: { 'Target date': date, Budget: number, Currency, Purchased: boolean },
  Transactions: { Date: date, Amount, Currency, Account: text },
}
export async function financePackage() {
  const resources = Object.entries(tables).map(([label, schema]) => ({
    key: label.toLowerCase(), label, fields: Object.entries(schema).map(([name, type]) => ({ name, type })),
    actions: ['create', 'update', 'trash'],
    examples: label === 'Accounts' ? [{ title: 'Демо', values: { Balance: 1200, Currency: 'USD', Reserve: 200 } }] : [],
  }))
  const [page, worker] = await Promise.all(['index.html', 'worker.mjs'].map(file))
  const forecast = worker.split('export default')[0].replace('export function forecast', 'function forecast')
  const html = page.replace('window.addEventListener(\'message\', event => {', 'if (!window.zugoid) window.addEventListener(\'message\', event => {')
    .replace('</body>', () => '<script>\n{\n' + forecast + '\nconst resources=' + JSON.stringify(resources) + '\n' + 'port = (' + createLedger.toString() + ')()\ncalculate()\n}\n</script></body>')
  return { format: 'zugoid-app-v2', id: 'finance', version: '2.1.0', resources, handlers: [{
    name: 'available', reads: ['accounts'],
    code: 'return data.accounts.filter(r => r.values.Currency === input.currency).reduce((n, r) => n + (r.values.Balance ?? 0) - (r.values.Reserve ?? 0), 0)',
  }], html: html.trim() }
}
if (import.meta.main) await writeFile(process.argv[2] ?? 'finance.zugoid.json', JSON.stringify(await financePackage()))
