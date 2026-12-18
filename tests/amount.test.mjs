import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let parseAmount

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  ;({ parseAmount } = await server.ssrLoadModule('/src/amount.ts'))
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
