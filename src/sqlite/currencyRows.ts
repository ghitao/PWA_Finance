import { currencyDateTimestamp } from './currencyDate'

export type LatestCurrencyRow = {
  date: string
  referenceCurrency: string
  currency: string
  value: number
}

/** Normalize the date formats used by currencies, preserving local calendar dates. */
function parseCurrencyDate(raw: unknown): Date | null {
  if (raw == null || String(raw).trim() === '') return null
  const text = String(raw).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    try { return new Date(currencyDateTimestamp(text)) } catch { return null }
  }
  const numeric = Number(text)
  const timestamp = Number.isFinite(numeric)
    ? (Math.abs(numeric) < 1e11 ? numeric * 1000 : numeric)
    : Date.parse(text)
  const date = new Date(timestamp)
  return Number.isFinite(date.getTime()) ? date : null
}

/** Return the newest valid rows, retaining input order for equal timestamps. */
export function selectLatestCurrencyRows(rows: Array<{ date: unknown; referenceCurrency: unknown; currency: unknown; value: unknown }>, limit = 5): LatestCurrencyRow[] {
  const result: Array<LatestCurrencyRow & { timestamp: number }> = []
  for (const row of rows) {
    const date = parseCurrencyDate(row.date)
    const referenceCurrency = String(row.referenceCurrency ?? '').trim().toUpperCase()
    const currency = String(row.currency ?? '').trim().toUpperCase()
    const rawValue = String(row.value ?? '').trim()
    const value = Number(rawValue.replace(',', '.'))
    if (!date || !/^[A-Z]{3}$/.test(referenceCurrency) || !/^[A-Z]{3}$/.test(currency) || !rawValue || !Number.isFinite(value) || value <= 0) continue
    const day = `${date.getFullYear().toString().padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    result.push({ date: day, referenceCurrency, currency, value, timestamp: date.getTime() })
    result.sort((a, b) => b.timestamp - a.timestamp)
    if (result.length > limit) result.pop()
  }
  return result.map(({ date, referenceCurrency, currency, value }) => ({ date, referenceCurrency, currency, value }))
}
