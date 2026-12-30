import { parseAmount } from './amount'

export type StoredNoteConversion = {
  type: string
  date: string
  amount: number
  base: string
  ref: string
  sign: number
}

export function unchangedNoteConversion(stored: StoredNoteConversion | null | undefined, type: string, date: string, amount: string): StoredNoteConversion | null {
  return stored && stored.type === type && stored.date === date && stored.amount === parseAmount(amount)
    ? stored : null
}

export function storedConversionValues(stored: StoredNoteConversion | null): { base: number; ref: number } | undefined {
  if (!stored) return undefined
  const base = parseAmount(stored.base)
  const ref = parseAmount(stored.ref)
  return base === null || ref === null ? undefined : { base: base * stored.sign, ref: ref * stored.sign }
}
