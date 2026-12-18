import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { createServer } from 'vite'

let server
let api
const originalFetch = globalThis.fetch
const originalNow = Date.now
const originalWindow = globalThis.window
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  api = await server.ssrLoadModule('/src/api/dbApi.ts')
})
beforeEach(() => api.clearRemoteDbCache())
afterEach(() => {
  globalThis.fetch = originalFetch
  Date.now = originalNow
  if (originalWindow === undefined) delete globalThis.window
  else globalThis.window = originalWindow
})
after(async () => { await server?.close() })

test('deduplicates in-flight and repeated account and period requests', async () => {
  const calls = []
  globalThis.fetch = async (_url, options) => {
    calls.push(JSON.parse(options.body))
    await new Promise((resolve) => setTimeout(resolve, 5))
    return json({ ok: true, data: [{}], summary: { totals: { trValueBase: 12, trValueRef: 3 } } })
  }
  const [accounts, sameAccounts, monthly, sameMonth] = await Promise.all([
    api.getAccountTotals(['A', 'B']), api.getAccountTotals(['A', 'B']),
    api.getMonthlyTotals(2026, 11), api.getMonthlyTotals(2026, 11),
  ])
  assert.equal(calls.length, 5)
  assert.deepEqual(accounts, [{ name: 'A', base: 12, ref: 3 }, { name: 'B', base: 12, ref: 3 }])
  assert.deepEqual(sameAccounts, accounts)
  assert.deepEqual(sameMonth, monthly)
  await api.getAccountTotals(['A', 'B'])
  await api.getMonthlyTotals(2026, 11)
  assert.equal(calls.length, 5)
  assert.equal(calls.filter((call) => call.filters.trSource).length, 2)
  assert.equal(calls.filter((call) => call.filters.trType).length, 3)
})

test('expires completed results after 30 seconds', async () => {
  let now = 100_000
  let calls = 0
  Date.now = () => now
  globalThis.fetch = async () => { calls++; return json({ ok: true, data: [], summary: { totals: { trValueBase: 1, trValueRef: 2 } } }) }
  await api.getAccountTotals(['A'])
  now += 29_999
  await api.getAccountTotals(['A'])
  assert.equal(calls, 1)
  now += 1
  await api.getAccountTotals(['A'])
  assert.equal(calls, 2)
})

test('retries failed reads rather than caching errors', async () => {
  let calls = 0
  globalThis.fetch = async () => { calls++; return calls === 1 ? json({ ok: false }, 503) : json({ ok: true, data: [] }) }
  await assert.rejects(api.getAccountTotals(['A']))
  await api.getAccountTotals(['A'])
  assert.equal(calls, 2)
})

test('shares currency page requests across concurrent dashboard loads', async () => {
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    await new Promise((resolve) => setTimeout(resolve, 5))
    return json({ ok: true, data: [{ Date: '2026-12-01', refCurrency: 'EUR', Currency: 'RON', Value: 5 }] })
  }
  const [first, second] = await Promise.all([api.getLatestRemoteCurrencyRows(), api.getLatestRemoteCurrencyRows()])
  assert.deepEqual(first, second)
  assert.equal(first[0].currency, 'RON')
  assert.equal(calls, 1)
})

test('invalidates cached reads after both successful and uncertain writes', async () => {
  let reads = 0
  let failWrite = false
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body)
    if (body.action === 'getItems') {
      reads++
      return json({ ok: true, data: [], summary: { totals: { trValueBase: reads, trValueRef: 0 } } })
    }
    return failWrite ? json({ ok: false }, 503) : json({ ok: true })
  }
  assert.equal((await api.getAccountTotals(['A']))[0].base, 1)
  await api.addTransaction({})
  assert.equal((await api.getAccountTotals(['A']))[0].base, 2)
  failWrite = true
  await assert.rejects(api.addTransaction({}))
  assert.equal((await api.getAccountTotals(['A']))[0].base, 3)
})

test('isolates cached reads between API keys', async () => {
  let key = 'first'
  let calls = 0
  globalThis.window = { localStorage: { getItem: () => key } }
  globalThis.fetch = async () => { calls++; return json({ ok: true, data: [] }) }
  await api.getAccountTotals(['A'])
  key = 'second'
  await api.getAccountTotals(['A'])
  assert.equal(calls, 2)
})

test('does not reinsert stale in-flight results after invalidation', async () => {
  let resolveFirst
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    if (calls === 1) return new Promise((resolve) => { resolveFirst = resolve })
    return json({ ok: true, data: [], summary: { totals: { trValueBase: 2, trValueRef: 0 } } })
  }
  const first = api.getAccountTotals(['A'])
  api.clearRemoteDbCache()
  assert.equal((await api.getAccountTotals(['A']))[0].base, 2)
  resolveFirst(json({ ok: true, data: [], summary: { totals: { trValueBase: 1, trValueRef: 0 } } }))
  await first
  assert.equal((await api.getAccountTotals(['A']))[0].base, 2)
  assert.equal(calls, 2)
})
