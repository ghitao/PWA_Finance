import { DB_API_URL, getStoredDbApiKey } from './api/dbApi'
import { fetchWithAuth } from './lib/auth'

export const BILL_UPLOAD_URL = String(import.meta.env.VITE_BILL_UPLOAD_URL ?? DB_API_URL).trim()
const MAX_WIDTH = 1600

/** Downscale oversized images; leave images within the specified width unchanged. */
export async function prepareBillImage(file: File): Promise<File> {
  if (!file.type.toLowerCase().startsWith('image/')) {
    throw new Error('Selectează un fișier imagine valid.')
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('Imaginea nu poate fi deschisă în acest browser.'))
      image.src = url
    })
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Imaginea nu are dimensiuni valide.')
    if (image.naturalWidth <= MAX_WIDTH) return file

    const canvas = document.createElement('canvas')
    canvas.width = MAX_WIDTH
    canvas.height = Math.max(1, Math.round(image.naturalHeight * MAX_WIDTH / image.naturalWidth))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Imaginea nu poate fi procesată în acest browser.')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82))
    if (!blob || blob.type !== 'image/jpeg') throw new Error('Imaginea nu a putut fi convertită în JPEG.')
    const name = file.name.replace(/\.[^.]+$/, '') || 'bill'
    return new File([blob], `${name}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified })
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function uploadBill(
  file: File,
  message: string,
  signal?: AbortSignal,
  request: typeof fetchWithAuth = fetchWithAuth,
): Promise<string> {
  const body = new FormData()
  body.append('file', file)
  body.append('message', message)
  body.append('action', 'uploadBill')
  const apiKey = getStoredDbApiKey().trim()
  const response = await request(BILL_UPLOAD_URL, {
    method: 'POST',
    headers: apiKey ? { 'x-cortex-key': apiKey } : undefined,
    body,
    cache: 'no-store',
    signal,
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`Serverul a răspuns cu HTTP ${response.status}${text.trim() ? `: ${text}` : '.'}`)
  try {
    const json: unknown = JSON.parse(text)
    const payload = Array.isArray(json) ? json[0] : json
    if (payload && typeof payload === 'object' && 'ok' in payload && payload.ok === false) {
      const error = 'error' in payload ? payload.error : 'message' in payload ? payload.message : ''
      throw new Error(`Serverul a refuzat factura${error ? `: ${String(error)}` : '.'}`)
    }
    return JSON.stringify(json, null, 2)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return text || '(Răspuns gol)'
  }
}
