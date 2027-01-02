import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let bill
const originals = { Image: globalThis.Image, document: globalThis.document, create: URL.createObjectURL, revoke: URL.revokeObjectURL }

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  bill = await server.ssrLoadModule('/src/billUpload.ts')
})
after(async () => {
  globalThis.Image = originals.Image
  globalThis.document = originals.document
  URL.createObjectURL = originals.create
  URL.revokeObjectURL = originals.revoke
  await server?.close()
})

test('only resizes images wider than 1600px and encodes JPEG at quality 0.82', async () => {
  let width = 800
  let height = 600
  let revoked = 0
  let encoded
  let canvas
  URL.createObjectURL = () => 'blob:test'
  URL.revokeObjectURL = () => { revoked++ }
  globalThis.Image = class {
    naturalWidth = width
    naturalHeight = height
    set src(_value) { queueMicrotask(() => this.onload()) }
  }
  globalThis.document = {
    createElement: () => (canvas = {
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toBlob: (callback, type, quality) => { encoded = { type, quality }; callback(new Blob(['jpeg'], { type })) },
    }),
  }
  const file = new File(['image'], 'photo.png', { type: 'image/png' })
  assert.equal(await bill.prepareBillImage(file), file)
  assert.equal(encoded, undefined)
  width = 3200
  height = 2400
  const resized = await bill.prepareBillImage(file)
  assert.equal(canvas.width, 1600)
  assert.equal(canvas.height, 1200)
  assert.deepEqual(encoded, { type: 'image/jpeg', quality: 0.82 })
  assert.equal(resized.name, 'photo.jpg')
  assert.equal(resized.type, 'image/jpeg')
  assert.equal(revoked, 2)
  await assert.rejects(bill.prepareBillImage(new File(['x'], 'bad.txt', { type: 'text/plain' })), /imagine valid/)
})

test('sends multipart fields without setting Content-Type and displays server responses', async () => {
  const file = new File(['image'], 'bill.jpg', { type: 'image/jpeg' })
  let received
  const request = async (url, init) => {
    received = { url, ...init }
    return new Response(JSON.stringify({ ok: true, data: 'received' }), { status: 200 })
  }
  const result = await bill.uploadBill(file, '', undefined, request)
  assert.equal(received.url, bill.BILL_UPLOAD_URL)
  assert.equal(received.method, 'POST')
  assert.equal(received.body.get('action'), 'uploadBill')
  assert.equal(received.body.get('message'), '')
  assert.equal(received.body.get('file').name, 'bill.jpg')
  assert.equal(new Headers(received.headers).has('Content-Type'), false)
  assert.deepEqual(JSON.parse(result), { ok: true, data: 'received' })
  assert.equal(await bill.uploadBill(file, 'context', undefined, async (_url, init) => {
    assert.equal(init.body.get('message'), 'context')
    return new Response('done')
  }), 'done')
})

test('reports HTTP and API errors', async () => {
  const file = new File(['image'], 'bill.jpg', { type: 'image/jpeg' })
  await assert.rejects(bill.uploadBill(file, '', undefined, async () => new Response('Unavailable', { status: 503 })), /HTTP 503/)
  await assert.rejects(bill.uploadBill(file, '', undefined, async () => new Response('{"ok":false,"error":"bad bill"}')), /bad bill/)
})
