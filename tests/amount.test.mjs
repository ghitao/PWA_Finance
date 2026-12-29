import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let parseAmount
let serializeAmount
let formatAmountInput
let noteDestinationSign
let noteTransactionAmounts

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  ;({ parseAmount, serializeAmount, formatAmountInput, noteDestinationSign, noteTransactionAmounts } = await server.ssrLoadModule('/src/amount.ts'))
})

after(async () => { await server?.close() })

test('parses comma and dot as equivalent decimal separators', () => {
  for (const [input, expected] of [
    ['10,50', 10.5], ['10.50', 10.5], ['0,01', 0.01], [',5', 0.5], ['.5', 0.5],
    ['1,', 1], ['1.', 1], ['-1,5', -1.5], ['+1.5', 1.5], [' 12,3 ', 12.3],
    ['1,2e2', 120], ['1.2e-2', 0.012],
  ]) assert.equal(parseAmount(input), expected, input)
})

test('rejects empty, incomplete and ambiguous amounts rather than guessing', () => {
  for (const input of ['', ' ', ',', '.', '-', '+', '-,', '1,,2', '1.2,3', '1,2.3', '1 234,5', 'abc', 'Infinity', '1e999']) {
    assert.equal(parseAmount(input), null, input)
  }
})

test('retains the difference between zero and invalid input', () => {
  assert.equal(parseAmount('0,00'), 0)
  assert.equal(parseAmount('0.00'), 0)
  assert.equal(parseAmount('bad'), null)
})

test('serializes calculated values without rounding to two decimal places', () => {
  assert.equal(serializeAmount(1.23456789), '1.23456789')
  assert.equal(serializeAmount(1.23456789, -1), '-1.23456789')
  assert.equal(serializeAmount(0.0001234), '0.0001234')
  assert.equal(serializeAmount(0, -1), '0')
  assert.equal(serializeAmount(5 / 3), String(5 / 3))
  assert.throws(() => serializeAmount(Infinity))
  assert.throws(() => serializeAmount(NaN))
})

test('preserves the input sign when saving and reopening transaction amounts', () => {
  for (const [type, destinationSign] of [
    ['EXPENSE', 1], ['LEND', 1], ['BUDGET_EXPENSE', 1], ['BUDGET_INCOME', 1],
    ['ASSET_ADJ', 1], ['GIVEN_TO', 1], ['INCOME', -1], ['LOAN', -1], ['RECEIVED_FROM', -1],
  ]) {
    for (const input of [100, -100]) {
      const source = input * 2
      const fields = noteTransactionAmounts(type, input, source, input * 3, input * 4, source * 3, source * 4)
      assert.equal(Number(fields.trValue_Dest), input * destinationSign, type)
      assert.equal(Number(fields.trValue), source * -destinationSign, type)
      assert.equal(Number(fields.trValueBase_Dest), input * 3 * destinationSign, type)
      assert.equal(Number(fields.trValueRef_Dest), input * 4 * destinationSign, type)
      assert.equal(Number(fields.trValueBase), source * 3 * -destinationSign, type)
      assert.equal(Number(fields.trValueRef), source * 4 * -destinationSign, type)
      assert.equal(Number(fields.trValue_Dest) * noteDestinationSign(type), input, type)
      assert.equal(Number(fields.trValue) * -noteDestinationSign(type), source, type)
    }
  }
})

test('formats display to two decimals without modifying the original value', () => {
  const raw = '12.3456789'
  assert.equal(formatAmountInput(raw), '12,35')
  assert.equal(raw, '12.3456789')
  assert.equal(serializeAmount(parseAmount(raw)), '12.3456789')
  assert.equal(formatAmountInput('0,0012'), '0,00')
  assert.equal(formatAmountInput('4'), '4,00')
  assert.equal(formatAmountInput(''), '')
  assert.equal(formatAmountInput('-'), '-')
  assert.equal(formatAmountInput('1,2.3'), '1,2.3')
})

