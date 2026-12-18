import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createServer } from 'vite'
import initSqlJs from 'sql.js'

let server
let getLatestRemoteCurrencyRows
let clearRemoteDbCache
let getLatestLocalCurrencyRows
let selectLatestCurrencyRows
let currencyDateTimestamp
const originalFetch = globalThis.fetch

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  ;({ getLatestRemoteCurrencyRows, clearRemoteDbCache } = await server.ssrLoadModule('/src/api/dbApi.ts'))
  ;({ getLatestLocalCurrencyRows } = await server.ssrLoadModule('/src/sqlite/localSqlite.ts'))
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

test('fetches all remote pages and never contacts Fixer', async () => {
  const calls = []
  const firstPage = Array.from({ length: 500 }, () => ({ Date: '2026-01-01', Currency: 'RON', refCurrency: 'EUR', Value: 4 }))
  globalThis.fetch = async (url, options) => {
    assert.equal(typeof url, 'string')
    const body = JSON.parse(options.body)
    calls.push(body)
    return json({ ok: true, data: body.page === 1 ? firstPage : [
      { Date: '2026-12-01', Currency: 'HUF', refCurrency: 'EUR', Value: '310.52' },
      { Date: currencyDateTimestamp('2026-12-02'), Currency: 'RON', refCurrency: 'EUR', Value: 4 },
    ] })
  }
  const rows = await getLatestRemoteCurrencyRows()
  assert.equal(calls.length, 2)
  assert.ok(calls.every((call) => call.action === 'getItems' && call.table === 'currencies' && call.orderBy === 'Date'))
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.slice(0, 2), [
    { date: '2026-12-02', referenceCurrency: 'EUR', currency: 'RON', value: 4 },
    { date: '2026-12-01', referenceCurrency: 'EUR', currency: 'HUF', value: 310.52 },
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

