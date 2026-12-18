import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let getRemoteCurrencyRate
let currencyDateTimestamp
let getFixerLog
let subscribeFixerLog
const originalFetch = globalThis.fetch

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  ;({ getRemoteCurrencyRate } = await server.ssrLoadModule('/src/api/dbApi.ts'))
  ;({ currencyDateTimestamp } = await server.ssrLoadModule('/src/sqlite/currencyDate.ts'))
  ;({ getFixerLog, subscribeFixerLog } = await server.ssrLoadModule('/src/api/fixerLog.ts'))
})

after(async () => {
  globalThis.fetch = originalFetch
  await server?.close()
})

const json = (body, status = 200) => new Response(JSON.stringify(body), { status })

test('uses a matching stored rate without contacting Fixer', async () => {
  const date = currencyDateTimestamp('2026-12-18')
  let calls = 0
  globalThis.fetch = async (_url, options) => {
    calls++
    assert.equal(JSON.parse(options.body).action, 'getItems')
    return json({ ok: true, data: [{ Currency: 'RON', refCurrency: 'EUR', Date: String(date), Value: '5.1' }] })
  }
  assert.equal((await getRemoteCurrencyRate('RON', '2026-12-18', '')).value, 5.1)
  assert.equal(calls, 1)
})

test('fetches a missing dated rate and persists it before returning', async () => {
  const requests = []
  globalThis.fetch = async (url, options) => {
    if (url instanceof URL) {
      requests.push('fixer')
      assert.equal(url.protocol, 'https:')
      assert.equal(url.pathname, '/api/2026-12-18')
      assert.equal(url.searchParams.get('symbols'), 'RON')
      return json({ success: true, date: '2026-12-18', base: 'EUR', rates: { RON: 5.2 } })
    }
    const body = JSON.parse(options.body)
    requests.push(body.action)
    if (body.action === 'getItems') return json({ ok: true, data: [] })
    assert.equal(body.table, 'currencies')
    assert.deepEqual(body.fields, { Currency: 'RON', refCurrency: 'EUR', Date: String(currencyDateTimestamp('2026-12-18')), Value: '5.2' })
    return json({ ok: true })
  }
  assert.equal((await getRemoteCurrencyRate('RON', '2026-12-18', 'test-key')).value, 5.2)
  assert.deepEqual(requests, ['getItems', 'fixer', 'addItem'])
})

test('does not contact Fixer if database lookup fails', async () => {
  let calls = 0
  globalThis.fetch = async () => { calls++; return json({ ok: false }, 503) }
  await assert.rejects(getRemoteCurrencyRate('RON', '2026-12-18', 'test-key'))
  assert.equal(calls, 1)
})

test('shares concurrent cache misses and writes a single rate', async () => {
  const requests = []
  globalThis.fetch = async (url, options) => {
    if (url instanceof URL) {
      requests.push('fixer')
      await new Promise((resolve) => setTimeout(resolve, 10))
      return json({ success: true, date: '2026-12-18', base: 'EUR', rates: { RON: 5 } })
    }
    const body = JSON.parse(options.body)
    requests.push(body.action)
    return json(body.action === 'getItems' ? { ok: true, data: [] } : { ok: true })
  }
  const rates = await Promise.all([
    getRemoteCurrencyRate('RON', '2026-12-18', 'test-key'),
    getRemoteCurrencyRate('RON', '2026-12-18', 'test-key'),
  ])
  assert.equal(rates[0].value, 5)
  assert.equal(rates[1].value, 5)
  assert.deepEqual(requests, ['getItems', 'fixer', 'addItem'])
})

test('fetches all missing currencies together and saves each rate', async () => {
  const writes = []
  const fixerRequests = []
  globalThis.fetch = async (url, options) => {
    if (url instanceof URL) {
      fixerRequests.push(url)
      return json({ success: true, timestamp: 1797119999, historical: true, base: 'EUR', date: '2026-12-12', rates: { RON: 5.346374, HUF: 367.977978 } })
    }
    const body = JSON.parse(options.body)
    if (body.action === 'getItems') return json({ ok: true, data: [] })
    writes.push(body.fields)
    return json({ ok: true })
  }
  const [ron, huf, eur] = await Promise.all([
    getRemoteCurrencyRate('RON', '2026-12-12', 'test-key'),
    getRemoteCurrencyRate('HUF', '2026-12-12', 'test-key'),
    getRemoteCurrencyRate('EUR', '2026-12-12', 'test-key'),
  ])
  assert.equal(ron.value, 5.346374)
  assert.equal(huf.value, 367.977978)
  assert.equal(eur.value, 1)
  assert.equal(fixerRequests.length, 1)
  assert.deepEqual(fixerRequests[0].searchParams.get('symbols').split(',').sort(), ['HUF', 'RON'])
  assert.deepEqual(writes.map((row) => row.Currency).sort(), ['HUF', 'RON'])
  assert.ok(writes.every((row) => row.refCurrency === 'EUR' && row.Date === String(currencyDateTimestamp('2026-12-12'))))
})

test('requests only currencies missing from the database', async () => {
  let symbols
  const writes = []
  globalThis.fetch = async (url, options) => {
    if (url instanceof URL) {
      symbols = url.searchParams.get('symbols')
      return json({ success: true, date: '2026-12-12', base: 'EUR', rates: { HUF: 367.9 } })
    }
    const body = JSON.parse(options.body)
    if (body.action === 'addItem') { writes.push(body.fields.Currency); return json({ ok: true }) }
    return json({ ok: true, data: body.filters.Currency === 'RON' ? [{ Currency: 'RON', refCurrency: 'EUR', Date: currencyDateTimestamp('2026-12-12'), Value: '5.3' }] : [] })
  }
  const [ron, huf] = await Promise.all([
    getRemoteCurrencyRate('RON', '2026-12-12', 'test-key'),
    getRemoteCurrencyRate('HUF', '2026-12-12', 'test-key'),
  ])
  assert.equal(ron.value, 5.3)
  assert.equal(huf.value, 367.9)
  assert.equal(symbols, 'HUF')
  assert.deepEqual(writes, ['HUF'])
})

test('collects currencies arriving while cache lookups are running', async () => {
  let symbols
  let firstLookupStarted
  const started = new Promise((resolve) => { firstLookupStarted = resolve })
  let releaseLookup
  const release = new Promise((resolve) => { releaseLookup = resolve })
  globalThis.fetch = async (url, options) => {
    if (url instanceof URL) {
      symbols = url.searchParams.get('symbols')
      return json({ success: true, date: '2026-12-12', base: 'EUR', rates: { RON: 5, HUF: 368 } })
    }
    const body = JSON.parse(options.body)
    if (body.action === 'addItem') return json({ ok: true })
    if (body.filters.Currency === 'RON') { firstLookupStarted(); await release }
    return json({ ok: true, data: [] })
  }
  const ron = getRemoteCurrencyRate('RON', '2026-12-12', 'test-key')
  await started
  const huf = getRemoteCurrencyRate('HUF', '2026-12-12', 'test-key')
  releaseLookup()
  await Promise.all([ron, huf])
  assert.deepEqual(symbols.split(',').sort(), ['HUF', 'RON'])
})

test('persists valid rates even if another symbol is missing from the response', async () => {
  const writes = []
  globalThis.fetch = async (url, options) => {
    if (url instanceof URL) return json({ success: true, date: '2026-12-12', base: 'EUR', rates: { RON: 5 } })
    const body = JSON.parse(options.body)
    if (body.action === 'getItems') return json({ ok: true, data: [] })
    writes.push(body.fields.Currency)
    return json({ ok: true })
  }
  const [ron, huf] = await Promise.allSettled([
    getRemoteCurrencyRate('RON', '2026-12-12', 'test-key'),
    getRemoteCurrencyRate('HUF', '2026-12-12', 'test-key'),
  ])
  assert.equal(ron.status, 'fulfilled')
  assert.equal(huf.status, 'rejected')
  assert.deepEqual(writes, ['RON'])
})

test('rejects invalid provider data and unconfirmed writes', async () => {
  let writes = 0
  globalThis.fetch = async (url, options) => {
    if (url instanceof URL) return json({ success: true, date: '2026-12-17', base: 'EUR', rates: { RON: 5 } })
    const body = JSON.parse(options.body)
    if (body.action === 'addItem') writes++
    return json({ ok: true, data: [] })
  }
  await assert.rejects(getRemoteCurrencyRate('RON', '2026-12-18', 'test-key'))
  assert.equal(writes, 0)
  globalThis.fetch = async (url, options) => {
    if (url instanceof URL) return json({ success: true, date: '2026-12-18', base: 'EUR', rates: { RON: 5 } })
    return json(JSON.parse(options.body).action === 'getItems' ? { ok: true, data: [] } : { ok: false })
  }
  await assert.rejects(getRemoteCurrencyRate('RON', '2026-12-18', 'test-key'))
})

test('rejects invalid dates and does not request a rate for EUR itself', async () => {
  globalThis.fetch = async () => { throw new Error('Unexpected request') }
  await assert.rejects(getRemoteCurrencyRate('RON', '2026-02-30', 'test-key'))
  assert.equal((await getRemoteCurrencyRate('EUR', '2026-12-18', '')).value, 1)
})

test('logs a single batched request without storing the API key', async () => {
  const count = getFixerLog().length
  let release
  let notifyStarted
  const started = new Promise((resolve) => { notifyStarted = resolve })
  const wait = new Promise((resolve) => { release = resolve })
  let updates = 0
  const unsubscribe = subscribeFixerLog(() => { updates++ })
  globalThis.fetch = async (url, options) => {
    if (url instanceof URL) {
      notifyStarted()
      await wait
      return json({ success: true, date: '2026-12-12', base: 'EUR', rates: { RON: 5, HUF: 368 } })
    }
    return json(JSON.parse(options.body).action === 'getItems' ? { ok: true, data: [] } : { ok: true })
  }
  const requests = Promise.all([
    getRemoteCurrencyRate('RON', '2026-12-12', 'private-test-key'),
    getRemoteCurrencyRate('HUF', '2026-12-12', 'private-test-key'),
  ])
  await started
  assert.equal(getFixerLog().length, Math.min(10, count + 1))
  const pending = getFixerLog()[0]
  assert.equal(pending.status, 'pending')
  assert.equal(pending.date, '2026-12-12')
  assert.equal(pending.base, 'EUR')
  assert.deepEqual(pending.currencies, ['HUF', 'RON'])
  assert.ok(Number.isFinite(pending.requestedAt))
  release()
  await requests
  assert.equal(getFixerLog()[0].status, 200)
  assert.ok(updates >= 2)
  assert.equal(JSON.stringify(getFixerLog()).includes('private-test-key'), false)
  unsubscribe()
})

test('logs HTTP failures, provider errors and network errors', async () => {
  const count = getFixerLog().length
  let outcome = 'http'
  globalThis.fetch = async (url) => {
    if (!(url instanceof URL)) return json({ ok: true, data: [] })
    if (outcome === 'http') return json({ error: 'unauthorized' }, 401)
    if (outcome === 'provider') return json({ success: false, error: { code: 101 } })
    throw new Error('network error containing private-test-key')
  }
  await assert.rejects(getRemoteCurrencyRate('RON', '2026-12-12', 'private-test-key'))
  assert.equal(getFixerLog()[0].status, 401)
  outcome = 'provider'
  await assert.rejects(getRemoteCurrencyRate('RON', '2026-12-12', 'private-test-key'))
  assert.equal(getFixerLog()[0].status, 200)
  assert.equal(getFixerLog()[0].providerErrorCode, 101)
  outcome = 'network'
  await assert.rejects(getRemoteCurrencyRate('RON', '2026-12-12', 'private-test-key'))
  assert.equal(getFixerLog()[0].status, 'network-error')
  assert.equal(getFixerLog().length, Math.min(10, count + 3))
  assert.equal(JSON.stringify(getFixerLog()).includes('private-test-key'), false)
})

test('does not log cache hits as Fixer requests', async () => {
  const count = getFixerLog().length
  globalThis.fetch = async () => json({ ok: true, data: [{ Currency: 'RON', refCurrency: 'EUR', Date: currencyDateTimestamp('2026-12-12'), Value: '5' }] })
  await getRemoteCurrencyRate('RON', '2026-12-12', 'unused-key')
  assert.equal(getFixerLog().length, count)
})

