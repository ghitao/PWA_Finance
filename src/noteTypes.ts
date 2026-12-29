/** Map form note types to transaction type and internal-transfer flag. */
export function storedNoteType(type: string): { trType: string; internalNote: '0' | '1' } {
  if (type === 'GIVEN_TO') return { trType: 'LEND', internalNote: '1' }
  if (type === 'RECEIVED_FROM') return { trType: 'LOAN', internalNote: '1' }
  return { trType: type === 'BUDGET_INCOME' || type === 'BUDGET_EXPENSE' ? 'BUDGET' : type, internalNote: '0' }
}

/** Restore the form type from a transaction; legacy form types remain unchanged. */
export function formNoteType(type: string, internalNote: string): string {
  const normalizedType = type.trim().toUpperCase()
  const internal = /^(?:1(?:\.0+)?|true)$/i.test(internalNote.trim())
  if (internal && normalizedType === 'LEND') return 'GIVEN_TO'
  if (internal && normalizedType === 'LOAN') return 'RECEIVED_FROM'
  return normalizedType
}
