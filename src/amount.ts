/** Parse a single decimal value without interpreting either separator as a thousands separator. */
export function parseAmount(input: string): number | null {
  const value = input.trim()
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$/.test(value)) return null
  const amount = Number(value.replace(',', '.'))
  return Number.isFinite(amount) ? amount : null
}
