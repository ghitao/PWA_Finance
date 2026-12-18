/** Currency dates use the same local-midnight epoch convention as transaction dates. */
export function currencyDateTimestamp(day: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match) throw new Error('Data cursului valutar este invalida.')
  const year = Number(match[1])
  const month = Number(match[2])
  const date = Number(match[3])
  const value = new Date(year, month - 1, date)
  if (value.getFullYear() !== year || value.getMonth() !== month - 1 || value.getDate() !== date) {
    throw new Error('Data cursului valutar este invalida.')
  }
  return value.getTime()
}

export function currencyDateMatches(value: unknown, day: string): boolean {
  if (value == null || String(value).trim() === '') return false
  const text = String(value).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text === day
  const number = Number(text)
  if (!Number.isFinite(number)) return false
  const milliseconds = Math.abs(number) < 1e11 ? number * 1000 : number
  const date = new Date(milliseconds)
  return Number.isFinite(date.getTime()) && date.getFullYear() === Number(day.slice(0, 4)) &&
    date.getMonth() + 1 === Number(day.slice(5, 7)) && date.getDate() === Number(day.slice(8, 10))
}
