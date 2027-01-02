import type {
  CurrencyRate,
  InspectLocalSqliteOptions,
  LocalSqliteInfo,
  SettingsMenuEntry,
  SettingsMenuValues,
  TransactionsPreview,
} from '../sqlite/localSqlite'
import { currencyDateMatches, currencyDateTimestamp } from '../sqlite/currencyDate'
import { selectLatestCurrencyRows, type LatestCurrencyRow } from '../sqlite/currencyRows'
import { fetchWithAuth } from '../lib/auth'
import { finishFixerLog, setFixerLogProviderError, startFixerLog } from './fixerLog'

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
  clearDashboardCache()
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
  filters?: Record<string, string | string[]>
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
  /** Group results by this column before returning them. */
  groupBy?: string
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

// Dashboard reads may recur when navigating or under React StrictMode.
const DASHBOARD_CACHE_TTL_MS = 30_000
const DASHBOARD_CACHE_MAX_ENTRIES = 256
type DashboardCacheEntry = { promise: Promise<ItemsPage>; expiresAt: number | null }
const dashboardRequests = new Map<string, DashboardCacheEntry>()
const inFlightItemsPages = new Map<string, Promise<ItemsPage>>()

function clearDashboardCache(): void {
  dashboardRequests.clear()
}

function getDashboardItemsPage(request: GetItemsRequest): Promise<ItemsPage> {
  const key = JSON.stringify([DB_API_URL, getStoredDbApiKey().trim(), request])
  const cached = dashboardRequests.get(key)
  if (cached && (cached.expiresAt === null || cached.expiresAt > Date.now())) return cached.promise
  if (cached) dashboardRequests.delete(key)
  const entry: DashboardCacheEntry = { promise: getItemsPage(request), expiresAt: null }
  dashboardRequests.set(key, entry)
  while (dashboardRequests.size > DASHBOARD_CACHE_MAX_ENTRIES) {
    const oldest = dashboardRequests.keys().next().value
    if (oldest === undefined) break
    dashboardRequests.delete(oldest)
  }
  void entry.promise.then(
    () => { if (dashboardRequests.get(key) === entry) entry.expiresAt = Date.now() + DASHBOARD_CACHE_TTL_MS },
    () => { if (dashboardRequests.get(key) === entry) dashboardRequests.delete(key) },
  )
  return entry.promise
}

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

// Settings rows with Type = 'asset' are split by subType into the 'fix' / 'financial' groups.
function settingsKey(type: string, subType: string): (typeof SETTINGS_TYPES)[number] | null {
  const normalizedType = type.trim().toLowerCase()
  if (normalizedType === 'asset') {
    const normalizedSubType = subType.trim().toLowerCase()
    return normalizedSubType === 'fix' || normalizedSubType === 'financial' ? normalizedSubType : null
  }
  return (SETTINGS_TYPES as readonly string[]).includes(normalizedType) ? (normalizedType as (typeof SETTINGS_TYPES)[number]) : null
}

const SETTINGS_TYPES = [
  'accounts',
  'partner_accounts',
  'categories',
  'meters',
  'events',
  'incomes',
  'currencies',
  'basecurrency',
  'referencecurrency',
  'fix',
  'financial',
  'dashboard preferences',
  'advisor preferences',
  'fixerio_key',
] as const

// ---------- low level ----------

export async function getItems(request: GetItemsRequest, apiUrl: string = DB_API_URL): Promise<ApiRow[]> {
  return (await getItemsPage(request, apiUrl)).rows
}

export function getItemsPage(request: GetItemsRequest, apiUrl: string = DB_API_URL): Promise<ItemsPage> {
  const key = JSON.stringify([apiUrl, getStoredDbApiKey().trim(), request])
  const existingRequest = inFlightItemsPages.get(key)
  if (existingRequest) return existingRequest

  const requestPromise = fetchItemsPage(request, apiUrl)
  inFlightItemsPages.set(key, requestPromise)
  void requestPromise.then(
    () => { if (inFlightItemsPages.get(key) === requestPromise) inFlightItemsPages.delete(key) },
    () => { if (inFlightItemsPages.get(key) === requestPromise) inFlightItemsPages.delete(key) },
  )
  return requestPromise
}

async function fetchItemsPage(request: GetItemsRequest, apiUrl: string): Promise<ItemsPage> {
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

  if (request.groupBy) {
    body.groupBy = request.groupBy
  }

  const response = await fetchWithAuth(apiUrl, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(body),
    cache: 'no-store',
  })

  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `API db-api a refuzat accesul (HTTP ${response.status}). Verifica configurarea accesului la API.`,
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

/** Fetch a bounded set of the newest currency rows for the dashboard widget. */
export async function getLatestRemoteCurrencyRows(): Promise<LatestCurrencyRow[]> {
  const result = await getDashboardItemsPage({
    table: 'currencies',
    orderBy: 'Date',
    orderDir: 'DESC',
    page: 1,
    limit: 10,
  })
  return selectLatestCurrencyRows(result.rows.map((row) => ({
    date: getField(row, 'Date'),
    referenceCurrency: getField(row, 'refCurrency'),
    currency: getField(row, 'Currency'),
    value: getField(row, 'Value'),
  })))
}

const pendingCurrencyRates = new Map<string, Promise<CurrencyRate>>()
type PendingRate = {
  code: string
  resolve: (rate: CurrencyRate) => void
  reject: (error: unknown) => void
}
type RateBatch = { day: string; fixerKey: string; items: PendingRate[] }
const pendingRateBatches = new Map<string, RateBatch>()

/** Deduplicate lookups and collect currencies requested in the same event-loop turn. */
export function getRemoteCurrencyRate(currency: string, day: string, fixerKey: string): Promise<CurrencyRate> {
  const code = currency.trim().toUpperCase()
  let date: number
  try {
    date = currencyDateTimestamp(day)
    if (!/^[A-Z]{3}$/.test(code)) throw new Error('Moneda pentru conversie este invalida.')
  } catch (error) {
    return Promise.reject(error)
  }
  if (code === 'EUR') return Promise.resolve({ value: 1, referenceCurrency: 'EUR', date })
  const batchKey = JSON.stringify([DB_API_URL, getStoredDbApiKey(), day, fixerKey])
  const key = JSON.stringify([batchKey, code])
  const pending = pendingCurrencyRates.get(key)
  if (pending) return pending
  let batch = pendingRateBatches.get(batchKey)
  if (!batch) {
    batch = { day, fixerKey, items: [] }
    pendingRateBatches.set(batchKey, batch)
    const currentBatch = batch
    setTimeout(() => { void flushCurrencyBatch(batchKey, currentBatch) }, 0)
  }
  const request = new Promise<CurrencyRate>((resolve, reject) => batch.items.push({ code, resolve, reject }))
  pendingCurrencyRates.set(key, request)
  void request.then(
    () => { if (pendingCurrencyRates.get(key) === request) pendingCurrencyRates.delete(key) },
    () => { if (pendingCurrencyRates.get(key) === request) pendingCurrencyRates.delete(key) },
  )
  return request
}

/** A cache error is not a cache miss: never spend a Fixer request on failed lookups. */
async function findStoredCurrencyRate(code: string, day: string): Promise<CurrencyRate | null> {
  const date = currencyDateTimestamp(day)
  for (let page = 1; page <= 100; page += 1) {
    const result = await getItemsPage({
      table: 'currencies', filters: { Currency: code }, orderBy: 'Date', orderDir: 'DESC',
      page, limit: DB_API_MAX_LIMIT,
    })
    const row = result.rows.find((item) =>
      String(getField(item, 'Currency') ?? '').trim().toUpperCase() === code &&
      String(getField(item, 'refCurrency') ?? '').trim().toUpperCase() === 'EUR' &&
      currencyDateMatches(getField(item, 'Date'), day),
    )
    if (row) {
      const value = toOptionalNumber(getField(row, 'Value'))
      if (value === undefined || value <= 0) throw new Error(`Cursul EUR/${code} pentru ${day} este invalid in currencies.`)
      return { value, referenceCurrency: 'EUR', date }
    }
    if (result.totalPages !== undefined ? page >= result.totalPages : result.rows.length < DB_API_MAX_LIMIT) break
    if (page === 100) throw new Error('Prea multe cursuri pentru a verifica baza locala. Conversia a fost oprita.')
  }
  return null
}

async function flushCurrencyBatch(batchKey: string, batch: RateBatch): Promise<void> {
  const missing: PendingRate[] = []
  // Include new currencies that arrive while the database lookups are in progress.
  while (batch.items.length > 0) {
    const items = batch.items.splice(0)
    await Promise.all(items.map(async (item) => {
      try {
        const rate = await findStoredCurrencyRate(item.code, batch.day)
        if (rate) item.resolve(rate)
        else missing.push(item)
      } catch (error) {
        item.reject(error)
      }
    }))
  }
  if (pendingRateBatches.get(batchKey) === batch) pendingRateBatches.delete(batchKey)
  if (missing.length === 0) return
  try {
    await fetchCurrencyBatch(missing, batch.day, batch.fixerKey)
  } catch (error) {
    missing.forEach((item) => item.reject(error))
  }
}

async function fetchFrankfurterRates(day: string, currencies: string[]): Promise<Map<string, number>> {
  const logId = startFixerLog('Frankfurter', day, 'EUR', currencies)
  const url = new URL('https://api.frankfurter.dev/v2/rates')
  url.searchParams.set('date', day)
  url.searchParams.set('base', 'EUR')
  url.searchParams.set('quotes', currencies.join(','))

  let response: Response
  try {
    response = await fetch(url, { cache: 'no-store', referrerPolicy: 'no-referrer' })
  } catch {
    finishFixerLog(logId, 'network-error')
    throw new Error('Frankfurter nu poate fi accesat prin HTTPS din browser.')
  }
  finishFixerLog(logId, response.status)
  if (!response.ok) throw new Error(`Frankfurter a raspuns cu HTTP ${response.status}.`)

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new Error('Frankfurter a returnat un raspuns invalid.')
  }
  if (!Array.isArray(payload)) throw new Error('Frankfurter a returnat un format de raspuns invalid.')

  const requested = new Set(currencies)
  const rates = new Map<string, number>()
  for (const value of payload) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const row = value as Record<string, unknown>
    const code = String(row.quote ?? '').trim().toUpperCase()
    const rate = toOptionalNumber(row.rate)
    if (row.date === day && String(row.base ?? '').trim().toUpperCase() === 'EUR' &&
      requested.has(code) && rate !== undefined && rate > 0) {
      rates.set(code, rate)
    }
  }

  const missing = currencies.filter((code) => !rates.has(code))
  if (missing.length) throw new Error(`Frankfurter nu a returnat cursuri valide pentru: ${missing.join(', ')}.`)
  return rates
}

async function fetchFixerRates(day: string, currencies: string[], fixerKey: string): Promise<Map<string, number>> {
  if (!fixerKey.trim()) throw new Error('Lipseste cheia FixerIO_Key din Settings.')
  const url = new URL(`https://data.fixer.io/api/${day}`)
  url.searchParams.set('access_key', fixerKey.trim())
  url.searchParams.set('base', 'EUR')
  url.searchParams.set('symbols', currencies.join(','))
  const logId = startFixerLog('Fixer.io', day, 'EUR', currencies)

  let response: Response
  try {
    response = await fetch(url, { cache: 'no-store', referrerPolicy: 'no-referrer' })
  } catch {
    finishFixerLog(logId, 'network-error')
    throw new Error('Fixer.io nu poate fi accesat prin HTTPS din browser.')
  }
  finishFixerLog(logId, response.status)
  if (!response.ok) throw new Error(`Fixer.io a raspuns cu HTTP ${response.status}.`)

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new Error('Fixer.io a returnat un raspuns invalid.')
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Fixer.io a returnat un format de raspuns invalid.')
  }

  const result = payload as {
    success?: unknown
    date?: unknown
    base?: unknown
    rates?: unknown
    error?: { code?: unknown }
  }
  if (result.success !== true) {
    if (typeof result.error?.code === 'number' && Number.isFinite(result.error.code)) {
      setFixerLogProviderError(logId, result.error.code)
    }
    throw new Error(`Fixer.io a refuzat cererea${result.error?.code ? ` (cod ${String(result.error.code)})` : ''}.`)
  }
  if (result.date !== day || String(result.base ?? '').toUpperCase() !== 'EUR' ||
    !result.rates || typeof result.rates !== 'object' || Array.isArray(result.rates)) {
    throw new Error(`Fixer.io a returnat o data, moneda de baza sau cursuri invalide pentru ${day}.`)
  }

  const values = result.rates as Record<string, unknown>
  const rates = new Map<string, number>()
  for (const code of currencies) {
    const rate = toOptionalNumber(values[code])
    if (rate === undefined || rate <= 0) throw new Error(`Fixer.io a returnat un curs invalid pentru EUR/${code} la ${day}.`)
    rates.set(code, rate)
  }
  return rates
}

/** Fetch rates from Frankfurter first, use Fixer.io only as a fallback, then persist them. */
async function fetchCurrencyBatch(items: PendingRate[], day: string, fixerKey: string): Promise<void> {
  const date = currencyDateTimestamp(day)
  const currencies = [...new Set(items.map((item) => item.code))].sort()
  let rates: Map<string, number>
  try {
    rates = await fetchFrankfurterRates(day, currencies)
  } catch (frankfurterError) {
    try {
      rates = await fetchFixerRates(day, currencies, fixerKey)
    } catch (fixerError) {
      const frankfurterMessage = frankfurterError instanceof Error ? frankfurterError.message : String(frankfurterError)
      const fixerMessage = fixerError instanceof Error ? fixerError.message : String(fixerError)
      throw new Error(`${frankfurterMessage} Fallback Fixer.io esuat: ${fixerMessage}`)
    }
  }

  await Promise.all(items.map(async (item) => {
    try {
      const value = rates.get(item.code)
      if (value === undefined) throw new Error(`Lipseste cursul EUR/${item.code} pentru ${day}.`)
      await writeTransaction({ action: 'addItem', table: 'currencies', fields: {
        Currency: item.code, refCurrency: 'EUR', Date: String(date), Value: String(value),
      } }, 'Cursul valutar nu a fost salvat')
      item.resolve({ value, referenceCurrency: 'EUR', date })
    } catch (error) {
      item.reject(error)
    }
  }))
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
  settingsError: string | null
  availableTrTypes: Set<string>
  availableTrEvents: Set<string>
  distinctLoaded: boolean
  // Promises are cached so concurrent/repeated requests (e.g. Prev/Next back and forth) are deduplicated.
  transactionsByRequest: Map<string, Promise<ItemsPage>>
}

const cache: RemoteCache = {
  settings: null,
  settingsError: null,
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
  clearDashboardCache()
}

/** Clears only cached transaction pages, preserving settings and dashboard data. */
export function clearRemoteTransactionPageCache(): void {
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

export type MeterReading = {
  id: number
  meter_id: number
  reading_date: number
  meter_index: number
  note: string
}

export type MeterTariff = {
  id: number
  meter_id: number
  valid_from: number
  price_per_unit: number
  currency_code: string
  note: string
}

export type MeterTariffFields = {
  meter_id: string
  valid_from: string
  price_per_unit: string
  currency_code: string
  note: string
}

export function getApplicableMeterTariff(tariffs: MeterTariff[], readingDate: number): MeterTariff | undefined {
  return tariffs.reduce<MeterTariff | undefined>((latest, tariff) =>
    tariff.valid_from <= readingDate && (!latest || tariff.valid_from > latest.valid_from) ? tariff : latest,
  undefined)
}

export type MeterReadingCostRow = {
  reading: MeterReading
  consumption: number | null
  cost: number | null
  tariff: MeterTariff | undefined
}

export type MeterReadingCostSummary = {
  rows: MeterReadingCostRow[]
  totalConsumption: number | null
  totalCostByCurrency: { currencyCode: string; amount: number }[]
  intervalCount: number
  pricedIntervalCount: number
}

export function calculateMeterReadingCosts(
  readings: MeterReading[],
  tariffs: MeterTariff[],
): MeterReadingCostSummary {
  let totalConsumption = 0
  let intervalCount = 0
  let pricedIntervalCount = 0
  const costTotals = new Map<string, number>()
  const rows = readings.map((reading, index): MeterReadingCostRow => {
    const previousReading = readings[index + 1]
    const consumption = previousReading ? reading.meter_index - previousReading.meter_index : null
    const tariff = getApplicableMeterTariff(tariffs, reading.reading_date)
    const cost = consumption !== null && tariff ? consumption * tariff.price_per_unit : null
    if (consumption !== null) {
      totalConsumption += consumption
      intervalCount += 1
    }
    if (cost !== null && tariff) {
      pricedIntervalCount += 1
      costTotals.set(tariff.currency_code, (costTotals.get(tariff.currency_code) ?? 0) + cost)
    }
    return { reading, consumption, cost, tariff }
  })
  return {
    rows,
    totalConsumption: intervalCount > 0 ? totalConsumption : null,
    totalCostByCurrency: [...costTotals].map(([currencyCode, amount]) => ({ currencyCode, amount })),
    intervalCount,
    pricedIntervalCount,
  }
}

function validateMeterTariffFields(fields: MeterTariffFields): MeterTariffFields {
  const meterId = Number(fields.meter_id)
  const validFrom = Number(fields.valid_from)
  const pricePerUnit = Number(fields.price_per_unit)
  const currencyCode = fields.currency_code.trim().toUpperCase()
  if (!Number.isSafeInteger(meterId) || meterId <= 0) throw new Error('Meterul nu are un ID valid.')
  if (!Number.isSafeInteger(validFrom) || validFrom <= 0) throw new Error('Data tarifului nu este valida.')
  if (!fields.price_per_unit.trim() || !Number.isFinite(pricePerUnit) || pricePerUnit < 0) {
    throw new Error('Pretul trebuie sa fie egal sau mai mare ca 0.')
  }
  if (!currencyCode) throw new Error('Moneda tarifului nu poate fi goala.')
  return { ...fields, currency_code: currencyCode, note: fields.note.trim() }
}

export async function getMeterTariffs(meterId: number): Promise<MeterTariff[]> {
  if (!Number.isSafeInteger(meterId) || meterId <= 0) throw new Error('Meterul nu are un ID valid.')
  const rows = await getAllItems({
    table: 'meter_tariffs',
    filters: { meter_id: String(meterId) },
    orderBy: 'valid_from',
    orderDir: 'DESC',
  })
  return rows.map((row) => {
    const id = toOptionalNumber(getField(row, 'id'))
    const rowMeterId = toOptionalNumber(getField(row, 'meter_id'))
    const validFrom = toOptionalNumber(getField(row, 'valid_from'))
    const pricePerUnit = toOptionalNumber(getField(row, 'price_per_unit'))
    const currencyCode = toText(getField(row, 'currency_code')).trim().toUpperCase()
    if (!Number.isSafeInteger(id) || !id || !Number.isSafeInteger(rowMeterId) || rowMeterId !== meterId ||
      !Number.isSafeInteger(validFrom) || !validFrom || pricePerUnit === undefined || pricePerUnit < 0 ||
      !currencyCode) {
      throw new Error('Tabela meter_tariffs contine un tarif invalid.')
    }
    return {
      id,
      meter_id: rowMeterId,
      valid_from: validFrom,
      price_per_unit: pricePerUnit,
      currency_code: currencyCode,
      note: toText(getField(row, 'note')),
    }
  }).sort((left, right) => right.valid_from - left.valid_from || right.id - left.id)
}

export async function addMeterTariff(fields: MeterTariffFields): Promise<void> {
  const normalizedFields = validateMeterTariffFields(fields)
  const meterId = Number(normalizedFields.meter_id)
  const validFrom = Number(normalizedFields.valid_from)
  const pricePerUnit = Number(normalizedFields.price_per_unit)
  const currencyCode = normalizedFields.currency_code

  const previousTariffs = (await getMeterTariffs(meterId)).filter((tariff) =>
    tariff.valid_from === validFrom &&
    tariff.price_per_unit === pricePerUnit &&
    tariff.currency_code === currencyCode,
  )
  const previousIds = new Set(previousTariffs.map((tariff) => tariff.id))
  try {
    await writeTransaction(
      { action: 'addItem', table: 'meter_tariffs', fields: normalizedFields },
      'Tariful nu a fost salvat',
      false,
    )
  } catch (writeError) {
    try {
      const verifiedTariffs = await getMeterTariffs(meterId)
      const wasSaved = verifiedTariffs.some((tariff) =>
        !previousIds.has(tariff.id) &&
        tariff.valid_from === validFrom &&
        tariff.price_per_unit === pricePerUnit &&
        tariff.currency_code === currencyCode,
      )
      if (wasSaved) return
    } catch (verificationError) {
      const writeMessage = writeError instanceof Error ? writeError.message : String(writeError)
      const verificationMessage = verificationError instanceof Error ? verificationError.message : String(verificationError)
      throw new Error(`${writeMessage}. Nu s-a putut verifica daca tariful a fost salvat: ${verificationMessage}`)
    }
    throw writeError
  }
}

export async function updateMeterTariff(id: number, fields: MeterTariffFields): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Tariful nu are un ID valid.')
  const normalizedFields = validateMeterTariffFields(fields)
  await writeTransaction(
    { action: 'updateItem', table: 'meter_tariffs', id, fields: normalizedFields },
    'Tariful nu a fost actualizat',
    false,
  )
}

export async function deleteMeterTariff(id: number): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Tariful nu are un ID valid.')
  await writeTransaction(
    { action: 'deleteItem', table: 'meter_tariffs', id },
    'Tariful nu a fost sters',
    false,
  )
}

export async function getMeterReadings(meterId: number, readingDate?: number): Promise<MeterReading[]> {
  if (!Number.isSafeInteger(meterId) || meterId <= 0) throw new Error('Meterul nu are un ID valid.')
  if (readingDate !== undefined && (!Number.isSafeInteger(readingDate) || readingDate <= 0)) {
    throw new Error('Data citirii nu este valida.')
  }
  const rows = await getAllItems({
    table: 'meter_readings',
    filters: {
      meter_id: String(meterId),
      ...(readingDate !== undefined ? { reading_date: String(readingDate) } : {}),
    },
    orderBy: 'reading_date',
    orderDir: 'DESC',
  })
  return rows.map((row) => {
    const id = toOptionalNumber(getField(row, 'id'))
    const rowMeterId = toOptionalNumber(getField(row, 'meter_id'))
    const readingDate = toOptionalNumber(getField(row, 'reading_date'))
    const meterIndex = toOptionalNumber(getField(row, 'meter_index'))
    if (!Number.isSafeInteger(id) || !id || !Number.isSafeInteger(rowMeterId) || rowMeterId !== meterId ||
      !Number.isSafeInteger(readingDate) || !readingDate || meterIndex === undefined || meterIndex < 0) {
      throw new Error('Tabela meter_readings contine o citire invalida.')
    }
    return {
      id,
      meter_id: rowMeterId,
      reading_date: readingDate,
      meter_index: meterIndex,
      note: toText(getField(row, 'note')),
    }
  }).sort((left, right) =>
    right.reading_date - left.reading_date || right.id - left.id,
  )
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
    cache.settingsError = error instanceof Error ? error.message : String(error)
    return { accounts: [], partner_accounts: [], categories: [], meters: [], events: [], incomes: [], currencies: [], basecurrency: [], referencecurrency: [], fix: [], financial: [], 'dashboard preferences': [], 'advisor preferences': [], fixerio_key: [] }
  }

  const grouped: SettingsMenuValues = {
    accounts: [],
    partner_accounts: [],
    categories: [],
    meters: [],
    events: [],
    incomes: [],
    currencies: [],
    basecurrency: [],
    referencecurrency: [],
    fix: [],
    financial: [],
    'dashboard preferences': [],
    'advisor preferences': [],
    fixerio_key: [],
  }

  for (const row of rows) {
    const type = settingsKey(toText(getField(row, 'Type')), toText(getField(row, 'subType', 'sub_type')))
    if (!type) {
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

  cache.settingsError = Object.values(grouped).every((entries) => entries.length === 0)
    ? 'API-ul nu a returnat setari utilizabile pentru New Note.'
    : null
  cache.settings = grouped
  return grouped
}

export async function reloadRemoteSettings(): Promise<SettingsMenuValues> {
  cache.settings = null
  return loadRemoteSettings()
}

/** Inserts one row into `transactions`; the server must explicitly confirm success. */
export function addTransaction(fields: Record<string, string>): Promise<void> {
  return writeTransaction({ action: 'addItem', table: 'transactions', fields }, 'Nota nu a fost salvata')
}

export type MeterReadingFields = {
  meter_id: string
  reading_date: string
  meter_index: string
  note: string
}

function validateMeterReadingFields(fields: MeterReadingFields): void {
  const meterId = Number(fields.meter_id)
  const readingDate = Number(fields.reading_date)
  const meterIndex = Number(fields.meter_index)
  if (!Number.isSafeInteger(meterId) || meterId <= 0) throw new Error('Meterul nu are un ID valid.')
  if (!Number.isSafeInteger(readingDate) || readingDate <= 0) throw new Error('Data citirii nu este valida.')
  if (!Number.isFinite(meterIndex) || meterIndex < 0) throw new Error('Indexul meterului nu este valid.')
}

export async function addMeterReading(fields: MeterReadingFields): Promise<void> {
  validateMeterReadingFields(fields)
  const meterId = Number(fields.meter_id)
  const readingDate = Number(fields.reading_date)
  const meterIndex = Number(fields.meter_index)
  const matchingReadings = (await getMeterReadings(meterId, readingDate))
    .filter((reading) => reading.meter_index === meterIndex && reading.note === fields.note)
  const previousIds = new Set(matchingReadings.map((reading) => reading.id))
  try {
    await writeTransaction(
      { action: 'addItem', table: 'meter_readings', fields },
      'Citirea meterului nu a fost salvata',
      false,
    )
  } catch (writeError) {
    try {
      const verifiedReadings = await getMeterReadings(meterId, readingDate)
      const wasSaved = verifiedReadings.some((reading) =>
        !previousIds.has(reading.id) &&
        reading.meter_index === meterIndex &&
        reading.note === fields.note,
      )
      if (wasSaved) return
    } catch (verificationError) {
      const writeMessage = writeError instanceof Error ? writeError.message : String(writeError)
      const verificationMessage = verificationError instanceof Error ? verificationError.message : String(verificationError)
      throw new Error(`${writeMessage}. Nu s-a putut verifica daca citirea a fost salvata: ${verificationMessage}`)
    }
    throw writeError
  }
}

export async function updateMeterReading(id: number, fields: MeterReadingFields): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Citirea meterului nu are un ID valid.')
  validateMeterReadingFields(fields)
  await writeTransaction(
    { action: 'updateItem', table: 'meter_readings', id, fields },
    'Citirea meterului nu a fost actualizata',
    false,
  )
}

export async function deleteMeterReading(id: number): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Citirea meterului nu are un ID valid.')
  await writeTransaction(
    { action: 'deleteItem', table: 'meter_readings', id },
    'Citirea meterului nu a fost stearsa',
    false,
  )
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

async function writeTransaction(body: Record<string, unknown>, failMessage: string, invalidateFinancialCaches = true): Promise<void> {
  // An ambiguous write response may still mean the server changed data.
  if (invalidateFinancialCaches) {
    clearDashboardCache()
    cache.transactionsByRequest.clear()
  }
  try {
    const response = await fetchWithAuth(DB_API_URL, {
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
    if (invalidateFinancialCaches) cache.transactionsByRequest.clear()
  } finally {
    if (invalidateFinancialCaches) {
      cache.transactionsByRequest.clear()
      clearDashboardCache()
    }
  }
}

/** Updates only boEnabled on a settings row; the server must explicitly confirm success. */
export async function updateSettingEnabled(id: number, enabled: boolean): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error('Setarea nu are un ID valid.')
  }
  const settingsAtRequest = cache.settings
  const response = await fetchWithAuth(DB_API_URL, {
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

export type EditableSettingFields = {
  Name: string
  Description: string
  Type: string
  subType: string
  Currency?: string
}

export type NewSettingFields = EditableSettingFields & {
  Currency: string
  boEnabled: '1' | '0'
}

/** Inserts a settings row; the server must explicitly confirm success. */
export async function addSetting(fields: NewSettingFields): Promise<void> {
  if (!settingsKey(fields.Type, fields.subType)) throw new Error('Categoria selectata nu este valida.')
  if (!fields.Name.trim()) throw new Error('Name nu poate fi gol.')

  const response = await fetchWithAuth(DB_API_URL, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({
      action: 'addItem',
      table: 'settings',
      fields: {
        Name: fields.Name.trim(),
        Description: fields.Description.trim(),
        Type: fields.Type.trim(),
        subType: fields.subType.trim(),
        Currency: fields.Currency.trim(),
        boEnabled: fields.boEnabled,
      },
    }),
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
    throw new Error(`Setarea nu a fost creata${!response.ok ? ` (HTTP ${response.status})` : ''}${detail ? `: ${detail}` : '.'}`)
  }
  cache.settings = null
  cache.transactionsByRequest.clear()
}

/** Deletes a settings row; the server must explicitly confirm success. */
export async function deleteSetting(id: number): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Setarea nu are un ID valid.')
  const response = await fetchWithAuth(DB_API_URL, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({ action: 'deleteItem', table: 'settings', id }),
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
    throw new Error(`Setarea nu a fost stearsa${!response.ok ? ` (HTTP ${response.status})` : ''}${detail ? `: ${detail}` : '.'}`)
  }
  cache.settings = null
  cache.transactionsByRequest.clear()
}

/** Updates editable fields on a settings row, requiring explicit API confirmation. */
export async function updateSettingDetails(id: number, fields: EditableSettingFields): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Setarea nu are un ID valid.')
  const type = settingsKey(fields.Type, fields.subType)
  if (!type) throw new Error('Categoria selectata nu este valida.')

  const settingsAtRequest = cache.settings
  const response = await fetchWithAuth(DB_API_URL, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({ action: 'updateItem', table: 'settings', id, fields: { ...fields, Type: fields.Type.trim() } }),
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
    throw new Error(`Setarea nu a fost actualizata${!response.ok ? ` (HTTP ${response.status})` : ''}${detail ? `: ${detail}` : '.'}`)
  }

  if (settingsAtRequest && cache.settings === settingsAtRequest) {
    const previousEntry = SETTINGS_TYPES.flatMap((settingType) => settingsAtRequest[settingType]).find((entry) => entry.id === id)
    if (previousEntry) {
      const updatedEntry: SettingsMenuEntry = {
        ...previousEntry,
        name: fields.Name.trim(),
        description: fields.Description.trim(),
        subType: fields.subType.trim(),
        currency: fields.Currency?.trim() ?? previousEntry.currency,
      }
      for (const settingType of SETTINGS_TYPES) {
        settingsAtRequest[settingType] = settingsAtRequest[settingType].filter((entry) => entry.id !== id)
      }
      settingsAtRequest[type].push(updatedEntry)
      settingsAtRequest[type].sort((a, b) => a.name.localeCompare(b.name))
    }
  }
}

function normalizeRequest(request: GetItemsRequest): GetItemsRequest {
  const filters = Object.fromEntries(
    Object.entries(request.filters ?? {})
      .map(([key, value]) => [
        key,
        Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : String(value ?? '').trim(),
      ] as const)
      .filter(([, value]) => Array.isArray(value) ? value.length > 0 : value.length > 0),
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
    groupBy: request.groupBy,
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
  pending.catch(() => {
    if (cache.transactionsByRequest.get(key) === pending) cache.transactionsByRequest.delete(key)
  })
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

export async function getRemoteTransactionFilterValues(): Promise<{ types: string[]; events: string[] }> {
  if (!cache.distinctLoaded) {
    const settingsMenu = await loadRemoteSettings()
    await loadDistinctTransactionValues(settingsMenu)
  }
  return {
    types: distinctSorted([...cache.availableTrTypes]),
    events: distinctSorted([...cache.availableTrEvents]),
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
export type MonthlyTotals = Record<MonthlyTotalsKey, { base: number; ref: number }> & {
  credit: { base: number; ref: number }
}

const MONTHLY_TYPES: Array<{ key: MonthlyTotalsKey; trType: string }> = [
  { key: 'income', trType: 'INCOME' },
  { key: 'expense', trType: 'EXPENSE' },
  { key: 'budget', trType: 'BUDGET' },
]

/** Sums trValueBase / trValueRef per trType for a date interval (server-side, whole interval). */
async function getPeriodTotals(start: Date, end: Date, includeAssetExpenses: boolean): Promise<MonthlyTotals> {
  const filters = includeAssetExpenses ? undefined : { boAssetFlag: '0' }
  const result = await getDashboardItemsPage({
    table: 'transactions',
    filters,
    startDate: String(start.getTime()),
    endDate: String(end.getTime()),
    groupBy: 'trType',
    sumBy: ['trValueBase', 'trValueRef'],
  })
  const totals: MonthlyTotals = {
    income: { base: 0, ref: 0 },
    expense: { base: 0, ref: 0 },
    budget: { base: 0, ref: 0 },
    credit: { base: 0, ref: 0 },
  }
  const creditResult = await getDashboardItemsPage({
    table: 'transactions',
    filters: { ...(filters ?? {}), internalNote: '0', trType: ['LEND', 'LOAN'] },
    startDate: String(start.getTime()),
    endDate: String(end.getTime()),
    groupBy: 'trType',
    sumBy: ['trValueBase', 'trValueRef'],
  })
  for (const row of creditResult.rows) {
    const type = toText(getField(row, 'trType')).trim().toUpperCase()
    if (type !== 'LEND' && type !== 'LOAN') continue
    totals.credit.base += toNumber(getField(row, 'sum_trValueBase', 'trValueBase'))
    totals.credit.ref += toNumber(getField(row, 'sum_trValueRef', 'trValueRef'))
  }
  for (const row of result.rows) {
    const type = toText(getField(row, 'trType')).trim().toUpperCase()
    const monthlyType = MONTHLY_TYPES.find((item) => item.trType === type)
    if (!monthlyType) continue
    totals[monthlyType.key] = {
      base: toNumber(getField(row, 'sum_trValueBase', 'trValueBase')),
      ref: toNumber(getField(row, 'sum_trValueRef', 'trValueRef')),
    }
  }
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
  if (accountNames.length === 0) return []
  const result = await getDashboardItemsPage({
    table: 'transactions',
    groupBy: 'trSource',
    sumBy: ['trValueBase', 'trValueRef'],
  })
  const totals = new Map(accountNames.map((name) => [name, { name, base: 0, ref: 0 }]))
  for (const row of result.rows) {
    const name = toText(getField(row, 'trSource')).trim()
    const total = totals.get(name)
    if (!total) continue
    total.base = toNumber(getField(row, 'sum_trValueBase', 'trValueBase'))
    total.ref = toNumber(getField(row, 'sum_trValueRef', 'trValueRef'))
  }
  return [...totals.values()]
}

export type ExpenseDestinationTotal = {
  name: string
  expenseBase: number
  expenseRef: number
  budgetBase: number
  budgetRef: number
}

export type BudgetDestinationTotal = {
  name: string
  incomeBase: number
  incomeRef: number
  expenseBase: number
  expenseRef: number
  incomeBudgetBase: number
  incomeBudgetRef: number
  expenseBudgetBase: number
  expenseBudgetRef: number
  hasIncome: boolean
  hasExpense: boolean
  hasIncomeBudget: boolean
  hasExpenseBudget: boolean
}

/** Requests monthly INCOME/EXPENSE totals and subtype-specific BUDGET sums by trDestination. */
export async function getBudgetDestinationTotals(
  includeAssetExpenses = false,
  fromDate?: string,
  toDate?: string,
): Promise<BudgetDestinationTotal[]> {
  const startDate = dayToEpochMs(fromDate, 'start')
  const endDate = fromDate ? dayToEpochMs(toDate, 'end') : undefined
  const loadType = (trType: 'INCOME' | 'EXPENSE' | 'BUDGET', trSubType?: 'INCOME' | 'EXPENSE') => {
    const filters: Record<string, string> = { trType }
    if (trSubType) filters.trSubType = trSubType
    if (!includeAssetExpenses) filters.boAssetFlag = '0'
    return getDashboardItemsPage({
      table: 'transactions',
      filters,
      groupBy: 'trDestination',
      sumBy: ['trValueBase_Dest', 'trValueRef_Dest'],
      startDate,
      endDate,
    })
  }
  const [incomes, expenses, incomeBudgets, expenseBudgets] = await Promise.all([
    loadType('INCOME'),
    loadType('EXPENSE'),
    loadType('BUDGET', 'INCOME'),
    loadType('BUDGET', 'EXPENSE'),
  ])
  const totals = new Map<string, BudgetDestinationTotal>()
  const typeRows = [
    { rows: incomes.rows, key: 'income' as const },
    { rows: expenses.rows, key: 'expense' as const },
    { rows: incomeBudgets.rows, key: 'incomeBudget' as const },
    { rows: expenseBudgets.rows, key: 'expenseBudget' as const },
  ]

  for (const { rows, key } of typeRows) {
    for (const row of rows) {
      const name = toText(getField(row, 'trDestination')).trim()
      if (!name) continue
      const total = totals.get(name) ?? {
        name,
        incomeBase: 0,
        incomeRef: 0,
        expenseBase: 0,
        expenseRef: 0,
        incomeBudgetBase: 0,
        incomeBudgetRef: 0,
        expenseBudgetBase: 0,
        expenseBudgetRef: 0,
        hasIncome: false,
        hasExpense: false,
        hasIncomeBudget: false,
        hasExpenseBudget: false,
      }
      total[`${key}Base`] = toNumber(getField(row, 'sum_trValueBase_Dest', 'sum_trValueBase', 'trValueBase_Dest', 'trValueBase'))
      total[`${key}Ref`] = toNumber(getField(row, 'sum_trValueRef_Dest', 'sum_trValueRef', 'trValueRef_Dest', 'trValueRef'))
      if (key === 'income') total.hasIncome = true
      else if (key === 'expense') total.hasExpense = true
      else if (key === 'incomeBudget') total.hasIncomeBudget = true
      else total.hasExpenseBudget = true
      totals.set(name, total)
    }
  }

  return [...totals.values()]
}

/** Requests server-side EXPENSE and BUDGET sums grouped by trDestination. */
export async function getExpenseDestinationTotals(
  includeAssetExpenses = false,
  fromDate?: string,
  toDate?: string,
  eventFilter?: string,
): Promise<ExpenseDestinationTotal[]> {
  const startDate = dayToEpochMs(fromDate, 'start')
  const endDate = fromDate ? dayToEpochMs(toDate, 'end') : undefined
  const loadType = (trType: 'EXPENSE' | 'BUDGET') => {
    const filters: Record<string, string> = { trType }
    if (!includeAssetExpenses) filters.boAssetFlag = '0'
    if (eventFilter?.trim() && eventFilter.trim() !== 'all') {
      const eventEntry = cache.settings?.events.find((e) => e.name === eventFilter.trim())
      if (eventEntry?.id) {
        filters.trEvent_id = String(eventEntry.id)
      } else {
        filters.trEvent = eventFilter.trim()
      }
    }
    return getDashboardItemsPage({
      table: 'transactions',
      filters,
      groupBy: 'trDestination',
      sumBy: ['trValueBase_Dest', 'trValueRef_Dest'],
      startDate,
      endDate,
    })
  }
  const [expenses, budgets] = await Promise.all([loadType('EXPENSE'), loadType('BUDGET')])
  const totals = new Map<string, ExpenseDestinationTotal>()

  for (const [rows, type] of [[expenses.rows, 'expense'], [budgets.rows, 'budget']] as const) {
    for (const row of rows) {
      const name = toText(getField(row, 'trDestination')).trim()
      if (!name) continue
      const total = totals.get(name) ?? { name, expenseBase: 0, expenseRef: 0, budgetBase: 0, budgetRef: 0 }
      total[`${type}Base`] = toNumber(getField(row, 'sum_trValueBase_Dest', 'sum_trValueBase', 'trValueBase_Dest', 'trValueBase'))
      total[`${type}Ref`] = toNumber(getField(row, 'sum_trValueRef_Dest', 'sum_trValueRef', 'trValueRef_Dest', 'trValueRef'))
      totals.set(name, total)
    }
  }

  return [...totals.values()]
}

// ---------- public entry point (same shape as inspectLocalSqlite) ----------

export async function inspectRemoteDb(
  options: InspectLocalSqliteOptions = {},
  includeTransactions = true,
): Promise<LocalSqliteInfo> {
  const settingsMenu = await loadRemoteSettings()
  if (!includeTransactions) {
    return {
      sqliteVersion: 'remote API (db-api)',
      tableNames: ['settings', 'transactions'],
      latestTransactions: null,
      settingsMenu,
      settingsError: cache.settingsError ?? undefined,
    }
  }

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

  const eventFilterName = options.transactionsEventFilter?.trim()
  const accountFilterName = options.transactionsAccountFilter?.trim()
  const categoryFilterName = options.transactionsCategoryFilter?.trim()
  const eventEntry = eventFilterName && eventFilterName !== 'all' ? settingsMenu.events.find((e) => e.name === eventFilterName) : undefined
  const accountEntry = accountFilterName && accountFilterName !== 'all' ? settingsMenu.accounts.find((e) => e.name === accountFilterName) : undefined
  const categoryEntry = categoryFilterName && categoryFilterName !== 'all'
    ? [...settingsMenu.categories, ...settingsMenu.incomes, ...settingsMenu.partner_accounts].find((e) => e.name === categoryFilterName)
    : undefined

  const baseRequest: GetItemsRequest = {
    table: 'transactions',
    search: options.transactionsDescriptionFilter?.trim() || undefined,
    filters: {
      trType: options.transactionsTypeFilter?.trim() ?? '',
      ...(eventEntry?.id ? { trEvent_id: String(eventEntry.id) } : eventFilterName && eventFilterName !== 'all' ? { trEvent: eventFilterName } : {}),
      ...(accountEntry?.id ? { trSource_id: String(accountEntry.id) } : accountFilterName && accountFilterName !== 'all' ? { trSource: accountFilterName } : {}),
      ...(categoryEntry?.id ? { trDestination_id: String(categoryEntry.id) } : categoryFilterName && categoryFilterName !== 'all' ? { trDestination: categoryFilterName } : {}),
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
  // Missing server aggregates stay scoped to the current page; never scan all transactions client-side.
  let sumBaseTotal = currentPage.sumTotals?.trValueBase
  let sumRefTotal = currentPage.sumTotals?.trValueRef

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
      sumBaseTotal,
      sumRefTotal,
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
    settingsError: cache.settingsError ?? undefined,
  }
}


