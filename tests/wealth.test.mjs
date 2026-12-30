import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let wealth
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  wealth = await server.ssrLoadModule('/src/wealth.ts')
})
after(async () => { await server?.close() })

test('loads all grouped Wealth values and adds signed base and reference totals', async () => {
  const calls = []
  const fetchPage = async (body) => {
    calls.push(body)
    const data = body.groupBy === 'trSource_id'
      ? body.page === 1
        ? [{ trSource_id: 1, sum_trValueBase: '100', sum_trValueRef: '20' }]
        : [{ trSource_id: 2, sum_trValueBase: '-10', sum_trValueRef: '-2' }]
      : body.groupBy === 'trEvent_id'
        ? [{ trEvent_id: 3, sum_trValueBase_Dest: '2', sum_trValueRef_Dest: '0.5' }]
        : [{ trDestination_id: 4, sum_trValueBase_Dest: '-30', sum_trValueRef_Dest: '-6' }]
    return { rows: data, totalPages: body.groupBy === 'trSource_id' ? 2 : 1 }
  }
  const data = await wealth.loadWealth(fetchPage)
  assert.deepEqual(data, {
    accounts: [{ id: '1', base: 100, ref: 20 }, { id: '2', base: -10, ref: -2 }],
    assets: [{ id: '3', base: 2, ref: 0.5 }],
    partners: [{ id: '4', base: -30, ref: -6 }],
  })
  assert.deepEqual(wealth.wealthTotals(data), {
    accounts: { base: 90, ref: 18 }, assets: { base: 2, ref: 0.5 },
    partners: { base: -30, ref: -6 }, net: { base: 62, ref: 12.5 },
  })
  const accounts = calls.find((call) => call.groupBy === 'trSource_id')
  const assets = calls.find((call) => call.groupBy === 'trEvent_id')
  const partners = calls.find((call) => call.groupBy === 'trDestination_id')
  assert.deepEqual(accounts.sumBy, ['trValueBase', 'trValueRef'])
  for (const call of calls.filter((entry) => entry.groupBy === 'trSource_id')) {
    assert.deepEqual(call.filters, { trType: ['INCOME', 'EXPENSE', 'LEND', 'LOAN'] })
  }
  assert.deepEqual(assets.filters, { boAssetFlag: '1' })
  assert.deepEqual(assets.sumBy, ['trValueBase_Dest', 'trValueRef_Dest'])
  assert.deepEqual(partners.filters, { trType: ['LEND', 'LOAN'], internalNote: '0' })
  assert.deepEqual(partners.sumBy, ['trValueBase_Dest', 'trValueRef_Dest'])
  assert.equal(calls.filter((call) => call.groupBy === 'trSource_id').length, 2)
})

test('does not present partial totals when a group fails', async () => {
  const fetchPage = async (body) => {
    if (body.groupBy === 'trEvent_id') throw new Error('Failed to load assets')
    return { rows: [] }
  }
  await assert.rejects(wealth.loadWealth(fetchPage), /Failed to load assets/)
})

test('labels partner totals according to their sign', () => {
  assert.equal(wealth.partnerWealthLabel(12), 'Money to Receive')
  assert.equal(wealth.partnerWealthLabel(-12), 'Money to Return')
  assert.equal(wealth.partnerWealthLabel(0), 'Money to Receive/Return')
})

test('hides account and partner detail balances within inclusive ±10 EUR without changing totals or assets', () => {
  const rows = [-11, -10, -0.5, 0, 0.5, 10, 11].map((ref, index) => ({ id: String(index), base: ref * 5, ref }))
  for (const group of ['accounts', 'partners']) {
    assert.deepEqual(rows.filter((row) => wealth.showWealthDetail(row, group, 1, false)).map((row) => row.ref), [-11, 11])
    assert.deepEqual(rows.filter((row) => wealth.showWealthDetail(row, group, null, true)).map((row) => row.ref), [-11, -10, 10, 11])
    assert.deepEqual(rows.filter((row) => wealth.showWealthDetail(row, group, 0.5, false)), [])
    assert.equal(rows.filter((row) => wealth.showWealthDetail(row, group, null, false)).length, rows.length)
  }
  assert.equal(rows.filter((row) => wealth.showWealthDetail(row, 'assets', 1, false)).length, rows.length)
  const data = { accounts: rows, assets: [], partners: [{ id: 'p', base: 15, ref: 3 }] }
  assert.deepEqual(wealth.wealthTotals(data).partners, { base: 15, ref: 3 })
})

