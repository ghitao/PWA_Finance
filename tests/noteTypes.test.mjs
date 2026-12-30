import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let storedNoteType
let formNoteType
let noteTransactionAmounts

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  ;({ storedNoteType, formNoteType } = await server.ssrLoadModule('/src/noteTypes.ts'))
  ;({ noteTransactionAmounts } = await server.ssrLoadModule('/src/amount.ts'))
})

after(async () => { await server?.close() })

test('asset adjustments preserve their type and signed destination amounts', () => {
  assert.deepEqual(storedNoteType('ASSET_ADJ'), { trType: 'ASSET_ADJ', internalNote: '0' })
  assert.equal(formNoteType('ASSET_ADJ', '0'), 'ASSET_ADJ')
  for (const value of [100, -100]) {
    const fields = noteTransactionAmounts('ASSET_ADJ', value, value, value * 2, value * 3, value * 2, value * 3)
    assert.equal(Number(fields.trValue_Dest), value)
    assert.equal(Number(fields.trValue), -value)
    assert.equal(Number(fields.trValueBase_Dest), value * 2)
    assert.equal(Number(fields.trValueRef_Dest), value * 3)
    assert.equal(Number(fields.trValueBase), -value * 2)
    assert.equal(Number(fields.trValueRef), -value * 3)
  }
})

test('internal transfers round-trip through the stored LEND/LOAN types', () => {
  for (const [form, trType, destinationSign] of [['GIVEN_TO', 'LEND', 1], ['RECEIVED_FROM', 'LOAN', -1]]) {
    const stored = storedNoteType(form)
    assert.deepEqual(stored, { trType, internalNote: '1' })
    assert.equal(formNoteType(stored.trType, stored.internalNote), form)
    for (const value of [100, -100]) {
      const amounts = noteTransactionAmounts(form, value, value, value, value, value, value)
      assert.equal(Number(amounts.trValue_Dest), value * destinationSign)
      assert.equal(Number(amounts.trValue), value * -destinationSign)
    }
  }
})

test('ordinary loan and lend remain external and legacy transfer types remain readable', () => {
  for (const type of ['LEND', 'LOAN', 'EXPENSE', 'INCOME']) {
    assert.deepEqual(storedNoteType(type), { trType: type, internalNote: '0' })
    assert.equal(formNoteType(type, '0'), type)
  }
  assert.equal(formNoteType(' given_to ', ''), 'GIVEN_TO')
  assert.equal(formNoteType('received_from', ''), 'RECEIVED_FROM')
  assert.equal(formNoteType(' lend ', 'true'), 'GIVEN_TO')
  assert.equal(formNoteType('loan', '1.0'), 'RECEIVED_FROM')
  assert.deepEqual(storedNoteType('BUDGET_INCOME'), { trType: 'BUDGET', internalNote: '0' })
  assert.deepEqual(storedNoteType('BUDGET_EXPENSE'), { trType: 'BUDGET', internalNote: '0' })
})
