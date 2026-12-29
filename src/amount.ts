/** Parse a single decimal value without interpreting either separator as a thousands separator. */
export function parseAmount(input: string): number | null {
  const value = input.trim()
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$/.test(value)) return null
  const amount = Number(value.replace(',', '.'))
  return Number.isFinite(amount) ? amount : null
}

/** Serialize the calculated value without imposing a decimal-place limit. */
export function serializeAmount(value: number, sign = 1): string {
  const signed = value * sign
  if (!Number.isFinite(signed)) throw new Error('Valoare convertita invalida.')
  return String(signed === 0 ? 0 : signed)
}

/** Destination sign for a user-entered amount; the source uses the opposite sign. */
export function noteDestinationSign(type: string): 1 | -1 {
  return ['INCOME', 'LOAN', 'RECEIVED_FROM'].includes(type) ? -1 : 1
}

export function noteTransactionAmounts(type: string, destination: number, source: number,
  destinationBase: number, destinationRef: number, sourceBase: number, sourceRef: number) {
  const sign = noteDestinationSign(type)
  return {
    trValue_Dest: serializeAmount(destination, sign),
    trValueBase_Dest: serializeAmount(destinationBase, sign),
    trValueRef_Dest: serializeAmount(destinationRef, sign),
    trValue: serializeAmount(source, -sign),
    trValueBase: serializeAmount(sourceBase, -sign),
    trValueRef: serializeAmount(sourceRef, -sign),
  }
}

const INPUT_AMOUNT_FORMATTER = new Intl.NumberFormat('ro-RO', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
})

/** Format only for an unfocused input; never replace the underlying amount. */
export function formatAmountInput(input: string): string {
  const amount = parseAmount(input)
  return amount === null ? input : INPUT_AMOUNT_FORMATTER.format(amount)
}

