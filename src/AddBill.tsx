import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { prepareBillImage, uploadBill } from './billUpload'

export function AddBill() {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState('')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [response, setResponse] = useState<string | null>(null)
  const uploadRef = useRef<AbortController | null>(null)
  const previewRef = useRef('')

  useEffect(() => () => {
    uploadRef.current?.abort()
    if (previewRef.current) URL.revokeObjectURL(previewRef.current)
  }, [])

  const selectFile = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0]
    if (!selected) return
    event.target.value = ''
    if (previewRef.current) URL.revokeObjectURL(previewRef.current)
    previewRef.current = selected.type.toLowerCase().startsWith('image/') ? URL.createObjectURL(selected) : ''
    setPreview(previewRef.current)
    setFile(selected)
    setError(!selected.type.toLowerCase().startsWith('image/') ? 'Selectează un fișier imagine valid.' : '')
    setResponse(null)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (uploadRef.current) return
    if (!file || !file.type.toLowerCase().startsWith('image/')) {
      setError('Selectează o imagine înainte de trimitere.')
      return
    }
    const controller = new AbortController()
    uploadRef.current = controller
    setLoading(true)
    setError('')
    setResponse(null)
    try {
      const prepared = await prepareBillImage(file)
      if (controller.signal.aborted) return
      const result = await uploadBill(prepared, message, controller.signal)
      if (!controller.signal.aborted) setResponse(result)
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(`Nu s-a putut trimite factura: ${cause instanceof Error ? cause.message : 'Eroare necunoscută.'}`)
      }
    } finally {
      if (uploadRef.current === controller) uploadRef.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  return (
    <form className='add-bill-form' onSubmit={submit}>
      <label>
        <span>Fotografiază factura</span>
        <input
          type='file'
          accept='image/*'
          capture='environment'
          disabled={loading}
          onChange={selectFile}
        />
      </label>
      <label>
        <span>Sau alege o imagine din galerie</span>
        <input type='file' accept='image/*' disabled={loading} onChange={selectFile} />
      </label>
      {file && <span>Imagine selectată: {file.name}</span>}
      {preview && <img className='add-bill-preview' src={preview} alt='Previzualizare imagine factură' />}
      <label>
        <span>Context suplimentar (opțional)</span>
        <textarea value={message} onChange={(event) => setMessage(event.target.value)} disabled={loading} rows={4} />
      </label>
      <button type='submit' disabled={loading || !file}>
        {loading ? 'Se trimite…' : 'Trimite factura'}
      </button>
      {loading && <p role='status'>Se procesează și se trimite imaginea…</p>}
      {error && <p role='alert' className='add-bill-error'>{error}</p>}
      {response !== null && <section aria-label='Răspuns server'><strong>Răspuns server</strong><pre className='add-bill-response'>{response}</pre></section>}
    </form>
  )
}

