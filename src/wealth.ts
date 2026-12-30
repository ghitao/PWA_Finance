import { DB_API_MAX_LIMIT, getItemsPage, type GetItemsRequest } from './api/dbApi'

export type WealthGroup = 'accounts' | 'assets' | 'partners'
export type WealthAmount = { base: number; ref: number }
export type WealthRow = WealthAmount & { id: string }
export type WealthData = Record<WealthGroup, WealthRow[]>

export function partnerWealthLabel(total: number): string {
  return total > 0 ? 'Money to Receive' : total < 0 ? 'Money to Return' : 'Money to Receive/Return'
}

export function showWealthDetail(row: WealthAmount, group: WealthGroup, eurosPerRef: number | null, baseIsEuro: boolean): boolean {
  if (group === 'assets') return true
  if (!baseIsEuro && (eurosPerRef === null || !Number.isFinite(eurosPerRef) || eurosPerRef <= 0)) return true
  const euros = baseIsEuro ? row.base : row.ref * eurosPerRef!
  return Math.abs(euros) > 10
}

const requests: Record<WealthGroup, GetItemsRequest> = {
  accounts: { table: 'transactions', filters: { trType: ['INCOME', 'EXPENSE', 'LEND', 'LOAN'] }, groupBy: 'trSource_id', sumBy: ['trValueBase', 'trValueRef'] },
  assets: { table: 'transactions', filters: { boAssetFlag: '1' }, groupBy: 'trEvent_id', sumBy: ['trValueBase_Dest', 'trValueRef_Dest'] },
  partners: { table: 'transactions', filters: { trType: ['LEND', 'LOAN'], internalNote: '0' }, groupBy: 'trDestination_id', sumBy: ['trValueBase_Dest', 'trValueRef_Dest'] },
}

const numberValue = (value: unknown) => {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

async function loadGroup(group: WealthGroup, fetchPage: typeof getItemsPage): Promise<WealthRow[]> {
  const request = requests[group]
  const first = await fetchPage({ ...request, page: 1, limit: DB_API_MAX_LIMIT })
  const totalPages = first.totalPages ?? (first.totalRows === undefined ? 1 : Math.ceil(first.totalRows / DB_API_MAX_LIMIT))
  const pages = await Promise.all(Array.from({ length: Math.max(0, totalPages - 1) }, (_, index) =>
    fetchPage({ ...request, page: index + 2, limit: DB_API_MAX_LIMIT }),
  ))
  const baseColumn = group === 'accounts' ? 'trValueBase' : 'trValueBase_Dest'
  const refColumn = group === 'accounts' ? 'trValueRef' : 'trValueRef_Dest'
  return [first, ...pages].flatMap((page) => page.rows.map((row) => ({
    id: String(row[request.groupBy!] ?? ''),
    base: numberValue(row[`sum_${baseColumn}`] ?? row[baseColumn]),
    ref: numberValue(row[`sum_${refColumn}`] ?? row[refColumn]),
  })))
}

export async function loadWealth(fetchPage: typeof getItemsPage = getItemsPage): Promise<WealthData> {
  const [accounts, assets, partners] = await Promise.all([loadGroup('accounts', fetchPage), loadGroup('assets', fetchPage), loadGroup('partners', fetchPage)])
  return { accounts, assets, partners }
}

export function wealthTotals(data: WealthData): Record<WealthGroup | 'net', WealthAmount> {
  const total = (rows: WealthAmount[]) => rows.reduce((sum, row) => ({ base: sum.base + row.base, ref: sum.ref + row.ref }), { base: 0, ref: 0 })
  const accounts = total(data.accounts)
  const assets = total(data.assets)
  const partners = total(data.partners)
  return { accounts, assets, partners, net: total([accounts, assets, partners]) }
}
