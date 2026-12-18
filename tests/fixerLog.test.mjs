import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

const storageKey = 'cover-pwa.fixer-log.v1'
const savedWindow = globalThis.window
let server
let saved

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
})

after(async () => {
  if (savedWindow === undefined) delete globalThis.window
  else globalThis.window = savedWindow
  await server?.close()
})

async function loadLog() {
  const module = await server.moduleGraph.getModuleByUrl('/src/api/fixerLog.ts')
  if (module) server.moduleGraph.invalidateModule(module)
  return server.ssrLoadModule('/src/api/fixerLog.ts')
}

function useStorage(initial = null) {
  saved = initial
  globalThis.window = { localStorage: {
    getItem: (key) => key === storageKey ? saved : null,
    setItem: (key, value) => { if (key === storageKey) saved = value },
  } }
}

test('stores the newest ten entries and restores them after reload', async () => {
  useStorage()
  const log = await loadLog()
  let notifications = 0
  const unsubscribe = log.subscribeFixerLog(() => notifications++)
  for (let i = 0; i < 12; i++) {
    const id = log.startFixerLog('2026-12-12', 'EUR', ['RON', 'HUF'])
    log.finishFixerLog(id, 200 + i)
  }
  assert.equal(log.getFixerLog().length, 10)
  assert.equal(JSON.parse(saved).length, 10)
  assert.equal(log.getFixerLog()[0].status, 211)
  assert.equal(log.getFixerLog()[9].status, 202)
  assert.equal(notifications, 24)
  unsubscribe()
  const reloaded = await loadLog()
  assert.deepEqual(reloaded.getFixerLog(), log.getFixerLog())
  const nextId = reloaded.startFixerLog('2026-12-13', 'EUR', ['RON'])
  assert.equal(nextId, 13)
  assert.equal(reloaded.getFixerLog().length, 10)
})

test('restores pending entries as unknown and keeps only safe fields', async () => {
  useStorage(JSON.stringify([{
    id: 9, requestedAt: 123, date: '2026-12-12', base: 'EUR', currencies: ['RON'],
    status: 'pending', access_key: 'secret', url: 'secret',
  }]))
  const log = await loadLog()
  assert.deepEqual(log.getFixerLog(), [{
    id: 9, requestedAt: 123, date: '2026-12-12', base: 'EUR', currencies: ['RON'], status: 'unknown',
  }])
  log.startFixerLog('2026-12-13', 'EUR', ['HUF'])
  assert.equal(saved.includes('secret'), false)
})

test('ignores malformed storage and invalid or duplicate records', async () => {
  useStorage('{broken')
  assert.deepEqual((await loadLog()).getFixerLog(), [])
  useStorage(JSON.stringify([
    { id: 1, requestedAt: 5, date: '2026-12-12', base: 'EUR', currencies: ['RON'], status: 401, providerErrorCode: 101 },
    { id: 1, requestedAt: 6, date: '2026-12-12', base: 'EUR', currencies: ['RON'], status: 200 },
    { id: 2, requestedAt: 6, date: '2026-12-12', base: 'EUR', currencies: ['not a currency'], status: 200 },
    { id: 3, requestedAt: 6, date: '2026-12-12', base: 'EUR', currencies: ['RON'], status: 'invalid' },
  ]))
  const entries = (await loadLog()).getFixerLog()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].providerErrorCode, 101)
})

test('keeps logging in memory if browser storage is blocked', async () => {
  globalThis.window = { get localStorage() { throw new Error('storage blocked') } }
  const log = await loadLog()
  const id = log.startFixerLog('2026-12-12', 'EUR', ['RON'])
  log.finishFixerLog(id, 'network-error')
  assert.equal(log.getFixerLog()[0].status, 'network-error')
})

test('ignores late responses for entries already evicted', async () => {
  useStorage()
  const log = await loadLog()
  const old = log.startFixerLog('2026-12-12', 'EUR', ['RON'])
  for (let i = 0; i < 10; i++) log.startFixerLog('2026-12-12', 'EUR', ['HUF'])
  const snapshot = saved
  log.finishFixerLog(old, 200)
  log.setFixerLogProviderError(old, 101)
  assert.equal(saved, snapshot)
  assert.equal(log.getFixerLog().length, 10)
})
