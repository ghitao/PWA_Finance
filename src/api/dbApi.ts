import type {
  CurrencyRate,
  InspectLocalSqliteOptions,
  LocalSqliteInfo,
  SettingsMenuEntry,
  SettingsMenuValues,
  TransactionsPreview,
} from '../sqlite/localSqlite'

// In dev, VITE_DB_API_URL=/db-api goes through the Vite proxy (no CORS issues).
// In production it points directly to the n8n webhook (CORS must be enabled there).
export const DB_API_URL = String(
  import.meta.env.VITE_DB_API_URL ?? 'https://cortex.tkme.eu/webhook/db-api',
).trim()

// Per-device browser key; VITE_DB_API_KEY is only the initial fallback for local builds.
const DEFAULT_DB_API_KEY = String(import.meta.env.VITE_DB_API_KEY ?? '').trim()
const DB_API_KEY_STORAGE_KEY = 'cover-pwa.db-api-key'

export function getStoredDbApiKey(): string {
  try {
    return window.localStorage.getItem(DB_API_KEY_STORAGE_KEY) ?? DEFAULT_DB_API_KEY
  } catch {
    return DEFAULT_DB_API_KEY
  }
}

export function storeDbApiKey(apiKey: string): void {
  window.localStorage.setItem(DB_API_KEY_STORAGE_KEY, apiKey)
}

function buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const apiKey = getStoredDbApiKey().trim()
  if (apiKey) {
    headers['x-cortex-key'] = apiKey
  }
  return headers
}

type ApiRow = Record<string, unknown>

export type GetItemsRequest = {
  table: string
  search?: string
  filters?: Record<string, string>
  orderBy?: string
  orderDir?: 'ASC' | 'DESC'
  /** Inclusive lower bound for trDate, unix epoch in milliseconds (sent as string). */
  startDate?: string
  /** Inclusive upper bound for trDate, unix epoch in milliseconds (sent as string). */
  endDate?: string
  /** 1-based page number (server-side pagination). */
  page?: number
  /** Rows per page, max 500 on the server. */
  limit?: number
  /** Column(s) to aggregate over the full filtered result. */
  sumBy?: string | string[]
}

/** One page of results + server-side metadata (when the API provides it). */
export type ItemsPage = {
  rows: ApiRow[]
  /** Total rows matching the filters (all pages). Undefined if the API didn't return it. */
  totalRows?: number
  totalPages?: number
  /** Aggregates over the whole filtered result, keyed by column name. */
  sumTotals?: Record<string, number>
}

/** Server-side max page size. */
export const DB_API_MAX_LIMIT = 500

type DbApiPayload = {
  ok?: boolean
  data?: unknown
  error?: unknown
  message?: unknown
  pagination?: { page?: unknown; limit?: unknown; pageRows?: unknown; totalRows?: unknown; totalPages?: unknown }
  summary?: { column?: unknown; total?: unknown; columns?: unknown; totals?: unknown }
}

function toOptionalNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') {
    return undefined
  }

  const parsed = typeof value === 'number' ? value : Number(String(value).replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : undefined
}

const SETTINGS_TYPES = [
  'accounts',
  'partner_accounts',
  'categories',
  'events',
  'incomes',
  'currencies',
  'basecurrency',
  'referencecurrency',
  'fix',
] as const

// ---------- low level ----------

export async function getItems(request: GetItemsRequest, apiUrl: string = DB_API_URL): Promise<ApiRow[]> {
  return (await getItemsPage(request, apiUrl)).rows
}

export async function getItemsPage(request: GetItemsRequest, apiUrl: string = DB_API_URL): Promise<ItemsPage> {
  const body: Record<string, unknown> = { action: 'getItems', table: request.table }

  if (request.search && request.search.trim().length > 0) {
    body.search = request.search.trim()
  }

  const filters = Object.fromEntries(
    Object.entries(request.filters ?? {}).filter(([, value]) => value !== undefined && String(value).trim().length > 0),
  )
  if (Object.keys(filters).length > 0) {
    body.filters = filters
  }

  if (request.orderBy) {
    body.orderBy = request.orderBy
    body.orderDir = request.orderDir ?? 'ASC'
  }

  if (request.startDate) {
    body.startDate = request.startDate
  }

  if (request.endDate) {
    body.endDate = request.endDate
  }

  if (request.page !== undefined) {
    body.page = Math.max(1, Math.floor(request.page))
  }

  if (request.limit !== undefined) {
    body.limit = Math.min(DB_API_MAX_LIMIT, Math.max(1, Math.floor(request.limit)))
  }

  if (request.sumBy) {
    body.sumBy = request.sumBy
  }

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(body),
    cache: 'no-store',
  })

  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `API db-api a refuzat accesul (HTTP ${response.status}). Verifica cheia x-cortex-key din Setari.`,
    )
  }

  if (!response.ok) {
    throw new Error(`API db-api a raspuns cu HTTP ${response.status}.`)
  }

  // n8n returns an empty body (0 bytes) when there are no rows (e.g. page past the end).
  const rawText = await response.text()
  if (rawText.trim().length === 0) {
    return { rows: [] }
  }

  let json: unknown
  try {
    json = JSON.parse(rawText)
  } catch {
    throw new Error('API db-api a returnat un raspuns care nu este JSON valid.')
  }

  // Expected format: [{ "ok": true, "data": [...], "pagination": {...}, "summary": {...} }] (single object also accepted).
  if (Array.isArray(json) && json.length === 0) {
    return { rows: [] }
  }

  const payload = (Array.isArray(json) ? json[0] : json) as DbApiPayload | undefined

  if (!payload || payload.ok !== true) {
    const reason = payload?.error ?? payload?.message
    throw new Error(`API db-api a returnat eroare${reason ? `: ${String(reason)}` : '.'}`)
  }

  return {
    rows: Array.isArray(payload.data) ? (payload.data as ApiRow[]) : [],
    totalRows: toOptionalNumber(payload.pagination?.totalRows),
    totalPages: toOptionalNumber(payload.pagination?.totalPages),
    sumTotals: parseSummaryTotals(payload.summary),
  }
}

function parseSummaryTotals(summary: DbApiPayload['summary']): Record<string, number> | undefined {
  if (!summary) {
    return undefined
  }

  const totals: Record<string, number> = {}
  if (summary.totals && typeof summary.totals === 'object' && !Array.isArray(summary.totals)) {
    for (const [column, value] of Object.entries(summary.totals)) {
      const total = toOptionalNumber(value)
      if (total !== undefined) {
        totals[column] = total
      }
    }
  }

  // Backward compatibility with the earlier single-column summary response.
  if (typeof summary.column === 'string') {
    const total = toOptionalNumber(summary.total)
    if (total !== undefined) {
      totals[summary.column] = total
    }
  }

  return totals
}

// ---------- helpers ----------

function getField(row: ApiRow, ...names: string[]): unknown {
  for (const name of names) {
    if (name in row) {
      return row[name]
    }
  }

  const lowerNames = names.map((name) => name.toLowerCase())
  const matchingKey = Object.keys(row).find((key) => lowerNames.includes(key.toLowerCase()))
  return matchingKey ? row[matchingKey] : undefined
}

/** Fetches the latest rate, expressed as currency units per reference currency unit. */
export async function getLatestRemoteCurrencyRate(currency: string): Promise<CurrencyRate> {
  const [row] = await getItems({
    table: 'currencies',
    filters: { Currency: currency },
    orderBy: 'Date',
    orderDir: 'DESC',
    page: 1,
    limit: 1,
  })
  const value = row ? toOptionalNumber(getField(row, 'Value')) : undefined
  const date = row ? toOptionalNumber(getField(row, 'Date')) : undefined
  const referenceCurrency = row ? String(getField(row, 'refCurrency') ?? '').trim().toUpperCase() : ''
  const returnedCurrency = row ? String(getField(row, 'Currency') ?? '').trim().toUpperCase() : ''
  if (value === undefined || value <= 0 || date === undefined || !referenceCurrency || returnedCurrency !== currency.toUpperCase()) {
    throw new Error(`Curs valutar lipsa sau invalid pentru ${currency}.`)
  }
  return { value, referenceCurrency, date }
}

function toText(value: unknown): string {
  if (value === null || value === undefined) {
    return ''
  }

  if (typeof value === 'object') {
    return JSON.stringify(value)
  }

  return String(value)
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0
  }

  const parsed = Number(toText(value).replaceAll(' ', '').replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : 0
}

function toBooleanLike(value: unknown): boolean {
  const normalized = toText(value).trim().toLowerCase()
  return /^1(?:\.0+)?$/.test(normalized) || ['true', 'yes', 'y', 'enabled', 'on'].includes(normalized)
}

/**
 * Converts a yyyy-mm-dd date (from <input type="date">) to epoch milliseconds in local time.
 * 'start' -> 00:00:00.000, 'end' -> 23:59:59.999 (so the To day is fully included).
 */
function dayToEpochMs(day: string | undefined, boundary: 'start' | 'end'): string | undefined {
  const match = day?.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) {
    return undefined
  }

  const [, year, month, date] = match.map(Number)
  const value =
    boundary === 'start'
      ? new Date(year, month - 1, date, 0, 0, 0, 0).getTime()
      : new Date(year, month - 1, date, 23, 59, 59, 999).getTime()

  return Number.isNaN(value) ? undefined : String(value)
}

function distinctSorted(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0))].sort((a, b) =>
    a.localeCompare(b),
  )
}

function collectColumns(rows: ApiRow[]): string[] {
  const columns: string[] = []
  const seen = new Set<string>()

  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key)
        columns.push(key)
      }
    }
  }

  return columns
}

// ---------- cache (server-side pagination: one cache entry per page request) ----------

type RemoteCache = {
  settings: SettingsMenuValues | null
  availableTrTypes: Set<string>
  availableTrEvents: Set<string>
  distinctLoaded: boolean
  // Promises are cached so concurrent/repeated requests (e.g. Prev/Next back and forth) are deduplicated.
  transactionsByRequest: Map<string, Promise<ItemsPage>>
}

const cache: RemoteCache = {
  settings: null,
  availableTrTypes: new Set(),
  availableTrEvents: new Set(),
  distinctLoaded: false,
  transactionsByRequest: new Map(),
}

export function clearRemoteDbCache(): void {
  cache.settings = null
  cache.availableTrTypes = new Set()
  cache.availableTrEvents = new Set()
  cache.distinctLoaded = false
  cache.transactionsByRequest.clear()
}


/** Loads every page of a table (used for small tables like settings). */
async function getAllItems(request: Omit<GetItemsRequest, 'page' | 'limit'>): Promise<ApiRow[]> {
  const allRows: ApiRow[] = []
  const maxPages = 100

  for (let page = 1; page <= maxPages; page += 1) {
    const rows = await getItems({ ...request, page, limit: DB_API_MAX_LIMIT })
    allRows.push(...rows)

    if (rows.length < DB_API_MAX_LIMIT) {
      break
    }
  }

  return allRows
}

async function loadRemoteSettings(): Promise<SettingsMenuValues> {
  if (cache.settings) {
    return cache.settings
  }

  let rows: ApiRow[]
  try {
    rows = await getAllItems({ table: 'settings', orderBy: 'Name', orderDir: 'ASC' })
  } catch (error) {
    // Don't block transactions if settings fail; not cached -> retried on the next request.
    console.warn('db-api: incarcarea settings a esuat, continui fara setari.', error)
    return { accounts: [], partner_accounts: [], categories: [], events: [], incomes: [], currencies: [], basecurrency: [], referencecurrency: [], fix: [] }
  }

  const grouped: SettingsMenuValues = {
    accounts: [],
    partner_accounts: [],
    categories: [],
    events: [],
    incomes: [],
    currencies: [],
    basecurrency: [],
    referencecurrency: [],
    fix: [],
  }

  for (const row of rows) {
    const type = toText(getField(row, 'Type')).trim().toLowerCase() as (typeof SETTINGS_TYPES)[number]
    if (!SETTINGS_TYPES.includes(type)) {
      continue
    }

    const rawId = getField(row, 'id')
    const parsedId = toOptionalNumber(rawId)
    const entry: SettingsMenuEntry = {
      id: parsedId !== undefined && Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : undefined,
      name: toText(getField(row, 'Name')).trim(),
      description: toText(getField(row, 'Description')).trim(),
      subType: toText(getField(row, 'subType', 'sub_type')).trim(),
      currency: toText(getField(row, 'Currency', 'Currenry')).trim(),
      boEnabled: toBooleanLike(getField(row, 'boEnabled', 'enabled')),
    }
    grouped[type].push(entry)
  }

  for (const type of SETTINGS_TYPES) {
    grouped[type].sort((a, b) => a.name.localeCompare(b.name))
  }

  cache.settings = grouped
  return grouped
}

/** Inserts one row into `transactions`; the server must explicitly confirm success. */
export function addTransaction(fields: Record<string, string>): Promise<void> {
  return writeTransaction({ action: 'addItem', table: 'transactions', fields }, 'Nota nu a fost salvata')
}

/** Updates one row of `transactions` by id; the server must explicitly confirm success. */
export async function updateTransaction(id: number, fields: Record<string, string>): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Tranzactia nu are un ID valid.')
  await writeTransaction({ action: 'updateItem', table: 'transactions', id, fields }, 'Nota nu a fost actualizata')
}

/** Deletes one row of `transactions` by id (server action `deleteItem`). */
export async function deleteTransaction(id: number): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Tranzactia nu are un ID valid.')
  await writeTransaction({ action: 'deleteItem', table: 'transactions', id }, 'Tranzactia nu a fost stearsa')
}

async function writeTransaction(body: Record<string, unknown>, failMessage: string): Promise<void> {
  const response = await fetch(DB_API_URL, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(body),
    cache: 'no-store',
  })
  const text = await response.text()
  let payload: DbApiPayload | undefined
  try {
    const json: unknown = JSON.parse(text)
    payload = (Array.isArray(json) ? json[0] : json) as DbApiPayload | undefined
  } catch {
    // Missing or malformed responses cannot confirm a write.
  }
  if (!response.ok || payload?.ok !== true) {
    const reason = payload?.error ?? payload?.message
    const detail = reason ? String(reason) : text.trim().slice(0, 300)
    throw new Error(`${failMessage}${!response.ok ? ` (HTTP ${response.status})` : ''}${detail ? `: ${detail}` : '.'}`)
  }
  // Cached transaction pages are now stale.
  cache.transactionsByRequest.clear()
}

/** Updates only boEnabled on a settings row; the server must explicitly confirm success. */
export async function updateSettingEnabled(id: number, enabled: boolean): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error('Setarea nu are un ID valid.')
  }
  const settingsAtRequest = cache.settings
  const response = await fetch(DB_API_URL, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({ action: 'updateItem', table: 'settings', id, fields: { boEnabled: enabled ? '1' : '0' } }),
    cache: 'no-store',
  })
  const text = await response.text()
  let payload: DbApiPayload | undefined
  try {
    const json: unknown = JSON.parse(text)
    payload = (Array.isArray(json) ? json[0] : json) as DbApiPayload | undefined
  } catch {
    // Missing or malformed responses cannot confirm a write.
  }
  if (!response.ok || payload?.ok !== true) {
    const reason = payload?.error ?? payload?.message
    throw new Error(`Salvarea nu a fost confirmata${!response.ok ? ` (HTTP ${response.status})` : ''}${reason ? `: ${String(reason)}` : '.'} Reincarca setarile pentru verificare.`)
  }

  if (settingsAtRequest && cache.settings === settingsAtRequest) {
    for (const type of SETTINGS_TYPES) {
      settingsAtRequest[type] = settingsAtRequest[type].map((entry) =>
        entry.id === id ? { ...entry, boEnabled: enabled } : entry,
      )
    }
  }
}

function normalizeRequest(request: GetItemsRequest): GetItemsRequest {
  const filters = Object.fromEntries(
    Object.entries(request.filters ?? {})
      .map(([key, value]) => [key, String(value ?? '').trim()] as const)
      .filter(([, value]) => value.length > 0),
  )

  return {
    table: request.table,
    search: request.search?.trim() || undefined,
    filters: Object.keys(filters).length > 0 ? filters : undefined,
    orderBy: request.orderBy,
    orderDir: request.orderBy ? request.orderDir ?? 'ASC' : undefined,
    startDate: request.startDate?.trim() || undefined,
    endDate: request.endDate?.trim() || undefined,
    page: request.page,
    limit: request.limit,
    sumBy: request.sumBy,
  }
}

function loadRemoteTransactions(request: GetItemsRequest): Promise<ItemsPage> {
  const normalizedRequest = normalizeRequest(request)
  const key = JSON.stringify(normalizedRequest)
  const cached = cache.transactionsByRequest.get(key)
  if (cached) {
    return cached
  }

  const pending = getItemsPage(normalizedRequest)
  cache.transactionsByRequest.set(key, pending)
  // Don't keep failed requests in cache, so a retry hits the server again.
  pending.catch(() => cache.transactionsByRequest.delete(key))
  return pending
}

function rememberDistinctValues(rows: ApiRow[]): void {
  for (const row of rows) {
    const trType = toText(getField(row, 'trType')).trim()
    const trEvent = toText(getField(row, 'trEvent')).trim()
    if (trType) {
      cache.availableTrTypes.add(trType)
    }
    if (trEvent) {
      cache.availableTrEvents.add(trEvent)
    }
  }
}

/**
 * Dropdown values for trType / trEvent. The API has no "distinct" action, so we seed them from
 * the latest 500 transactions (+ events from settings) and keep adding values seen on later pages.
 */
async function loadDistinctTransactionValues(settingsMenu: SettingsMenuValues): Promise<void> {
  if (!cache.distinctLoaded) {
    const latestPage = await loadRemoteTransactions({
      table: 'transactions',
      orderBy: 'trDate',
      orderDir: 'DESC',
      page: 1,
      limit: DB_API_MAX_LIMIT,
    })
    rememberDistinctValues(latestPage.rows)
    settingsMenu.events.forEach((entry) => entry.name && cache.availableTrEvents.add(entry.name))
    cache.distinctLoaded = true
  }
}

type PreviewMeta = {
  offset: number
  limit: number
  orderedBy: string
  hasMore: boolean
  /** Exact total from the API, or undefined when unknown (falls back to offset + page rows). */
  totalRows?: number
  /** SUM over the whole filtered result from the API; undefined -> computed on the current page. */
  sumBaseTotal?: number
  sumRefTotal?: number
}

function buildTransactionsPreview(
  pageRows: ApiRow[],
  meta: PreviewMeta,
  extras: Pick<TransactionsPreview, 'availableTrTypes' | 'availableTrEvents' | 'availableAccounts' | 'availableCategories'>,
): TransactionsPreview {
  // Rows keep the server order (orderBy/orderDir), so ordering stays consistent across pages.
  const pageSumBase = pageRows.reduce((sum, row) => sum + toNumber(getField(row, 'trValueBase', 'trValue_Base')), 0)
  const pageSumRef = pageRows.reduce((sum, row) => sum + toNumber(getField(row, 'trValueRef', 'trValue_Ref')), 0)
  const columns = collectColumns(pageRows)
  const totalIsExact = meta.totalRows !== undefined

  return {
    columns,
    rows: pageRows.map((row) => columns.map((column) => toText(row[column]))),
    orderedBy: meta.orderedBy,
    offset: meta.offset,
    limit: meta.limit,
    totalRows: totalIsExact ? meta.totalRows! : meta.offset + pageRows.length,
    sumTrValueBase: meta.sumBaseTotal ?? pageSumBase,
    sumTrValueRef: meta.sumRefTotal ?? pageSumRef,
    isServerPaged: true,
    hasMore: meta.hasMore,
    totalIsExact,
    sumBaseScope: meta.sumBaseTotal !== undefined ? 'all' : 'page',
    sumRefScope: meta.sumRefTotal !== undefined ? 'all' : 'page',
    ...extras,
  }
}

// ---------- dashboard: monthly totals ----------

export type MonthlyTotalsKey = 'income' | 'expense' | 'budget'
export type MonthlyTotals = Record<MonthlyTotalsKey, { base: number; ref: number }>

const MONTHLY_TYPES: Array<{ key: MonthlyTotalsKey; trType: string }> = [
  { key: 'income', trType: 'INCOME' },
  { key: 'expense', trType: 'EXPENSE' },
  { key: 'budget', trType: 'BUDGET' },
]

/** Sums trValueBase / trValueRef per trType for a date interval (server-side, whole interval). */
async function getPeriodTotals(start: Date, end: Date, includeAssetExpenses: boolean): Promise<MonthlyTotals> {
  const startDate = String(start.getTime())
  const endDate = String(end.getTime())
  const pages = await Promise.all(
    MONTHLY_TYPES.map(({ trType }) =>
      getItemsPage({
        table: 'transactions',
        // Include Asset Expenses checked -> no boRemindMe filter; unchecked -> only boRemindMe = '0'.
        filters: includeAssetExpenses ? { trType } : { trType, boRemindMe: '0' },
        startDate,
        endDate,
        page: 1,
        limit: 1,
        sumBy: ['trValueBase', 'trValueRef'],
      }),
    ),
  )
  const totals = {} as MonthlyTotals
  MONTHLY_TYPES.forEach(({ key }, index) => {
    totals[key] = {
      base: pages[index].sumTotals?.trValueBase ?? 0,
      ref: pages[index].sumTotals?.trValueRef ?? 0,
    }
  })
  return totals
}
export function getMonthlyTotals(year: number, monthIndex: number, includeAssetExpenses = false): Promise<MonthlyTotals> {
  return getPeriodTotals(new Date(year, monthIndex, 1, 0, 0, 0, 0), new Date(year, monthIndex + 1, 0, 23, 59, 59, 999), includeAssetExpenses)
}
export function getYearlyTotals(year: number, includeAssetExpenses = false): Promise<MonthlyTotals> {
  return getPeriodTotals(new Date(year, 0, 1, 0, 0, 0, 0), new Date(year, 11, 31, 23, 59, 59, 999), includeAssetExpenses)
}
// ---------- dashboard: accounts ----------

export type AccountTotal = { name: string; base: number; ref: number }

/** Sums trValueBase / trValueRef of all transactions where trSource = account (server-side, per account). */
export async function getAccountTotals(accountNames: string[]): Promise<AccountTotal[]> {
  return Promise.all(
    accountNames.map(async (name) => {
      const page = await getItemsPage({
        table: 'transactions',
        filters: { trSource: name },
        page: 1,
        limit: 1,
        sumBy: ['trValueBase', 'trValueRef'],
      })
      return { name, base: page.sumTotals?.trValueBase ?? 0, ref: page.sumTotals?.trValueRef ?? 0 }
    }),
  )
}

// ---------- public entry point (same shape as inspectLocalSqlite) ----------

export async function inspectRemoteDb(options: InspectLocalSqliteOptions = {}): Promise<LocalSqliteInfo> {
  const settingsMenu = await loadRemoteSettings()
  await loadDistinctTransactionValues(settingsMenu)

  // Same semantics as local mode: To is only applied when From is set; empty To = everything after From.
  const startDate = dayToEpochMs(options.transactionsFromDate, 'start')
  const endDate = startDate ? dayToEpochMs(options.transactionsToDate, 'end') : undefined

  const limit = Math.min(DB_API_MAX_LIMIT, Math.max(1, Math.floor(options.transactionsLimit ?? 10)))
  const requestedOffset = Math.max(0, Math.floor(options.transactionsOffset ?? 0))
  // Align offset to a page boundary (server pages are 1-based).
  const page = Math.floor(requestedOffset / limit) + 1
  const offset = (page - 1) * limit
  // Value sort uses trValueBase (converted to base currency) so different currencies compare correctly.
  const orderBy = options.transactionsSortColumn === 'value' ? 'trValueBase' : 'trDate'

  const baseRequest: GetItemsRequest = {
    table: 'transactions',
    search: options.transactionsDescriptionFilter?.trim() || undefined,
    filters: {
      trType: options.transactionsTypeFilter?.trim() ?? '',
      trEvent: options.transactionsEventFilter?.trim() ?? '',
      trSource: options.transactionsAccountFilter?.trim() ?? '',
      trDestination: options.transactionsCategoryFilter?.trim() ?? '',
    },
    orderBy,
    orderDir: options.transactionsSortDirection === 'asc' ? 'ASC' : 'DESC',
    startDate,
    endDate,
    limit,
  }

  // Request both whole-result sums in one call; pagination metadata is for the same filtered result.
  const currentPage = await loadRemoteTransactions({
    ...baseRequest,
    page,
    sumBy: ['trValueBase', 'trValueRef'],
  })

  let hasMore: boolean
  if (currentPage.totalPages !== undefined) {
    hasMore = page < currentPage.totalPages
  } else if (currentPage.totalRows !== undefined) {
    hasMore = offset + currentPage.rows.length < currentPage.totalRows
  } else {
    // Older API without pagination metadata: probe the next page.
    const nextPage = await loadRemoteTransactions({ ...baseRequest, page: page + 1, sumBy: 'trValueBase' })
    hasMore = nextPage.rows.length > 0
  }

  rememberDistinctValues(currentPage.rows)

  const latestTransactions = buildTransactionsPreview(
    currentPage.rows,
    {
      offset,
      limit,
      orderedBy: options.transactionsSortColumn === 'value' ? 'value' : 'date',
      hasMore,
      totalRows: currentPage.totalRows,
      sumBaseTotal: currentPage.sumTotals?.trValueBase,
      sumRefTotal: currentPage.sumTotals?.trValueRef,
    },
    {
      availableTrTypes: distinctSorted([...cache.availableTrTypes]),
      availableTrEvents: distinctSorted([...cache.availableTrEvents]),
      availableAccounts: distinctSorted(settingsMenu.accounts.map((entry) => entry.name)),
      availableCategories: distinctSorted(settingsMenu.categories.map((entry) => entry.name)),
    },
  )

  return {
    sqliteVersion: 'remote API (db-api)',
    tableNames: ['settings', 'transactions'],
    latestTransactions,
    settingsMenu,
  }
}


