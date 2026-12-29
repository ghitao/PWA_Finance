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
    const body = JSON.parse(options.body)
    calls.push(body)
    await new Promise((resolve) => setTimeout(resolve, 5))
    return json({
      ok: true,
      data: body.groupBy === 'trType'
        ? [
          { trType: 'INCOME', sum_trValueBase: 120, sum_trValueRef: 30 },
          { trType: 'EXPENSE', sum_trValueBase: -12, sum_trValueRef: -3 },
          { trType: 'BUDGET', sum_trValueBase: -15, sum_trValueRef: -4 },
        ]
        : body.groupBy === 'trSource'
          ? [
            { trSource: 'A', sum_trValueBase: 12, sum_trValueRef: 3 },
            { trSource: 'B', sum_trValueBase: -8, sum_trValueRef: -2 },
          ]
          : [{}],
      summary: { totals: { trValueBase: 12, trValueRef: 3 } },
    })
  }
  const [accounts, sameAccounts, monthly, sameMonth] = await Promise.all([
    api.getAccountTotals(['A', 'B']), api.getAccountTotals(['A', 'B']),
    api.getMonthlyTotals(2026, 11), api.getMonthlyTotals(2026, 11),
  ])
  assert.equal(calls.length, 2)
  assert.deepEqual(accounts, [{ name: 'A', base: 12, ref: 3 }, { name: 'B', base: -8, ref: -2 }])
  assert.deepEqual(sameAccounts, accounts)
  assert.deepEqual(monthly, {
    income: { base: 120, ref: 30 },
    expense: { base: -12, ref: -3 },
    budget: { base: -15, ref: -4 },
  })
  assert.deepEqual(sameMonth, monthly)
  await api.getAccountTotals(['A', 'B'])
  await api.getMonthlyTotals(2026, 11)
  assert.equal(calls.length, 2)
  const accountRequest = calls.find((call) => call.groupBy === 'trSource')
  assert.ok(accountRequest)
  assert.deepEqual(accountRequest.sumBy, ['trValueBase', 'trValueRef'])
  assert.equal('page' in accountRequest, false)
  assert.equal('limit' in accountRequest, false)
  const groupedRequest = calls.find((call) => call.groupBy === 'trType')
  assert.ok(groupedRequest)
  assert.deepEqual(groupedRequest.sumBy, ['trValueBase', 'trValueRef'])
  assert.equal('page' in groupedRequest, false)
  assert.equal('limit' in groupedRequest, false)
  assert.deepEqual(groupedRequest.filters, { boRemindMe: '0' })
})

test('does not request grouped account totals when there are no enabled accounts', async () => {
  let calls = 0
  globalThis.fetch = async () => { calls++; return json({ ok: true, data: [] }) }
  assert.deepEqual(await api.getAccountTotals([]), [])
  assert.equal(calls, 0)
})

test('creates a meter setting with its unit stored in Currency', async () => {
  let request
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(options.body)
    return json({ ok: true })
  }
  await api.addSetting({
    Name: 'Electricity',
    Description: '',
    Type: 'meters',
    subType: '',
    Currency: 'kWh',
    boEnabled: '1',
  })
  assert.equal(request.fields.Type, 'meters')
  assert.equal(request.fields.Currency, 'kWh')
})

test('stores meter readings in meter_readings without invalidating finance data', async () => {
  let request
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(options.body)
    return json({ ok: true })
  }
  await api.addMeterReading({
    meter_id: '42',
    reading_date: '1797724800000',
    meter_index: '1234.5',
    note: 'Morning reading',
  })
  assert.equal(request.table, 'meter_readings')
  assert.deepEqual(request.fields, {
    meter_id: '42',
    reading_date: '1797724800000',
    meter_index: '1234.5',
    note: 'Morning reading',
  })
})

test('confirms a meter reading when the write response is unconfirmed but it was persisted', async () => {
  let callCount = 0
  globalThis.fetch = async () => {
    callCount += 1
    if (callCount === 1) return json({ ok: true, data: [] })
    if (callCount === 2) return json({ ok: false })
    return json({
      ok: true,
      data: [{
        id: 21,
        meter_id: 42,
        reading_date: 1797724800000,
        meter_index: 1234.5,
        note: 'Morning reading',
      }],
    })
  }
  await assert.doesNotReject(api.addMeterReading({
    meter_id: '42',
    reading_date: '1797724800000',
    meter_index: '1234.5',
    note: 'Morning reading',
  }))
  assert.equal(callCount, 3)
})

test('loads meter readings by meter id in newest-first order', async () => {
  let request
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(options.body)
    return json({
      ok: true,
      data: [{
        id: 7,
        meter_id: 42,
        reading_date: 1797638400000,
        meter_index: 1230,
        note: 'Previous reading',
      }, {
        id: 8,
        meter_id: 42,
        reading_date: 1797724800000,
        meter_index: 1234.5,
        note: 'Morning reading',
      }],
    })
  }
  assert.deepEqual(await api.getMeterReadings(42), [{
    id: 8,
    meter_id: 42,
    reading_date: 1797724800000,
    meter_index: 1234.5,
    note: 'Morning reading',
  }, {
    id: 7,
    meter_id: 42,
    reading_date: 1797638400000,
    meter_index: 1230,
    note: 'Previous reading',
  }])
  assert.equal(request.table, 'meter_readings')
  assert.deepEqual(request.filters, { meter_id: '42' })
  assert.equal(request.orderBy, 'reading_date')
  assert.equal(request.orderDir, 'DESC')
})

test('updates and deletes a meter reading in meter_readings', async () => {
  const requests = []
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body))
    return json({ ok: true })
  }
  const fields = {
    meter_id: '42',
    reading_date: '1797724800000',
    meter_index: '1235',
    note: 'Corrected reading',
  }
  await api.updateMeterReading(8, fields)
  await api.deleteMeterReading(8)
  assert.deepEqual(requests, [
    { action: 'updateItem', table: 'meter_readings', id: 8, fields },
    { action: 'deleteItem', table: 'meter_readings', id: 8 },
  ])
})

test('loads and creates meter tariffs in meter_tariffs', async () => {
  const requests = []
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body)
    requests.push(request)
    if (request.action === 'getItems') {
      return json({
        ok: true,
        data: [{
          id: 5,
          meter_id: 42,
          valid_from: 1797724800000,
          price_per_unit: 2.1,
          currency_code: 'EUR',
          note: 'Summer rate',
        }],
      })
    }
    return json({ ok: true })
  }
  assert.deepEqual(await api.getMeterTariffs(42), [{
    id: 5,
    meter_id: 42,
    valid_from: 1797724800000,
    price_per_unit: 2.1,
    currency_code: 'EUR',
    note: 'Summer rate',
  }])
  await api.addMeterTariff({
    meter_id: '42',
    valid_from: '1797724800000',
    price_per_unit: '2.1',
    currency_code: 'eur',
    note: 'Summer rate',
  })
  assert.deepEqual(requests[2], {
    action: 'addItem',
    table: 'meter_tariffs',
    fields: {
      meter_id: '42',
      valid_from: '1797724800000',
      price_per_unit: '2.1',
      currency_code: 'EUR',
      note: 'Summer rate',
    },
  })
})

test('updates and deletes a meter tariff in meter_tariffs', async () => {
  const requests = []
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body))
    return json({ ok: true })
  }
  const fields = {
    meter_id: '42',
    valid_from: '1797724800000',
    price_per_unit: '2.1',
    currency_code: 'eur',
    note: 'Summer rate',
  }
  await api.updateMeterTariff(5, fields)
  await api.deleteMeterTariff(5)
  assert.deepEqual(requests, [
    {
      action: 'updateItem',
      table: 'meter_tariffs',
      id: 5,
      fields: { ...fields, currency_code: 'EUR' },
    },
    { action: 'deleteItem', table: 'meter_tariffs', id: 5 },
  ])
})

test('selects the most recent tariff effective by the meter reading date', () => {
  const tariffs = [
    { id: 3, valid_from: 300, price_per_unit: 2.3 },
    { id: 2, valid_from: 200, price_per_unit: 2.1 },
    { id: 1, valid_from: 100, price_per_unit: 2 },
  ]
  assert.equal(api.getApplicableMeterTariff(tariffs, 250).id, 2)
  assert.equal(api.getApplicableMeterTariff(tariffs, 50), undefined)
})

test('totals meter consumption and cost using each interval reading date', () => {
  const readings = [{
    id: 3, meter_id: 42, reading_date: 300, meter_index: 140, note: '',
  }, {
    id: 2, meter_id: 42, reading_date: 200, meter_index: 120, note: '',
  }, {
    id: 1, meter_id: 42, reading_date: 100, meter_index: 100, note: '',
  }]
  const tariffs = [{
    id: 2, meter_id: 42, valid_from: 250, price_per_unit: 2.1, currency_code: 'EUR', note: '',
  }, {
    id: 1, meter_id: 42, valid_from: 150, price_per_unit: 2, currency_code: 'EUR', note: '',
  }]
  const totals = api.calculateMeterReadingCosts(readings, tariffs)
  assert.equal(totals.totalConsumption, 40)
  assert.deepEqual(totals.totalCostByCurrency, [{ currencyCode: 'EUR', amount: 82 }])
  assert.equal(totals.intervalCount, 2)
  assert.equal(totals.pricedIntervalCount, 2)
  const partiallyPriced = api.calculateMeterReadingCosts(readings, tariffs.slice(0, 1))
  assert.deepEqual(partiallyPriced.totalCostByCurrency, [{ currencyCode: 'EUR', amount: 42 }])
  assert.equal(partiallyPriced.pricedIntervalCount, 1)
})

test('requests expense totals grouped by destination from the server', async () => {
  const calls = []
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body)
    calls.push(body)
    const data = body.filters.trType === 'EXPENSE'
      ? [{
        trDestination: "Baby's",
        rowCount: 5,
        sum_trValueBase: -1587.2532881468526,
        sum_trValueRef: -334.02322556553804,
      }]
      : [{
        trDestination: "Baby's",
        rowCount: 2,
        sum_trValueBase: -500,
        sum_trValueRef: -100,
      }, {
        trDestination: 'Food_raw',
        rowCount: 1,
        sum_trValueBase: -250,
        sum_trValueRef: -50,
      }]
    return json({
      ok: true,
      data,
    })
  }

  assert.deepEqual(await api.getExpenseDestinationTotals(), [
    { name: "Baby's", expenseBase: -1587.2532881468526, expenseRef: -334.02322556553804, budgetBase: -500, budgetRef: -100 },
    { name: 'Food_raw', expenseBase: 0, expenseRef: 0, budgetBase: -250, budgetRef: -50 },
  ])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls.map((call) => call.filters.trType).sort(), ['BUDGET', 'EXPENSE'])
  assert.ok(calls.every((call) => call.filters.boAssetFlag === '0' && call.groupBy === 'trDestination'))
  assert.ok(calls.every((call) => JSON.stringify(call.sumBy) === JSON.stringify(['trValueBase_Dest', 'trValueRef_Dest'])))
  assert.ok(calls.every((call) => !('page' in call) && !('limit' in call)))
})

test('sends the applied date range with grouped expense requests', async () => {
  const requests = []
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body))
    return json({ ok: true, data: [] })
  }

  await api.getExpenseDestinationTotals(false, '2026-12-01', '2026-12-31')
  assert.equal(requests.length, 2)
  assert.ok(requests.every((request) =>
    request.startDate === String(new Date(2026, 11, 1, 0, 0, 0, 0).getTime()) &&
    request.endDate === String(new Date(2026, 11, 31, 23, 59, 59, 999).getTime()),
  ))
})

test('adds the selected event to grouped expense requests', async () => {
  const requests = []
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body))
    return json({ ok: true, data: [] })
  }

  await api.getExpenseDestinationTotals(false, undefined, undefined, 'Holiday')
  assert.equal(requests.length, 2)
  assert.ok(requests.every((request) => request.filters.trEvent === 'Holiday'))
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
      return json({ ok: true, data: [{ trSource: 'A', sum_trValueBase: reads, sum_trValueRef: 0 }] })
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
    return json({ ok: true, data: [{ trSource: 'A', sum_trValueBase: 2, sum_trValueRef: 0 }] })
  }
  const first = api.getAccountTotals(['A'])
  api.clearRemoteDbCache()
  assert.equal((await api.getAccountTotals(['A']))[0].base, 2)
  resolveFirst(json({ ok: true, data: [{ trSource: 'A', sum_trValueBase: 1, sum_trValueRef: 0 }] }))
  await first
  assert.equal((await api.getAccountTotals(['A']))[0].base, 2)
  assert.equal(calls, 2)
})
