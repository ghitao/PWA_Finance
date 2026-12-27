import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createServer } from 'vite'
import initSqlJs from 'sql.js'

let server
let getLatestRemoteCurrencyRows
let clearRemoteDbCache
let getLatestLocalCurrencyRows
let getLocalExpenseDestinationTotals
let getLocalBudgetDestinationTotals
let selectLatestCurrencyRows
let currencyDateTimestamp
const originalFetch = globalThis.fetch

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  ;({ getLatestRemoteCurrencyRows, clearRemoteDbCache } = await server.ssrLoadModule('/src/api/dbApi.ts'))
  ;({ getLatestLocalCurrencyRows, getLocalExpenseDestinationTotals, getLocalBudgetDestinationTotals } = await server.ssrLoadModule('/src/sqlite/localSqlite.ts'))
  ;({ selectLatestCurrencyRows } = await server.ssrLoadModule('/src/sqlite/currencyRows.ts'))
  ;({ currencyDateTimestamp } = await server.ssrLoadModule('/src/sqlite/currencyDate.ts'))
})

beforeEach(() => clearRemoteDbCache())

after(async () => {
  globalThis.fetch = originalFetch
  await server?.close()
})

const json = (body, status = 200) => new Response(JSON.stringify(body), { status })

test('selects the five newest valid rows across date formats and currencies', () => {
  const row = (date, currency, value = 5, referenceCurrency = 'EUR') => ({ date, currency, value, referenceCurrency })
  const rows = selectLatestCurrencyRows([
    row('2026-12-01', 'HUF', '310.52'),
    row(String(currencyDateTimestamp('2026-12-03')), 'RON', '4,5'),
    row(currencyDateTimestamp('2026-12-02') / 1000, 'USD', 2, 'GBP'),
    row('2026-12-04', 'GBP', 3),
    row('2026-12-05', 'CHF', 4),
    row('2026-12-06', 'JPY', 5),
    row('2026-12-30', 'HUF', 0),
    row('2026-12-30', 'HUF', 'bad'),
    row('2026-02-30', 'HUF', 4),
    row(null, 'RON', 4),
  ])
  assert.deepEqual(rows.map((item) => item.date), ['2026-12-06', '2026-12-05', '2026-12-04', '2026-12-03', '2026-12-02'])
  assert.equal(rows[3].value, 4.5)
  assert.equal(rows[4].referenceCurrency, 'GBP')
})

test('fetches the ten newest remote currency rows in one call and never contacts Fixer', async () => {
  const calls = []
  const currencyCodes = ['RON', 'USD', 'EUR', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'NZD', 'SEK']
  const responseRows = Array.from({ length: 10 }, (_, index) => {
    const day = String(10 - index).padStart(2, '0')
    return { Date: `2026-12-${day}`, Currency: currencyCodes[index], refCurrency: 'EUR', Value: index + 1 }
  })
  globalThis.fetch = async (url, options) => {
    assert.equal(typeof url, 'string')
    const body = JSON.parse(options.body)
    calls.push(body)
    return json({ ok: true, data: responseRows })
  }
  const rows = await getLatestRemoteCurrencyRows()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], {
    action: 'getItems',
    table: 'currencies',
    orderBy: 'Date',
    orderDir: 'DESC',
    page: 1,
    limit: 10,
  })
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map((row) => row.date), [
    '2026-12-10', '2026-12-09', '2026-12-08', '2026-12-07', '2026-12-06',
  ])
})

test('reports remote lookup errors instead of showing stale results', async () => {
  globalThis.fetch = async () => json({ ok: false }, 503)
  await assert.rejects(getLatestRemoteCurrencyRows())
})

test('returns an empty list when no currency rates exist', async () => {
  globalThis.fetch = async () => json({ ok: true, data: [] })
  assert.deepEqual(await getLatestRemoteCurrencyRows(), [])
})

test('filters local expense totals to the applied date range', async () => {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  db.run('CREATE TABLE transactions (trType TEXT, trDestination TEXT, trDate INTEGER, trValueBase_Dest REAL, trValueRef_Dest REAL, boRemindMe TEXT, trEvent TEXT)')
  const inRange = Date.UTC(2026, 11, 5)
  const afterRange = Date.UTC(2027, 0, 1)
  db.run(`INSERT INTO transactions VALUES
    ('EXPENSE', 'Rent', ${inRange}, -100, -20, '0', 'Home'),
    ('EXPENSE', 'Rent', ${inRange}, -80, -16, '0', 'Travel'),
    ('EXPENSE', 'Rent', ${afterRange}, -200, -40, '0', 'Home'),
    ('BUDGET', 'Rent', ${inRange}, -150, -30, '0', 'Home'),
    ('INCOME', 'Rent', ${inRange}, 500, 100, '0', 'Home')`)
  const bytes = db.export()
  db.close()
  const file = new File([bytes], 'transactions.db')

  assert.deepEqual(await getLocalExpenseDestinationTotals(file, false, '2026-12-01', '2026-12-31', 'Home'), [
    { name: 'Rent', expenseBase: -100, expenseRef: -20, budgetBase: -150, budgetRef: -30 },
  ])
})

test('groups local income, expense and budget totals for the selected month', async () => {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  db.run('CREATE TABLE transactions (trType TEXT, trSubType TEXT, trDestination TEXT, trDate INTEGER, trValueBase_Dest REAL, trValueRef_Dest REAL, boRemindMe TEXT)')
  const inRange = Date.UTC(2026, 11, 5)
  const outOfRange = Date.UTC(2027, 0, 1)
  db.run(`INSERT INTO transactions VALUES
    ('INCOME', '', 'Salary', ${inRange}, 1000, 200, '0'),
    ('BUDGET', 'INCOME', 'Salary', ${inRange}, 900, 180, '0'),
    ('BUDGET', 'EXPENSE', 'Salary', ${inRange}, -10, -2, '0'),
    ('EXPENSE', '', 'Food_Raw', ${inRange}, -120, -24, '0'),
    ('BUDGET', 'EXPENSE', 'Food_Raw', ${inRange}, -150, -30, '0'),
    ('BUDGET', 'INCOME', 'Food_Raw', ${inRange}, 25, 5, '0'),
    ('INCOME', '', 'Salary', ${outOfRange}, 5000, 1000, '0')`)
  const bytes = db.export()
  db.close()
  const file = new File([bytes], 'transactions.db')

  assert.deepEqual(await getLocalBudgetDestinationTotals(file, false, '2026-12-01', '2026-12-31'), [
    {
      name: 'Food_Raw',
      incomeBase: 0,
      incomeRef: 0,
      expenseBase: -120,
      expenseRef: -24,
      incomeBudgetBase: 25,
      incomeBudgetRef: 5,
      expenseBudgetBase: -150,
      expenseBudgetRef: -30,
      hasIncome: false,
      hasExpense: true,
      hasIncomeBudget: true,
      hasExpenseBudget: true,
    },
    {
      name: 'Salary',
      incomeBase: 1000,
      incomeRef: 200,
      expenseBase: 0,
      expenseRef: 0,
      incomeBudgetBase: 900,
      incomeBudgetRef: 180,
      expenseBudgetBase: -10,
      expenseBudgetRef: -2,
      hasIncome: true,
      hasExpense: false,
      hasIncomeBudget: true,
      hasExpenseBudget: true,
    },
  ])
})

test('reads the newest currencies from a real SQLite file without changing it', async () => {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  db.run('CREATE TABLE currencies (Date TEXT, refCurrency TEXT, Currency TEXT, Value REAL)')
  db.run("INSERT INTO currencies VALUES ('2026-12-01', 'EUR', 'HUF', 310.52), ('2026-12-02', 'EUR', 'RON', 4)")
  const bytes = db.export()
  db.close()
  const file = new File([bytes], 'currencies.db')
  assert.deepEqual(await getLatestLocalCurrencyRows(file), [
    { date: '2026-12-02', referenceCurrency: 'EUR', currency: 'RON', value: 4 },
    { date: '2026-12-01', referenceCurrency: 'EUR', currency: 'HUF', value: 310.52 },
  ])
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes)
})

