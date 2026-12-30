import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let unchangedNoteConversion
let storedConversionValues
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  ;({ unchangedNoteConversion, storedConversionValues } = await server.ssrLoadModule('/src/noteConversions.ts'))
})
after(async () => { await server?.close() })

test('reuses stored conversions until the corresponding amount or date changes', () => {
  const destination = { type: 'EXPENSE', date: '2026-12-30', amount: -100, base: '-123.456789', ref: '-25', sign: 1 }
  const source = { ...destination, amount: -80, base: '111.123456', ref: '22', sign: -1 }
  assert.equal(unchangedNoteConversion(destination, 'EXPENSE', destination.date, '-100,00'), destination)
  assert.deepEqual(storedConversionValues(destination), { base: -123.456789, ref: -25 })
  assert.deepEqual(storedConversionValues(source), { base: -111.123456, ref: -22 })
  assert.equal(unchangedNoteConversion(source, 'EXPENSE', source.date, '-81'), null)
  assert.equal(unchangedNoteConversion(destination, 'EXPENSE', destination.date, '-100'), destination)
  assert.equal(unchangedNoteConversion(destination, 'EXPENSE', '2026-12-31', '-100'), null)
  assert.equal(unchangedNoteConversion(source, 'EXPENSE', '2026-12-31', '-80'), null)
  assert.equal(unchangedNoteConversion(destination, 'INCOME', destination.date, '-100'), null)
})

test('keeps zero conversions but does not fabricate missing values for new notes', () => {
  const stored = { type: 'ASSET_ADJ', date: '2026-12-30', amount: 10, base: '0', ref: '0', sign: 1 }
  assert.deepEqual(storedConversionValues(stored), { base: 0, ref: 0 })
  assert.equal(storedConversionValues({ ...stored, base: '' }), undefined)
  assert.equal(storedConversionValues(null), undefined)
  assert.equal(unchangedNoteConversion(null, 'EXPENSE', stored.date, '10'), null)
})
