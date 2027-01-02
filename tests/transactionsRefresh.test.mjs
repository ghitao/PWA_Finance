import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createServer } from 'vite'

let server
let api
const originalFetch = globalThis.fetch
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  api = await server.ssrLoadModule('/src/api/dbApi.ts')
})
beforeEach(() => api.clearRemoteDbCache())
after(async () => { globalThis.fetch = originalFetch; await server?.close() })

test('refreshes previously cached transaction pages after creating a note', async () => {
  let created = false
  let pageReads = 0
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body)
    if (body.action === 'addItem') { created = true; return json({ ok: true }) }
    if (body.table === 'settings') return json({ ok: true, data: [] })
    if (body.table === 'transactions') {
      if (body.limit !== 500) pageReads++
      const data = created ? [{ id: 2, trType: 'EXPENSE', trDescription: 'New note', trValueBase: -5, trValueRef: -1 }] : []
      return json({ ok: true, data, pagination: { totalRows: data.length }, summary: { totals: { trValueBase: -5, trValueRef: -1 } } })
    }
    throw new Error('Unexpected request')
  }
  const first = await api.inspectRemoteDb({ transactionsLimit: 10 })
  assert.equal(first.latestTransactions.rows.length, 0)
  await api.addTransaction({})
  const refreshed = await api.inspectRemoteDb({ transactionsLimit: 10 })
  assert.equal(refreshed.latestTransactions.rows.length, 1)
  assert.equal(refreshed.latestTransactions.rows[0][refreshed.latestTransactions.columns.indexOf('trDescription')], 'New note')
  assert.equal(pageReads, 2)
})


test('sums the complete filtered transaction set when the API omits aggregate totals', async () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1,
    trType: 'EXPENSE',
    trValueBase: index + 1,
    trValueRef: (index + 1) * 2,
  }))
  const requestedBodies = []
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body)
    requestedBodies.push(body)
    if (body.table === 'settings') return json({ ok: true, data: [] })
    if (body.table !== 'transactions') throw new Error('Unexpected request')
    if (body.limit === 10) return json({ ok: true, data: rows.slice(0, 10), pagination: { totalRows: rows.length } })
    if (body.sumBy) return json({ ok: true, data: rows, pagination: { totalRows: rows.length } })
    return json({ ok: true, data: [] })
  }

  const result = await api.inspectRemoteDb({ transactionsLimit: 10, transactionsTypeFilter: 'EXPENSE' })
  assert.equal(result.latestTransactions.sumTrValueBase, 78)
  assert.equal(result.latestTransactions.sumTrValueRef, 156)
  assert.equal(result.latestTransactions.sumBaseScope, 'all')
  assert.equal(result.latestTransactions.sumRefScope, 'all')
  assert.ok(requestedBodies.some((body) => body.limit === 500 && body.sumBy && body.filters.trType === 'EXPENSE'))
})

test('invalidates cached transaction pages when a write response is uncertain', async () => {
  let created = false
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body)
    if (body.action === 'addItem') { created = true; return json({ ok: false }, 503) }
    if (body.table === 'settings') return json({ ok: true, data: [] })
    const data = created ? [{ id: 3, trType: 'EXPENSE' }] : []
    return json({ ok: true, data, pagination: { totalRows: data.length } })
  }
  assert.equal((await api.inspectRemoteDb({ transactionsLimit: 10 })).latestTransactions.rows.length, 0)
  await assert.rejects(api.addTransaction({}))
  assert.equal((await api.inspectRemoteDb({ transactionsLimit: 10 })).latestTransactions.rows.length, 1)
})

test('an old rejected read cannot evict a newer transaction page request', async () => {
  let rejectOld
  let resolveNew
  let reads = 0
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body)
    if (body.table === 'settings' || body.limit === 500) return json({ ok: true, data: [] })
    if (++reads === 1) return new Promise((_resolve, reject) => { rejectOld = reject })
    if (reads === 2) return new Promise((resolve) => { resolveNew = resolve })
    throw new Error('Unexpected duplicate page request')
  }
  const old = api.inspectRemoteDb({ transactionsLimit: 10 })
  while (!rejectOld) await new Promise((resolve) => setTimeout(resolve, 0))
  api.clearRemoteDbCache()
  const newer = api.inspectRemoteDb({ transactionsLimit: 10 })
  while (!resolveNew) await new Promise((resolve) => setTimeout(resolve, 0))
  rejectOld(new Error('old request failed'))
  await assert.rejects(old)
  const duplicate = api.inspectRemoteDb({ transactionsLimit: 10 })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(reads, 2)
  resolveNew(json({ ok: true, data: [], pagination: { totalRows: 0 } }))
  await Promise.all([newer, duplicate])
})
