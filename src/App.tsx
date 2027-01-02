import { type ChangeEvent, type FormEvent, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { AddBill } from './AddBill'
import { formatAmountInput, noteDestinationSign, noteTransactionAmounts, parseAmount, serializeAmount } from './amount'
import { formNoteType, storedNoteType } from './noteTypes'
import { unchangedNoteConversion, storedConversionValues, type StoredNoteConversion } from './noteConversions'
import { loadWealth, partnerWealthLabel, showWealthDetail, wealthTotals, type WealthData, type WealthGroup } from './wealth'
import { ISO_CURRENCY_CODES } from './isoCurrencies'
import { getLatestLocalCurrencyRows, getLocalBudgetDestinationTotals, getLocalCurrencyRate, getLocalExpenseDestinationTotals, inspectLocalSqlite, type CurrencyRate, type InspectLocalSqliteOptions } from './sqlite/localSqlite'
import { currencyDateTimestamp } from './sqlite/currencyDate'
import type { LatestCurrencyRow } from './sqlite/currencyRows'
import { getFixerLog, subscribeFixerLog } from './api/fixerLog'
import { authClient } from './lib/auth'
import {
  clearRemoteDbCache,
  clearRemoteTransactionPageCache,
  DB_API_URL,
  getAccountTotals,
  getBudgetDestinationTotals,
  getExpenseDestinationTotals,
  getRemoteTransactionFilterValues,
  getLatestRemoteCurrencyRows,
  getRemoteCurrencyRate,
  getMonthlyTotals,
  getYearlyTotals,
  getMeterReadings,
  getMeterTariffs,
  calculateMeterReadingCosts,
  updateMeterReading,
  deleteMeterReading,
  addMeterTariff,
  updateMeterTariff,
  deleteMeterTariff,
  inspectRemoteDb,
  addMeterReading,
  reloadRemoteSettings,
  updateSettingEnabled,
  updateSettingDetails,
  addSetting,
  deleteSetting,
  addTransaction,
  updateTransaction,
  deleteTransaction,
  getItems,
  type AccountTotal,
  type MonthlyTotals,
  type MonthlyTotalsKey,
  type MeterReading,
  type MeterTariff,
  // Add getItemsPage for SankeyWidget
  getItemsPage,
} from './api/dbApi'

declare const __APP_VERSION__: string
declare const __BUILD_DATE__: string
declare const __GIT_COMMIT__: string
declare const __GIT_DIRTY__: boolean

type MenuItem = 'dashboard' | 'assets' | 'comenzi' | 'tranzactii' | 'expenses' | 'budget' | 'meters' | 'setari' | 'new-note' | 'add-bill' | 'fixer-log' | 'history' | 'sankey'
const MENU_TITLES: Record<MenuItem, string> = {
  'new-note': 'New Note',
  'add-bill': 'Add Bill',
  dashboard: 'Dashboard',
  tranzactii: 'Transactions',
  expenses: 'Expenses',
  budget: 'Budget',
  meters: 'Meters',
  assets: 'Wealth',
  setari: 'Settings',
  comenzi: 'Commands',
  'fixer-log': 'Currency Log',
  history: 'History',
  sankey: 'Sankey',
}
type SortColumn = 'date' | 'value'
type SortDirection = 'asc' | 'desc'
type SettingsSubmenuKey = 'accounts' | 'partner_accounts' | 'categories' | 'meters' | 'events' | 'incomes' | 'currencies' | 'basecurrency' | 'referencecurrency' | 'fix' | 'financial' | 'dashboard preferences' | 'advisor preferences' | 'fixerio_key'
type NewNoteSettingsKey = 'incomes' | 'accounts' | 'categories' | 'partner_accounts' | 'fix' | 'meters'
const TRANSACTION_DESKTOP_HEADERS = ['Date', 'Type', 'Account', 'For', 'Event', 'Description', 'Value'] as const
const DEFAULT_TRANSACTIONS_PAGE_SIZE = 100
const DATE_ONLY_FORMATTER = new Intl.DateTimeFormat('ro-RO')
const DEFAULT_REMOTE_DB_URL = (import.meta.env.VITE_DEFAULT_DB_URL ?? '').trim()
const DEFAULT_REMOTE_DB_NAME = (import.meta.env.VITE_DEFAULT_DB_NAME ?? 'default-drive.db').trim()
// Auto-connect to db-api on startup (set VITE_DB_API_AUTOCONNECT=false to use Google Drive default instead).
const DB_API_AUTOCONNECT = String(import.meta.env.VITE_DB_API_AUTOCONNECT ?? 'true').trim().toLowerCase() !== 'false'
const DB_API_SOURCE_NAME = 'API db-api'
const VALUE_SUM_FORMATTER = new Intl.NumberFormat('ro-RO', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const SANKEY_AMOUNT_FORMATTER = new Intl.NumberFormat('ro-RO', { maximumFractionDigits: 0 })
const METER_INDEX_FORMATTER = new Intl.NumberFormat('ro-RO', { maximumFractionDigits: 6 })
const BUILD_DATE_FORMATTER = new Intl.DateTimeFormat('ro-RO', { dateStyle: 'medium', timeStyle: 'short' })
const APP_BUILD_DATE = new Date(__BUILD_DATE__)
const TRANSACTION_AMOUNT_FORMATTER = new Intl.NumberFormat('ro-RO', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})
const EXCHANGE_RATE_FORMATTER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
})
const LATEST_RATE_FORMATTER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8, useGrouping: false })
const PERIOD_TOTAL_FORMATTER = new Intl.NumberFormat('ro-RO', {
  maximumFractionDigits: 0,
})
const HISTORY_TOTAL = '__TOTAL__'
const HISTORY_ALL = '__ALL__'
const EXPENSE_CHART_COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899']

type InspectedDbInfo = Awaited<ReturnType<typeof inspectLocalSqlite>>
type SettingsMenuEntry = InspectedDbInfo['settingsMenu'][SettingsSubmenuKey][number]
type CurrencyLabels = { base: string; ref: string }

const EMPTY_SETTINGS_MENU: InspectedDbInfo['settingsMenu'] = {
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

function currencyLabel(entries: SettingsMenuEntry[], fallback: string): string {
  const codes = [...new Set(entries.map((entry) => entry.currency.trim().toUpperCase()).filter(Boolean))]
  return codes.length === 1 ? codes[0] : fallback
}

const SETTINGS_SUBMENUS: Array<{ key: SettingsSubmenuKey; label: string }> = [
  { key: 'accounts', label: 'Accounts' },
  { key: 'partner_accounts', label: 'Partners' },
  { key: 'categories', label: 'Categories' },
  { key: 'meters', label: 'Meters' },
  { key: 'events', label: 'Events' },
  { key: 'incomes', label: 'Incomes' },
  { key: 'currencies', label: 'Currencies' },
  { key: 'basecurrency', label: 'Base Currency' },
  { key: 'referencecurrency', label: 'Reference Currency' },
  { key: 'fix', label: 'Assets' },
  { key: 'financial', label: 'Financial' },
  { key: 'dashboard preferences', label: 'Dashboard Preferences' },
  { key: 'advisor preferences', label: 'Advisor Preferences' },
  { key: 'fixerio_key', label: 'FixerIO_Key' },
]
const SETTINGS_SUBTYPE_OPTIONS: Partial<Record<SettingsSubmenuKey, string[]>> = {
  accounts: ['cash', 'credit', 'debit', 'deposit'],
  incomes: ['active', 'passive'],
  currencies: ['ISO_CURRENCY', 'OWN'],
  meters: ['apa', 'gas', 'electricity', 'distance', 'Tarif de baza zilnic'],
}
const METER_CURRENCY_BY_SUBTYPE: Record<string, string> = {
  apa: 'm³',
  gas: 'm³',
  electricity: 'kWh',
  distance: 'km',
  'Tarif de baza zilnic': 'day',
  day: 'day',
}

function meterSubtypeFromCurrency(currency: string, currentSubtype: string): string | undefined {
  const normalizedCurrency = currency.trim().toLowerCase().replace('³', '3')
  if (normalizedCurrency === 'm3') {
    return currentSubtype === 'gas' ? 'gas' : 'apa'
  }
  if (normalizedCurrency === 'kwh') return 'electricity'
  if (normalizedCurrency === 'km') return 'distance'
  if (normalizedCurrency === 'day') return currentSubtype === 'day' ? 'day' : 'Tarif de baza zilnic'
  return undefined
}

function DesktopActionsMenu({ label, onEdit, onCopy, onDelete, onTariffs, includeCopy = true }: {
  label: string
  onEdit?: () => void
  onCopy?: () => void
  onDelete?: () => void
  onTariffs?: () => void
  includeCopy?: boolean
}) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const hasUnavailableActions = !onEdit || !onDelete || (includeCopy && !onCopy)
  const actions = [
    ['Edit', onEdit],
    ...(includeCopy ? [['Copy', onCopy] as const] : []),
    ['Delete', onDelete],
  ] as const

  useEffect(() => {
    if (!position) return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && !triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setPosition(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPosition(null)
        triggerRef.current?.focus()
      }
    }
    const closeOnMove = () => setPosition(null)
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    window.addEventListener('scroll', closeOnMove, true)
    window.addEventListener('resize', closeOnMove)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
      window.removeEventListener('scroll', closeOnMove, true)
      window.removeEventListener('resize', closeOnMove)
    }
  }, [position])

  const toggle = () => {
    if (position) return setPosition(null)
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const menuHeight = (actions.length + (onTariffs ? 1 : 0)) * 44 + 12 + (hasUnavailableActions ? 32 : 0)
    setPosition({
      left: Math.max(8, Math.min(rect.right - 160, window.innerWidth - 168)),
      top: Math.max(8, Math.min(rect.bottom, window.innerHeight - menuHeight - 8)),
    })
  }

  return (
    <>
      <button ref={triggerRef} type='button' className='desktop-actions-trigger' aria-label={label} aria-haspopup='true' aria-expanded={Boolean(position)} onClick={toggle}>⋮</button>
      {position && createPortal(
        <div ref={menuRef} className='desktop-actions-menu' role='group' aria-label={label} style={{ top: position.top, left: position.left }}>
          {actions.map(([name, action]) => (
            <button key={name} type='button' disabled={!action} onClick={() => { setPosition(null); action?.() }}>{name}</button>
          ))}
          {onTariffs && <button type='button' onClick={() => { setPosition(null); onTariffs() }}>Tariffs</button>}
          {hasUnavailableActions && <div className='desktop-actions-notice'>Unele actiuni nu sunt disponibile</div>}
        </div>, document.body,
      )}
    </>
  )
}

function parseDateValue(rawValue: string): Date | null {
  const numericValue = Number(rawValue)

  if (!Number.isNaN(numericValue)) {
    // Supports unix timestamps in seconds (10 digits) and milliseconds (13 digits).
    const parsedFromNumber = new Date(numericValue < 1_000_000_000_000 ? numericValue * 1000 : numericValue)
    if (!Number.isNaN(parsedFromNumber.getTime())) {
      return parsedFromNumber
    }
  }

  const parsedFromText = new Date(rawValue)
  if (!Number.isNaN(parsedFromText.getTime())) {
    return parsedFromText
  }

  return null
}

function formatTrDateValue(rawValue: string): string {
  const parsedDate = parseDateValue(rawValue)
  return parsedDate ? DATE_ONLY_FORMATTER.format(parsedDate) : rawValue
}

function getColumnIndex(columns: string[], target: string): number {
  return columns.findIndex((columnName) => columnName.toLowerCase() === target.toLowerCase())
}

function getTypeInitials(typeValue: string): string {
  const words = typeValue
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0)

  if (words.length === 0) {
    return '--'
  }

  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase()
  }

  return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase()
}

function getTypeBadgeClass(initials: string): string {
  const normalized = initials.toUpperCase()

  if (normalized === 'EX' || normalized === 'LE') {
    return 'finance-mobile-type-badge--red'
  }

  if (normalized === 'IN' || normalized === 'LO') {
    return 'finance-mobile-type-badge--green'
  }

  if (normalized === 'BU') {
    return 'finance-mobile-type-badge--blue'
  }

  return ''
}

function parseDriveFileId(url: URL): string | null {
  const idFromQuery = url.searchParams.get('id')
  if (idFromQuery) {
    return idFromQuery
  }

  const fileMatch = url.pathname.match(/\/file\/d\/([^/]+)/)
  if (fileMatch) {
    return fileMatch[1]
  }

  return null
}

function resolveRemoteDbUrl(rawUrl: string): { downloadUrl: string; fileName: string } {
  const parsedUrl = new URL(rawUrl)
  const isDriveHost = /(^|\.)drive\.google\.com$/i.test(parsedUrl.hostname)

  if (!isDriveHost) {
    return { downloadUrl: rawUrl, fileName: DEFAULT_REMOTE_DB_NAME }
  }

  if (parsedUrl.pathname.includes('/folders/')) {
    throw new Error('Link-ul de folder Google Drive nu poate fi incarcat direct. Foloseste un link de fisier.')
  }

  const fileId = parseDriveFileId(parsedUrl)
  if (!fileId) {
    throw new Error('Nu am putut detecta un fileId in link-ul Google Drive.')
  }

  return {
    downloadUrl: `https://drive.google.com/uc?export=download&id=${fileId}`,
    fileName: `drive-${fileId}.db`,
  }
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }

  return 'Eroare necunoscuta.'
}

const PERIOD_ROWS: Array<{ key: MonthlyTotalsKey; label: string }> = [
  { key: 'income', label: 'Income' },
  { key: 'expense', label: 'Expenses' },
  { key: 'budget', label: 'Budget' },
]
const NEW_NOTE_TYPES = [
  { value: 'INCOME', label: 'INCOME (Money earned)', phrase: 'I have earned from', settingsKey: 'incomes', background: '#9bd6a9' },
  { value: 'EXPENSE', label: 'EXPENSE (Money spent)', phrase: 'I have spent for', settingsKey: 'categories', background: '#f3a5a5' },
  { value: 'METER_INDEX', label: 'METER INDEX', phrase: 'The index for meter', settingsKey: 'meters', background: '#a3c4f2' },
  { value: 'BUDGET_EXPENSE', label: 'BUDGET_Expense (Plan expense)', phrase: 'I plan (budget) to spend for', settingsKey: 'categories', background: '#a3c4f2' },
  { value: 'BUDGET_INCOME', label: 'BUDGET_Income (Plan income)', phrase: 'I plan (budget) to earn from', settingsKey: 'incomes', background: '#9bd6a9' },
  { value: 'GIVEN_TO', label: 'GIVEN_TO (Internal transfer)', phrase: 'I have given to', settingsKey: 'accounts', background: '#f3a5a5' },
  { value: 'RECEIVED_FROM', label: 'RECEIVED_FROM (Internal transfer)', phrase: 'I have received from', settingsKey: 'accounts', background: '#9bd6a9' },
  { value: 'LEND', label: 'LEND (Money given)', phrase: 'I have given (Lend) to', settingsKey: 'partner_accounts', background: '#f3a5a5' },
  { value: 'LOAN', label: 'LOAN (Money received)', phrase: 'I have received (Loan) from', settingsKey: 'partner_accounts', background: '#9bd6a9' },
  { value: 'ASSET_ADJ', label: 'ASSET_ADJ (Assets value adjustment)', phrase: 'I adjust the value of', settingsKey: 'fix', background: '#a3c4f2' },
] as const

function isBudgetNoteType(value: string): boolean {
  return value === 'BUDGET_EXPENSE' || value === 'BUDGET_INCOME'
}

function getLocalDateInputValueFromDate(date: Date): string {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return localDate.toISOString().slice(0, 10)
}

function getLocalDateInputValue(): string {
  return getLocalDateInputValueFromDate(new Date())
}

function getCurrentMonthDateRange(): { from: string; to: string } {
  const now = new Date()
  return {
    from: getLocalDateInputValueFromDate(new Date(now.getFullYear(), now.getMonth(), 1)),
    to: getLocalDateInputValueFromDate(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
  }
}

function getPeriodModeForDateRange(from: string, to: string): 'day' | 'month' | 'year' | null {
  if (!from || !to) return null
  const dateParts = from.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!dateParts) return null
  const [, yearText, monthText, dayText] = dateParts
  const year = Number(yearText)
  const month = Number(monthText) - 1
  const day = Number(dayText)
  if (getLocalDateInputValueFromDate(new Date(year, month, day)) !== from) return null
  if (from === to) return 'day'
  if (from === getLocalDateInputValueFromDate(new Date(year, 0, 1)) &&
    to === getLocalDateInputValueFromDate(new Date(year, 11, 31))) return 'year'
  if (from === getLocalDateInputValueFromDate(new Date(year, month, 1)) &&
    to === getLocalDateInputValueFromDate(new Date(year, month + 1, 0))) return 'month'
  return null
}

function getPeriodCursorForDateRange(from: string): { year: number; month: number; day: number } {
  const dateParts = from.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (dateParts) {
    const [, yearText, monthText, dayText] = dateParts
    const year = Number(yearText)
    const month = Number(monthText) - 1
    const day = Number(dayText)
    if (getLocalDateInputValueFromDate(new Date(year, month, day)) === from) return { year, month, day }
  }
  const now = new Date()
  return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() }
}

type RateSource = File | 'remote' | null
type RateCache = { source: RateSource; generation: number; rates: Map<string, Promise<CurrencyRate>> }

function cachedCurrencyRate(cache: RateCache, source: RateSource, generation: number, currency: string, day: string, fixerKey: string): Promise<CurrencyRate> {
  if (cache.source !== source || cache.generation !== generation) {
    cache.source = source
    cache.generation = generation
    cache.rates.clear()
  }
  const key = `${day}:${currency}`
  const cached = cache.rates.get(key)
  if (cached) return cached
  const request = currency === 'EUR'
    ? Promise.resolve().then(() => ({ value: 1, referenceCurrency: 'EUR', date: currencyDateTimestamp(day) }))
    : source === 'remote' ? getRemoteCurrencyRate(currency, day, fixerKey)
      : source ? getLocalCurrencyRate(source, currency, day) : Promise.reject(new Error('Nu exista nicio sursa de date selectata.'))
  cache.rates.set(key, request)
  request.catch(() => {
    if (cache.rates.get(key) === request) cache.rates.delete(key)
  })
  return request
}

type CurrencyConversion = { multiplier: number; dates: number[] }

async function currencyMultiplier(cache: RateCache, source: RateSource, generation: number, from: string, to: string, day: string, fixerKey: string, transactionCurrencies: string): Promise<CurrencyConversion> {
  if (from === to) return { multiplier: 1, dates: [] }
  // Start all known transaction rates before awaiting any one currency.
  for (const currency of transactionCurrencies.split(',').filter(Boolean)) {
    void cachedCurrencyRate(cache, source, generation, currency, day, fixerKey)
  }
  const [fromRate, toRate] = await Promise.all([
    cachedCurrencyRate(cache, source, generation, from, day, fixerKey),
    cachedCurrencyRate(cache, source, generation, to, day, fixerKey),
  ])
  if (fromRate.referenceCurrency !== toRate.referenceCurrency) throw new Error('Cursurile au monede de referinta diferite.')
  return {
    multiplier: toRate.value / fromRate.value,
    dates: [fromRate.date, toRate.date],
  }
}

function CurrencyConversionPreview({ amount, currency, base, reference, source, cache, generation, generationRef, day, fixerKey, transactionCurrencies, ready, showRates = false, storedValues }: {
  amount: string
  currency: string
  base: string
  reference: string
  source: RateSource
  cache: { current: RateCache }
  generation: number
  generationRef: { current: number }
  day: string
  fixerKey: string
  transactionCurrencies: string
  ready: boolean
  showRates?: boolean
  storedValues?: { base: number; ref: number }
}) {
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{
    currency: string; base: string; reference: string; source: RateSource; generation: number; day: string
    rates: Record<string, CurrencyConversion | null>
  } | null>(null)
  const targets = [...new Set([base, reference].filter((code) => code && code !== currency))]
  const parsedAmount = parseAmount(amount)

  useEffect(() => {
    let cancelled = false
    const targets = [...new Set([base, reference].filter((code) => code && code !== currency))]
    if (storedValues || !ready || !currency || !day || parsedAmount === null || parsedAmount === 0 || targets.length === 0) return
    void Promise.all(targets.map(async (target) => {
      try {
        const conversion = await currencyMultiplier(cache.current, source, generation, currency, target, day, fixerKey, transactionCurrencies)
        return [target, Number.isFinite(conversion.multiplier) && conversion.multiplier > 0 ? conversion : null] as const
      } catch {
        return [target, null] as const
      }
    })).then((rates) => {
      if (!cancelled && generation === generationRef.current) {
        setResult({ currency, base, reference, source, generation, day, rates: Object.fromEntries(rates) })
      }
    })
    return () => { cancelled = true }
  }, [currency, base, reference, source, cache, generation, generationRef, day, fixerKey, transactionCurrencies, ready, parsedAmount, retry, storedValues])

  if (storedValues) return (
    <div role='status' style={{ fontSize: '12px', color: '#6b7280', textAlign: 'left', marginTop: '-10px' }}>
      {TRANSACTION_AMOUNT_FORMATTER.format(storedValues.base)} {base} / {TRANSACTION_AMOUNT_FORMATTER.format(storedValues.ref)} {reference}
    </div>
  )
  if (!ready || !currency || !day || parsedAmount === null || parsedAmount === 0 || targets.length === 0) return null
  const current = result?.currency === currency && result.base === base && result.reference === reference &&
    result.source === source && result.generation === generation && result.day === day ? result : null
  const hasError = current && targets.some((target) => current.rates[target] === null)
  const dates = [...new Set(targets.flatMap((target) => current?.rates[target]?.dates ?? [])
    .map((timestamp) => new Date(timestamp))
    .filter((date) => Number.isFinite(date.getTime()))
    .map((date) => getLocalDateInputValueFromDate(date)))].sort()
  return (
    <div role='status' style={{ fontSize: '12px', color: '#6b7280', textAlign: 'left', marginTop: '-10px' }}>
      {targets.map((target) => {
        const rate = current?.rates[target]?.multiplier
        const converted = rate == null ? null : parsedAmount * rate
        return `${converted !== null && Number.isFinite(converted) ? TRANSACTION_AMOUNT_FORMATTER.format(converted) : '–'} ${target}`
      }).join(' / ')}
      {hasError && <> <button type='button' onClick={() => setRetry((value) => value + 1)} style={{ fontSize: 'inherit', padding: '2px 6px' }}>Reincearca</button></>}
      {showRates && current && dates.length > 0 && (
        <div style={{ marginTop: '4px' }}>
          <div>Conversion rates on {dates.join(' and ')}</div>
          <div>{targets.flatMap((target) => {
            const rate = current.rates[target]?.multiplier
            return rate ? [`${EXCHANGE_RATE_FORMATTER.format(1 / rate)} ${currency}/${target}`] : []
          }).join(' / ')}</div>
        </div>
      )}
    </div>
  )
}

function FixerLogView() {
  const entries = useSyncExternalStore(subscribeFixerLog, getFixerLog, getFixerLog)
  const formatter = new Intl.DateTimeFormat('ro-RO', { dateStyle: 'short', timeStyle: 'medium' })
  return (
    <div className='fixer-log'>
      {entries.length === 0 ? (
        <p>No exchange-rate requests recorded.</p>
      ) : (
        <ol className='fixer-log__list'>
          {entries.map((entry) => (
            <li className='fixer-log__entry' key={entry.id}>
              <dl className='fixer-log__fields'>
                <div><dt>Request time</dt><dd><time dateTime={new Date(entry.requestedAt).toISOString()}>{formatter.format(entry.requestedAt)}</time></dd></div>
                <div><dt>Rate date</dt><dd><time dateTime={entry.date}>{entry.date}</time></dd></div>
                <div><dt>Provider</dt><dd>{entry.provider}</dd></div>
                <div><dt>Base</dt><dd>{entry.base}</dd></div>
                <div><dt>Currencies</dt><dd>{entry.currencies.join(', ')}</dd></div>
                <div><dt>Response</dt><dd>{typeof entry.status === 'number' ? `HTTP ${entry.status}` : entry.status === 'pending' ? 'Pending' : entry.status === 'unknown' ? 'Unknown (page reloaded)' : 'Network error'}{entry.providerErrorCode !== undefined && ` (Fixer error ${entry.providerErrorCode})`}</dd></div>
              </dl>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

// Dashboard widget: Income / Expenses / Budget for one month or one year, with prev/next arrows.
function PeriodTotalsWidget({
  title,
  unit,
  isRemote,
  includeAssetExpenses,
  currencies,
}: {
  title: string
  unit: 'month' | 'year'
  isRemote: boolean
  includeAssetExpenses: boolean
  currencies: CurrencyLabels
}) {
  const [cursor, setCursor] = useState(() => {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() }
  })
  const [totals, setTotals] = useState<MonthlyTotals | null>(null)
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  useEffect(() => {
    if (!isRemote) {
      return
    }
    let cancelled = false
    setIsLoading(true)
    setError('')
    const request =
      unit === 'month'
        ? getMonthlyTotals(cursor.year, cursor.month, includeAssetExpenses)
        : getYearlyTotals(cursor.year, includeAssetExpenses)
    request
      .then((result) => {
        if (!cancelled) {
          setTotals(result)
        }
      })
      .catch((requestError: unknown) => {
        if (!cancelled) {
          setTotals(null)
          setError(toErrorMessage(requestError))
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [isRemote, unit, cursor, includeAssetExpenses])
  const shift = (delta: number) => {
    setCursor((prev) =>
      unit === 'month'
        ? (() => {
            const next = new Date(prev.year, prev.month + delta, 1)
            return { year: next.getFullYear(), month: next.getMonth() }
          })()
        : { year: prev.year + delta, month: prev.month },
    )
  }
  const label =
    unit === 'month'
      ? new Intl.DateTimeFormat('ro-RO', { month: 'long', year: 'numeric' }).format(new Date(cursor.year, cursor.month, 1))
      : String(cursor.year)
  const savedBase = Math.abs(totals?.income.base ?? 0) - Math.abs(totals?.expense.base ?? 0)
  const savedRef = Math.abs(totals?.income.ref ?? 0) - Math.abs(totals?.expense.ref ?? 0)
  const isOverspent = savedBase < 0
  const creditBase = totals?.credit.base ?? 0
  const creditRef = totals?.credit.ref ?? 0
  const creditLabel = creditBase < 0 ? 'Credit Returned' : 'Credit Taken'
  const maxBase = Math.max(1, Math.abs(savedBase), Math.abs(creditBase), ...PERIOD_ROWS.map((row) => Math.abs(totals?.[row.key].base ?? 0)))
  return (
    <div className='monthly-widget'>
      <div className='monthly-widget__header'>
        <button type='button' className='monthly-widget__arrow' aria-label='Perioada anterioara' onClick={() => shift(-1)}>
          ‹
        </button>
        <div className='monthly-widget__title'>
          <strong>{title}</strong>
          <span>{label}</span>
        </div>
        <button type='button' className='monthly-widget__arrow' aria-label='Perioada urmatoare' onClick={() => shift(1)}>
          ›
        </button>
      </div>
      {!isRemote && <p className='monthly-widget__note'>Connecting to API ... wait or go to Comenzi to check the settings.</p>}
      {error && <p className='monthly-widget__note monthly-widget__note--error'>{error}</p>}
      {isRemote && (
        <div className={`monthly-widget__rows${isLoading ? ' monthly-widget__rows--loading' : ''}`}>
          {PERIOD_ROWS.map(({ key, label: rowLabel }) => {
            const base = Math.abs(totals?.[key].base ?? 0)
            const ref = Math.abs(totals?.[key].ref ?? 0)
            return (
              <div key={key} className='monthly-row'>
                <div className='monthly-bar'>
                  <div className={`monthly-bar__fill monthly-bar__fill--${key}`} style={{ width: `${(base / maxBase) * 100}%` }} />
                  <span className='monthly-bar__value'>
                    {rowLabel}: {PERIOD_TOTAL_FORMATTER.format(base)} {currencies.base} / {PERIOD_TOTAL_FORMATTER.format(ref)} {currencies.ref}
                  </span>
                </div>
              </div>
            )
          })}
          <div className='monthly-row'>
            <div className='monthly-bar'>
              <div className={`monthly-bar__fill monthly-bar__fill--${isOverspent ? 'expense' : 'saved'}`} style={{ width: `${(Math.abs(savedBase) / maxBase) * 100}%` }} />
              <span className='monthly-bar__value'>
                {isOverspent ? 'Overspent' : 'Saved'}: {PERIOD_TOTAL_FORMATTER.format(savedBase)} {currencies.base} / {PERIOD_TOTAL_FORMATTER.format(savedRef)} {currencies.ref}
              </span>
            </div>
          </div>
          <div className='monthly-row'>
            <div className='monthly-bar'>
              <div className={`monthly-bar__fill monthly-bar__fill--${creditBase < 0 ? 'income' : 'credit-returned'}`} style={{ width: `${(Math.abs(creditBase) / maxBase) * 100}%` }} />
              <span className='monthly-bar__value'>
                {creditLabel}: {PERIOD_TOTAL_FORMATTER.format(Math.abs(creditBase))} {currencies.base} / {PERIOD_TOTAL_FORMATTER.format(Math.abs(creditRef))} {currencies.ref}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

type BudgetDestinationRow = Awaited<ReturnType<typeof getBudgetDestinationTotals>>[number]

function BudgetSection({
  title,
  actualLabel,
  rows,
  currency,
  actualKey,
  onCategoryClick,
  onCreateBudget,
}: {
  title: string
  actualLabel: 'Income' | 'Expense'
  rows: BudgetDestinationRow[]
  currency: 'base' | 'reference'
  actualKey: 'income' | 'expense'
  onCategoryClick: (category: string) => void
  onCreateBudget: (type: 'BUDGET_INCOME' | 'BUDGET_EXPENSE') => void
}) {
  const budgetKey = actualKey === 'income' ? 'incomeBudget' : 'expenseBudget'
  const amountFor = (base: number, ref: number) => {
    const magnitude = Math.abs(currency === 'base' ? base : ref)
    return actualKey === 'expense' ? -magnitude : magnitude
  }
  const budgetTotal = rows.reduce((sum, row) => sum + amountFor(row[`${budgetKey}Base`], row[`${budgetKey}Ref`]), 0)
  const actualTotal = rows.reduce((sum, row) => sum + amountFor(row[`${actualKey}Base`], row[`${actualKey}Ref`]), 0)
  const renderAmount = (amount: number) => PERIOD_TOTAL_FORMATTER.format(amount)
  const differenceFor = (budget: number, actual: number) => actual - budget
  const differenceClass = (difference: number) =>
    difference > 0 ? 'budget-table__row--positive' : difference < 0 ? 'budget-table__row--negative' : ''

  return (
    <section className='budget-section'>
      <div className='budget-section__heading'>
        <h2>{title}</h2>
        <button
          type='button'
          className='budget-section__create'
          onClick={() => onCreateBudget(actualKey === 'income' ? 'BUDGET_INCOME' : 'BUDGET_EXPENSE')}
        >
          Budget {actualKey === 'income' ? 'Income' : 'Expense'}
        </button>
      </div>
      <div className='budget-table-scroll'>
        <table className='budget-table'>
          <thead>
            <tr>
              <th>Category</th>
              <th>Budget</th>
              <th>{actualLabel}</th>
              <th>Delta</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const rowBudget = amountFor(row[`${budgetKey}Base`], row[`${budgetKey}Ref`])
              const rowActual = amountFor(row[`${actualKey}Base`], row[`${actualKey}Ref`])
              const difference = differenceFor(rowBudget, rowActual)
              return (
                <tr
                  key={row.name}
                  className={differenceClass(difference)}
                  tabIndex={0}
                  aria-label={`Open transactions for ${row.name}`}
                  onClick={() => onCategoryClick(row.name)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onCategoryClick(row.name)
                    }
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  <td>{row.name}</td>
                  <td>{renderAmount(rowBudget)}</td>
                  <td>{renderAmount(rowActual)}</td>
                  <td>{renderAmount(difference)}</td>
                </tr>
              )
            })}
            <tr className={`budget-table__subtotal ${differenceClass(differenceFor(budgetTotal, actualTotal))}`}>
              <th scope='row'>Subtotal {title}</th>
              <td>{renderAmount(budgetTotal)}</td>
              <td>{renderAmount(actualTotal)}</td>
              <td>{renderAmount(differenceFor(budgetTotal, actualTotal))}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  )
}

function BudgetWidget({
  isRemote,
  file,
  generation,
  includeAssetExpenses,
  currencies,
  onCategoryClick,
  onCreateBudget,
}: {
  isRemote: boolean
  file: File | null
  generation: number
  includeAssetExpenses: boolean
  currencies: CurrencyLabels
  onCategoryClick: (category: string, fromDate: string, toDate: string) => void
  onCreateBudget: (type: 'BUDGET_INCOME' | 'BUDGET_EXPENSE') => void
}) {
  const [cursor, setCursor] = useState(() => {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() }
  })
  const [totals, setTotals] = useState<BudgetDestinationRow[]>([])
  const [currency, setCurrency] = useState<'base' | 'reference'>('reference')
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(false)

  useEffect(() => {
    if (!isRemote && !file) {
      setTotals([])
      setError('')
      setIsLoading(false)
      return
    }
    let cancelled = false
    setIsLoading(true)
    setError('')
    const fromDate = getLocalDateInputValueFromDate(new Date(cursor.year, cursor.month, 1))
    const toDate = getLocalDateInputValueFromDate(new Date(cursor.year, cursor.month + 1, 0))
    const request = isRemote
      ? getBudgetDestinationTotals(includeAssetExpenses, fromDate, toDate)
      : getLocalBudgetDestinationTotals(file!, includeAssetExpenses, fromDate, toDate)
    request.then((result) => {
      if (!cancelled) setTotals(result)
    }).catch((requestError: unknown) => {
      if (!cancelled) {
        setTotals([])
        setError(toErrorMessage(requestError))
      }
    }).finally(() => {
      if (!cancelled) setIsLoading(false)
    })
    return () => { cancelled = true }
  }, [isRemote, file, generation, includeAssetExpenses, cursor])

  const shift = (delta: number) => {
    setCursor((previous) => {
      const next = new Date(previous.year, previous.month + delta, 1)
      return { year: next.getFullYear(), month: next.getMonth() }
    })
  }
  const monthLabel = new Intl.DateTimeFormat('ro-RO', { month: 'long', year: 'numeric' })
    .format(new Date(cursor.year, cursor.month, 1))
  const fromDate = getLocalDateInputValueFromDate(new Date(cursor.year, cursor.month, 1))
  const toDate = getLocalDateInputValueFromDate(new Date(cursor.year, cursor.month + 1, 0))
  const incomeRows = totals
    .filter((row) => row.hasIncome || row.hasIncomeBudget)
    .sort((a, b) => a.name.localeCompare(b.name))
  const selectedAmount = (base: number, ref: number) => Math.abs(currency === 'base' ? base : ref)
  const expenseRows = totals
    .filter((row) => row.hasExpense || row.hasExpenseBudget)
    .sort((a, b) =>
      selectedAmount(b.expenseBudgetBase, b.expenseBudgetRef) - selectedAmount(a.expenseBudgetBase, a.expenseBudgetRef) ||
      selectedAmount(b.expenseBase, b.expenseRef) - selectedAmount(a.expenseBase, a.expenseRef) ||
      a.name.localeCompare(b.name),
    )

  return (
    <div className='budget-widget'>
      <div className='monthly-widget'>
        <div className='monthly-widget__header'>
          <button type='button' className='monthly-widget__arrow' aria-label='Perioada anterioara' onClick={() => shift(-1)}>‹</button>
          <div className='monthly-widget__title'>
            <strong>Monthly</strong>
            <span>{monthLabel}</span>
          </div>
          <button type='button' className='monthly-widget__arrow' aria-label='Perioada urmatoare' onClick={() => shift(1)}>›</button>
        </div>
        <div className='budget-currency-toggle' role='group' aria-label='Currency'>
          <button type='button' aria-pressed={currency === 'base'} onClick={() => setCurrency('base')}>
            Base ({currencies.base})
          </button>
          <button type='button' aria-pressed={currency === 'reference'} onClick={() => setCurrency('reference')}>
            Reference ({currencies.ref})
          </button>
        </div>
        {!isRemote && !file && <p className='monthly-widget__note'>Conecteaza-te la o baza (Comenzi) ca sa vezi bugetul.</p>}
        {error && <p role='alert' className='monthly-widget__note monthly-widget__note--error'>{error}</p>}
      </div>
      {(isRemote || file) && (
        <>
          <div className={`monthly-widget${isLoading ? ' budget-widget__loading' : ''}`}>
            <BudgetSection
              title='Income'
              actualLabel='Income'
              rows={incomeRows}
              currency={currency}
              actualKey='income'
              onCategoryClick={(category) => onCategoryClick(category, fromDate, toDate)}
              onCreateBudget={onCreateBudget}
            />
          </div>
          <div className={`monthly-widget${isLoading ? ' budget-widget__loading' : ''}`}>
            <BudgetSection
              title='Expenses'
              actualLabel='Expense'
              rows={expenseRows}
              currency={currency}
              actualKey='expense'
              onCategoryClick={(category) => onCategoryClick(category, fromDate, toDate)}
              onCreateBudget={onCreateBudget}
            />
          </div>
        </>
      )}
    </div>
  )
}

// Dashboard widget: value (sum trValueBase / trValueRef where trSource = account) for each enabled account.

type SankeyAmount = { base: number; ref: number }

// History page: bar chart per month/year. Missing periods are filled with 0,
// from the earliest received period up to the current one.
function HistoryBarChart({ items, openingItems, periodType, currencies, fromDate, toDate, show, onBarClick }: {
  items: Record<string, unknown>[]
  openingItems: Record<string, unknown>[]
  periodType: 'monthly' | 'yearly'
  currencies: CurrencyLabels
  fromDate: string
  toDate: string
  show: 'INCOME' | 'EXPENSE' | 'ACCOUNTS' | 'PARTNER_ACCOUNTS'| 'ASSETS'
  onBarClick?: (from: string, to: string) => void
}) {
  const handleBar = (label: string) => {
    if (!onBarClick) return
    const m = /^(\d{4})(?:-(\d{2}))?$/.exec(label)
    if (!m) return
    const pad = (n: number) => String(n).padStart(2, '0')
    const year = Number(m[1])
    if (m[2]) {
      const month = Number(m[2])
      const last = new Date(year, month, 0).getDate()
      onBarClick(`${year}-${pad(month)}-01`, `${year}-${pad(month)}-${pad(last)}`)
    } else {
      onBarClick(`${year}-01-01`, `${year}-12-31`)
    }
  }
  const [metric, setMetric] = useState<'base' | 'ref'>('ref')
  const monthly = periodType === 'monthly'
  const totals = new Map<number, number>() // key: year (yearly) or year*12+month0 (monthly)
  items.forEach((item) => {
    const raw = String(item.year_month ?? item.YearMonth ?? item.year ?? item.Year ?? '')
    const match = monthly ? /(\d{4})\D*(\d{1,2})/.exec(raw) : /(\d{4})/.exec(raw)
    if (!match) return
    const key = monthly ? Number(match[1]) * 12 + (Number(match[2]) - 1) : Number(match[1])
    const rawValue = Number(metric === 'base'
      ? show === 'ACCOUNTS'
        ? item.sum_trValueBase ?? item.trValueBase ?? 0
        : item.sum_trValueBase_Dest ?? item.trValueBase_Dest ?? 0
      : show === 'ACCOUNTS'
        ? item.sum_trValueRef ?? item.trValueRef ?? 0
        : item.sum_trValueRef_Dest ?? item.trValueRef_Dest ?? 0)
    const value = Number.isFinite(rawValue) ? (show === 'ACCOUNTS' || show === 'PARTNER_ACCOUNTS' || show === 'ASSETS' ? rawValue : Math.abs(rawValue)) : 0
    totals.set(key, (totals.get(key) ?? 0) + value)
  })
  const now = new Date()
  const nowKey = monthly ? now.getFullYear() * 12 + now.getMonth() : now.getFullYear()
  const keyOfDate = (value: string) => {
    const match = /^(\d{4})-(\d{2})/.exec(value)
    if (!match) return null
    return monthly ? Number(match[1]) * 12 + (Number(match[2]) - 1) : Number(match[1])
  }
  const firstKey = keyOfDate(fromDate) ?? (totals.size ? Math.min(...totals.keys()) : keyOfDate(toDate) ?? nowKey)
  const lastKey = keyOfDate(toDate) ?? Math.max(nowKey, ...(totals.size ? [...totals.keys()] : [nowKey]))
  const bars: Array<{ label: string; value: number }> = []
  for (let key = firstKey; key <= lastKey; key++) {
    const label = monthly
      ? `${Math.floor(key / 12)}-${String((key % 12) + 1).padStart(2, '0')}`
      : String(key)
    bars.push({ label, value: totals.get(key) ?? 0 })
  }
  const openingBalance = show === 'ACCOUNTS'
    ? openingItems.reduce((sum, item) => {
        const value = Number(metric === 'base'
          ? item.sum_trValueBase ?? item.trValueBase ?? 0
          : item.sum_trValueRef ?? item.trValueRef ?? 0)
        return sum + (Number.isFinite(value) ? value : 0)
      }, 0)
    : 0
  let runningTotal = openingBalance
  const cumulative = [{ label: fromDate ? `Before ${fromDate}` : 'Start', value: runningTotal }, ...bars.map((bar) => {
    runningTotal += bar.value
    return { label: bar.label, value: runningTotal }
  })]

  const combinedMinValue = Math.min(0, ...bars.map((b) => b.value), ...cumulative.map((p) => p.value))
  const combinedMaxValue = Math.max(0, ...bars.map((b) => b.value), ...cumulative.map((p) => p.value), 1)
  const magnitude = Math.pow(10, Math.floor(Math.log10(Math.max(Math.abs(combinedMinValue), combinedMaxValue, 1))))
  const niceStep = [1, 2, 2.5, 5, 10].map((m) => m * magnitude / 2).find((s) => (combinedMaxValue - combinedMinValue) / s <= 6) ?? magnitude * 5
  const yMin = Math.floor(combinedMinValue / niceStep) * niceStep
  const yMax = Math.ceil(combinedMaxValue / niceStep) * niceStep
  const ticks: number[] = []
  for (let t = yMin; t <= yMax + niceStep / 2; t += niceStep) ticks.push(t)
  const cumulativeYMin = yMin
  const cumulativeYMax = yMax
  const cumulativeTicks: number[] = ticks

  const MARGIN = { left: 70, right: 120, top: 32, bottom: 56 }
  const slot = monthly ? 22 : 48
  const plotW = Math.max(600, bars.length * slot)
  const plotH = 280
  const width = MARGIN.left + plotW + MARGIN.right
  const height = MARGIN.top + plotH + MARGIN.bottom
  const barW = Math.max(4, (plotW / bars.length) * 0.7)
  const labelEvery = Math.max(1, Math.ceil(bars.length / (plotW / 46)))
  const yOf = (v: number) => MARGIN.top + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH
  const cumulativeYOf = (v: number) => MARGIN.top + plotH - ((v - cumulativeYMin) / (cumulativeYMax - cumulativeYMin || 1)) * plotH
  const zeroY = yOf(0)
  const unit = metric === 'base' ? currencies.base : currencies.ref

  return (
    <div style={{ display: 'grid', gap: '8px' }}>
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
        {(['base', 'ref'] as const).map((m) => (
          <button
            key={m}
            type='button'
            aria-pressed={metric === m}
            onClick={() => setMetric(m)}
            style={{ padding: '6px 12px', border: '1px solid #9bbcf5', borderRadius: '6px', background: metric === m ? '#dceafe' : '#fff' }}
          >
            {m === 'base' ? currencies.base : currencies.ref}
          </button>
        ))}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role='img' aria-label='History bar chart with cumulative line'>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={MARGIN.left} x2={MARGIN.left + plotW} y1={yOf(t)} y2={yOf(t)} stroke={t === 0 ? '#6b7280' : '#e5e7eb'} strokeWidth={t === 0 ? 1.5 : 1} />
              <text x={MARGIN.left - 8} y={yOf(t)} fontSize='11' fill='#4b5563' textAnchor='end' dominantBaseline='middle'>
                {PERIOD_TOTAL_FORMATTER.format(t)}
              </text>
            </g>
          ))}
          <text x={14} y={MARGIN.top + plotH / 2} fontSize='11' fill='#4b5563' textAnchor='middle' transform={`rotate(-90 14 ${MARGIN.top + plotH / 2})`}>{unit}</text>
          {bars.map((bar, idx) => {
            const cx = MARGIN.left + (idx + 0.5) * (plotW / bars.length)
            const valueY = yOf(bar.value)
            const y = Math.min(zeroY, valueY)
            return (
              <g key={bar.label} style={{ cursor: onBarClick ? 'pointer' : undefined }} onClick={() => handleBar(bar.label)}>
                <rect x={cx - plotW / bars.length / 2} y={MARGIN.top} width={plotW / bars.length} height={plotH} fill='transparent' />
                <rect
                  x={cx - barW / 2}
                  y={y}
                  width={barW}
                  height={Math.max(0, Math.abs(zeroY - valueY))}
                  fill={show === 'EXPENSE' || ((show === 'ACCOUNTS' || show === 'PARTNER_ACCOUNTS' || show === 'ASSETS') && bar.value < 0) ? '#c0392b' : '#2e8b57'}
                  rx='2'
                >
                  <title>{`${bar.label}: ${VALUE_SUM_FORMATTER.format(bar.value)} ${unit}`}</title>
                </rect>
                {idx % labelEvery === 0 && (
                  <text
                    x={cx}
                    y={MARGIN.top + plotH + 14}
                    fontSize='11'
                    fill='#374151'
                    textAnchor={monthly ? 'end' : 'middle'}
                    transform={monthly ? `rotate(-45 ${cx} ${MARGIN.top + plotH + 14})` : undefined}
                  >
                    {bar.label}
                  </text>
                )}
              </g>
            )
          })}
          {cumulativeTicks.map((tick) => (
            <g key={`cumulative-tick-${tick}`}>
              <text x={MARGIN.left + plotW + 7} y={cumulativeYOf(tick)} fontSize='10' fill='#2563eb' dominantBaseline='middle'>
                {PERIOD_TOTAL_FORMATTER.format(tick)}
              </text>
            </g>
          ))}
          <line x1={MARGIN.left + plotW} x2={MARGIN.left + plotW} y1={MARGIN.top} y2={MARGIN.top + plotH} stroke='#93c5fd' />
          <text
            x={MARGIN.left + plotW + MARGIN.right / 2}
            y='18'
            fontSize='10'
            fill='#2563eb'
            textAnchor='middle'
            fontWeight='600'
          >
            Cumulative {unit}
          </text>
          <polyline
            points={cumulative.map((point, idx) => {
              const cx = idx === 0 ? MARGIN.left : MARGIN.left + (idx - 0.5) * (plotW / bars.length)
              return `${cx},${cumulativeYOf(point.value)}`
            }).join(' ')}
            fill='none'
            stroke='#2563eb'
            strokeWidth='2.5'
            strokeLinejoin='round'
            strokeLinecap='round'
          />
          {cumulative.map((point, idx) => {
            const cx = idx === 0 ? MARGIN.left : MARGIN.left + (idx - 0.5) * (plotW / bars.length)
            const cy = cumulativeYOf(point.value)
            return (
              <circle key={`cumulative-point-${point.label}`} cx={cx} cy={cy} r='3' fill='#2563eb'>
                <title>{`${point.label} cumulative: ${VALUE_SUM_FORMATTER.format(point.value)} ${unit}`}</title>
              </circle>
            )
          })}
          <line x1={MARGIN.left} x2={MARGIN.left + plotW} y1={zeroY} y2={zeroY} stroke='#6b7280' />
        </svg>
      </div>
    </div>
  )
}

function SankeyWidget({ isRemote, includeAssetExpenses, currencies, fromDate, toDate, onDateRangeChange }: {
  isRemote: boolean
  includeAssetExpenses: boolean
  currencies: CurrencyLabels
  fromDate: string
  toDate: string
  onDateRangeChange: (fromDate: string, toDate: string) => void
}) {
  const [result, setResult] = useState<{ incomes: Map<string, SankeyAmount>; expenses: Map<string, SankeyAmount>; error: string } | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [fromDateInput, setFromDateInput] = useState(fromDate)
  const [toDateInput, setToDateInput] = useState(toDate)
  const [appliedFromDate, setAppliedFromDate] = useState(fromDate)
  const [appliedToDate, setAppliedToDate] = useState(toDate)
  const [dateFilterError, setDateFilterError] = useState('')
  const [currency, setCurrency] = useState<'base' | 'reference'>('reference')
  const [includeAssets, setIncludeAssets] = useState(includeAssetExpenses)
  const amountValue = (amount: SankeyAmount) => currency === 'base' ? amount.base : amount.ref
  const initialPeriodMode = getPeriodModeForDateRange(fromDate, toDate)
  const [periodMode, setPeriodMode] = useState<'month' | 'year' | null>(
    initialPeriodMode === 'month' || initialPeriodMode === 'year' ? initialPeriodMode : null,
  )
  const [periodCursor, setPeriodCursor] = useState(() => {
    const cursor = getPeriodCursorForDateRange(fromDate)
    return { year: cursor.year, month: cursor.month }
  })

  useEffect(() => {
    setIncludeAssets(includeAssetExpenses)
  }, [includeAssetExpenses])

  const applyPeriod = (cursor: { year: number; month: number }, mode: 'year' | 'month') => {
    const from = getLocalDateInputValueFromDate(mode === 'year'
      ? new Date(cursor.year, 0, 1)
      : new Date(cursor.year, cursor.month, 1))
    const to = getLocalDateInputValueFromDate(mode === 'year'
      ? new Date(cursor.year, 11, 31)
      : new Date(cursor.year, cursor.month + 1, 0))
    setPeriodCursor(cursor)
    setPeriodMode(mode)
    setFromDateInput(from)
    setToDateInput(to)
    setAppliedFromDate(from)
    setAppliedToDate(to)
    onDateRangeChange(from, to)
    setDateFilterError('')
  }

  const applyDateRange = () => {
    if (fromDateInput && !/^\d{4}-\d{2}-\d{2}$/.test(fromDateInput)) {
      setDateFilterError('Alege o data de inceput valida.')
      return
    }
    if (toDateInput && !/^\d{4}-\d{2}-\d{2}$/.test(toDateInput)) {
      setDateFilterError('Alege o data de sfarsit valida.')
      return
    }
    if (fromDateInput && toDateInput && fromDateInput > toDateInput) {
      setDateFilterError('Data de inceput trebuie sa fie inaintea datei de sfarsit.')
      return
    }
    setAppliedFromDate(fromDateInput)
    setAppliedToDate(toDateInput)
    onDateRangeChange(fromDateInput, toDateInput)
    setPeriodMode(null)
    setDateFilterError('')
  }

  const resetDateRange = () => {
    setFromDateInput('')
    setToDateInput('')
    setAppliedFromDate('')
    setAppliedToDate('')
    onDateRangeChange('', '')
    setPeriodMode(null)
    const now = new Date()
    setPeriodCursor({ year: now.getFullYear(), month: now.getMonth() })
    setDateFilterError('')
  }

  const togglePeriodMode = (mode: 'year' | 'month') => {
    if (periodMode === mode) {
      setPeriodMode(null)
      return
    }
    applyPeriod(periodCursor, mode)
  }

  const shiftPeriod = (delta: number) => {
    if (!periodMode) return
    const shifted = periodMode === 'year'
      ? new Date(periodCursor.year + delta, 0, 1)
      : new Date(periodCursor.year, periodCursor.month + delta, 1)
    applyPeriod({ year: shifted.getFullYear(), month: shifted.getMonth() }, periodMode)
  }

  useEffect(() => {
    if (!isRemote) {
      setResult(null)
      return
    }
    let cancelled = false
    setIsLoading(true)
    setResult(null)

    const assetFilter: Record<string, string> = includeAssets ? {} : { boAssetFlag: '0' }
    const incomeFilters: Record<string, string> = { trType: 'INCOME', ...assetFilter }
    const expenseFilters: Record<string, string> = { trType: 'EXPENSE', ...assetFilter }

    let startDate: string | undefined
    let endDate: string | undefined

    if (appliedFromDate) {
      const [year, month, day] = appliedFromDate.split('-').map(Number)
      startDate = String(new Date(year, month - 1, day).getTime())
    }
    if (appliedToDate) {
      const [year, month, day] = appliedToDate.split('-').map(Number)
      endDate = String(new Date(year, month - 1, day, 23, 59, 59).getTime())
    }

    Promise.all([
      getItemsPage({ table: 'transactions', filters: incomeFilters, startDate, endDate, groupBy: 'trDestination', sumBy: ['trValueBase_Dest', 'trValueRef_Dest'] }),
      getItemsPage({ table: 'transactions', filters: expenseFilters, startDate, endDate, groupBy: 'trDestination', sumBy: ['trValueBase_Dest', 'trValueRef_Dest'] }),
    ])
       .then(([incomeData, expenseData]) => {
         if (!cancelled) {
           const incomes = new Map<string, SankeyAmount>()
           const expenses = new Map<string, SankeyAmount>()
           const readRow = (row: Record<string, unknown>): SankeyAmount => ({
             base: Math.abs(Number(row.sum_trValueBase_Dest ?? row.trValueBase_Dest ?? 0)) || 0,
             ref: Math.abs(Number(row.sum_trValueRef_Dest ?? row.trValueRef_Dest ?? 0)) || 0,
           })
           incomeData.rows.forEach((row) => {
             const dest = String(row.trDestination || 'Unknown')
             const amount = readRow(row)
             if (amount.base !== 0 || amount.ref !== 0) incomes.set(dest, amount)
           })
           expenseData.rows.forEach((row) => {
             const dest = String(row.trDestination || 'Unknown')
             const amount = readRow(row)
             if (amount.base !== 0 || amount.ref !== 0) expenses.set(dest, amount)
           })

           setResult({ incomes, expenses, error: '' })
         }
       })
      .catch((error) => {
        if (!cancelled) {
          setResult({ incomes: new Map(), expenses: new Map(), error: toErrorMessage(error) })
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })

    return () => { cancelled = true }
  }, [isRemote, includeAssets, appliedFromDate, appliedToDate])

  if (!isRemote) {
    return <p className='monthly-widget__note'>Sankey este disponibil cu o conexiune API remote.</p>
  }

  const incomes = result?.incomes ?? new Map<string, SankeyAmount>()
  const expenses = result?.expenses ?? new Map<string, SankeyAmount>()

  return (
    <div className='monthly-widget' style={{ display: 'grid', gap: '12px' }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', justifySelf: 'start' }}>
        <input
          type='checkbox'
          checked={includeAssets}
          disabled={isLoading}
          onChange={(event) => setIncludeAssets(event.target.checked)}
        />
        Including Assets as Expenses
      </label>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
        <input type='date' aria-label='From date' value={fromDateInput} onChange={(event) => {
            setFromDateInput(event.target.value)
            setPeriodMode(null)
            setDateFilterError('')
            const [year, month] = event.target.value.split('-').map(Number)
            if (year && month) setPeriodCursor({ year, month: month - 1 })
          }} style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }} />
        <label htmlFor='sankey-to-date-filter'>to</label>
        <input id='sankey-to-date-filter' type='date' aria-label='To date' value={toDateInput} onChange={(event) => {
            setToDateInput(event.target.value)
            setPeriodMode(null)
            setDateFilterError('')
          }} style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }} />
        <button type='button' onClick={applyDateRange} disabled={isLoading} style={{ padding: '8px 12px' }}>Apply</button>
        <button type='button' onClick={resetDateRange} disabled={isLoading || (!fromDateInput && !toDateInput && !appliedFromDate && !appliedToDate)} style={{ padding: '8px 12px' }}>Reset</button>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <button type='button' onClick={() => shiftPeriod(-1)} disabled={!periodMode || isLoading} style={{ padding: '8px 12px' }}>Prev</button>
        {(['year', 'month'] as const).map((mode) => (
          <button
            key={mode}
            type='button'
            aria-pressed={periodMode === mode}
            onClick={() => togglePeriodMode(mode)}
            disabled={isLoading}
            style={{
              padding: '8px 12px',
              border: '1px solid #9bbcf5',
              borderRadius: '6px',
              background: periodMode === mode ? '#dceafe' : '#fff',
            }}
          >
            {mode === 'year' ? 'Year' : 'Month'}
          </button>
        ))}
        <button type='button' onClick={() => shiftPeriod(1)} disabled={!periodMode || isLoading} style={{ padding: '8px 12px' }}>Next</button>
      </div>

      {dateFilterError && <p role='alert' className='monthly-widget__note monthly-widget__note--error'>{dateFilterError}</p>}
      {result?.error && <p role='alert' className='monthly-widget__note monthly-widget__note--error'>{result.error}</p>}

      {isLoading ? (
        <p role='status' className='monthly-widget__note'>Loading Sankey data...</p>
      ) : ![...incomes.values(), ...expenses.values()].some((amount) => amountValue(amount) > 0) ? (
        <p className='monthly-widget__note'>Nu exista date Income/Expense pentru perioada selectata.</p>
      ) : (() => {
        const incomeEntries = Array.from(incomes.entries())
          .filter(([, amount]) => amountValue(amount) > 0)
          .sort((a, b) => amountValue(b[1]) - amountValue(a[1]))
        const expenseEntries = Array.from(expenses.entries())
          .filter(([, amount]) => amountValue(amount) > 0)
          .sort((a, b) => amountValue(b[1]) - amountValue(a[1]))

        const sumOf = (entries: Array<[string, SankeyAmount]>): SankeyAmount => entries.reduce(
          (acc, [, v]) => ({ base: acc.base + v.base, ref: acc.ref + v.ref }),
          { base: 0, ref: 0 },
        )
        const totalIncomeAmt = sumOf(incomeEntries)
        const totalExpenseAmt = sumOf(expenseEntries)
        const totalIncome = amountValue(totalIncomeAmt)
        const savingsAmt: SankeyAmount = {
          base: Math.max(0, totalIncomeAmt.base - totalExpenseAmt.base),
          ref: Math.max(0, totalIncomeAmt.ref - totalExpenseAmt.ref),
        }
        const rightEntries = expenseEntries.map(([name, amount]) => ({ name, amount }))
        const flowTotal = Math.max(totalIncome, amountValue(totalExpenseAmt) + amountValue(savingsAmt), 1)

        // One common scale (px per selected-currency unit) for every node and ribbon.
        const GAP = 14
        const TOP = 70
        const AVAILABLE = 520
        const LABEL_GAP = 36 // minimum vertical distance between two labels
        const maxGaps = Math.max(incomeEntries.length, rightEntries.length, 1) * GAP
        const k = Math.max(0.0001, (AVAILABLE - maxGaps) / flowTotal)

        const NODE_W = 20
        const X1 = 280 // right edge of column 1
        const X2 = 500 // Total Income
        const X3 = X2 + NODE_W // Total Expense, adjacent to Total Income
        const X4 = 920 // expense categories
        const savingsEndX = (X2 + NODE_W + X4) / 2
        const LEADER = 26

        type Seg = { name: string; amount: SankeyAmount; y: number; h: number; labelY: number }
        const stack = <T extends { amount: SankeyAmount }>(items: T[]) => {
          let y = TOP
          return items.map((item) => {
            const h = amountValue(item.amount) * k
            const seg = { ...item, y, h, labelY: y + h / 2 }
            y += h + GAP
            return seg
          })
        }
        // Spread labels so they never overlap (nodes keep their exact proportional size).
        const spread = (segs: Seg[]) => {
          for (let i = 1; i < segs.length; i++) {
            segs[i].labelY = Math.max(segs[i].labelY, segs[i - 1].labelY + LABEL_GAP)
          }
        }
        const leftSegs = stack(incomeEntries.map(([name, amount]) => ({ name, amount })))
        const rightSegs = stack(rightEntries)
        spread(leftSegs)
        spread(rightSegs)

        const bottomOf = (segs: Seg[]) => segs.reduce((m, s) => Math.max(m, s.y + s.h, s.labelY + LABEL_GAP / 2), TOP)
        const expenseBarsBottom = rightSegs.reduce((bottom, seg) => Math.max(bottom, seg.y + seg.h), TOP)
        const midH = totalIncome * k
        const expenseH = amountValue(totalExpenseAmt) * k
        const savingsH = amountValue(savingsAmt) * k
        const contentBottom = Math.max(bottomOf(leftSegs), bottomOf(rightSegs), TOP + midH, TOP + expenseH)
        const midY = TOP + Math.max(0, (Math.min(contentBottom - TOP, AVAILABLE) - midH) / 2)
        const expenseY = midY
        const savingsTargetY = savingsH > 0 ? Math.max(midY + expenseH, expenseBarsBottom) + GAP : 0
        const svgHeight = Math.max(contentBottom, savingsTargetY + savingsH) + 40

        const ribbon = (xa: number, ya0: number, ya1: number, xb: number, yb0: number, yb1: number) => {
          const xm = (xa + xb) / 2
          return `M ${xa} ${ya0} C ${xm} ${ya0}, ${xm} ${yb0}, ${xb} ${yb0} L ${xb} ${yb1} C ${xm} ${yb1}, ${xm} ${ya1}, ${xa} ${ya1} Z`
        }
        const curvedRibbon = (xa: number, ya0: number, ya1: number, xb: number, yb0: number, yb1: number) => {
          const x1 = xa + (xb - xa) * 0.2
          const x2 = xa + (xb - xa) * 0.8
          return `M ${xa} ${ya0} C ${x1} ${ya0}, ${x2} ${yb0}, ${xb} ${yb0} L ${xb} ${yb1} C ${x2} ${yb1}, ${x1} ${ya1}, ${xa} ${ya1} Z`
        }

        // Income items -> Total Income (same order, same scale).
        let midCursorIn = midY
        const inRibbons = leftSegs.map((seg) => {
          const d = ribbon(X1, seg.y, seg.y + seg.h, X2, midCursorIn, midCursorIn + seg.h)
          midCursorIn += seg.h
          return d
        })
        // Total Expense -> expense categories.
        let expenseCursor = expenseY
        const expenseRibbons = rightSegs.map((seg) => {
          const d = ribbon(X3 + NODE_W, expenseCursor, expenseCursor + seg.h, X4, seg.y, seg.y + seg.h)
          expenseCursor += seg.h
          return d
        })
        const savingsRibbon = amountValue(savingsAmt) > 0
          ? curvedRibbon(
              X2 + NODE_W,
              midY + expenseH,
              midY + midH,
              savingsEndX,
              savingsTargetY,
              savingsTargetY + savingsH,
            )
          : null

        const GREEN = '#2e8b57'
        const RED = '#c0392b'
        const fmtAmount = (a: SankeyAmount) => SANKEY_AMOUNT_FORMATTER.format(amountValue(a))

        return (
          <svg viewBox={`0 0 1240 ${svgHeight}`} style={{ width: '100%', height: 'auto', borderRadius: '8px', backgroundColor: '#fafafa' }}>
            <text x={X1 - NODE_W} y='35' fontSize='15' fontWeight='bold' fill='#374151' textAnchor='end'>INCOME</text>
            <text x={(X2 + X3 + NODE_W) / 2} y='35' fontSize='15' fontWeight='bold' fill='#374151' textAnchor='middle'>TOTAL</text>
            <text x={X4} y='35' fontSize='15' fontWeight='bold' fill='#374151'>EXPENSES</text>

            {/* Ribbons: thickness == selected-currency value * k */}
            {inRibbons.map((d, idx) => (
              <path key={`in-${idx}`} d={d} fill={GREEN} opacity='0.35'>
                <title>{`${leftSegs[idx].name}: ${fmtAmount(leftSegs[idx].amount)}`}</title>
              </path>
            ))}
            {expenseRibbons.map((d, idx) => (
              <path key={`expense-${idx}`} d={d} fill={RED} opacity='0.35'>
                <title>{`${rightSegs[idx].name}: ${fmtAmount(rightSegs[idx].amount)}`}</title>
              </path>
            ))}
            {savingsRibbon && <path d={savingsRibbon} fill={GREEN} opacity='0.35'>
              <title>{`Savings: ${fmtAmount(savingsAmt)}`}</title>
            </path>}
            {savingsRibbon && (
              <>
                <rect x={savingsEndX} y={savingsTargetY} width='12' height={Math.max(savingsH, 1)} fill={GREEN} />
                <text x={savingsEndX + 18} y={savingsTargetY + savingsH / 2 - 4} fontSize='12' fontWeight='600' fill='#1f2937'>Savings</text>
                <text x={savingsEndX + 18} y={savingsTargetY + savingsH / 2 + 10} fontSize='11' fill='#4b5563'>{fmtAmount(savingsAmt)}</text>
              </>
            )}

            {/* Column 1: income items */}
            {leftSegs.map((seg, idx) => {
              const nodeX = X1 - NODE_W
              const cy = seg.y + seg.h / 2
              return (
                <g key={`income-${idx}`}>
                  <rect x={nodeX} y={seg.y} width={NODE_W} height={Math.max(seg.h, 1)} fill={GREEN} />
                  <polyline points={`${nodeX},${cy} ${nodeX - LEADER / 2},${cy} ${nodeX - LEADER / 2},${seg.labelY} ${nodeX - LEADER},${seg.labelY}`} fill='none' stroke='#9ca3af' strokeWidth='1' />
                  <text x={nodeX - LEADER - 6} y={seg.labelY - 7} fontSize='12' fontWeight='600' fill='#1f2937' textAnchor='end' dominantBaseline='middle'>{seg.name}</text>
                  <text x={nodeX - LEADER - 6} y={seg.labelY + 8} fontSize='11' fill='#4b5563' textAnchor='end' dominantBaseline='middle'>{fmtAmount(seg.amount)}</text>
                </g>
              )
            })}

            {/* Column 2: Total Income */}
            <g>
              <rect x={X2} y={midY} width={NODE_W} height={Math.max(midH, 1)} fill={GREEN} />
            </g>

            {/* Column 3: Total Expense */}
            <g>
              <rect x={X3} y={expenseY} width={NODE_W} height={Math.max(expenseH, 1)} fill={RED} />
              <text x={X3} y={expenseY - 30} fontSize='12' fontWeight='700' fill='#1f2937' textAnchor='start'>Expenses</text>
              <text x={X3} y={expenseY - 14} fontSize='11' fill='#4b5563' textAnchor='start'>{fmtAmount(totalExpenseAmt)}</text>
            </g>

            <text x={X2 + NODE_W - 8} y={midY + midH + 14} fontSize='12' fontWeight='700' fill='#1f2937' textAnchor='end'>Income</text>
            <text x={X2 + NODE_W - 8} y={midY + midH + 28} fontSize='11' fill='#4b5563' textAnchor='end'>{fmtAmount(totalIncomeAmt)}</text>

            {/* Column 4: expense categories */}
            {rightSegs.map((seg, idx) => {
              const nodeEdge = X4 + NODE_W
              const cy = seg.y + seg.h / 2
              return (
                <g key={`right-${idx}`}>
                  <rect x={X4} y={seg.y} width={NODE_W} height={Math.max(seg.h, 1)} fill={RED} />
                  <polyline points={`${nodeEdge},${cy} ${nodeEdge + LEADER / 2},${cy} ${nodeEdge + LEADER / 2},${seg.labelY} ${nodeEdge + LEADER},${seg.labelY}`} fill='none' stroke='#9ca3af' strokeWidth='1' />
                  <text x={nodeEdge + LEADER + 6} y={seg.labelY - 7} fontSize='12' fontWeight='600' fill='#1f2937' dominantBaseline='middle'>{seg.name}</text>
                  <text x={nodeEdge + LEADER + 6} y={seg.labelY + 8} fontSize='11' fill='#4b5563' dominantBaseline='middle'>{fmtAmount(seg.amount)}</text>
                </g>
              )
            })}
          </svg>
        )

      })()}
      <div className='budget-currency-toggle' role='group' aria-label='Currency'>
        <button type='button' aria-pressed={currency === 'base'} onClick={() => setCurrency('base')}>
          Base ({currencies.base})
        </button>
        <button type='button' aria-pressed={currency === 'reference'} onClick={() => setCurrency('reference')}>
          Reference ({currencies.ref})
        </button>
      </div>
    </div>
  )
}

function AccountsWidget({ isRemote, accountNames, currencies }: { isRemote: boolean; accountNames: string[]; currencies: CurrencyLabels }) {
  const [totals, setTotals] = useState<AccountTotal[]>([])
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isExpanded, setIsExpanded] = useState(false)
  const namesKey = accountNames.join('|')
  useEffect(() => {
    if (!isExpanded || !isRemote || accountNames.length === 0) {
      setTotals([])
      return
    }
    let cancelled = false
    setIsLoading(true)
    setError('')
    getAccountTotals(accountNames)
      .then((result) => {
        if (!cancelled) {
          setTotals(result)
        }
      })
      .catch((requestError: unknown) => {
        if (!cancelled) {
          setTotals([])
          setError(toErrorMessage(requestError))
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isExpanded, isRemote, namesKey])
  const maxBase = Math.max(1, ...totals.map((item) => Math.abs(item.base)))
  // Positive values first (largest to smallest), negative values last.
  const sortedTotals = [...totals].sort((x, y) => Number(y.base >= 0) - Number(x.base >= 0) || y.base - x.base)
  return (
    <div className='monthly-widget'>
      <button
        type='button'
        aria-expanded={isExpanded}
        aria-controls='my-accounts-content'
        onClick={() => setIsExpanded((expanded) => !expanded)}
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', padding: 0, border: 0, background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
      >
        <strong>My Accounts</strong>
        <span aria-hidden='true'>{isExpanded ? '−' : '+'}</span>
      </button>
      {isExpanded && (
        <div id='my-accounts-content'>
          {!isRemote && <p className='monthly-widget__note'>Conecteaza-te la API (Comenzi) ca sa vezi conturile.</p>}
          {isRemote && accountNames.length === 0 && <p className='monthly-widget__note'>Nu exista conturi active.</p>}
          {error && <p className='monthly-widget__note monthly-widget__note--error'>{error}</p>}
          {isRemote && accountNames.length > 0 && (
            <div className={`monthly-widget__rows${isLoading ? ' monthly-widget__rows--loading' : ''}`}>
              {isLoading && totals.length === 0 && <p className='monthly-widget__note' role='status'>Loading accounts...</p>}
              {sortedTotals.map((item) => (
                <div key={item.name} className='monthly-row'>
                  <div className='monthly-row__label'>{item.name}</div>
                  <div className='monthly-bar'>
                    <div
                      className={`monthly-bar__fill monthly-bar__fill--${item.base < 0 ? 'expense' : 'income'}`}
                      style={{ width: `${(Math.abs(item.base) / maxBase) * 100}%` }}
                    />
                    <span className='monthly-bar__value'>
                      {VALUE_SUM_FORMATTER.format(item.base)} {currencies.base} / {VALUE_SUM_FORMATTER.format(item.ref)} {currencies.ref}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
type TreemapRect<T> = { item: T; x: number; y: number; w: number; h: number }
// Squarified treemap layout: returns rectangles with area proportional to item.size.
function squarifyTreemap<T extends { size: number }>(items: T[], width: number, height: number): TreemapRect<T>[] {
  const result: TreemapRect<T>[] = []
  const rest = items.filter((item) => item.size > 0).sort((a, b) => b.size - a.size)
  const total = rest.reduce((sum, item) => sum + item.size, 0)
  if (total <= 0) return result
  const scale = (width * height) / total
  let x = 0
  let y = 0
  let w = width
  let h = height
  const worst = (areas: number[], side: number) => {
    const sum = areas.reduce((a, b) => a + b, 0)
    return Math.max((side * side * Math.max(...areas)) / (sum * sum), (sum * sum) / (side * side * Math.min(...areas)))
  }
  while (rest.length > 0) {
    const side = Math.min(w, h)
    const row: T[] = []
    const areas: number[] = []
    while (rest.length > 0) {
      const next = rest[0].size * scale
      if (areas.length === 0 || worst([...areas, next], side) <= worst(areas, side)) {
        row.push(rest.shift()!)
        areas.push(next)
      } else break
    }
    const sum = areas.reduce((a, b) => a + b, 0)
    if (w >= h) {
      const colW = sum / h
      let cy = y
      row.forEach((item, i) => {
        const rh = areas[i] / colW
        result.push({ item, x, y: cy, w: colW, h: rh })
        cy += rh
      })
      x += colW
      w -= colW
    } else {
      const rowH = sum / w
      let cx = x
      row.forEach((item, i) => {
        const rw = areas[i] / rowH
        result.push({ item, x: cx, y, w: rw, h: rowH })
        cx += rw
      })
      y += rowH
      h -= rowH
    }
  }
  return result
}
function treemapColor(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  return `hsl(${(hash * 137) % 360} 55% 42%)`
}

function AssetsWidget({ isRemote, accounts, assets, partners, currencies, generation, fixerKey }: {
  isRemote: boolean
  accounts: SettingsMenuEntry[]
  assets: SettingsMenuEntry[]
  partners: SettingsMenuEntry[]
  currencies: CurrencyLabels
  generation: number
  fixerKey: string
}) {
  const [data, setData] = useState<WealthData | null>(null)
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [currency, setCurrency] = useState<'base' | 'reference'>('reference')
  const [viewMode, setViewMode] = useState<'bars' | 'map'>('bars')
  const [selectedGroup, setSelectedGroup] = useState<WealthGroup | null>(null)
  const [isFiltersCollapsed, setIsFiltersCollapsed] = useState(true)
  const [euroRate, setEuroRate] = useState<{ code: string; generation: number; eurosPerRef: number | null } | null>(null)
  const refCode = currencies.ref.trim().toUpperCase()
  const baseIsEuro = refCode !== 'EUR' && currencies.base.trim().toUpperCase() === 'EUR'
  useEffect(() => {
    if (!isRemote || !data || !selectedGroup || selectedGroup === 'assets' || refCode === 'EUR' || baseIsEuro || !refCode) return
    let cancelled = false
    getRemoteCurrencyRate(refCode, getLocalDateInputValue(), fixerKey).then((rate) => {
      if (!cancelled) setEuroRate({ code: refCode, generation, eurosPerRef: rate.referenceCurrency.toUpperCase() === 'EUR' && Number.isFinite(rate.value) && rate.value > 0 ? 1 / rate.value : null })
    }).catch(() => {
      if (!cancelled) setEuroRate({ code: refCode, generation, eurosPerRef: null })
    })
    return () => { cancelled = true }
  }, [isRemote, data, selectedGroup, refCode, baseIsEuro, generation, fixerKey])
  useEffect(() => {
    if (!isRemote) {
      setData(null)
      setIsLoading(false)
      return
    }
    let cancelled = false
    setIsLoading(true)
    setData(null)
    setError('')
    loadWealth()
      .then((result) => {
        if (cancelled) return
        setData(result)
      })
      .catch((requestError: unknown) => {
        if (!cancelled) {
          setData(null)
          setError(toErrorMessage(requestError))
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isRemote, generation])
  const selected = (row: { base: number; ref: number }) => currency === 'base' ? row.base : row.ref
  const selectedCode = currency === 'base' ? currencies.base : currencies.ref
  const totals = data ? wealthTotals(data) : null
  const labels: Record<WealthGroup, string> = { accounts: 'My Accounts', assets: 'My Assets', partners: partnerWealthLabel(totals ? selected(totals.partners) : 0) }
  const eurosPerRef = refCode === 'EUR' ? 1 : euroRate?.code === refCode && euroRate.generation === generation ? euroRate.eurosPerRef : null
  const euroFilterUnavailable = !baseIsEuro && eurosPerRef === null
  const settings = selectedGroup === 'accounts' ? accounts : selectedGroup === 'assets' ? assets : partners
  const byId = new Map(settings.filter((entry) => entry.id !== undefined).map((entry) => [String(entry.id), entry]))
  const sortedRows = (selectedGroup && data ? data[selectedGroup].filter((row) => showWealthDetail(row, selectedGroup, eurosPerRef, baseIsEuro)) : []).map((row) => {
    const entry = byId.get(row.id)
    return {
      ...row,
      name: entry?.name || (row.id ? `#${row.id}` : 'Unknown'),
    }
  }).sort((a, b) => selected(b) - selected(a))
  const maxValue = Math.max(1, ...sortedRows.map((row) => Math.abs(selected(row))))
  const MAP_OTHERS_THRESHOLD = 1000
  const mapBig = sortedRows.filter((row) => Math.abs(selected(row)) >= MAP_OTHERS_THRESHOLD)
  const mapSmall = sortedRows.filter((row) => !mapBig.includes(row) && Math.abs(selected(row)) > 0)
  const mapItems: Array<{ key: string; name: string; value: number; size: number; detail?: string }> = [
    ...(mapSmall.length === 1 ? [...mapBig, mapSmall[0]] : mapBig).map((row) => ({ key: `row:${row.id}`, name: row.name, value: selected(row), size: Math.abs(selected(row)) })),
    ...(mapSmall.length > 1
      ? [{
          key: 'others',
          name: 'Under 1k',
          value: mapSmall.reduce((sum, row) => sum + selected(row), 0),
          size: mapSmall.reduce((sum, row) => sum + Math.abs(selected(row)), 0),
          detail: mapSmall.map((row) => `${row.name}: ${PERIOD_TOTAL_FORMATTER.format(selected(row))} ${selectedCode}`).join('\n'),
        }]
      : []),
  ]
  return (
    <div className='budget-widget'>
      <section className='monthly-widget'>
        <button
          type='button'
          className='finance-collapsible-heading'
          aria-expanded={!isFiltersCollapsed}
          aria-controls='assets-filters-content'
          onClick={() => setIsFiltersCollapsed((collapsed) => !collapsed)}
        >
          <strong className='finance-collapsible-heading__title'>Filters</strong>
          <span aria-hidden='true'>{isFiltersCollapsed ? '+' : '−'}</span>
        </button>
        <div
          id='assets-filters-content'
          className='finance-collapsible-content expenses-filters-content'
          hidden={isFiltersCollapsed}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <label htmlFor='assets-currency-filter'>Currency:</label>
            <select
              id='assets-currency-filter'
              value={currency}
              onChange={(event) => setCurrency(event.target.value as 'base' | 'reference')}
              disabled={isLoading}
              style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }}
            >
              <option value='base'>Base ({currencies.base})</option>
              <option value='reference'>Reference ({currencies.ref})</option>
            </select>
          </div>
        </div>        {!isRemote && <p className='monthly-widget__note'>Conecteaza-te la API (Comenzi) ca sa vezi Wealth.</p>}
        {error && <p role='alert' className='monthly-widget__note monthly-widget__note--error'>{error}</p>}
      </section>
      {isRemote && (
        <section className='monthly-widget' aria-label='Wealth summary'>
          {isLoading && !data && <p className='monthly-widget__note' role='status'>Loading wealth...</p>}
          {totals && (['accounts', 'assets', 'partners', 'net'] as const).map((group) => (
              <button key={group} type='button' className='wealth-summary-row'
                aria-pressed={group === 'net' ? selectedGroup === null : selectedGroup === group}
                onClick={() => setSelectedGroup(group === 'net' ? null : group)}>
                <span>{group === 'net' ? 'Net Wealth' : labels[group]}</span>
                <strong>{PERIOD_TOTAL_FORMATTER.format(selected(totals[group]))} {selectedCode}</strong>
              </button>
            ))}
        </section>
      )}
      {isRemote && selectedGroup && data && (
        <div className='monthly-widget'>
      <strong>{labels[selectedGroup]}</strong>
      <div className='expenses-view-toggle' role='group' aria-label={`${labels[selectedGroup]} chart view`}>
        <button type='button' aria-pressed={viewMode === 'bars'} onClick={() => setViewMode('bars')}>Bars</button>
        <button type='button' aria-pressed={viewMode === 'map'} onClick={() => setViewMode('map')}>Map</button>
      </div>
          {selectedGroup !== 'assets' && euroFilterUnavailable && <p className='monthly-widget__note'>EUR rate unavailable or loading; small balances are not hidden.</p>}
          <div className={`monthly-widget__rows${isLoading ? ' monthly-widget__rows--loading' : ''}`}>
            {sortedRows.length === 0 && <p className='monthly-widget__note'>No data.</p>}
            {viewMode === 'map' && (
              <div style={{ position: 'relative', width: '100%', aspectRatio: '100 / 60', background: '#fff' }}>
                {squarifyTreemap(mapItems, 100, 60).map(({ item, x, y, w, h }) => (
                  <div
                    key={item.key}
                    title={item.detail ?? `${item.name}: ${PERIOD_TOTAL_FORMATTER.format(item.value)} ${selectedCode}`}
                    style={{
                      position: 'absolute',
                      left: `${x}%`,
                      top: `${(y / 60) * 100}%`,
                      width: `${w}%`,
                      height: `${(h / 60) * 100}%`,
                      boxSizing: 'border-box',
                      border: '2px solid #fff',
                      background: item.key === 'others' ? '#6b7280' : treemapColor(item.name),
                      color: '#fff',
                      padding: '4px 6px',
                      overflow: 'hidden',
                      fontSize: '12px',
                      lineHeight: 1.25,
                      textAlign: 'left',
                    }}
                  >
                    <strong style={{ display: 'block', overflowWrap: 'anywhere' }}>{item.name}</strong>
                    <span>{PERIOD_TOTAL_FORMATTER.format(item.value)} {selectedCode}</span>
                  </div>
                ))}
              </div>
            )}            {viewMode === 'bars' && sortedRows.map((row) => (
              <div key={row.id} className='monthly-row'>
                <div className='monthly-row__label'>{row.name}</div>
                <div className='monthly-bar'>
                  <div
                    className={`monthly-bar__fill monthly-bar__fill--${selected(row) < 0 ? 'expense' : 'income'}`}
                    style={{ width: `${(Math.abs(selected(row)) / maxValue) * 100}%` }}
                  />
                  <span className='monthly-bar__value'>
                    {PERIOD_TOTAL_FORMATTER.format(selected(row))} {selectedCode}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function ExpensesWidget({ isRemote, file, generation, includeAssetExpenses, eventNames, currencies, fromDate, toDate, onDateRangeChange, onBarClick }: {
  isRemote: boolean
  file: File | null
  generation: number
  includeAssetExpenses: boolean
  eventNames: string[]
  currencies: CurrencyLabels
  fromDate: string
  toDate: string
  onDateRangeChange: (fromDate: string, toDate: string) => void
  onBarClick: (type: 'EXPENSE' | 'BUDGET', category: string, fromDate: string, toDate: string, event: string) => void
}) {
  const [totals, setTotals] = useState<Array<{
    name: string
    expenseBase: number
    expenseRef: number
    budgetBase: number
    budgetRef: number
  }>>([])
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [fromDateInput, setFromDateInput] = useState(fromDate)
  const [toDateInput, setToDateInput] = useState(toDate)
  const [appliedFromDate, setAppliedFromDate] = useState(fromDateInput)
  const [appliedToDate, setAppliedToDate] = useState(toDateInput)
  const [dateFilterError, setDateFilterError] = useState('')
  const [eventFilter, setEventFilter] = useState('')
  const [pieCurrency, setPieCurrency] = useState<'base' | 'reference'>('reference')
  const [viewMode, setViewMode] = useState<'bars' | 'pie'>('bars')
  const [isFiltersCollapsed, setIsFiltersCollapsed] = useState(true)
  const [selectedPieDestination, setSelectedPieDestination] = useState('')
  const initialPeriodMode = getPeriodModeForDateRange(fromDate, toDate)
  const [periodMode, setPeriodMode] = useState<'month' | 'year' | null>(
    initialPeriodMode === 'month' || initialPeriodMode === 'year' ? initialPeriodMode : null,
  )
  const pendingPeriodDateRef = useRef<string | null>(null)
  const periodDateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [monthCursor, setMonthCursor] = useState(() => {
    const cursor = getPeriodCursorForDateRange(fromDate)
    return { year: cursor.year, month: cursor.month }
  })

  const clearPeriodDateTimer = () => {
    if (periodDateTimerRef.current !== null) {
      clearTimeout(periodDateTimerRef.current)
      periodDateTimerRef.current = null
    }
  }

  const applyPeriodRange = (year: number, month: number, mode: 'month' | 'year') => {
    const from = getLocalDateInputValueFromDate(mode === 'year' ? new Date(year, 0, 1) : new Date(year, month, 1))
    const to = getLocalDateInputValueFromDate(mode === 'year' ? new Date(year, 11, 31) : new Date(year, month + 1, 0))
    setFromDateInput(from)
    setToDateInput(to)
    setAppliedFromDate(from)
    setAppliedToDate(to)
    onDateRangeChange(from, to)
    setDateFilterError('')
  }

  const applyPeriodForDate = (value: string) => {
    const [year, month] = value.split('-').map(Number)
    if (!year || !month || !periodMode) return
    const next = { year, month: month - 1 }
    setMonthCursor(next)
    pendingPeriodDateRef.current = null
    applyPeriodRange(next.year, next.month, periodMode)
  }

  const commitPendingPeriodDate = () => {
    clearPeriodDateTimer()
    if (pendingPeriodDateRef.current) applyPeriodForDate(pendingPeriodDateRef.current)
  }

  const togglePeriodMode = (mode: 'month' | 'year') => {
    clearPeriodDateTimer()
    pendingPeriodDateRef.current = null
    if (periodMode === mode) {
      setPeriodMode(null)
      return
    }
    setPeriodMode(mode)
    applyPeriodRange(monthCursor.year, monthCursor.month, mode)
  }

  const shiftPeriod = (delta: number) => {
    if (!periodMode) return
    const shifted = periodMode === 'year'
      ? new Date(monthCursor.year + delta, 0, 1)
      : new Date(monthCursor.year, monthCursor.month + delta, 1)
    const next = { year: shifted.getFullYear(), month: shifted.getMonth() }
    setMonthCursor(next)
    applyPeriodRange(next.year, next.month, periodMode)
  }

  const applyDateFilter = () => {
    if (fromDateInput && toDateInput && fromDateInput > toDateInput) {
      setDateFilterError('Data From trebuie sa fie mai mica sau egala cu data To.')
      return
    }
    clearPeriodDateTimer()
    pendingPeriodDateRef.current = null
    setPeriodMode(null)
    setDateFilterError('')
    setAppliedFromDate(fromDateInput)
    const appliedTo = toDateInput
    setAppliedToDate(appliedTo)
    onDateRangeChange(fromDateInput, appliedTo)
  }

  const resetDateFilter = () => {
    clearPeriodDateTimer()
    pendingPeriodDateRef.current = null
    setFromDateInput('')
    setToDateInput('')
    setAppliedFromDate('')
    setAppliedToDate('')
    onDateRangeChange('', '')
    setDateFilterError('')
    setPeriodMode(null)
  }

  useEffect(() => {
    return () => clearPeriodDateTimer()
  }, [])

  useEffect(() => {
    if (!isRemote && !file) {
      setTotals([])
      return
    }
    let cancelled = false
    setIsLoading(true)
    setError('')
    const request = isRemote
      ? getExpenseDestinationTotals(includeAssetExpenses, appliedFromDate, appliedToDate, eventFilter)
      : getLocalExpenseDestinationTotals(file!, includeAssetExpenses, appliedFromDate, appliedToDate, eventFilter)
    request.then((result) => {
      if (!cancelled) setTotals(result)
    }).catch((requestError: unknown) => {
      if (!cancelled) {
        setTotals([])
        setError(toErrorMessage(requestError))
      }
    }).finally(() => {
      if (!cancelled) setIsLoading(false)
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRemote, file, generation, includeAssetExpenses, appliedFromDate, appliedToDate, eventFilter])

  const selectedCurrencyValue = (base: number, ref: number) => Math.abs(pieCurrency === 'base' ? base : ref)
  const pieCurrencyCode = pieCurrency === 'base' ? currencies.base : currencies.ref
  const sortedTotals = totals
    .map((item) => ({
      ...item,
      selectedExpenseValue: selectedCurrencyValue(item.expenseBase, item.expenseRef),
      selectedBudgetValue: selectedCurrencyValue(item.budgetBase, item.budgetRef),
    }))
    .sort((a, b) => b.selectedExpenseValue - a.selectedExpenseValue)
  const maxValue = Math.max(1, ...sortedTotals.flatMap((item) => [item.selectedExpenseValue, item.selectedBudgetValue]))
  const pieRows = sortedTotals
    .map((item) => ({ ...item, pieExpenseValue: item.selectedExpenseValue }))
    .filter((item) => item.pieExpenseValue > 0)
    .sort((a, b) => b.pieExpenseValue - a.pieExpenseValue)
  const pieTotal = pieRows.reduce((total, item) => total + item.pieExpenseValue, 0)
  const totalExpenses = sortedTotals.reduce((total, item) => total + item.selectedExpenseValue, 0)
  const totalBudget = sortedTotals.reduce((total, item) => total + item.selectedBudgetValue, 0)
  let pieStartAngle = -Math.PI / 2
  const pieSlices = pieRows.map((item, index) => {
    const startAngle = pieStartAngle
    const endAngle = startAngle + (item.pieExpenseValue / pieTotal) * Math.PI * 2
    pieStartAngle = endAngle
    return {
      ...item,
      color: EXPENSE_CHART_COLORS[index % EXPENSE_CHART_COLORS.length],
      labelX: 300 + 190 * Math.cos((startAngle + endAngle) / 2),
      labelY: 300 + 190 * Math.sin((startAngle + endAngle) / 2),
      path: endAngle - startAngle >= Math.PI * 2 - 0.000001
        ? 'M 300 20 A 280 280 0 1 1 300 580 A 280 280 0 1 1 300 20 Z'
        : (() => {
            const x1 = 300 + 280 * Math.cos(startAngle)
            const y1 = 300 + 280 * Math.sin(startAngle)
            const x2 = 300 + 280 * Math.cos(endAngle)
            const y2 = 300 + 280 * Math.sin(endAngle)
            const largeArc = endAngle - startAngle > Math.PI ? 1 : 0
            return `M 300 300 L ${x1} ${y1} A 280 280 0 ${largeArc} 1 ${x2} ${y2} Z`
          })(),
    }
  })
  const selectedPieItem = sortedTotals.find((item) => item.name === selectedPieDestination)

  return (
    <div style={{ display: 'grid', gap: '12px' }}>
      <section className='monthly-widget'>
        <button
          type='button'
          className='finance-collapsible-heading'
          aria-expanded={!isFiltersCollapsed}
          aria-controls='expenses-filters-content'
          onClick={() => setIsFiltersCollapsed((collapsed) => !collapsed)}
        >
          <strong className='finance-collapsible-heading__title'>Filters</strong>
          <span aria-hidden='true'>{isFiltersCollapsed ? '+' : '−'}</span>
        </button>
        <div
          id='expenses-filters-content'
          className='finance-collapsible-content expenses-filters-content'
          hidden={isFiltersCollapsed}
        >
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <label htmlFor='expenses-currency-filter'>Currency:</label>
        <select
          id='expenses-currency-filter'
          value={pieCurrency}
          onChange={(event) => setPieCurrency(event.target.value as 'base' | 'reference')}
          disabled={isLoading}
          style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }}
        >
          <option value='base'>Base ({currencies.base})</option>
          <option value='reference'>Reference ({currencies.ref})</option>
        </select>
        <label htmlFor='expenses-event-filter'>Event:</label>
        <select
          id='expenses-event-filter'
          value={eventFilter}
          onChange={(event) => setEventFilter(event.target.value)}
          disabled={isLoading || eventNames.length === 0}
          style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }}
        >
          <option value=''>All events</option>
          {eventNames.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <input
          id='expenses-from-date-filter'
          type='date'
          aria-label='From date'
          value={fromDateInput}
          onBlur={commitPendingPeriodDate}
          onChange={(event) => {
            const value = event.target.value
            if (periodMode && value) {
              setFromDateInput(value)
              pendingPeriodDateRef.current = value
              clearPeriodDateTimer()
              periodDateTimerRef.current = setTimeout(() => {
                if (pendingPeriodDateRef.current === value) applyPeriodForDate(value)
              }, 150)
            } else {
              clearPeriodDateTimer()
              pendingPeriodDateRef.current = null
              setFromDateInput(value)
              const [year, month] = value.split('-').map(Number)
              if (year && month) setMonthCursor({ year, month: month - 1 })
              if (!value) setPeriodMode(null)
            }
          }}
          disabled={isLoading}
          style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }}
        />
        <label htmlFor='expenses-to-date-filter'>to</label>
        <input
          id='expenses-to-date-filter'
          type='date'
          value={toDateInput}
          onChange={(event) => {
            clearPeriodDateTimer()
            pendingPeriodDateRef.current = null
            setToDateInput(event.target.value)
            setPeriodMode(null)
          }}
          disabled={isLoading}
          style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }}
        />
        <button type='button' onClick={applyDateFilter} disabled={isLoading} style={{ padding: '8px 12px' }}>
          Aplica data
        </button>
        <button
          type='button'
          onClick={resetDateFilter}
          disabled={isLoading || (!fromDateInput && !toDateInput && !appliedFromDate && !appliedToDate)}
          style={{ padding: '8px 12px' }}
        >
          Reset data
        </button>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <button type='button' onClick={() => shiftPeriod(-1)} disabled={isLoading || !periodMode} style={{ padding: '8px 12px' }}>
          Prev
        </button>
        <button
          type='button'
          aria-pressed={periodMode === 'year'}
          onClick={() => togglePeriodMode('year')}
          disabled={isLoading}
          style={{
            padding: '8px 12px',
            border: '1px solid #9bbcf5',
            borderRadius: '6px',
            background: periodMode === 'year' ? '#dceafe' : '#fff',
            cursor: isLoading ? 'not-allowed' : 'pointer',
          }}
        >
          Year
        </button>
        <button
          type='button'
          aria-pressed={periodMode === 'month'}
          onClick={() => togglePeriodMode('month')}
          disabled={isLoading}
          style={{
            padding: '8px 12px',
            border: '1px solid #9bbcf5',
            borderRadius: '6px',
            background: periodMode === 'month' ? '#dceafe' : '#fff',
            cursor: isLoading ? 'not-allowed' : 'pointer',
          }}
        >
          Month
        </button>
        <button type='button' onClick={() => shiftPeriod(1)} disabled={isLoading || !periodMode} style={{ padding: '8px 12px' }}>
          Next
        </button>
      </div>
      {dateFilterError && <p className='monthly-widget__note monthly-widget__note--error' role='alert'>{dateFilterError}</p>}
        </div>
      </section>
      <section className='monthly-widget'>
      {!isRemote && !file && <p className='monthly-widget__note'>Conecteaza-te la o baza (Comenzi) ca sa vezi cheltuielile.</p>}
      {error && <p className='monthly-widget__note monthly-widget__note--error'>{error}</p>}
      {(isRemote || file) && (
        <>
          <div className='expenses-view-toggle' role='group' aria-label='Expenses chart view'>
            <button type='button' aria-pressed={viewMode === 'bars'} onClick={() => setViewMode('bars')}>Bars</button>
            <button type='button' aria-pressed={viewMode === 'pie'} onClick={() => setViewMode('pie')}>PieChart</button>
          </div>
          {viewMode === 'bars' ? (
            <div className={`monthly-widget__rows${isLoading ? ' monthly-widget__rows--loading' : ''}`}>
              {sortedTotals.map((item) => (
                <div key={item.name} className='monthly-row'>
                  <div className='monthly-row__label'>{item.name}</div>
                  <div className='monthly-row__bars'>
                    <div
                      className='monthly-bar'
                      role='button'
                      tabIndex={isLoading ? -1 : 0}
                      aria-label={`View ${item.name} expenses transactions`}
                      aria-disabled={isLoading}
                      onClick={() => {
                        if (!isLoading) onBarClick('EXPENSE', item.name, appliedFromDate, appliedToDate, eventFilter)
                      }}
                      onKeyDown={(event) => {
                        if (!isLoading && (event.key === 'Enter' || event.key === ' ')) {
                          event.preventDefault()
                          onBarClick('EXPENSE', item.name, appliedFromDate, appliedToDate, eventFilter)
                        }
                      }}
                      style={{ cursor: isLoading ? 'default' : 'pointer' }}
                    >
                      <div
                        className='monthly-bar__fill monthly-bar__fill--expense'
                        style={{ width: `${(item.selectedExpenseValue / maxValue) * 100}%` }}
                      />
                      <span className='monthly-bar__value'>
                        Expenses: {VALUE_SUM_FORMATTER.format(item.selectedExpenseValue)} {pieCurrencyCode}
                      </span>
                    </div>
                    <div
                      className='monthly-bar'
                      role='button'
                      tabIndex={isLoading ? -1 : 0}
                      aria-label={`View ${item.name} budget transactions`}
                      aria-disabled={isLoading}
                      onClick={() => {
                        if (!isLoading) onBarClick('BUDGET', item.name, appliedFromDate, appliedToDate, eventFilter)
                      }}
                      onKeyDown={(event) => {
                        if (!isLoading && (event.key === 'Enter' || event.key === ' ')) {
                          event.preventDefault()
                          onBarClick('BUDGET', item.name, appliedFromDate, appliedToDate, eventFilter)
                        }
                      }}
                      style={{ cursor: isLoading ? 'default' : 'pointer' }}
                    >
                      <div
                        className='monthly-bar__fill monthly-bar__fill--budget'
                        style={{ width: `${(item.selectedBudgetValue / maxValue) * 100}%` }}
                      />
                      <span className='monthly-bar__value'>
                        Budget: {VALUE_SUM_FORMATTER.format(item.selectedBudgetValue)} {pieCurrencyCode}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : pieSlices.length === 0 ? (
            <p className='monthly-widget__note'>Nu exista cheltuieli pentru filtrele selectate.</p>
          ) : (
            <div className='expenses-pie-layout'>
              <svg className='expenses-pie-chart' viewBox='0 0 600 600' role='group' aria-label='Expenses by destination'>
                {pieSlices.map((slice) => (
                  <path
                    key={slice.name}
                    d={slice.path}
                    fill={slice.color}
                    stroke={selectedPieDestination === slice.name ? '#111' : '#fff'}
                    strokeWidth={selectedPieDestination === slice.name ? 4 : 1}
                    role='button'
                    tabIndex={0}
                    aria-label={`${slice.name}: ${VALUE_SUM_FORMATTER.format(slice.pieExpenseValue)} ${pieCurrencyCode}`}
                    aria-pressed={selectedPieDestination === slice.name}
                    onClick={() => setSelectedPieDestination(slice.name)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setSelectedPieDestination(slice.name)
                      }
                    }}
                  >
                    <title>{`${slice.name}: ${VALUE_SUM_FORMATTER.format(slice.pieExpenseValue)} ${pieCurrencyCode}`}</title>
                  </path>
                ))}
                <circle cx='300' cy='300' r='125' fill='#fff' pointerEvents='none' />
                {pieSlices.map((slice) => (
                  <text
                    key={`label-${slice.name}`}
                    x={slice.labelX}
                    y={slice.labelY}
                    textAnchor='middle'
                    dominantBaseline='middle'
                    fontSize='12'
                    fontWeight='600'
                    fill='#111'
                    stroke='#fff'
                    strokeWidth='3'
                    paintOrder='stroke'
                    pointerEvents='none'
                  >
                    <tspan x={slice.labelX} dy='-0.15em'>{slice.name}</tspan>
                    <tspan x={slice.labelX} dy='1.2em'>
                      {VALUE_SUM_FORMATTER.format(slice.pieExpenseValue)} {pieCurrencyCode}
                    </tspan>
                  </text>
                ))}
                <text x='300' y='262' textAnchor='middle' fill='#111'>
                  <tspan x='300' fontSize='13' fill='#666'>Total Expenses</tspan>
                  <tspan x='300' dy='21' fontSize='16' fontWeight='700'>
                    {VALUE_SUM_FORMATTER.format(totalExpenses)} {pieCurrencyCode}
                  </tspan>
                  <tspan x='300' dy='27' fontSize='13' fill='#666'>Total Budget</tspan>
                  <tspan x='300' dy='21' fontSize='16' fontWeight='700'>
                    {VALUE_SUM_FORMATTER.format(totalBudget)} {pieCurrencyCode}
                  </tspan>
                </text>
              </svg>
              {selectedPieItem && (
                <div className='expenses-pie-details' aria-live='polite'>
                  <strong>{selectedPieItem.name}</strong>
                      <span>
                        Expenses: {VALUE_SUM_FORMATTER.format(selectedPieItem.selectedExpenseValue)} {pieCurrencyCode}
                      </span>
                      <span>
                        Budget: {VALUE_SUM_FORMATTER.format(selectedPieItem.selectedBudgetValue)} {pieCurrencyCode}
                      </span>
                </div>
              )}
            </div>
          )}
        </>
      )}
      </section>
    </div>
  )
}

function MetersWidget({ isRemote, meters, fromDate, toDate, onDateRangeChange }: {
  isRemote: boolean
  meters: SettingsMenuEntry[]
  fromDate: string
  toDate: string
  onDateRangeChange: (fromDate: string, toDate: string) => void
}) {
  const meterOptions = meters.filter((meter) => meter.boEnabled && meter.name &&
    meter.id !== undefined && Number.isSafeInteger(meter.id) && meter.id > 0)
  const [selectedMeterId, setSelectedMeterId] = useState('')
  const activeMeterId = meterOptions.some((meter) => String(meter.id) === selectedMeterId)
    ? selectedMeterId
    : String(meterOptions[0]?.id ?? '')
  const selectedMeter = meterOptions.find((meter) => String(meter.id) === activeMeterId)
  const [readingResult, setReadingResult] = useState<{
    meterId: string
    readings: MeterReading[]
    error: string
  } | null>(null)
  const [tariffResult, setTariffResult] = useState<{
    meterId: string
    tariffs: MeterTariff[]
    error: string
  } | null>(null)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [readingDraft, setReadingDraft] = useState<{
    id: number | null
    date: string
    index: string
    note: string
  } | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [actionError, setActionError] = useState('')
  const [actionMessage, setActionMessage] = useState('')
  const [fromDateInput, setFromDateInput] = useState(fromDate)
  const [toDateInput, setToDateInput] = useState(toDate)
  const [appliedFromDate, setAppliedFromDate] = useState(fromDate)
  const [appliedToDate, setAppliedToDate] = useState(toDate)
  const [dateFilterError, setDateFilterError] = useState('')
  const [isMetersFiltersCollapsed, setIsMetersFiltersCollapsed] = useState(true)
  const initialPeriodMode = getPeriodModeForDateRange(fromDate, toDate)
  const [periodMode, setPeriodMode] = useState<'year' | 'month' | null>(
    initialPeriodMode === 'year' || initialPeriodMode === 'month' ? initialPeriodMode : null,
  )
  const [periodCursor, setPeriodCursor] = useState(() => {
    const cursor = getPeriodCursorForDateRange(fromDate)
    return { year: cursor.year, month: cursor.month }
  })

  useEffect(() => {
    if (!isRemote || !activeMeterId) return
    let cancelled = false
    getMeterReadings(Number(activeMeterId)).then((result) => {
      if (!cancelled) setReadingResult({ meterId: activeMeterId, readings: result, error: '' })
    }).catch((requestError: unknown) => {
      if (!cancelled) {
        setReadingResult({ meterId: activeMeterId, readings: [], error: toErrorMessage(requestError) })
      }
    })
    return () => { cancelled = true }
  }, [isRemote, activeMeterId, refreshVersion])
  useEffect(() => {
    if (!isRemote || !activeMeterId) return
    let cancelled = false
    getMeterTariffs(Number(activeMeterId)).then((result) => {
      if (!cancelled) setTariffResult({ meterId: activeMeterId, tariffs: result, error: '' })
    }).catch((requestError: unknown) => {
      if (!cancelled) {
        setTariffResult({ meterId: activeMeterId, tariffs: [], error: toErrorMessage(requestError) })
      }
    })
    return () => { cancelled = true }
  }, [isRemote, activeMeterId, refreshVersion])
  const currentReadingResult = readingResult?.meterId === activeMeterId ? readingResult : null
  const readings = currentReadingResult?.readings ?? []
  const error = currentReadingResult?.error ?? ''
  const isLoading = currentReadingResult === null
  const currentTariffResult = tariffResult?.meterId === activeMeterId ? tariffResult : null
  const tariffs = currentTariffResult?.tariffs ?? []
  const tariffError = currentTariffResult?.error ?? ''
  const tariffsLoading = currentTariffResult === null
  const readingCostSummary = calculateMeterReadingCosts(readings, tariffs)
  const filteredReadingRows = readingCostSummary.rows.filter(({ reading }) => {
    const date = getLocalDateInputValueFromDate(new Date(reading.reading_date))
    return (!appliedFromDate || date >= appliedFromDate) && (!appliedToDate || date <= appliedToDate)
  })
  const intervalRows = filteredReadingRows.filter((row) => row.consumption !== null)
  const totalConsumption = intervalRows.reduce((total, row) => total + (row.consumption ?? 0), 0)
  const pricedIntervalCount = intervalRows.filter((row) => row.cost !== null).length
  const totalCostByCurrency = new Map<string, number>()
  for (const row of intervalRows) {
    if (row.cost !== null && row.tariff) {
      totalCostByCurrency.set(
        row.tariff.currency_code,
        (totalCostByCurrency.get(row.tariff.currency_code) ?? 0) + row.cost,
      )
    }
  }
  const totalCost = intervalRows.length === 0 ? '-'
    : tariffsLoading ? '...'
      : totalCostByCurrency.size === 0 ? '-'
        : [...totalCostByCurrency.entries()]
        .map(([currencyCode, amount]) => `${VALUE_SUM_FORMATTER.format(amount)} ${currencyCode}`)
        .join(' + ') + (pricedIntervalCount < intervalRows.length ? ' (partial)' : '')

  const applyPeriod = (cursor: { year: number; month: number }, mode: 'year' | 'month') => {
    const from = getLocalDateInputValueFromDate(mode === 'year'
      ? new Date(cursor.year, 0, 1)
      : new Date(cursor.year, cursor.month, 1))
    const to = getLocalDateInputValueFromDate(mode === 'year'
      ? new Date(cursor.year, 11, 31)
      : new Date(cursor.year, cursor.month + 1, 0))
    setPeriodCursor(cursor)
    setPeriodMode(mode)
    setFromDateInput(from)
    setToDateInput(to)
    setAppliedFromDate(from)
    setAppliedToDate(to)
    onDateRangeChange(from, to)
    setDateFilterError('')
  }

  const applyDateRange = () => {
    if (fromDateInput && !/^\d{4}-\d{2}-\d{2}$/.test(fromDateInput)) {
      setDateFilterError('Alege o data de inceput valida.')
      return
    }
    if (toDateInput && !/^\d{4}-\d{2}-\d{2}$/.test(toDateInput)) {
      setDateFilterError('Alege o data de sfarsit valida.')
      return
    }
    if (fromDateInput && toDateInput && fromDateInput > toDateInput) {
      setDateFilterError('Data de inceput trebuie sa fie inaintea datei de sfarsit.')
      return
    }
    setAppliedFromDate(fromDateInput)
    setAppliedToDate(toDateInput)
    onDateRangeChange(fromDateInput, toDateInput)
    setPeriodMode(null)
    setDateFilterError('')
  }

  const resetDateRange = () => {
    setFromDateInput('')
    setToDateInput('')
    setAppliedFromDate('')
    setAppliedToDate('')
    onDateRangeChange('', '')
    setPeriodMode(null)
    const now = new Date()
    setPeriodCursor({ year: now.getFullYear(), month: now.getMonth() })
    setDateFilterError('')
  }

  const togglePeriodMode = (mode: 'year' | 'month') => {
    if (periodMode === mode) {
      setPeriodMode(null)
      return
    }
    applyPeriod(periodCursor, mode)
  }

  const shiftPeriod = (delta: number) => {
    if (!periodMode) return
    const shifted = periodMode === 'year'
      ? new Date(periodCursor.year + delta, 0, 1)
      : new Date(periodCursor.year, periodCursor.month + delta, 1)
    applyPeriod({ year: shifted.getFullYear(), month: shifted.getMonth() }, periodMode)
  }

  const openReadingEditor = (reading: MeterReading, mode: 'edit' | 'copy') => {
    setActionError('')
    setActionMessage('')
    setReadingDraft({
      id: mode === 'edit' ? reading.id : null,
      date: getLocalDateInputValueFromDate(new Date(reading.reading_date)),
      index: String(reading.meter_index),
      note: reading.note,
    })
  }

  const saveReading = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!readingDraft || isSaving) return
    if (!selectedMeter || !activeMeterId) {
      setActionError('Alege un meter valid.')
      return
    }
    const meterIndex = parseAmount(readingDraft.index)
    if (meterIndex === null || meterIndex < 0) {
      setActionError('Introdu un index valid, egal sau mai mare decat 0.')
      return
    }
    const dateParts = readingDraft.date.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (!dateParts) {
      setActionError('Alege o data valida.')
      return
    }
    const readingDate = new Date(Number(dateParts[1]), Number(dateParts[2]) - 1, Number(dateParts[3]))
    if (getLocalDateInputValueFromDate(readingDate) !== readingDraft.date) {
      setActionError('Alege o data valida.')
      return
    }
    const fields = {
      meter_id: activeMeterId,
      reading_date: String(readingDate.getTime()),
      meter_index: serializeAmount(meterIndex),
      note: readingDraft.note.trim(),
    }
    setIsSaving(true)
    setActionError('')
    setActionMessage('')
    try {
      if (readingDraft.id === null) {
        await addMeterReading(fields)
        setActionMessage('Citirea a fost copiata.')
      } else {
        await updateMeterReading(readingDraft.id, fields)
        setActionMessage('Citirea a fost actualizata.')
      }
      setReadingDraft(null)
      setReadingResult(null)
      setRefreshVersion((version) => version + 1)
    } catch (requestError) {
      setActionError(toErrorMessage(requestError))
    } finally {
      setIsSaving(false)
    }
  }

  const removeReading = async (reading: MeterReading) => {
    if (isSaving || !window.confirm(`Delete meter reading ${METER_INDEX_FORMATTER.format(reading.meter_index)}?`)) return
    setIsSaving(true)
    setActionError('')
    setActionMessage('')
    try {
      await deleteMeterReading(reading.id)
      setReadingResult(null)
      setRefreshVersion((version) => version + 1)
      setActionMessage('Citirea a fost stearsa.')
    } catch (requestError) {
      setActionError(toErrorMessage(requestError))
    } finally {
      setIsSaving(false)
    }
  }

  if (!isRemote) {
    return <p className='monthly-widget__note'>Meters este disponibil cu o conexiune API remote.</p>
  }
  if (meterOptions.length === 0) {
    return <p className='monthly-widget__note'>Nu exista meters enabled cu ID valid.</p>
  }

  return (
    <div style={{ display: 'grid', gap: '12px' }}>
      <section className='monthly-widget'>
        <button
          type='button'
          className='finance-collapsible-heading'
          aria-expanded={!isMetersFiltersCollapsed}
          aria-controls='meters-filters-content'
          onClick={() => setIsMetersFiltersCollapsed((collapsed) => !collapsed)}
        >
          <strong className='finance-collapsible-heading__title'>Filters</strong>
          <span aria-hidden='true'>{isMetersFiltersCollapsed ? '+' : '−'}</span>
        </button>
        <div
          id='meters-filters-content'
          className='finance-collapsible-content'
          hidden={isMetersFiltersCollapsed}
        >
      <label style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', alignItems: 'center', gap: '10px', maxWidth: '480px' }}>
        <span>Meter:</span>
        <select
          aria-label='Select meter'
          value={activeMeterId}
          onChange={(event) => {
            setSelectedMeterId(event.target.value)
            setReadingDraft(null)
            setActionError('')
            setActionMessage('')
          }}
          style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
        >
          {meterOptions.map((meter) => (
            <option key={meter.id} value={meter.id}>{meter.name}</option>
          ))}
        </select>
      </label>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
        <input type='date' aria-label='From date' value={fromDateInput} onChange={(event) => {
            const value = event.target.value
            setFromDateInput(value)
            setPeriodMode(null)
            setDateFilterError('')
            const [year, month] = value.split('-').map(Number)
            if (year && month) setPeriodCursor({ year, month: month - 1 })
          }} style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }} />
        <label htmlFor='meters-to-date-filter'>To:</label>
        <input id='meters-to-date-filter' type='date' aria-label='To date' value={toDateInput} onChange={(event) => {
            setToDateInput(event.target.value)
            setPeriodMode(null)
            setDateFilterError('')
          }} style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }} />
        <button type='button' onClick={applyDateRange} style={{ padding: '8px 12px' }}>Apply</button>
        <button type='button' onClick={resetDateRange} style={{ padding: '8px 12px' }}>Reset</button>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <button type='button' onClick={() => shiftPeriod(-1)} disabled={!periodMode} style={{ padding: '8px 12px' }}>Prev</button>
        {(['year', 'month'] as const).map((mode) => (
          <button
            key={mode}
            type='button'
            aria-pressed={periodMode === mode}
            onClick={() => togglePeriodMode(mode)}
            style={{
              padding: '8px 12px',
              border: '1px solid #9bbcf5',
              borderRadius: '6px',
              background: periodMode === mode ? '#dceafe' : '#fff',
            }}
          >
            {mode === 'year' ? 'Year' : 'Month'}
          </button>
        ))}
        <button type='button' onClick={() => shiftPeriod(1)} disabled={!periodMode} style={{ padding: '8px 12px' }}>Next</button>
      </div>
      {dateFilterError && <p role='alert' className='monthly-widget__note monthly-widget__note--error'>{dateFilterError}</p>}
        </div>
      </section>
      <section className='monthly-widget'>
      {actionError && !readingDraft && <p role='alert' className='monthly-widget__note monthly-widget__note--error'>{actionError}</p>}
      {actionMessage && <p role='status' className='monthly-widget__note'>{actionMessage}</p>}
      {error ? (
        <p role='alert' className='monthly-widget__note monthly-widget__note--error'>{error}</p>
      ) : isLoading ? (
        <p role='status' className='monthly-widget__note'>Loading meter readings...</p>
      ) : filteredReadingRows.length === 0 ? (
        <p className='monthly-widget__note'>{appliedFromDate || appliedToDate ? 'Nu exista citiri in perioada selectata.' : 'Nu exista citiri pentru acest meter.'}</p>
      ) : (
        <>
        <div className='finance-mobile-cards meters-mobile-cards'>
          {filteredReadingRows.map(({ reading, consumption, cost, tariff }) => (
            <article key={reading.id} className='finance-mobile-card meters-mobile-card'>
              <div className='meters-mobile-card__header'>
                <span className='meters-mobile-card__badge'>ME</span>
                <div className='meters-mobile-card__meter'>
                  <strong>{selectedMeter?.name || 'Meter'}</strong>
                  <span>{DATE_ONLY_FORMATTER.format(new Date(reading.reading_date))}</span>
                </div>
                <strong className='meters-mobile-card__index'>
                  {METER_INDEX_FORMATTER.format(reading.meter_index)} {selectedMeter?.currency || ''}
                </strong>
              </div>
              {reading.note && <p className='meters-mobile-card__note'>{reading.note}</p>}
              <div className='meters-mobile-card__metrics'>
                <div>
                  <span>Consumption</span>
                  <strong>{consumption === null ? '-' : `${METER_INDEX_FORMATTER.format(consumption)} ${selectedMeter?.currency || ''}`}</strong>
                </div>
                <div>
                  <span>Cost</span>
                  <strong>{consumption === null ? '-' : tariffsLoading ? '...' : cost === null ? '-' : `${VALUE_SUM_FORMATTER.format(cost)} ${tariff?.currency_code ?? ''}`}</strong>
                </div>
              </div>
              <details
                className='finance-mobile-actions meters-mobile-card__actions'
                name='meter-reading-actions'
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.currentTarget.open = false
                    event.currentTarget.querySelector('summary')?.focus()
                  }
                }}
              >
                <summary aria-label={`Actions for meter reading ${reading.id}`}>⋮</summary>
                <div className='finance-mobile-actions__menu'>
                  <button type='button' onClick={(event) => {
                    event.currentTarget.closest('details')?.removeAttribute('open')
                    openReadingEditor(reading, 'edit')
                  }}>Edit</button>
                  <button type='button' onClick={(event) => {
                    event.currentTarget.closest('details')?.removeAttribute('open')
                    openReadingEditor(reading, 'copy')
                  }}>Copy</button>
                  <button type='button' onClick={(event) => {
                    event.currentTarget.closest('details')?.removeAttribute('open')
                    void removeReading(reading)
                  }}>Delete</button>
                </div>
              </details>
            </article>
          ))}
          <article className='finance-mobile-card meters-mobile-total'>
            <strong>Total</strong>
            <div className='meters-mobile-card__metrics'>
              <div>
                <span>Consumption</span>
                <strong>{intervalRows.length === 0 ? '-' : `${METER_INDEX_FORMATTER.format(totalConsumption)} ${selectedMeter?.currency || ''}`}</strong>
              </div>
              <div>
                <span>Cost</span>
                <strong>{totalCost}</strong>
              </div>
            </div>
          </article>
        </div>
        <div className='finance-table-wrap finance-desktop-table' style={{ overflowX: 'auto' }}>
          <table className='finance-table' style={{ borderCollapse: 'collapse', minWidth: '700px', width: '100%' }}>
            <thead>
              <tr>
                {['Date', 'Index', 'Consumption', 'Cost', 'Note'].map((column) => (
                  <th key={column} className='finance-table-th' style={{ textAlign: 'left', borderBottom: '1px solid #ddd', padding: '8px' }}>
                    {column}
                  </th>
                ))}
                <th aria-label='Actions' className='finance-table-th' style={{ borderBottom: '1px solid #ddd', padding: '8px' }} />
              </tr>
            </thead>
            <tbody>
              {filteredReadingRows.map(({ reading, consumption, cost, tariff }) => {
                return (
                  <tr key={reading.id} className='finance-table-row'>
                    <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px', whiteSpace: 'nowrap' }}>
                      {DATE_ONLY_FORMATTER.format(new Date(reading.reading_date))}
                    </td>
                    <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px', whiteSpace: 'nowrap' }}>
                      {METER_INDEX_FORMATTER.format(reading.meter_index)} {selectedMeter?.currency || ''}
                    </td>
                    <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px', whiteSpace: 'nowrap' }}>
                      {consumption === null ? '-' : `${METER_INDEX_FORMATTER.format(consumption)} ${selectedMeter?.currency || ''}`}
                    </td>
                    <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px', whiteSpace: 'nowrap' }}>
                      {consumption === null ? '-' : tariffsLoading ? '...' : cost === null ? '-' : `${VALUE_SUM_FORMATTER.format(cost)} ${tariff?.currency_code ?? ''}`}
                    </td>
                    <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px' }}>
                      {reading.note || '-'}
                    </td>
                    <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px', textAlign: 'right' }}>
                      <DesktopActionsMenu
                        label={`Actions for meter reading ${reading.id}`}
                        onEdit={() => openReadingEditor(reading, 'edit')}
                        onCopy={() => openReadingEditor(reading, 'copy')}
                        onDelete={() => void removeReading(reading)}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2} className='finance-table-td' style={{ borderTop: '2px solid #ddd', padding: '8px', fontWeight: 700 }}>Total</td>
                <td className='finance-table-td' style={{ borderTop: '2px solid #ddd', padding: '8px', whiteSpace: 'nowrap', fontWeight: 700 }}>
                  {intervalRows.length === 0 ? '-' : `${METER_INDEX_FORMATTER.format(totalConsumption)} ${selectedMeter?.currency || ''}`}
                </td>
                <td className='finance-table-td' style={{ borderTop: '2px solid #ddd', padding: '8px', whiteSpace: 'nowrap', fontWeight: 700 }}>
                  {totalCost}
                </td>
                <td className='finance-table-td' style={{ borderTop: '2px solid #ddd', padding: '8px' }} />
                <td className='finance-table-td' style={{ borderTop: '2px solid #ddd', padding: '8px' }} />
              </tr>
            </tfoot>
          </table>
        </div>
        </>
      )}
      {tariffError && <p role='alert' className='monthly-widget__note monthly-widget__note--error'>Nu s-au putut incarca tarifele: {tariffError}</p>}
      {readingDraft && (
        <div className='settings-edit-overlay' role='presentation' onMouseDown={(event) => {
          if (event.target === event.currentTarget && !isSaving) setReadingDraft(null)
        }}>
          <form
            className='settings-edit-dialog'
            role='dialog'
            aria-modal='true'
            aria-labelledby='meter-reading-dialog-title'
            onSubmit={(event) => void saveReading(event)}
          >
            <h2 id='meter-reading-dialog-title'>{readingDraft.id === null ? 'Copy Meter Reading' : 'Edit Meter Reading'}</h2>
            {actionError && <p role='alert' className='settings-edit-error'>{actionError}</p>}
            <label>
              <span>Meter</span>
              <input value={selectedMeter?.name ?? ''} readOnly />
            </label>
            <label>
              <span>Date</span>
              <input type='date' value={readingDraft.date} onChange={(event) => setReadingDraft((draft) => draft && ({ ...draft, date: event.target.value }))} required />
            </label>
            <label>
              <span>Index ({selectedMeter?.currency ?? ''})</span>
              <NoteAmountInput
                label='Meter index'
                value={readingDraft.index}
                onChange={(event) => setReadingDraft((draft) => draft && ({ ...draft, index: event.target.value }))}
              />
            </label>
            <label>
              <span>Note</span>
              <textarea rows={3} value={readingDraft.note} onChange={(event) => setReadingDraft((draft) => draft && ({ ...draft, note: event.target.value }))} />
            </label>
            <div className='settings-edit-actions'>
              <button type='submit' disabled={isSaving}>{isSaving ? 'Saving...' : readingDraft.id === null ? 'Create Copy' : 'Save'}</button>
              <button type='button' onClick={() => setReadingDraft(null)} disabled={isSaving}>Cancel</button>
            </div>
          </form>
        </div>
      )}
      </section>
    </div>
  )
}

function MeterTariffsDialog({ meter, onClose }: { meter: SettingsMenuEntry; onClose: () => void }) {
  const [result, setResult] = useState<{ tariffs: MeterTariff[]; error: string } | null>(null)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [draft, setDraft] = useState<{ id: number | null; validFrom: string; price: string; currency: string; note: string } | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const meterId = meter.id

  useEffect(() => {
    if (!meterId) return
    let cancelled = false
    getMeterTariffs(meterId).then((tariffs) => {
      if (!cancelled) setResult({ tariffs, error: '' })
    }).catch((requestError: unknown) => {
      if (!cancelled) setResult({ tariffs: [], error: toErrorMessage(requestError) })
    })
    return () => { cancelled = true }
  }, [meterId, refreshVersion])

  const tariffs = result?.tariffs ?? []
  const isLoading = result === null

  const createTariff = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!draft || isSaving || !meterId) return
    const price = parseAmount(draft.price)
    if (price === null || price < 0) {
      setError('Introdu un pret valid, egal sau mai mare ca 0.')
      return
    }
    const dateParts = draft.validFrom.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (!dateParts) {
      setError('Alege o data valida.')
      return
    }
    const validFrom = new Date(Number(dateParts[1]), Number(dateParts[2]) - 1, Number(dateParts[3]))
    if (getLocalDateInputValueFromDate(validFrom) !== draft.validFrom) {
      setError('Alege o data valida.')
      return
    }
    const currencyCode = draft.currency.trim().toUpperCase()
    if (!currencyCode) {
      setError('Moneda tarifului nu poate fi goala.')
      return
    }
    if (tariffs.some((tariff) => tariff.id !== draft.id && tariff.valid_from === validFrom.getTime())) {
      setError('Exista deja un tarif pentru aceasta data.')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const fields = {
        meter_id: String(meterId),
        valid_from: String(validFrom.getTime()),
        price_per_unit: serializeAmount(price),
        currency_code: currencyCode,
        note: draft.note.trim(),
      }
      if (draft.id === null) await addMeterTariff(fields)
      else await updateMeterTariff(draft.id, fields)
      setDraft(null)
      setRefreshVersion((version) => version + 1)
    } catch (requestError) {
      setError(toErrorMessage(requestError))
    } finally {
      setIsSaving(false)
    }
  }

  const removeTariff = async (tariff: MeterTariff) => {
    if (isSaving || !window.confirm(`Delete tariff from ${DATE_ONLY_FORMATTER.format(new Date(tariff.valid_from))}?`)) return
    setIsSaving(true)
    setError('')
    try {
      await deleteMeterTariff(tariff.id)
      setRefreshVersion((version) => version + 1)
    } catch (requestError) {
      setError(toErrorMessage(requestError))
    } finally {
      setIsSaving(false)
    }
  }

  const editTariff = (tariff: MeterTariff) => {
    setError('')
    setDraft({
      id: tariff.id,
      validFrom: getLocalDateInputValueFromDate(new Date(tariff.valid_from)),
      price: String(tariff.price_per_unit),
      currency: tariff.currency_code,
      note: tariff.note,
    })
  }

  return (
    <div className='settings-edit-overlay' role='presentation' onMouseDown={(event) => {
      if (event.target === event.currentTarget && !isSaving) onClose()
    }}>
      <div className='settings-edit-dialog meter-tariffs-dialog' role='dialog' aria-modal='true' aria-labelledby='meter-tariffs-title'>
        <h2 id='meter-tariffs-title'>Tariffs — {meter.name}</h2>
        {result?.error && <p role='alert' className='settings-edit-error'>{result.error}</p>}
        {isLoading ? (
          <p role='status'>Loading tariffs...</p>
        ) : tariffs.length === 0 ? (
          <p>Nu exista tarife pentru acest meter.</p>
        ) : (
          <>
            <div className='finance-table-wrap meter-tariffs-desktop' style={{ overflowX: 'auto' }}>
              <table className='finance-table' style={{ borderCollapse: 'collapse', minWidth: '520px', width: '100%' }}>
                <thead>
                  <tr>
                    {['Valid from', `Price / ${meter.currency || 'unit'}`, 'Note'].map((column) => (
                      <th key={column} className='finance-table-th' style={{ textAlign: 'left', borderBottom: '1px solid #ddd', padding: '8px' }}>
                        {column}
                      </th>
                    ))}
                    <th aria-label='Actions' className='finance-table-th' style={{ borderBottom: '1px solid #ddd', padding: '8px' }} />
                  </tr>
                </thead>
                <tbody>
                  {tariffs.map((tariff) => (
                    <tr key={tariff.id} className='finance-table-row'>
                      <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px', whiteSpace: 'nowrap' }}>
                        {DATE_ONLY_FORMATTER.format(new Date(tariff.valid_from))}
                      </td>
                      <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px', whiteSpace: 'nowrap' }}>
                        {METER_INDEX_FORMATTER.format(tariff.price_per_unit)} {tariff.currency_code}
                      </td>
                      <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px' }}>
                        {tariff.note || '-'}
                      </td>
                      <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px', textAlign: 'right' }}>
                        <DesktopActionsMenu
                          label={`Actions for meter tariff ${tariff.id}`}
                          includeCopy={false}
                          onEdit={() => editTariff(tariff)}
                          onDelete={() => void removeTariff(tariff)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className='meter-tariff-mobile-list'>
              {tariffs.map((tariff) => (
                <article key={tariff.id} className='meter-tariff-mobile-card'>
                  <div><span>Valid from</span><strong>{DATE_ONLY_FORMATTER.format(new Date(tariff.valid_from))}</strong></div>
                  <div><span>Price / {meter.currency || 'unit'}</span><strong>{METER_INDEX_FORMATTER.format(tariff.price_per_unit)} {tariff.currency_code}</strong></div>
                  <div><span>Note</span><strong>{tariff.note || '-'}</strong></div>
                  <div className='settings-edit-actions'>
                    <button type='button' onClick={() => editTariff(tariff)}>Edit</button>
                    <button type='button' onClick={() => void removeTariff(tariff)}>Delete</button>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
        {error && <p role='alert' className='settings-edit-error'>{error}</p>}
        {!draft ? (
          <div className='settings-edit-actions'>
            <button type='button' onClick={() => { setError(''); setDraft({ id: null, validFrom: getLocalDateInputValue(), price: '', currency: 'EUR', note: '' }) }}>New tariff</button>
            <button type='button' onClick={onClose}>Close</button>
          </div>
        ) : (
          <form style={{ display: 'grid', gap: '14px' }} onSubmit={(event) => void createTariff(event)}>
            <h3 style={{ margin: 0 }}>{draft.id === null ? 'New tariff' : 'Edit tariff'}</h3>
            <label>
              <span>Valid from</span>
              <input type='date' value={draft.validFrom} onChange={(event) => setDraft((current) => current && ({ ...current, validFrom: event.target.value }))} required />
            </label>
            <label>
              <span>Price per {meter.currency || 'unit'}</span>
              <NoteAmountInput
                label='Tariff price'
                value={draft.price}
                onChange={(event) => setDraft((current) => current && ({ ...current, price: event.target.value }))}
              />
            </label>
            <label>
              <span>Currency</span>
              <input value={draft.currency} onChange={(event) => setDraft((current) => current && ({ ...current, currency: event.target.value }))} required />
            </label>
            <label>
              <span>Note</span>
              <textarea rows={3} value={draft.note} onChange={(event) => setDraft((current) => current && ({ ...current, note: event.target.value }))} />
            </label>
            <div className='settings-edit-actions'>
              <button type='submit' disabled={isSaving}>{isSaving ? 'Saving...' : draft.id === null ? 'Save tariff' : 'Update tariff'}</button>
              <button type='button' onClick={() => { setDraft(null); setError('') }} disabled={isSaving}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

function LatestCurrenciesWidget({ isRemote, file, generation }: { isRemote: boolean; file: File | null; generation: number }) {
  const source = isRemote ? 'remote' : file
  const [result, setResult] = useState<{ source: File | 'remote'; generation: number; rows: LatestCurrencyRow[]; error: string } | null>(null)
  const [isExpanded, setIsExpanded] = useState(false)
  useEffect(() => {
    if (!isExpanded || !source) return
    let cancelled = false
    const request = source === 'remote' ? getLatestRemoteCurrencyRows() : getLatestLocalCurrencyRows(source)
    request.then((rows) => {
      if (!cancelled) setResult({ source, generation, rows, error: '' })
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ source, generation, rows: [], error: toErrorMessage(error) })
    })
    return () => { cancelled = true }
  }, [isExpanded, source, generation])
  const current = result?.source === source && result.generation === generation ? result : null
  return (
    <div className='monthly-widget'>
      <button
        type='button'
        aria-expanded={isExpanded}
        aria-controls='latest-currencies-content'
        onClick={() => setIsExpanded((expanded) => !expanded)}
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', padding: 0, border: 0, background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
      >
        <strong>Latest Currencies</strong>
        <span aria-hidden='true'>{isExpanded ? '−' : '+'}</span>
      </button>
      {isExpanded && (
        <div id='latest-currencies-content'>
          {!source ? <p className='monthly-widget__note'>Connect to a database to see currency rates.</p>
            : !current ? <p className='monthly-widget__note' role='status'>Loading currency rates...</p>
              : current.error ? <p className='monthly-widget__note monthly-widget__note--error' role='alert'>{current.error}</p>
                : current.rows.length === 0 ? <p className='monthly-widget__note'>No currency rates available.</p>
                  : <ul className='latest-currencies'>
                    {current.rows.map((row, index) => (
                      <li className='latest-currencies__row' key={`${row.date}-${row.referenceCurrency}-${row.currency}-${index}`}>
                        <time dateTime={row.date}>{row.date}</time>
                        <span>1 {row.referenceCurrency} = {LATEST_RATE_FORMATTER.format(row.value)} {row.currency}</span>
                      </li>
                    ))}
                  </ul>}
        </div>
      )}
    </div>
  )
}

function NoteAmountInput({ label, value, onChange }: { label: string; value: string; onChange: (event: ChangeEvent<HTMLInputElement>) => void }) {
  const [focused, setFocused] = useState(false)
  return (
    <input
      aria-label={label}
      type='text'
      inputMode='decimal'
      value={focused ? value : formatAmountInput(value)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={onChange}
      style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
    />
  )
}

function AuthScreen() {
  const { data: session, isPending } = authClient.useSession()
  const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [authError, setAuthError] = useState('')

  if (isPending) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', fontFamily: 'Arial, sans-serif' }}>
        <p role='status'>Se verifica sesiunea...</p>
      </div>
    )
  }

  if (session) {
    return null
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitting(true)
    setAuthError('')

    const result = mode === 'sign-in'
      ? await authClient.signIn.email({ email, password, callbackURL: window.location.pathname })
      : await authClient.signUp.email({ email, password, name: name.trim() || email.split('@')[0], callbackURL: window.location.pathname })

    if (result.error) {
      setAuthError(result.error.message ?? 'Autentificarea a esuat.')
    }
    setSubmitting(false)
  }

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '20px', boxSizing: 'border-box', fontFamily: 'Arial, sans-serif', background: '#f6f7f9' }}>
      <form onSubmit={submit} style={{ width: 'min(380px, 100%)', display: 'grid', gap: '12px', padding: '24px', boxSizing: 'border-box', border: '1px solid #ddd', borderRadius: '12px', background: '#fff' }}>
        <h1 style={{ margin: '0 0 4px', fontSize: '1.5rem' }}>{mode === 'sign-in' ? 'Autentificare' : 'Cont nou'}</h1>
        {mode === 'sign-up' && (
          <label style={{ display: 'grid', gap: '6px' }}>
            Nume
            <input value={name} onChange={(event) => setName(event.target.value)} autoComplete='name' style={{ minHeight: '42px', padding: '8px 10px', boxSizing: 'border-box' }} />
          </label>
        )}
        <label style={{ display: 'grid', gap: '6px' }}>
          Email
          <input type='email' required value={email} onChange={(event) => setEmail(event.target.value)} autoComplete='email' style={{ minHeight: '42px', padding: '8px 10px', boxSizing: 'border-box' }} />
        </label>
        <label style={{ display: 'grid', gap: '6px' }}>
          Parola
          <input type='password' required minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'} style={{ minHeight: '42px', padding: '8px 10px', boxSizing: 'border-box' }} />
        </label>
        {authError && <p role='alert' style={{ margin: 0, color: '#b00020' }}>{authError}</p>}
        <button type='submit' disabled={submitting} style={{ minHeight: '44px' }}>
          {submitting ? 'Se proceseaza...' : mode === 'sign-in' ? 'Intra in cont' : 'Creeaza cont'}
        </button>
        <button type='button' onClick={() => { setAuthError(''); setMode((current) => current === 'sign-in' ? 'sign-up' : 'sign-in') }} style={{ minHeight: '40px' }}>
          {mode === 'sign-in' ? 'Nu ai cont? Creeaza unul' : 'Ai deja cont? Autentifica-te'}
        </button>
      </form>
    </div>
  )
}

function FinanceApp() {
  const { data: authSession } = authClient.useSession()
  const [activeMenu, setActiveMenu] = useState<MenuItem>(() => {
    const params = new URLSearchParams(window.location.search)
    const path = window.location.pathname.replace(/^\//, '').toLowerCase()
    if (path === 'newnote' || params.has('type')) return 'new-note'
    if (path && Object.keys(MENU_TITLES).includes(path)) return path as MenuItem
    return 'dashboard'
  })
  const [newNoteType, setNewNoteType] = useState(() => {
    const params = new URLSearchParams(window.location.search)
    const type = params.get('type')?.trim().toUpperCase()
    return NEW_NOTE_TYPES.some((t) => t.value === type) ? type! : 'EXPENSE'
  })
  const [newNoteSetting, setNewNoteSetting] = useState('')
  const [newNoteDate, setNewNoteDate] = useState(getLocalDateInputValue)
  const [newNoteValue, setNewNoteValue] = useState('0')
  const [newNoteCurrency, setNewNoteCurrency] = useState('')
  const [newNoteAccount, setNewNoteAccount] = useState('')
  const [newNoteAccountValue, setNewNoteAccountValue] = useState('0')
  const [newNoteAccountCurrency, setNewNoteAccountCurrency] = useState('')
  const [conversionError, setConversionError] = useState('')
  const [conversionLoading, setConversionLoading] = useState(false)
  const [conversionRetry, setConversionRetry] = useState(0)
  const accountValueEditRef = useRef(0)
  const rateCacheRef = useRef<RateCache>({ source: null, generation: -1, rates: new Map() })
  const [newNoteDescription, setNewNoteDescription] = useState('Pls enter description of note here !')
  const [newNoteEvent, setNewNoteEvent] = useState('')
  const [storedNoteConversions, setStoredNoteConversions] = useState<{
    destination: StoredNoteConversion; source: StoredNoteConversion
  } | null>(null)
  const [isNoteSaving, setIsNoteSaving] = useState(false)
  const [editingTransactionId, setEditingTransactionId] = useState<number | null>(null)
  const skipAutoConvertRef = useRef(false)
  const [transactionActionError, setTransactionActionError] = useState('')
  const [noteMessage, setNoteMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [isCommandsOpen, setIsCommandsOpen] = useState(false)
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false)
  const [isPasswordDialogOpen, setIsPasswordDialogOpen] = useState(false)
  const [currentPasswordInput, setCurrentPasswordInput] = useState('')
  const [newPasswordInput, setNewPasswordInput] = useState('')
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('')
  const [passwordChangeError, setPasswordChangeError] = useState('')
  const [passwordChangeMessage, setPasswordChangeMessage] = useState('')
  const [isPasswordChanging, setIsPasswordChanging] = useState(false)
  const [isDbLoading, setIsDbLoading] = useState(false)
  const [dbFileName, setDbFileName] = useState('')
  const [dbInfoMessage, setDbInfoMessage] = useState('Nicio baza SQLite incarcata.')
  const [dbTables, setDbTables] = useState<string[]>([])
  const [selectedDbFile, setSelectedDbFile] = useState<File | null>(null)
  const [isRemoteSource, setIsRemoteSource] = useState(false)
  const [transactionsColumns, setTransactionsColumns] = useState<string[]>([])
  const [transactionsRows, setTransactionsRows] = useState<string[][]>([])
  const [, setTransactionsOrderedBy] = useState('')
  const [availableTrTypes, setAvailableTrTypes] = useState<string[]>([])
  const [availableTrEvents, setAvailableTrEvents] = useState<string[]>([])
  const [availableAccounts, setAvailableAccounts] = useState<string[]>([])
  const [availableCategories, setAvailableCategories] = useState<string[]>([])
  const [selectedTrType, setSelectedTrType] = useState('all')
  const [selectedTrEvent, setSelectedTrEvent] = useState('all')
  const [selectedAccount, setSelectedAccount] = useState('all')
  const [selectedCategory, setSelectedCategory] = useState('all')
  const [settingsMenuValues, setSettingsMenuValues] = useState<InspectedDbInfo['settingsMenu']>(EMPTY_SETTINGS_MENU)
  const selectedNewNoteType = NEW_NOTE_TYPES.find((type) => type.value === newNoteType)
  const isMeterIndex = newNoteType === 'METER_INDEX'
  const isAssetAdjustment = newNoteType === 'ASSET_ADJ'
  const noteSettings = isAssetAdjustment
    ? [...settingsMenuValues.fix, ...settingsMenuValues.financial]
    : selectedNewNoteType ? settingsMenuValues[selectedNewNoteType.settingsKey as NewNoteSettingsKey] : []
  const newNoteSettingOptions = selectedNewNoteType
    ? noteSettings.filter((entry) =>
      entry.boEnabled && entry.name && entry.id !== undefined && Number.isSafeInteger(entry.id) && entry.id > 0,
    )
    : []
  const selectedNewNoteSetting = selectedNewNoteType
    ? noteSettings.find((entry) => String(entry.id) === newNoteSetting)
    : undefined
  const newNoteAccountOptions = settingsMenuValues.accounts.filter((entry) => entry.boEnabled && entry.name && entry.id !== undefined && Number.isSafeInteger(entry.id) && entry.id > 0)
  const newNoteEventOptions = settingsMenuValues.events.filter((entry) => entry.boEnabled && entry.name && entry.id !== undefined && Number.isSafeInteger(entry.id) && entry.id > 0)
  const selectedNewNoteAccount = settingsMenuValues.accounts.find((entry) => String(entry.id) === newNoteAccount)
  const usesSettingCurrency = selectedNewNoteType
    ? ['accounts', 'partner_accounts', 'incomes', 'meters', 'fix'].includes(selectedNewNoteType.settingsKey)
    : false
  const associatedCurrency = usesSettingCurrency
    ? selectedNewNoteType?.settingsKey === 'meters'
      ? selectedNewNoteSetting?.currency.trim() ?? ''
      : selectedNewNoteSetting?.currency.trim().toUpperCase() ?? ''
    : ''
  const referenceCurrency = settingsMenuValues.referencecurrency.find((entry) => entry.boEnabled)?.currency.trim().toUpperCase() ?? ''
  const fixerEntries = settingsMenuValues.fixerio_key.filter((entry) => entry.name.trim())
  const enabledFixerEntries = fixerEntries.filter((entry) => entry.boEnabled)
  const usableFixerEntries = enabledFixerEntries.length ? enabledFixerEntries : fixerEntries
  const fixerKeys = [...new Set(usableFixerEntries.map((entry) => entry.name.trim()))]
  const fixerKey = fixerKeys.length === 1 ? fixerKeys[0] : ''
  const newNoteCurrencyOptions = [...new Set([
    ...settingsMenuValues.currencies,
    ...settingsMenuValues.basecurrency,
    ...settingsMenuValues.referencecurrency,
  ]
    .filter((entry) => entry.boEnabled)
    .map((entry) => entry.currency.trim().toUpperCase())
    .concat(associatedCurrency)
    .concat(selectedNewNoteAccount?.currency.trim().toUpperCase() ?? '')
    .concat(newNoteCurrency, newNoteAccountCurrency)
    .filter(Boolean))]
  const [selectedSettingsSubmenu, setSelectedSettingsSubmenu] = useState<SettingsSubmenuKey>('accounts')
  const [settingsSearchInput, setSettingsSearchInput] = useState('')
  const [settingsSaveError, setSettingsSaveError] = useState('')
  const [isSettingsSaving, setIsSettingsSaving] = useState(false)
  const [editingSetting, setEditingSetting] = useState<{ mode: 'edit' | 'copy'; id: number | null; originalType: SettingsSubmenuKey; originalSubType: string; currency: string; boEnabled: boolean } | null>(null)
  const [meterTariffsTarget, setMeterTariffsTarget] = useState<SettingsMenuEntry | null>(null)
  const [pendingSettingDelete, setPendingSettingDelete] = useState<{ id: number; name: string } | null>(null)
  const [settingsDeleteError, setSettingsDeleteError] = useState('')
  const [settingsEditDraft, setSettingsEditDraft] = useState({ name: '', description: '', type: 'accounts' as SettingsSubmenuKey, subType: '', currency: '' })
  const settingsCurrencyOptions = ['currencies', 'basecurrency', 'referencecurrency'].includes(settingsEditDraft.type)
    ? ISO_CURRENCY_CODES
    : [...new Set([
    ...settingsMenuValues.currencies,
    ...settingsMenuValues.basecurrency,
    ...settingsMenuValues.referencecurrency,
  ]
    .map((entry) => entry.currency.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const [settingsEditError, setSettingsEditError] = useState('')
  const settingsSavingRef = useRef(false)
  const dbGenerationRef = useRef(0)
  const [dbGeneration, setDbGeneration] = useState(0)
  const [isTransactionsFiltersCollapsed, setIsTransactionsFiltersCollapsed] = useState(true)
  const [transactionsPageSizeInput, setTransactionsPageSizeInput] = useState(String(DEFAULT_TRANSACTIONS_PAGE_SIZE))
  const [transactionsPageSize, setTransactionsPageSize] = useState(DEFAULT_TRANSACTIONS_PAGE_SIZE)
  const [descriptionFilterInput, setDescriptionFilterInput] = useState('')
  const [appliedDescriptionFilter, setAppliedDescriptionFilter] = useState('')
  const initialSharedDateRange = useRef(getCurrentMonthDateRange()).current
  const [fromDateInput, setFromDateInput] = useState(initialSharedDateRange.from)
  const [toDateInput, setToDateInput] = useState(initialSharedDateRange.to)
  const [appliedFromDate, setAppliedFromDate] = useState(initialSharedDateRange.from)
  const [appliedToDate, setAppliedToDate] = useState(initialSharedDateRange.to)
  const [transactionsPeriodMode, setTransactionsPeriodMode] = useState<'day' | 'month' | 'year' | null>(
    () => getPeriodModeForDateRange(initialSharedDateRange.from, initialSharedDateRange.to),
  )
  const [transactionsPeriodCursor, setTransactionsPeriodCursor] = useState(() => {
    return getPeriodCursorForDateRange(initialSharedDateRange.from)
  })
  const pendingTransactionsPeriodDateRef = useRef<string | null>(null)
  const transactionsPeriodDateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (transactionsPeriodDateTimerRef.current !== null) clearTimeout(transactionsPeriodDateTimerRef.current)
  }, [])
  const [sumTrValueBase, setSumTrValueBase] = useState(0)
  const [sumTrValueRef, setSumTrValueRef] = useState(0)
  const [sortColumn, setSortColumn] = useState<SortColumn>('date')
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc')
  const [transactionsOffset, setTransactionsOffset] = useState(0)
  const [transactionsTotalRows, setTransactionsTotalRows] = useState(0)
  // Remote API only (server-side paging, no exact total): true/false = more pages exist; null = local source.
  const [transactionsHasMore, setTransactionsHasMore] = useState<boolean | null>(null)
  // Remote API only: whether total/sums are exact for the whole filtered result or just the current page.
  const [remotePageMeta, setRemotePageMeta] = useState<{
    totalIsExact: boolean
    sumBaseScope: 'all' | 'page'
    sumRefScope: 'all' | 'page'
  } | null>(null)
  const [isTransactionsLoading, setIsTransactionsLoading] = useState(false)
  const [transactionsRefresh, setTransactionsRefresh] = useState<{ id: number; firstPage: boolean } | null>(null)
  const transactionsRefreshId = useRef(0)
  const transactionsPageRequestId = useRef(0)
  const [dbError, setDbError] = useState('')
  // Settings -> Dashboard Preferences: an entry named like "Asset as expense" turns the option on.
  // Explicit value in Description/subType (true/false, 1/0, da/nu) wins; otherwise boEnabled decides.
  const dashboardIncludeAssetExpenses = settingsMenuValues['dashboard preferences'].some((entry) => {
    const normalizedName = entry.name.toLowerCase().replace(/[^a-z]/g, '')
    if (!/assets?asexpen[cs]es?/.test(normalizedName)) return false
    const explicitValue = [entry.description, entry.subType]
      .map((value) => value.trim().toLowerCase())
      .find((value) => ['true', '1', 'yes', 'da', 'on', 'false', '0', 'no', 'nu', 'off'].includes(value))
    return explicitValue !== undefined ? ['true', '1', 'yes', 'da', 'on'].includes(explicitValue) : entry.boEnabled
  })
  const menuContainerRef = useRef<HTMLDivElement | null>(null)
  const [historyShow, setHistoryShow] = useState<'INCOME' | 'EXPENSE' | 'ACCOUNTS'| 'PARTNER_ACCOUNTS' | 'ASSETS'>('EXPENSE')
  const [historyCategory, setHistoryCategory] = useState(HISTORY_TOTAL)
  const [historyPeriodType, setHistoryPeriodType] = useState<'monthly' | 'yearly'>('monthly')
  const [historyItems, setHistoryItems] = useState<Record<string, unknown>[]>([])
  const [historyOpeningItems, setHistoryOpeningItems] = useState<Record<string, unknown>[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [historyDefaultRange] = useState(() => {
    const year = new Date().getFullYear()
    return { from: getLocalDateInputValueFromDate(new Date(year, 0, 1)), to: getLocalDateInputValueFromDate(new Date(year, 11, 31)) }
  })
  const [historyFromInput, setHistoryFromInput] = useState(historyDefaultRange.from)
  const [historyToInput, setHistoryToInput] = useState(historyDefaultRange.to)
  const [historyFromApplied, setHistoryFromApplied] = useState(historyDefaultRange.from)
  const [historyToApplied, setHistoryToApplied] = useState(historyDefaultRange.to)
  const [historyYearMode, setHistoryYearMode] = useState(true)
  const [historyYear, setHistoryYear] = useState(() => new Date().getFullYear())
  const [historyDateError, setHistoryDateError] = useState('')
  const [historyShowDisabled, setHistoryShowDisabled] = useState(false)
  useEffect(() => {
    if (activeMenu !== 'history' || !historyCategory) {
      if (!historyCategory) {
        setHistoryItems([])
        setHistoryOpeningItems([])
        setHistoryError('')
      }
      return
    }
    if (!isRemoteSource) {
      setHistoryError('History query requires a remote API connection.')
      return
    }
    let cancelled = false
    const toMs = (value: string, endOfDay: boolean) => {
      const [year, month, day] = value.split('-').map(Number)
      return String(endOfDay ? new Date(year, month - 1, day, 23, 59, 59).getTime() : new Date(year, month - 1, day).getTime())
    }
    const getSettingId = (menuKey: keyof InspectedDbInfo['settingsMenu'], name: string) => {
      const entry = settingsMenuValues[menuKey].find((item) => item.name === name)
      return entry?.id !== undefined && Number.isSafeInteger(entry.id) ? String(entry.id) : ''
    }
    const sourceId = historyCategory !== HISTORY_ALL ? getSettingId('accounts', historyCategory) : ''
    const destinationId = historyCategory !== HISTORY_TOTAL ? getSettingId(
      historyShow === 'INCOME' ? 'incomes' : historyShow === 'PARTNER_ACCOUNTS' ? 'partner_accounts' : historyShow === 'ASSETS' ? 'fix' : 'categories',
      historyCategory,
    ) : ''

    const filters: Record<string, string | string[]> = historyShow === 'ACCOUNTS'
      ? historyCategory === HISTORY_ALL ? { trType: ['INCOME', 'EXPENSE', 'LEND', 'LOAN'] } : (sourceId ? { trSource_id: sourceId } : { trSource: historyCategory })
      : historyShow === 'PARTNER_ACCOUNTS'
        ? (historyCategory === HISTORY_TOTAL ? { trType: ['LEND', 'LOAN'], internalNote: '0' } : (destinationId ? { trDestination_id: destinationId, internalNote: '0' } : { trDestination: historyCategory, internalNote: '0' }))
        : historyShow === 'ASSETS'
          ? (historyCategory === HISTORY_TOTAL ? { boAssetFlag: '1' } : (destinationId ? { trEvent_id: destinationId, boAssetFlag: '1' } : { trDestination: historyCategory, boAssetFlag: '1' }))
          : historyCategory === HISTORY_TOTAL
            ? { trType: historyShow }
            : (destinationId ? { trDestination_id: destinationId, trType: historyShow } : { trDestination: historyCategory, trType: historyShow })
    const sumBy = historyShow === 'ACCOUNTS'
      ? ['trValueBase', 'trValueRef']
      : ['trValueBase_Dest', 'trValueRef_Dest']
    const groupBy = historyPeriodType === 'monthly' ? 'year_month' : 'year'
    setHistoryLoading(true)
    setHistoryError('')
    const historyRequest = getItems({
      table: 'transactions',
      filters,
      startDate: historyFromApplied ? toMs(historyFromApplied, false) : undefined,
      endDate: historyToApplied ? toMs(historyToApplied, true) : undefined,
      groupBy,
      sumBy,
      orderBy: groupBy,
      orderDir: 'DESC',
    })
    const openingRequest = historyShow === 'ACCOUNTS' && historyFromApplied
      ? getItems({
          table: 'transactions',
          filters,
          endDate: String(Number(toMs(historyFromApplied, false)) - 1),
          groupBy,
          sumBy,
          orderBy: groupBy,
          orderDir: 'DESC',
        })
      : Promise.resolve([] as Record<string, unknown>[])
    Promise.all([historyRequest, openingRequest]).then(([rows, openingRows]) => {
      if (!cancelled) {
        setHistoryItems(rows)
        setHistoryOpeningItems(openingRows)
      }
    }).catch((err: unknown) => {
      if (!cancelled) {
        setHistoryError(toErrorMessage(err))
        setHistoryItems([])
        setHistoryOpeningItems([])
      }
    }).finally(() => {
      if (!cancelled) setHistoryLoading(false)
    })
    return () => { cancelled = true }
  }, [activeMenu, historyShow, historyCategory, historyPeriodType, historyFromApplied, historyToApplied, isRemoteSource])
  const applyHistoryYear = (year: number) => {
    const from = getLocalDateInputValueFromDate(new Date(year, 0, 1))
    const to = getLocalDateInputValueFromDate(new Date(year, 11, 31))
    setHistoryYear(year)
    setHistoryYearMode(true)
    setHistoryFromInput(from)
    setHistoryToInput(to)
    setHistoryFromApplied(from)
    setHistoryToApplied(to)
    setHistoryDateError('')
  }
  const applyHistoryDateRange = () => {
    if (historyFromInput && historyToInput && historyFromInput > historyToInput) {
      setHistoryDateError('Data de inceput trebuie sa fie inaintea datei de sfarsit.')
      return
    }
    setHistoryFromApplied(historyFromInput)
    setHistoryToApplied(historyToInput)
    setHistoryYearMode(false)
    setHistoryDateError('')
  }
  const resetHistoryDateRange = () => {
    setHistoryFromInput('')
    setHistoryToInput('')
    setHistoryFromApplied('')
    setHistoryToApplied('')
    setHistoryYearMode(false)
    setHistoryDateError('')
  }
  const toggleHistoryYear = () => {
    if (historyYearMode) setHistoryYearMode(false)
    else applyHistoryYear(historyYear)
  }
  const shiftHistoryYear = (delta: number) => {
    if (historyYearMode) applyHistoryYear(historyYear + delta)
  }

  const sqliteInputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    const closeMobileActionMenusOutside = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.finance-mobile-actions')) return
      document.querySelectorAll<HTMLDetailsElement>('.finance-mobile-actions[open]').forEach((menu) => {
        menu.open = false
      })
    }
    document.addEventListener('pointerdown', closeMobileActionMenusOutside)
    return () => document.removeEventListener('pointerdown', closeMobileActionMenusOutside)
  }, [])
  const hasTransactionsTable = dbTables.some((tableName) => tableName.toLowerCase() === 'transactions')
  const hasDbSource = isRemoteSource || selectedDbFile !== null
  const currencies: CurrencyLabels = {
    base: currencyLabel(settingsMenuValues.basecurrency, 'Base'),
    ref: currencyLabel(settingsMenuValues.referencecurrency, 'Ref'),
  }

  const effectiveNoteCurrency = newNoteCurrency || (!usesSettingCurrency ? referenceCurrency : '')
  const todayDate = getLocalDateInputValue()
  const isBudget = isBudgetNoteType(newNoteType)
  const conversionDate = isBudget && newNoteDate > todayDate ? todayDate : newNoteDate
  const transactionCurrencies = [...new Set([
    effectiveNoteCurrency,
    ...(isBudget || ['ASSET_ADJ', 'METER_INDEX'].includes(newNoteType) ? [] : [newNoteAccountCurrency]),
    currencyLabel(settingsMenuValues.basecurrency, ''),
    currencyLabel(settingsMenuValues.referencecurrency, ''),
  ].filter(Boolean))].join(',')
  const ratesReady = !isMeterIndex && Boolean(conversionDate && effectiveNoteCurrency && currencyLabel(settingsMenuValues.basecurrency, '') &&
    currencyLabel(settingsMenuValues.referencecurrency, '') && (isBudget || isAssetAdjustment || newNoteAccountCurrency))
  const storedDestination = unchangedNoteConversion(storedNoteConversions?.destination, newNoteType, newNoteDate, newNoteValue)
  const storedSource = unchangedNoteConversion(storedNoteConversions?.source, newNoteType, newNoteDate,
    isBudget || isAssetAdjustment ? newNoteValue : newNoteAccountValue)
  useEffect(() => {
    let cancelled = false
    const generation = dbGenerationRef.current
    const editVersion = accountValueEditRef.current
    const source = isRemoteSource ? 'remote' : selectedDbFile
    const cache = rateCacheRef.current
    if (activeMenu !== 'new-note') {
      cache.rates.clear()
    }

    const isCurrent = () => !cancelled && generation === dbGenerationRef.current

    if (skipAutoConvertRef.current) {
      // Prefilled from an existing transaction: keep the stored second value.
      skipAutoConvertRef.current = false
      return
    }
    if (storedDestination) return

    void Promise.resolve().then(async () => {
      if (!isCurrent()) return
      setConversionError('')
      setConversionLoading(false)
      if (activeMenu !== 'new-note' || !newNoteType || isBudgetNoteType(newNoteType) || ['ASSET_ADJ', 'METER_INDEX'].includes(newNoteType)) return
      if (editVersion !== accountValueEditRef.current) return
      if (!ratesReady) {
        setNewNoteAccountValue(newNoteValue === '0' ? '0' : '')
        return
      }
      if (!effectiveNoteCurrency || !newNoteAccountCurrency) {
        setNewNoteAccountValue(newNoteValue === '0' ? '0' : '')
        return
      }
      if (!newNoteValue.trim()) {
        setNewNoteAccountValue('')
        return
      }
      const amount = parseAmount(newNoteValue)
      if (amount === null) {
        setNewNoteAccountValue('')
        return
      }
      if (effectiveNoteCurrency === newNoteAccountCurrency) {
        setNewNoteAccountValue(newNoteValue)
        return
      }
      if (amount === 0) {
        setNewNoteAccountValue('0')
        return
      }
      setNewNoteAccountValue('')
      setConversionLoading(true)
      try {
        const conversion = await currencyMultiplier(cache, source, generation, effectiveNoteCurrency, newNoteAccountCurrency, newNoteDate, fixerKey, transactionCurrencies)
        const converted = amount * conversion.multiplier
        if (!Number.isFinite(converted)) throw new Error('Valoarea convertita este invalida.')
        if (isCurrent() && editVersion === accountValueEditRef.current) {
          setNewNoteAccountValue(serializeAmount(converted))
        }
      } catch (error) {
        if (isCurrent() && editVersion === accountValueEditRef.current) setConversionError(toErrorMessage(error))
      } finally {
        if (isCurrent()) setConversionLoading(false)
      }
    })
    return () => { cancelled = true }
  }, [activeMenu, newNoteType, newNoteSetting, newNoteAccount, newNoteValue, effectiveNoteCurrency, newNoteAccountCurrency, newNoteDate, fixerKey, transactionCurrencies, ratesReady, isRemoteSource, selectedDbFile, conversionRetry, dbGeneration, editingTransactionId, storedDestination])

  const openTransactionNote = (raw: string[], mode: 'edit' | 'copy') => {
    const get = (name: string) => {
      const index = getColumnIndex(transactionsColumns, name)
      return index >= 0 ? raw[index] ?? '' : ''
    }
    const id = Number(get('id'))
    const storedType = get('trType')
    const storedSubType = get('trSubType').trim().toUpperCase()
    const formType = formNoteType(storedType, get('internalNote'))
    const type = formType === 'BUDGET'
      ? NEW_NOTE_TYPES.find((item) => item.value === `BUDGET_${storedSubType || 'EXPENSE'}`)
      : NEW_NOTE_TYPES.find((item) => item.value === formType)
    setTransactionActionError('')
    if (mode === 'edit' && (!Number.isSafeInteger(id) || id <= 0)) return setTransactionActionError('Tranzactia nu are un ID valid.')
    if (!type) return setTransactionActionError(`Tipul "${get('trType')}" nu este suportat.`)
    if (mode === 'edit' && type.value === 'METER_INDEX') return setTransactionActionError('Citirile vechi din transactions nu pot fi editate ca meter readings.')
    const destinationSign = noteDestinationSign(type.value)
    const inputAmount = (name: string, sign: number) => serializeAmount(parseAmount(get(name)) ?? 0, sign)
    const parsedDate = parseDateValue(get('trDate'))
    const date = parsedDate ? new Date(parsedDate.getTime() - parsedDate.getTimezoneOffset() * 60_000).toISOString().slice(0, 10) : getLocalDateInputValue()
    const isBudget = isBudgetNoteType(type.value)
    const isAdjustment = type.value === 'ASSET_ADJ'
    setStoredNoteConversions({
      destination: {
        type: type.value, date, amount: parseAmount(inputAmount('trValue_Dest', destinationSign)) ?? 0,
        base: get('trValueBase_Dest'), ref: get('trValueRef_Dest'), sign: destinationSign,
      },
      source: {
        type: type.value, date,
        amount: parseAmount(inputAmount(isBudget || isAdjustment ? 'trValue_Dest' : 'trValue', isBudget || isAdjustment ? destinationSign : -destinationSign)) ?? 0,
        base: get('trValueBase'), ref: get('trValueRef'), sign: -destinationSign,
      },
    })
    const destinationMenu = isAdjustment ? [...settingsMenuValues.fix, ...settingsMenuValues.financial] : settingsMenuValues[type.settingsKey as NewNoteSettingsKey]
    const findSettingId = (entries: SettingsMenuEntry[], idField: string, nameField: string) => {
      const storedId = get(idField).trim()
      if (storedId) return storedId
      const legacyName = get(nameField).trim()
      return String(entries.find((entry) => entry.name === legacyName)?.id ?? '')
    }
    skipAutoConvertRef.current = true
    accountValueEditRef.current = 0
    setConversionError('')
    setNoteMessage(null)
    setNewNoteType(type.value)
    setNewNoteSetting(isAdjustment
      ? findSettingId(destinationMenu, 'trEvent_id', 'trEvent') || findSettingId(destinationMenu, 'trDestination_id', 'trDestination')
      : findSettingId(destinationMenu, 'trDestination_id', 'trDestination'))
    setNewNoteDate(date)
    setNewNoteValue(inputAmount('trValue_Dest', destinationSign))
    setNewNoteCurrency(get('trCurrency').trim())
    setNewNoteAccount(isBudget || isAdjustment ? '' : findSettingId(settingsMenuValues.accounts, 'trSource_id', 'trSource'))
    setNewNoteAccountValue(isBudget || isAdjustment ? '0' : inputAmount('trValue', -destinationSign))
    setNewNoteAccountCurrency(isBudget || isAdjustment ? '' : get('trCurrency').trim().toUpperCase())
    setNewNoteDescription(get('trDescription'))
    setNewNoteEvent(isAdjustment ? '' : findSettingId(settingsMenuValues.events, 'trEvent_id', 'trEvent'))
    setEditingTransactionId(mode === 'edit' ? id : null)
    setActiveMenu('new-note')
  }

  const resetNoteForm = () => {
    setStoredNoteConversions(null)
    skipAutoConvertRef.current = false
    accountValueEditRef.current = 0
    setEditingTransactionId(null)
    setNoteMessage(null)
    setConversionError('')
    setNewNoteType('EXPENSE')
    setNewNoteSetting('')
    setNewNoteDate(getLocalDateInputValue())
    setNewNoteValue('0')
    setNewNoteCurrency('')
    setNewNoteAccount('')
    setNewNoteAccountValue('0')
    setNewNoteAccountCurrency('')
    setNewNoteDescription('Pls enter description of note here !')
    setNewNoteEvent('')
  }

  const removeTransaction = async (id: number) => {
    setTransactionActionError('')
    if (!window.confirm('Stergi aceasta tranzactie?')) return
    try {
      await deleteTransaction(id)
      await handleTransactionsPageChange(transactionsOffset)
    } catch (error) {
      setTransactionActionError(toErrorMessage(error))
    }
  }

  const closeNotePopup = () => {
    setNoteMessage(null)
    if (editingTransactionId !== null) {
      setEditingTransactionId(null)
      setActiveMenu('tranzactii')
    }
  }

  const createNote = async () => {
    if (isNoteSaving) return
    const fail = (text: string) => setNoteMessage({ kind: 'error', text })
    const noteType = selectedNewNoteType
    if (!noteType) return fail('Alege tipul notei.')
    if (!isRemoteSource) return fail('Create functioneaza doar cu sursa remote (API).')
    if (!newNoteSetting) return fail('Alege valoarea din prima lista.')
    if (!newNoteDate) return fail('Alege data.')
    const isBudget = isBudgetNoteType(noteType.value)
    const isAdjustment = noteType.value === 'ASSET_ADJ'
    const isMeter = noteType.value === 'METER_INDEX'
    const value1 = parseAmount(newNoteValue)
    if (value1 === null || (isMeter ? value1 < 0 : value1 === 0)) {
      return fail(isMeter ? 'Introdu un index valid, egal sau mai mare decat 0.' : 'Introdu o valoare valida, diferita de 0.')
    }
    if (isMeter && (!selectedNewNoteSetting || !Number.isSafeInteger(selectedNewNoteSetting.id) ||
      selectedNewNoteSetting.id! <= 0 || !selectedNewNoteSetting.currency.trim())) {
      return fail('Alege un meter valid cu unitate de masura.')
    }
    if (!isMeter && !effectiveNoteCurrency) return fail('Alege moneda.')
    const value2 = isBudget || isAdjustment ? value1 : parseAmount(newNoteAccountValue)
    if (!isBudget && !isAdjustment && !isMeter) {
      if (!newNoteAccount) return fail('Alege contul (My account).')
      if (value2 === null || value2 === 0) return fail('Introdu o valoare valida pentru contul meu.')
      if (!newNoteAccountCurrency) return fail('Alege moneda contului.')
    }
    if (!isMeter && value2 === null) return fail('Introdu o valoare valida pentru contul meu.')
    const currency2 = isBudget || isAdjustment ? effectiveNoteCurrency : newNoteAccountCurrency
    const baseCode = currencyLabel(settingsMenuValues.basecurrency, '')
    const refCode = currencyLabel(settingsMenuValues.referencecurrency, '')
    const dateMatch = newNoteDate.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (!dateMatch || (!isMeter && (!baseCode || !refCode))) {
      return fail(isMeter ? 'Data este invalida.' : 'Lipsesc moneda de baza / de referinta sau data este invalida.')
    }
    const dateMs = new Date(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3])).getTime()

    const generation = dbGenerationRef.current
    const cache = rateCacheRef.current
    setIsNoteSaving(true)
    setNoteMessage(null)
    try {
      if (isMeter) {
        await addMeterReading({
          meter_id: String(selectedNewNoteSetting!.id),
          reading_date: String(dateMs),
          meter_index: serializeAmount(value1),
          note: newNoteDescription,
        })
        setNoteMessage({ kind: 'ok', text: 'Citirea meterului a fost salvata.' })
        return
      }
      const currentDate = getLocalDateInputValue()
      const rateDate = isBudget && newNoteDate > currentDate ? currentDate : newNoteDate
      const convert = async (amount: number, currency: string, target: string) =>
        amount * (await currencyMultiplier(cache, 'remote', generation, currency, target, rateDate, fixerKey, transactionCurrencies)).multiplier
      const savedDest = storedConversionValues(storedDestination)
      const savedSource = storedConversionValues(storedSource)
      const [dest, source] = await Promise.all([
        savedDest ? Promise.resolve([savedDest.base, savedDest.ref])
          : Promise.all([convert(value1, effectiveNoteCurrency, baseCode), convert(value1, effectiveNoteCurrency, refCode)]),
        savedSource ? Promise.resolve([savedSource.base, savedSource.ref])
          : Promise.all([convert(value2!, currency2, baseCode), convert(value2!, currency2, refCode)]),
      ])
      const sourceAccountEntry = settingsMenuValues.accounts.find((entry) => String(entry.id) === newNoteAccount)
      const destinationSettings = isAdjustment ? [...settingsMenuValues.fix, ...settingsMenuValues.financial] : settingsMenuValues[noteType.settingsKey]
      const destinationSettingEntry = destinationSettings.find((entry) => String(entry.id) === newNoteSetting)
      const eventEntry = settingsMenuValues.events.find((entry) => String(entry.id) === newNoteEvent)
      if (!destinationSettingEntry?.id || !Number.isSafeInteger(destinationSettingEntry.id)) {
        return fail('Setarea selectata pentru destinatie nu are un ID valid. Reincarca setarile si incearca din nou.')
      }
      if (!isBudget && !isAdjustment && (!sourceAccountEntry?.id || !Number.isSafeInteger(sourceAccountEntry.id))) {
        return fail('Contul selectat nu are un ID valid. Reincarca setarile si incearca din nou.')
      }
      if (!isAdjustment && newNoteEvent && (!eventEntry?.id || !Number.isSafeInteger(eventEntry.id))) {
        return fail('Evenimentul selectat nu are un ID valid. Reincarca setarile si incearca din nou.')
      }

      const fields: Record<string, string> = {
        trDate: String(dateMs),
        ...storedNoteType(noteType.value),
        trDescription: newNoteDescription,
        trEvent_id: isAdjustment ? String(destinationSettingEntry.id) : eventEntry?.id ? String(eventEntry.id) : '',
        trOwner: 'own',
          boRemindMe: '0',
        boAssetFlag: isAdjustment ? '1' : '0',
        trDestination_id: String(destinationSettingEntry.id),
        ...noteTransactionAmounts(noteType.value, value1, isBudget ? value1 : value2!,
          dest[0], dest[1], isBudget ? dest[0] : source[0], isBudget ? dest[1] : source[1]),
        trCurrency_Dest: effectiveNoteCurrency,
        trSource_id: !isBudget && !isAdjustment && sourceAccountEntry?.id ? String(sourceAccountEntry.id) : '',
        trCurrency: currency2,
      }
      if (savedDest && storedDestination) {
        fields.trValueBase_Dest = storedDestination.base
        fields.trValueRef_Dest = storedDestination.ref
      }
      if (savedSource && storedSource) {
        fields.trValueBase = storedSource.base
        fields.trValueRef = storedSource.ref
      }
      if (isBudget) {
        fields.trSubType = noteType.value === 'BUDGET_INCOME' ? 'INCOME' : 'EXPENSE'
        fields.boBudgetFlag = '1'
      }
      // Refresh even after an uncertain API response: the write may have succeeded remotely.
      const refreshId = ++transactionsRefreshId.current
      setTransactionsRefresh((previous) => ({ id: refreshId, firstPage: editingTransactionId === null || !!previous?.firstPage }))
      if (editingTransactionId !== null) {
        await updateTransaction(editingTransactionId, fields)
        setNoteMessage({ kind: 'ok', text: 'Nota a fost actualizata.' })
      } else {
        await addTransaction(fields)
        setNoteMessage({ kind: 'ok', text: 'Nota a fost creata.' })
      }
    } catch (error) {
      fail(toErrorMessage(error))
    } finally {
      setIsNoteSaving(false)
    }
  }

  // Single entry point: queries either the remote db-api or the locally opened SQLite file.
  const inspectCurrentDb = (options: InspectLocalSqliteOptions, isCurrent: () => boolean = () => true) => {
    if (isRemoteSource) {
      const generation = dbGenerationRef.current
      return inspectRemoteDb(options).then((dbInfo) => {
        if (generation === dbGenerationRef.current && isCurrent()) {
          setSettingsMenuValues((previous) => ({
            ...previous,
            basecurrency: dbInfo.settingsMenu.basecurrency,
            referencecurrency: dbInfo.settingsMenu.referencecurrency,
          }))
          applyRemotePageMeta(dbInfo)
        }
        return dbInfo
      })
    }

    if (!selectedDbFile) {
      return Promise.reject(new Error('Nu exista nicio sursa de date selectata.'))
    }

    return inspectLocalSqlite(selectedDbFile, options)
  }

  const trDateIndex = getColumnIndex(transactionsColumns, 'trDate')
  const trTypeIndex = getColumnIndex(transactionsColumns, 'trType')
  const trSourceIndex = getColumnIndex(transactionsColumns, 'trSource')
  const trEventIndex = getColumnIndex(transactionsColumns, 'trEvent')
  const trDestinationIndex = getColumnIndex(transactionsColumns, 'trDestination')
  const trDescriptionIndex = getColumnIndex(transactionsColumns, 'trDescription')
  const trValueIndex = getColumnIndex(transactionsColumns, 'trValue')
  const trValueDestIndex = getColumnIndex(transactionsColumns, 'trValue_Dest')
  const trValueBaseIndex = getColumnIndex(transactionsColumns, 'trValueBase')
  const trValueRefIndex = getColumnIndex(transactionsColumns, 'trValueRef')
  const trCurrencyIndex = getColumnIndex(transactionsColumns, 'trCurrency')
  const trCurrencyDestIndex = getColumnIndex(transactionsColumns, 'trCurrency_Dest')
  const transactionDisplayRows = transactionsRows.map((row) => {
    const dateValue = trDateIndex >= 0 ? formatTrDateValue(row[trDateIndex] ?? '') : ''
    const typeValue = trTypeIndex >= 0 ? row[trTypeIndex] ?? '' : ''
    const isMeterRow = typeValue === 'METER_INDEX'
    const isBudgetRow = typeValue.toUpperCase() === 'BUDGET'
    const accountValue = isMeterRow ? '' : isBudgetRow
      ? trDestinationIndex >= 0 ? row[trDestinationIndex] ?? '' : ''
      : trSourceIndex >= 0 ? row[trSourceIndex] ?? '' : ''
    const eventValue = isMeterRow ? '' : trEventIndex >= 0 ? row[trEventIndex] ?? '' : ''
    const forValue = isBudgetRow ? '' : trDestinationIndex >= 0 ? row[trDestinationIndex] ?? '' : ''
    const descriptionValue = trDescriptionIndex >= 0 ? row[trDescriptionIndex] ?? '' : ''
    const valuePart = isMeterRow
      ? trValueDestIndex >= 0 ? row[trValueDestIndex] ?? '' : ''
      : trValueIndex >= 0 ? row[trValueIndex] ?? '' : ''
    const currencyPart = (isMeterRow ? '' : trCurrencyIndex >= 0 ? row[trCurrencyIndex] ?? '' : '') ||
      (trCurrencyDestIndex >= 0 ? row[trCurrencyDestIndex] ?? '' : '')
    const baseCurrency = currencyLabel(settingsMenuValues.basecurrency, '').toUpperCase()
    const referenceCurrency = currencyLabel(settingsMenuValues.referencecurrency, '').toUpperCase()
    const formatAmount = (raw: string) => {
      const amount = Number(raw.trim().replaceAll(' ', '').replace(',', '.'))
      return Number.isFinite(amount) ? TRANSACTION_AMOUNT_FORMATTER.format(amount) : raw
    }
    const combinedValue = [valuePart.trim() ? formatAmount(valuePart) : '', currencyPart].filter(Boolean).join(' ')
    const secondaryValues = (isMeterRow ? [] : [
      { raw: trValueBaseIndex >= 0 ? row[trValueBaseIndex] ?? '' : '', currency: baseCurrency },
      { raw: trValueRefIndex >= 0 ? row[trValueRefIndex] ?? '' : '', currency: referenceCurrency },
    ])
      .filter(({ raw, currency }) => raw.trim() && currency && currency !== currencyPart.toUpperCase())
      .filter((entry, index, entries) => entries.findIndex((other) => other.currency === entry.currency) === index)
      .map(({ raw, currency }) => `${formatAmount(raw)} ${currency}`)
    const idIndex = getColumnIndex(transactionsColumns, 'id')

    return {
      raw: row,
      id: idIndex >= 0 ? Number(row[idIndex]) : NaN,
      date: dateValue,
      type: typeValue,
      typeInitials: getTypeInitials(typeValue),
      account: accountValue,
      event: eventValue,
      for: forValue,
      description: descriptionValue,
      value: combinedValue,
      secondaryValue: secondaryValues.join(' / '),
    }
  })
  const transactionsStart = transactionsTotalRows === 0 ? 0 : transactionsOffset + 1
  const transactionsEnd = transactionsOffset + transactionsRows.length
  const canGoPrev = transactionsOffset > 0
  const isServerPaged = transactionsHasMore !== null
  const canGoNext = isServerPaged ? transactionsHasMore : transactionsEnd < transactionsTotalRows
  const activeTrTypeFilter = selectedTrType === 'all' ? undefined : selectedTrType
  const activeTrEventFilter = selectedTrEvent === 'all' ? undefined : selectedTrEvent
  const activeAccountFilter = selectedAccount === 'all' ? undefined : selectedAccount
  const activeCategoryFilter = selectedCategory === 'all' ? undefined : selectedCategory
  const activeDescriptionFilter = appliedDescriptionFilter.trim().length > 0 ? appliedDescriptionFilter : undefined
  const activeFromDateFilter = appliedFromDate.trim().length > 0 ? appliedFromDate : undefined
  const activeToDateFilter = appliedToDate.trim().length > 0 ? appliedToDate : undefined
  const activeSettingsSubmenuLabel =
    SETTINGS_SUBMENUS.find((submenu) => submenu.key === selectedSettingsSubmenu)?.label ?? 'Settings'
  const activeSettingsSubmenuValues = settingsMenuValues[selectedSettingsSubmenu] ?? []
  const normalizedSettingsSearch = settingsSearchInput.trim().toLowerCase()
  const filteredSettingsSubmenuValues = normalizedSettingsSearch
    ? activeSettingsSubmenuValues.filter((entry) => {
        const searchableText = `${entry.name} ${entry.description} ${entry.subType} ${entry.currency} ${
          entry.boEnabled ? 'enabled true da' : 'disabled false nu'
        }`.toLowerCase()
        return searchableText.includes(normalizedSettingsSearch)
      })
    : activeSettingsSubmenuValues

  const applyInspectedDbInfo = (dbInfo: InspectedDbInfo, sourceName: string, file: File | null) => {
    setSelectedDbFile(file)
    setDbFileName(sourceName)
    setDbTables(dbInfo.tableNames)
    setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
    setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
    setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
    setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
    setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
    setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
    setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
    setSettingsMenuValues(dbInfo.settingsMenu ?? EMPTY_SETTINGS_MENU)
    setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
    setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
    applyRemotePageMeta(dbInfo)
    setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
    setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
  }

  // Server-side paging info (remote API only); null for local SQLite files.
  function applyRemotePageMeta(dbInfo: InspectedDbInfo) {
    const preview = dbInfo.latestTransactions
    if (!preview?.isServerPaged) {
      setTransactionsHasMore(null)
      setRemotePageMeta(null)
      return
    }

    setTransactionsHasMore(preview.hasMore ?? false)
    setRemotePageMeta({
      totalIsExact: preview.totalIsExact ?? false,
      sumBaseScope: preview.sumBaseScope ?? 'page',
      sumRefScope: preview.sumRefScope ?? 'page',
    })
  }

  const resetDbState = () => {
    const defaultDateRange = getCurrentMonthDateRange()
    dbGenerationRef.current += 1
    transactionsPageRequestId.current += 1
    setTransactionsRefresh(null)
    setIsTransactionsLoading(false)
    setDbGeneration(dbGenerationRef.current)
    setEditingSetting(null)
    setPendingSettingDelete(null)
    setSettingsDeleteError('')
    setSettingsEditError('')
    setSettingsSaveError('')
    setDbError('')
    setDbTables([])
    setTransactionsColumns([])
    setTransactionsRows([])
    setTransactionsOrderedBy('')
    setAvailableTrTypes([])
    setAvailableTrEvents([])
    setAvailableAccounts([])
    setAvailableCategories([])
    setSelectedTrType('all')
    setSelectedTrEvent('all')
    setSelectedAccount('all')
    setSelectedCategory('all')
    setSettingsMenuValues(EMPTY_SETTINGS_MENU)
    setSelectedSettingsSubmenu('accounts')
    setSettingsSearchInput('')
    setDescriptionFilterInput('')
    setAppliedDescriptionFilter('')
    setFromDateInput(defaultDateRange.from)
    setToDateInput(defaultDateRange.to)
    setAppliedFromDate(defaultDateRange.from)
    setAppliedToDate(defaultDateRange.to)
    if (transactionsPeriodDateTimerRef.current !== null) {
      clearTimeout(transactionsPeriodDateTimerRef.current)
      transactionsPeriodDateTimerRef.current = null
    }
    pendingTransactionsPeriodDateRef.current = null
    setTransactionsPeriodMode('month')
    setTransactionsPeriodCursor(getPeriodCursorForDateRange(defaultDateRange.from))
    setSumTrValueBase(0)
    setSumTrValueRef(0)
    setTransactionsOffset(0)
    setTransactionsTotalRows(0)
    setTransactionsHasMore(null)
    setRemotePageMeta(null)
  }

  const connectToDbApi = async (isCancelled: () => boolean = () => false) => {
    setIsDbLoading(true)
    resetDbState()
    clearRemoteDbCache()

    try {
      const dbInfo = await inspectRemoteDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsSortColumn: 'date',
        transactionsSortDirection: 'desc',
      }, false)

      if (isCancelled()) {
        return
      }

      setSortColumn('date')
      setSortDirection('desc')
      setIsRemoteSource(true)
      applyInspectedDbInfo(dbInfo, DB_API_SOURCE_NAME, null)
      setDbInfoMessage(`Conectat la API: ${DB_API_URL}`)
    } catch (error) {
      if (isCancelled()) {
        return
      }

      setIsRemoteSource(false)
      setDbInfoMessage('Conectarea la API db-api a esuat.')
      setDbError(toErrorMessage(error))
    } finally {
      if (!isCancelled()) {
        setIsDbLoading(false)
      }
    }
  }

  useEffect(() => {
    let isCancelled = false

    if (DB_API_AUTOCONNECT && DB_API_URL) {
      void connectToDbApi(() => isCancelled)

      return () => {
        isCancelled = true
      }
    }

    if (!DEFAULT_REMOTE_DB_URL) {
      return
    }


    void (async () => {
      setIsDbLoading(true)
      setDbError('')

      try {
        const { downloadUrl, fileName } = resolveRemoteDbUrl(DEFAULT_REMOTE_DB_URL)
        const response = await fetch(downloadUrl, { cache: 'no-store' })

        if (!response.ok) {
          throw new Error(`Nu am putut descarca baza implicita (HTTP ${response.status}).`)
        }

        const blob = await response.blob()
        const remoteFile = new File([blob], fileName, {
          type: blob.type || 'application/octet-stream',
        })
        const dbInfo = await inspectLocalSqlite(remoteFile, {
          transactionsOffset: 0,
          transactionsLimit: DEFAULT_TRANSACTIONS_PAGE_SIZE,
          transactionsSortColumn: 'date',
          transactionsSortDirection: 'desc',
        })

        if (isCancelled) {
          return
        }

        applyInspectedDbInfo(dbInfo, remoteFile.name, remoteFile)
        setIsRemoteSource(false)
        setDbInfoMessage(`Baza implicita a fost incarcata: ${remoteFile.name}`)
      } catch (error) {
        if (isCancelled) {
          return
        }

        setDbInfoMessage('Incarcarea automata a bazei implicite a esuat.')
        setDbError(toErrorMessage(error))
      } finally {
        if (!isCancelled) {
          setIsDbLoading(false)
        }
      }
    })()

    return () => {
      isCancelled = true
    }
  }, [])

  useEffect(() => {
    if (activeMenu !== 'tranzactii' || !isRemoteSource) return
    let cancelled = false
    void getRemoteTransactionFilterValues().then(({ types, events }) => {
      if (cancelled) return
      setAvailableTrTypes(types)
      setAvailableTrEvents(events)
    }).catch((error: unknown) => {
      if (!cancelled) setDbError(toErrorMessage(error))
    })
    return () => { cancelled = true }
  }, [activeMenu, isRemoteSource, dbGeneration])

  useEffect(() => {
    if (!isCommandsOpen) {
      return
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (!menuContainerRef.current) {
        return
      }

      if (!menuContainerRef.current.contains(event.target as Node)) {
        setIsCommandsOpen(false)
      }
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsCommandsOpen(false)
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleEscape)

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [isCommandsOpen])

  useEffect(() => {
    if (selectedAccount === 'all') {
      return
    }

    if (!availableAccounts.includes(selectedAccount)) {
      setSelectedAccount('all')
    }
  }, [availableAccounts, selectedAccount])

  useEffect(() => {
    if (selectedCategory === 'all') {
      return
    }

    if (!availableCategories.includes(selectedCategory)) {
      setSelectedCategory('all')
    }
  }, [availableCategories, selectedCategory])

  const handleSqliteFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFile = event.target.files?.[0]

    if (!selectedFile) {
      return
    }

    setIsDbLoading(true)
    resetDbState()
    setIsRemoteSource(false)
    setSelectedDbFile(selectedFile)
    setDbFileName(selectedFile.name)

    try {
      const dbInfo = await inspectLocalSqlite(selectedFile, {
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: undefined,
        transactionsEventFilter: undefined,
        transactionsAccountFilter: undefined,
        transactionsCategoryFilter: undefined,
        transactionsDescriptionFilter: undefined,
        transactionsFromDate: undefined,
        transactionsToDate: undefined,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      })

      setDbInfoMessage(`Baza deschisa cu succes. SQLite versiune: ${dbInfo.sqliteVersion}`)
      applyInspectedDbInfo(dbInfo, selectedFile.name, selectedFile)
    } catch {
      setDbInfoMessage('Nu s-a putut citi baza selectata.')
      setDbError('Verifica daca fisierul este o baza SQLite valida (.db, .sqlite, .sqlite3).')
      setSelectedDbFile(null)
      setSettingsMenuValues(EMPTY_SETTINGS_MENU)
      setSumTrValueBase(0)
      setSumTrValueRef(0)
      setTransactionsOffset(0)
      setTransactionsTotalRows(0)
    } finally {
      setIsDbLoading(false)
      event.target.value = ''
    }
  }

  const handleTransactionsPageChange = async (nextOffset: number, isCurrent: () => boolean = () => true, fallbackOnEmpty = false): Promise<boolean> => {
    if (!hasDbSource || !hasTransactionsTable) {
      return false
    }

    const generation = dbGenerationRef.current
    const requestId = ++transactionsPageRequestId.current
    const canApply = () => generation === dbGenerationRef.current && requestId === transactionsPageRequestId.current && isCurrent()
    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const options: InspectLocalSqliteOptions = {
        transactionsOffset: nextOffset,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: activeTrTypeFilter,
        transactionsEventFilter: activeTrEventFilter,
        transactionsAccountFilter: activeAccountFilter,
        transactionsCategoryFilter: activeCategoryFilter,
        transactionsDescriptionFilter: activeDescriptionFilter,
        transactionsFromDate: activeFromDateFilter,
        transactionsToDate: activeToDateFilter,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      }
      let dbInfo = await inspectCurrentDb(options, canApply)
      if (!canApply()) return false
      if (fallbackOnEmpty && nextOffset > 0 && dbInfo.latestTransactions?.rows.length === 0) {
        dbInfo = await inspectCurrentDb({ ...options, transactionsOffset: 0 }, canApply)
        if (!canApply()) return false
      }

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories([...new Set([
        ...(dbInfo.latestTransactions?.availableCategories ?? []),
        ...(activeCategoryFilter ? [activeCategoryFilter] : []),
      ])].sort((a, b) => a.localeCompare(b)))
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
      return true
    } catch {
      if (canApply()) setDbError('Nu s-a putut incarca pagina de tranzactii.')
      return false
    } finally {
      if (generation === dbGenerationRef.current && requestId === transactionsPageRequestId.current) setIsTransactionsLoading(false)
    }
  }

  const loadTransactionsOnMenuOpen = useEffectEvent(() => {
    void handleTransactionsPageChange(0)
  })
  useEffect(() => {
    if (activeMenu !== 'tranzactii' || !isRemoteSource || !hasTransactionsTable) return
    loadTransactionsOnMenuOpen()
  }, [activeMenu, isRemoteSource, hasTransactionsTable, dbGeneration])

  const openTransactionsFromExpenses = async (
    type: 'INCOME' | 'EXPENSE' | 'BUDGET' | 'all',
    category: string,
    fromDate: string,
    toDate: string,
    eventName: string,
    accountName = 'all',
  ) => {
    setActiveMenu('tranzactii')
    setIsCommandsOpen(false)
    setTransactionsRefresh(null)
    if (transactionsPeriodDateTimerRef.current !== null) {
      clearTimeout(transactionsPeriodDateTimerRef.current)
      transactionsPeriodDateTimerRef.current = null
    }
    pendingTransactionsPeriodDateRef.current = null
    const periodMode = getPeriodModeForDateRange(fromDate, toDate)
    setTransactionsPeriodMode(periodMode)
    setTransactionsPeriodCursor(getPeriodCursorForDateRange(fromDate))
    setSelectedTrType(type)
    setSelectedTrEvent(eventName || 'all')
    setSelectedAccount(accountName)
    setAvailableAccounts((current) => accountName === 'all' ? current : [...new Set([...current, accountName])].sort((a, b) => a.localeCompare(b)))
    setAvailableCategories((current) => category === 'all' ? current : [...new Set([...current, category])].sort((a, b) => a.localeCompare(b)))
    if (eventName) {
      setAvailableTrEvents((current) => [...new Set([...current, eventName])].sort((a, b) => a.localeCompare(b)))
    }
    setSelectedCategory(category)
    setDescriptionFilterInput('')
    setAppliedDescriptionFilter('')
    setFromDateInput(fromDate)
    setToDateInput(toDate)
    setAppliedFromDate(fromDate)
    setAppliedToDate(toDate)
    setTransactionsOffset(0)

    const requestId = ++transactionsPageRequestId.current
    const generation = dbGenerationRef.current
    const canApply = () => generation === dbGenerationRef.current && requestId === transactionsPageRequestId.current
    if (!hasDbSource || !hasTransactionsTable) {
      setDbError('Nu exista un tabel transactions disponibil pentru navigare.')
      return
    }

    setIsTransactionsLoading(true)
    setDbError('')
    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: type === 'all' ? undefined : type,
        transactionsEventFilter: eventName || undefined,
        transactionsAccountFilter: accountName === 'all' ? undefined : accountName,
        transactionsCategoryFilter: category === 'all' ? undefined : category,
        transactionsDescriptionFilter: undefined,
        transactionsFromDate: fromDate || undefined,
        transactionsToDate: toDate || undefined,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      }, canApply)
      if (!canApply()) return
      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents([...new Set([...(dbInfo.latestTransactions?.availableTrEvents ?? []), ...(eventName ? [eventName] : [])])]
        .sort((a, b) => a.localeCompare(b)))
      setAvailableAccounts([...new Set([...(dbInfo.latestTransactions?.availableAccounts ?? []), ...(accountName !== 'all' ? [accountName] : [])])]
        .sort((a, b) => a.localeCompare(b)))
      setAvailableCategories([...new Set([...(dbInfo.latestTransactions?.availableCategories ?? []), ...(category !== 'all' ? [category] : [])])]
        .sort((a, b) => a.localeCompare(b)))
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch (requestError) {
      if (canApply()) setDbError(`Nu s-au putut incarca tranzactiile: ${toErrorMessage(requestError)}`)
    } finally {
      if (generation === dbGenerationRef.current && requestId === transactionsPageRequestId.current) setIsTransactionsLoading(false)
    }
  }

  const refreshTransactions = useEffectEvent(handleTransactionsPageChange)
  useEffect(() => {
    if (activeMenu !== 'tranzactii' || !transactionsRefresh || isNoteSaving || !hasDbSource || !hasTransactionsTable) return
    let cancelled = false
    const { id, firstPage } = transactionsRefresh
    void refreshTransactions(firstPage ? 0 : transactionsOffset, () => !cancelled, true).then((success) => {
      if (!cancelled && success) setTransactionsRefresh((pending) => pending?.id === id ? null : pending)
    })
    return () => { cancelled = true }
  }, [activeMenu, transactionsRefresh, transactionsOffset, isNoteSaving, hasDbSource, hasTransactionsTable, dbGeneration])

  const handleTrTypeFilterChange = async (event: ChangeEvent<HTMLSelectElement>) => {
    const nextSelectedType = event.target.value

    setSelectedTrType(nextSelectedType)

    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: nextSelectedType === 'all' ? undefined : nextSelectedType,
        transactionsEventFilter: activeTrEventFilter,
        transactionsAccountFilter: activeAccountFilter,
        transactionsCategoryFilter: activeCategoryFilter,
        transactionsDescriptionFilter: activeDescriptionFilter,
        transactionsFromDate: activeFromDateFilter,
        transactionsToDate: activeToDateFilter,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      })

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch {
      setDbError('Nu s-a putut aplica filtrul pe trType.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

  const handleTrEventFilterChange = async (event: ChangeEvent<HTMLSelectElement>) => {
    const nextSelectedEvent = event.target.value

    setSelectedTrEvent(nextSelectedEvent)

    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: activeTrTypeFilter,
        transactionsEventFilter: nextSelectedEvent === 'all' ? undefined : nextSelectedEvent,
        transactionsAccountFilter: activeAccountFilter,
        transactionsCategoryFilter: activeCategoryFilter,
        transactionsDescriptionFilter: activeDescriptionFilter,
        transactionsFromDate: activeFromDateFilter,
        transactionsToDate: activeToDateFilter,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      })

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch {
      setDbError('Nu s-a putut aplica filtrul pe trEvent.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

  const handleAccountFilterChange = async (event: ChangeEvent<HTMLSelectElement>) => {
    const nextSelectedAccount = event.target.value

    setSelectedAccount(nextSelectedAccount)

    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: activeTrTypeFilter,
        transactionsEventFilter: activeTrEventFilter,
        transactionsAccountFilter: nextSelectedAccount === 'all' ? undefined : nextSelectedAccount,
        transactionsCategoryFilter: activeCategoryFilter,
        transactionsDescriptionFilter: activeDescriptionFilter,
        transactionsFromDate: activeFromDateFilter,
        transactionsToDate: activeToDateFilter,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      })

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch {
      setDbError('Nu s-a putut aplica filtrul pe Accounts.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

  const handleCategoryFilterChange = async (event: ChangeEvent<HTMLSelectElement>) => {
    const nextSelectedCategory = event.target.value

    setSelectedCategory(nextSelectedCategory)

    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: activeTrTypeFilter,
        transactionsEventFilter: activeTrEventFilter,
        transactionsAccountFilter: activeAccountFilter,
        transactionsCategoryFilter: nextSelectedCategory === 'all' ? undefined : nextSelectedCategory,
        transactionsDescriptionFilter: activeDescriptionFilter,
        transactionsFromDate: activeFromDateFilter,
        transactionsToDate: activeToDateFilter,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      })

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch {
      setDbError('Nu s-a putut aplica filtrul pe Categories.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

  const applyDescriptionFilter = async () => {
    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    const nextFilter = descriptionFilterInput.trim()
    setAppliedDescriptionFilter(nextFilter)
    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: activeTrTypeFilter,
        transactionsEventFilter: activeTrEventFilter,
        transactionsAccountFilter: activeAccountFilter,
        transactionsCategoryFilter: activeCategoryFilter,
        transactionsDescriptionFilter: nextFilter.length > 0 ? nextFilter : undefined,
        transactionsFromDate: activeFromDateFilter,
        transactionsToDate: activeToDateFilter,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      })

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch {
      setDbError('Nu s-a putut aplica filtrul text pe trDescription.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

  const clearDescriptionFilter = async () => {
    setDescriptionFilterInput('')
    setAppliedDescriptionFilter('')

    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: activeTrTypeFilter,
        transactionsEventFilter: activeTrEventFilter,
        transactionsAccountFilter: activeAccountFilter,
        transactionsCategoryFilter: activeCategoryFilter,
        transactionsDescriptionFilter: undefined,
        transactionsFromDate: activeFromDateFilter,
        transactionsToDate: activeToDateFilter,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      })

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch {
      setDbError('Nu s-a putut reseta filtrul text pe trDescription.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

  const applyDateRangeFilter = async (
    fromDateValue = fromDateInput,
    toDateValue = toDateInput,
    keepPeriodMode = false,
  ) => {
    if (transactionsPeriodDateTimerRef.current !== null) {
      clearTimeout(transactionsPeriodDateTimerRef.current)
      transactionsPeriodDateTimerRef.current = null
    }
    pendingTransactionsPeriodDateRef.current = null
    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    const nextFromDate = fromDateValue.trim()
    const nextToDate = toDateValue.trim()

    if (nextToDate && nextFromDate > nextToDate) {
      setDbError('Data From trebuie sa fie mai mica sau egala cu data To.')
      return
    }

    setFromDateInput(nextFromDate)
    setToDateInput(nextToDate)
    if (!keepPeriodMode) setTransactionsPeriodMode(null)
    setAppliedFromDate(nextFromDate)
    setAppliedToDate(nextToDate)
    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: activeTrTypeFilter,
        transactionsEventFilter: activeTrEventFilter,
        transactionsAccountFilter: activeAccountFilter,
        transactionsCategoryFilter: activeCategoryFilter,
        transactionsDescriptionFilter: activeDescriptionFilter,
        transactionsFromDate: nextFromDate || undefined,
        transactionsToDate: nextToDate || undefined,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      })

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch {
      setDbError('Nu s-a putut aplica filtrul de date.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

  const clearDateRangeFilter = async () => {
    if (transactionsPeriodDateTimerRef.current !== null) {
      clearTimeout(transactionsPeriodDateTimerRef.current)
      transactionsPeriodDateTimerRef.current = null
    }
    pendingTransactionsPeriodDateRef.current = null
    setTransactionsPeriodMode(null)
    setFromDateInput('')
    setToDateInput('')
    setAppliedFromDate('')
    setAppliedToDate('')

    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: activeTrTypeFilter,
        transactionsEventFilter: activeTrEventFilter,
        transactionsAccountFilter: activeAccountFilter,
        transactionsCategoryFilter: activeCategoryFilter,
        transactionsDescriptionFilter: activeDescriptionFilter,
        transactionsFromDate: undefined,
        transactionsToDate: undefined,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      })

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch {
      setDbError('Nu s-a putut reseta filtrul de date.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

  const applyTransactionsPeriodRange = (
    cursor: { year: number; month: number; day: number },
    mode: 'day' | 'month' | 'year',
  ) => {
    const from = getLocalDateInputValueFromDate(
      mode === 'year' ? new Date(cursor.year, 0, 1)
        : mode === 'month' ? new Date(cursor.year, cursor.month, 1)
          : new Date(cursor.year, cursor.month, cursor.day),
    )
    const to = getLocalDateInputValueFromDate(
      mode === 'year' ? new Date(cursor.year, 11, 31)
        : mode === 'month' ? new Date(cursor.year, cursor.month + 1, 0)
          : new Date(cursor.year, cursor.month, cursor.day),
    )
    setTransactionsPeriodCursor(cursor)
    void applyDateRangeFilter(from, to, true)
  }

  const applyTransactionsPeriodForDate = (value: string) => {
    const [year, month, day] = value.split('-').map(Number)
    if (!year || !month || !day || !transactionsPeriodMode) return
    const cursor = { year, month: month - 1, day }
    setTransactionsPeriodCursor(cursor)
    pendingTransactionsPeriodDateRef.current = null
    applyTransactionsPeriodRange(cursor, transactionsPeriodMode)
  }

  const clearTransactionsPeriodDateTimer = () => {
    if (transactionsPeriodDateTimerRef.current !== null) {
      clearTimeout(transactionsPeriodDateTimerRef.current)
      transactionsPeriodDateTimerRef.current = null
    }
  }

  const synchronizeDateRange = (from: string, to: string) => {
    clearTransactionsPeriodDateTimer()
    pendingTransactionsPeriodDateRef.current = null
    setFromDateInput(from)
    setToDateInput(to)
    setAppliedFromDate(from)
    setAppliedToDate(to)
    const mode = getPeriodModeForDateRange(from, to)
    setTransactionsPeriodMode(mode === 'day' ? null : mode)
    setTransactionsPeriodCursor(getPeriodCursorForDateRange(from))
    const requestId = ++transactionsRefreshId.current
    setTransactionsRefresh({ id: requestId, firstPage: true })
  }

  const commitPendingTransactionsPeriodDate = () => {
    clearTransactionsPeriodDateTimer()
    if (pendingTransactionsPeriodDateRef.current) {
      applyTransactionsPeriodForDate(pendingTransactionsPeriodDateRef.current)
    }
  }

  const handleTransactionsFromDateChange = (value: string) => {
    setFromDateInput(value)
    clearTransactionsPeriodDateTimer()
    pendingTransactionsPeriodDateRef.current = null
    if (transactionsPeriodMode && value) {
      pendingTransactionsPeriodDateRef.current = value
      transactionsPeriodDateTimerRef.current = setTimeout(() => {
        if (pendingTransactionsPeriodDateRef.current === value) applyTransactionsPeriodForDate(value)
      }, 150)
      return
    }
    if (!value) {
      setTransactionsPeriodMode(null)
      return
    }
    const [year, month, day] = value.split('-').map(Number)
    if (year && month && day) setTransactionsPeriodCursor({ year, month: month - 1, day })
  }

  const toggleTransactionsPeriodMode = (mode: 'day' | 'month' | 'year') => {
    clearTransactionsPeriodDateTimer()
    pendingTransactionsPeriodDateRef.current = null
    if (transactionsPeriodMode === mode) {
      setTransactionsPeriodMode(null)
      return
    }
    setTransactionsPeriodMode(mode)
    const baseDate = mode === 'day' ? new Date() : (() => {
      const [y, m, d] = fromDateInput.split('-').map(Number)
      return y && m ? new Date(y, m - 1, d || 1) : new Date()
    })()
    const cursor = { year: baseDate.getFullYear(), month: baseDate.getMonth(), day: baseDate.getDate() }
    applyTransactionsPeriodRange(cursor, mode)
  }

  const shiftTransactionsPeriod = (delta: number) => {
    if (!transactionsPeriodMode) return
    const { year, month, day } = transactionsPeriodCursor
    let shifted: Date
    if (transactionsPeriodMode === 'day') {
      shifted = new Date(year, month, day + delta)
    } else {
      const targetYear = transactionsPeriodMode === 'year' ? year + delta : year
      const targetMonth = transactionsPeriodMode === 'month' ? month + delta : month
      const lastDay = new Date(targetYear, targetMonth + 1, 0).getDate()
      shifted = new Date(targetYear, targetMonth, Math.min(day, lastDay))
    }
    applyTransactionsPeriodRange({
      year: shifted.getFullYear(),
      month: shifted.getMonth(),
      day: shifted.getDate(),
    }, transactionsPeriodMode)
  }

  const applySqlSort = async (nextSortColumn: SortColumn, nextSortDirection: SortDirection) => {
    setSortColumn(nextSortColumn)
    setSortDirection(nextSortDirection)

    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: transactionsPageSize,
        transactionsTypeFilter: activeTrTypeFilter,
        transactionsEventFilter: activeTrEventFilter,
        transactionsAccountFilter: activeAccountFilter,
        transactionsCategoryFilter: activeCategoryFilter,
        transactionsDescriptionFilter: activeDescriptionFilter,
        transactionsFromDate: activeFromDateFilter,
        transactionsToDate: activeToDateFilter,
        transactionsSortColumn: nextSortColumn,
        transactionsSortDirection: nextSortDirection,
      })

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch {
      setDbError('Nu s-a putut aplica sortarea SQL.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

  const handleSortClick = (column: SortColumn) => {
    const nextSortColumn = column
    const nextSortDirection: SortDirection =
      sortColumn === column ? (sortDirection === 'asc' ? 'desc' : 'asc') : 'desc'

    void applySqlSort(nextSortColumn, nextSortDirection)
  }

  const handleSortColumnChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const nextSortColumn = event.target.value as SortColumn
    void applySqlSort(nextSortColumn, 'desc')
  }

  const handleSortDirectionToggle = () => {
    const nextSortDirection: SortDirection = sortDirection === 'asc' ? 'desc' : 'asc'
    void applySqlSort(sortColumn, nextSortDirection)
  }

  const applyTransactionsPageSize = async () => {
    const parsedValue = Number.parseInt(transactionsPageSizeInput, 10)

    if (!Number.isInteger(parsedValue) || parsedValue <= 0) {
      setDbError('Numarul de tranzactii pe pagina trebuie sa fie un numar intreg mai mare ca 0.')
      return
    }

    if (parsedValue > 500) {
      setDbError('Numarul de tranzactii pe pagina este prea mare. Foloseste maxim 500.')
      return
    }

    setTransactionsPageSize(parsedValue)

    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
        transactionsOffset: 0,
        transactionsLimit: parsedValue,
        transactionsTypeFilter: activeTrTypeFilter,
        transactionsEventFilter: activeTrEventFilter,
        transactionsAccountFilter: activeAccountFilter,
        transactionsCategoryFilter: activeCategoryFilter,
        transactionsDescriptionFilter: activeDescriptionFilter,
        transactionsFromDate: activeFromDateFilter,
        transactionsToDate: activeToDateFilter,
        transactionsSortColumn: sortColumn,
        transactionsSortDirection: sortDirection,
      })

      setDbTables(dbInfo.tableNames)
      setTransactionsColumns(dbInfo.latestTransactions?.columns ?? [])
      setTransactionsRows(dbInfo.latestTransactions?.rows ?? [])
      setTransactionsOrderedBy(dbInfo.latestTransactions?.orderedBy ?? '')
      setAvailableTrTypes(dbInfo.latestTransactions?.availableTrTypes ?? [])
      setAvailableTrEvents(dbInfo.latestTransactions?.availableTrEvents ?? [])
      setAvailableAccounts(dbInfo.latestTransactions?.availableAccounts ?? [])
      setAvailableCategories(dbInfo.latestTransactions?.availableCategories ?? [])
      setTransactionsOffset(dbInfo.latestTransactions?.offset ?? 0)
      setTransactionsTotalRows(dbInfo.latestTransactions?.totalRows ?? 0)
      setSumTrValueBase(dbInfo.latestTransactions?.sumTrValueBase ?? 0)
      setSumTrValueRef(dbInfo.latestTransactions?.sumTrValueRef ?? 0)
    } catch {
      setDbError('Nu s-a putut aplica numarul de tranzactii pe pagina.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

  const clearSettingsSearch = () => {
    setSettingsSearchInput('')
  }

  const openSettingsEdit = (entry: SettingsMenuEntry, currentType: SettingsSubmenuKey, mode: 'edit' | 'copy' = 'edit') => {
    setSettingsEditError('')
    const matches = Object.values(settingsMenuValues).flat().filter((item) => item.id === entry.id)
    if (!isRemoteSource || (mode === 'edit' && (entry.id === undefined || matches.length !== 1))) {
      setSettingsSaveError('Edit este disponibil doar pentru setari remote cu ID unic valid.')
      return
    }
    setSettingsEditDraft({ name: entry.name, description: entry.description, type: currentType, subType: entry.subType, currency: entry.currency })
    setEditingSetting({ mode, id: mode === 'edit' ? entry.id! : null, originalType: currentType, originalSubType: entry.subType, currency: entry.currency, boEnabled: entry.boEnabled })
  }

  const openMeterTariffs = (entry: SettingsMenuEntry) => {
    if (!isRemoteSource || selectedSettingsSubmenu !== 'meters' || entry.id === undefined || !Number.isSafeInteger(entry.id) || entry.id <= 0) {
      setSettingsSaveError('Tarifele sunt disponibile doar pentru meters remote cu ID valid.')
      return
    }
    setSettingsSaveError('')
    setMeterTariffsTarget(entry)
  }

  const openSettingDelete = (entry: SettingsMenuEntry) => {
    const matches = Object.values(settingsMenuValues).flat().filter((item) => item.id === entry.id)
    if (!isRemoteSource || entry.id === undefined || !Number.isSafeInteger(entry.id) || matches.length !== 1) {
      setSettingsSaveError('Delete este disponibil doar pentru setari remote cu ID unic valid.')
      return
    }
    setSettingsDeleteError('')
    setPendingSettingDelete({ id: entry.id, name: entry.name })
  }

  const confirmSettingDelete = async () => {
    if (!pendingSettingDelete || settingsSavingRef.current || isDbLoading) return
    const target = pendingSettingDelete
    const generation = dbGenerationRef.current
    settingsSavingRef.current = true
    setIsSettingsSaving(true)
    setSettingsDeleteError('')
    try {
      await deleteSetting(target.id)
      if (generation !== dbGenerationRef.current) return
      setPendingSettingDelete(null)
      setSettingsMenuValues((previousValues) => {
        const nextValues = { ...previousValues }
        for (const settingType of Object.keys(nextValues) as SettingsSubmenuKey[]) {
          nextValues[settingType] = nextValues[settingType].filter((entry) => entry.id !== target.id)
        }
        return nextValues
      })
      try {
        const refreshedSettings = await reloadRemoteSettings()
        if (generation === dbGenerationRef.current) setSettingsMenuValues(refreshedSettings)
      } catch (error) {
        if (generation === dbGenerationRef.current) {
          setSettingsSaveError(`Setarea a fost stearsa, dar lista nu s-a putut reincarca: ${toErrorMessage(error)}`)
        }
      }
    } catch (error) {
      if (generation === dbGenerationRef.current) setSettingsDeleteError(toErrorMessage(error))
    } finally {
      settingsSavingRef.current = false
      setIsSettingsSaving(false)
    }
  }

  const saveSettingsEdit = async () => {
    if (!editingSetting || settingsSavingRef.current || isDbLoading) return
    const name = settingsEditDraft.name.trim()
    if (!name) {
      setSettingsEditError('Name nu poate fi gol.')
      return
    }
    if (settingsEditDraft.type === 'meters' && !settingsEditDraft.currency.trim()) {
      setSettingsEditError('Unitatea de masura nu poate fi goala.')
      return
    }
    const idMatches = editingSetting.mode === 'edit'
      ? Object.values(settingsMenuValues).flat().filter((entry) => entry.id === editingSetting.id)
      : []
    if (editingSetting.mode === 'edit' && idMatches.length !== 1) {
      setSettingsEditError('Setarea nu mai are un ID unic valid; reincarca setarile.')
      return
    }
    const subTypeOptions = SETTINGS_SUBTYPE_OPTIONS[settingsEditDraft.type]
    const isAssetType = settingsEditDraft.type === 'fix' || settingsEditDraft.type === 'financial'
    // Assets are stored as Type = 'asset' with subType = 'fix' | 'financial'.
    const subType = isAssetType ? settingsEditDraft.type : settingsEditDraft.subType.trim()
    const originalSubType = editingSetting.mode === 'edit' ? idMatches[0].subType : editingSetting.originalSubType
    const preservingLegacySubType = settingsEditDraft.type === editingSetting.originalType && subType === originalSubType
    if (subTypeOptions && !subTypeOptions.includes(subType) && !preservingLegacySubType) {
      setSettingsEditError('Alege un subType valid pentru categoria selectata.')
      return
    }

    const generation = dbGenerationRef.current
    settingsSavingRef.current = true
    setIsSettingsSaving(true)
    setSettingsEditError('')
    try {
      const typeValues: Record<SettingsSubmenuKey, string> = {
        accounts: 'accounts',
        partner_accounts: 'partner_accounts',
        categories: 'categories',
        meters: 'meters',
        events: 'events',
        incomes: 'incomes',
        currencies: 'currencies',
        basecurrency: 'baseCurrency',
        referencecurrency: 'referenceCurrency',
        fix: 'asset',
        financial: 'asset',
        'dashboard preferences': 'Dashboard Preferences',
        'advisor preferences': 'Advisor Preferences',
        fixerio_key: 'FixerIO_Key',
      }
      const typeValue = typeValues[settingsEditDraft.type]
      const editableFields = {
        Name: name,
        Description: settingsEditDraft.description.trim(),
        Type: typeValue,
        subType,
        Currency: settingsEditDraft.currency.trim(),
      }
      if (editingSetting.mode === 'edit') {
        await updateSettingDetails(editingSetting.id!, editableFields)
      } else {
        await addSetting({
          ...editableFields,
          boEnabled: editingSetting.boEnabled ? '1' : '0',
        })
        if (generation === dbGenerationRef.current) {
          setSelectedSettingsSubmenu(settingsEditDraft.type)
          setSettingsSearchInput('')
          setEditingSetting(null)
          try {
            setSettingsMenuValues(await reloadRemoteSettings())
          } catch (error) {
            setSettingsSaveError(`Setarea a fost creata, dar lista nu s-a putut reincarca: ${toErrorMessage(error)}`)
          }
        }
        return
      }
      if (generation === dbGenerationRef.current) {
        const updatedEntry = {
          ...idMatches[0],
          name,
          description: settingsEditDraft.description.trim(),
          subType,
          currency: settingsEditDraft.currency.trim(),
        }
        setSettingsMenuValues((previousValues) => {
          const nextValues = { ...previousValues }
          for (const settingType of Object.keys(nextValues) as SettingsSubmenuKey[]) {
            nextValues[settingType] = nextValues[settingType].filter((entry) => entry.id !== editingSetting.id)
          }
          nextValues[settingsEditDraft.type] = [...nextValues[settingsEditDraft.type], updatedEntry]
            .sort((left, right) => left.name.localeCompare(right.name))
          return nextValues
        })
        setSelectedSettingsSubmenu(settingsEditDraft.type)
        setSettingsSearchInput('')
        setEditingSetting(null)
      }
    } catch (error) {
      if (generation === dbGenerationRef.current) setSettingsEditError(toErrorMessage(error))
    } finally {
      settingsSavingRef.current = false
      setIsSettingsSaving(false)
    }
  }

  const handleToggleSettingEnabled = async (submenuKey: SettingsSubmenuKey, targetEntry: SettingsMenuEntry) => {
    if (settingsSavingRef.current || isDbLoading) return
    setSettingsSaveError('')
    if (!isRemoteSource) {
      setSettingsMenuValues((previousValues) => ({
        ...previousValues,
        [submenuKey]: previousValues[submenuKey].map((entry) =>
          entry === targetEntry ? { ...entry, boEnabled: !entry.boEnabled } : entry,
        ),
      }))
      return
    }
    const id = targetEntry.id
    const matches = Object.values(settingsMenuValues).flat().filter((entry) => entry.id === id)
    if (id === undefined || matches.length !== 1) {
      setSettingsSaveError('Setarea nu are un ID unic valid; salvarea nu este posibila.')
      return
    }
    const generation = dbGenerationRef.current
    const enabled = !targetEntry.boEnabled
    settingsSavingRef.current = true
    setIsSettingsSaving(true)
    try {
      await updateSettingEnabled(id, enabled)
      if (generation === dbGenerationRef.current) {
        setSettingsMenuValues((previousValues) => ({
          ...previousValues,
          [submenuKey]: previousValues[submenuKey].map((entry) =>
            entry.id === id ? { ...entry, boEnabled: enabled } : entry,
          ),
        }))
      }
    } catch (error) {
      if (generation === dbGenerationRef.current) {
        setSettingsSaveError(`${toErrorMessage(error)} Reincarca setarile daca starea este incerta.`)
      }
    } finally {
      settingsSavingRef.current = false
      setIsSettingsSaving(false)
    }
  }

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault()
    setPasswordChangeError('')
    setPasswordChangeMessage('')
    if (newPasswordInput !== confirmPasswordInput) {
      setPasswordChangeError('Parolele noi nu coincid.')
      return
    }

    setIsPasswordChanging(true)
    try {
      const { error } = await authClient.changePassword({
        currentPassword: currentPasswordInput,
        newPassword: newPasswordInput,
        revokeOtherSessions: true,
      })
      if (error) throw new Error(error.message ?? 'Parola nu a putut fi schimbata.')
      setPasswordChangeMessage('Parola a fost schimbata. Celelalte sesiuni au fost inchise.')
      setCurrentPasswordInput('')
      setNewPasswordInput('')
      setConfirmPasswordInput('')
    } catch (error) {
      setPasswordChangeError(toErrorMessage(error))
    } finally {
      setIsPasswordChanging(false)
    }
  }

  return (
    <div className={`finance-app${activeMenu === 'tranzactii' ? ' finance-app--transactions' : ''}`} style={{ padding: '20px', fontFamily: 'Arial, sans-serif' }}>
      <div
        className='finance-app__header--sticky'
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
      >
        <h1 className='finance-title' style={{ margin: 0 }}>
          {activeMenu === 'new-note' && editingTransactionId !== null ? 'Update Note' : MENU_TITLES[activeMenu]}
        </h1>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div ref={menuContainerRef} style={{ position: 'relative' }}>
          <button
            onClick={() => {
              setIsCommandsOpen((prev) => !prev)
              setIsUserMenuOpen(false)
            }}
            aria-label='Deschide meniul de comenzi'
            style={{
              width: '40px',
              height: '40px',
              borderRadius: '8px',
              border: '1px solid #ccc',
              background: '#fff',
              cursor: 'pointer',
              fontSize: '22px',
              lineHeight: 1,
            }}
          >
            ⋮
          </button>

          {isCommandsOpen && (
            <div
              style={{
                position: 'absolute',
                top: '46px',
                right: 0,
                minWidth: '200px',
                background: '#fff',
                border: '1px solid #ddd',
                borderRadius: '8px',
                boxShadow: '0 6px 16px rgba(0, 0, 0, 0.12)',
                padding: '6px',
                display: 'grid',
                gap: '4px',
                zIndex: 10,
              }}
            >
              <button
                onClick={() => {
                  resetNoteForm()
                  setActiveMenu('new-note')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'new-note' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                New Note
              </button>

              <button
                type='button'
                onClick={() => {
                  setActiveMenu('add-bill')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'add-bill' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                Add Bill
              </button>

              <button
                onClick={() => {
                  setActiveMenu('dashboard')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'dashboard' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                Dashboard
              </button>

              <button
                onClick={() => {
                  setActiveMenu('sankey')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'sankey' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                {MENU_TITLES.sankey}
              </button>

              <button
                onClick={() => {
                  setActiveMenu('tranzactii')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'tranzactii' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                {MENU_TITLES.tranzactii}
              </button>

              <button
                onClick={() => {
                  setActiveMenu('expenses')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'expenses' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                {MENU_TITLES.expenses}
              </button>

              <button
                onClick={() => {
                  setActiveMenu('budget')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'budget' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                {MENU_TITLES.budget}
              </button>

              <button
                onClick={() => {
                  setActiveMenu('meters')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'meters' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                {MENU_TITLES.meters}
              </button>

              <button
                onClick={() => {
                  setActiveMenu('assets')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'assets' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                {MENU_TITLES.assets}
              </button>              <button
                onClick={() => {
                  setActiveMenu('setari')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'setari' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                {MENU_TITLES.setari}
              </button>

              <button
                onClick={() => {
                  setActiveMenu('history')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'history' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                {MENU_TITLES.history}
              </button>

              <button
                onClick={() => {
                  setActiveMenu('fixer-log')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'fixer-log' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                {MENU_TITLES['fixer-log']}
              </button>

              {authSession?.user && (
                <>
                  <div style={{ borderTop: '1px solid #eee', margin: '4px 0' }} />
                  <button
                    type='button'
                    aria-expanded={isUserMenuOpen}
                    onClick={() => setIsUserMenuOpen((open) => !open)}
                    style={{
                      textAlign: 'left',
                      padding: '8px 10px',
                      border: 'none',
                      borderRadius: '6px',
                      background: isUserMenuOpen ? '#e8f0ff' : 'transparent',
                      cursor: 'pointer',
                    }}
                  >
                    User {isUserMenuOpen ? '−' : '+'}
                  </button>
                  {isUserMenuOpen && (
                    <div style={{ display: 'grid', gap: '4px', paddingLeft: '8px' }}>
                      <span style={{ padding: '4px 8px', color: '#555', fontSize: '13px', overflowWrap: 'anywhere' }}>
                        {authSession.user.email}
                      </span>
                      <button
                        type='button'
                        onClick={() => {
                          setIsCommandsOpen(false)
                          setIsUserMenuOpen(false)
                          setPasswordChangeError('')
                          setPasswordChangeMessage('')
                          setCurrentPasswordInput('')
                          setNewPasswordInput('')
                          setConfirmPasswordInput('')
                          setIsPasswordDialogOpen(true)
                        }}
                        style={{ textAlign: 'left', padding: '8px 10px', border: 'none', borderRadius: '6px', background: 'transparent', cursor: 'pointer' }}
                      >
                        Schimba parola
                      </button>
                      <button
                        type='button'
                        onClick={() => {
                          setIsCommandsOpen(false)
                          setIsUserMenuOpen(false)
                          void authClient.signOut()
                        }}
                        style={{ textAlign: 'left', padding: '8px 10px', border: 'none', borderRadius: '6px', background: 'transparent', cursor: 'pointer' }}
                      >
                        Iesire
                      </button>
                    </div>
                  )}
                </>
              )}

            </div>
          )}
        </div>
        </div>
      </div>


      <section
        className='finance-panel'
      >
        {activeMenu === 'history' && (
          <div style={{ display: 'grid', gap: '12px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px', maxWidth: '800px' }}>
              <label style={{ display: 'grid', gap: '6px' }}>
                <span style={{ fontSize: '13px', color: '#555' }}>Show:</span>
                <select
                  aria-label='Show'
                  value={historyShow}
                  onChange={(event) => {
                    const show = event.target.value as 'INCOME' | 'EXPENSE' | 'ACCOUNTS'| 'PARTNER_ACCOUNTS' | 'ASSETS'
                    setHistoryShow(show)
                    setHistoryCategory(show === 'ACCOUNTS' ? HISTORY_ALL : HISTORY_TOTAL)
                  }}
                  style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
                >
                  <option value='INCOME'>Income</option>
                  <option value='EXPENSE'>Expense</option>
                  <option value='ACCOUNTS'>Accounts</option>
                    <option value='PARTNER_ACCOUNTS'>PartnerAccounts</option>
                    <option value='ASSETS'>Assets</option>
                </select>
              </label>
              <label style={{ display: 'grid', gap: '6px' }}>
                <span style={{ fontSize: '13px', color: '#555' }}>Data to plot:</span>
                <select
                  aria-label='Data to plot'
                  value={historyCategory}
                  onChange={(event) => setHistoryCategory(event.target.value)}
                  style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
                >
                  <option value=''>Select...</option>
                  <option value={historyShow === 'ACCOUNTS' ? HISTORY_ALL : HISTORY_TOTAL}>
                    {historyShow === 'ACCOUNTS' ? 'All' : 'Total'}
                  </option>
                  {(historyShow === 'INCOME'
                    ? settingsMenuValues.incomes.filter((entry) => historyShowDisabled || entry.boEnabled).filter((entry) => entry.name)
                    : historyShow === 'ACCOUNTS'
                      ? settingsMenuValues.accounts.filter((entry) => historyShowDisabled || entry.boEnabled).filter((entry) => entry.name)
                      : historyShow === 'PARTNER_ACCOUNTS'
                      ? settingsMenuValues.partner_accounts.filter((entry) => historyShowDisabled || entry.boEnabled).filter((entry) => entry.name)
                      : historyShow === 'ASSETS'
                      ? settingsMenuValues.fix.filter((entry) => historyShowDisabled || entry.boEnabled).filter((entry) => entry.name)
                      : settingsMenuValues.categories.filter((entry) => historyShowDisabled || entry.boEnabled).filter((entry) => entry.name)).map((entry) => (
                    <option key={entry.id ?? entry.name} value={entry.name}>{entry.name}</option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'grid', gap: '6px' }}>
                <span style={{ fontSize: '13px', color: '#555' }}>Period:</span>
                <select
                  aria-label='Period type'
                  value={historyPeriodType}
                  onChange={(event) => setHistoryPeriodType(event.target.value as 'monthly' | 'yearly')}
                  style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
                >
                  <option value='monthly'>Monthly</option>
                  <option value='yearly'>Yearly</option>
                </select>
              </label>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '13px', color: '#374151' }}>
              <input
                type='checkbox'
                checked={historyShowDisabled}
                onChange={(event) => setHistoryShowDisabled(event.target.checked)}
              />
              ShowDisabled
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
              <input type='date' aria-label='From date' value={historyFromInput} onChange={(event) => {
                  setHistoryFromInput(event.target.value)
                  setHistoryYearMode(false)
                  setHistoryDateError('')
                  const year = Number(event.target.value.split('-')[0])
                  if (year) setHistoryYear(year)
                }} style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }} />
              <label htmlFor='history-to-date-filter'>To:</label>
              <input id='history-to-date-filter' type='date' aria-label='To date' value={historyToInput} onChange={(event) => {
                  setHistoryToInput(event.target.value)
                  setHistoryYearMode(false)
                  setHistoryDateError('')
                }} style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc' }} />
              <button type='button' onClick={applyHistoryDateRange} disabled={historyLoading} style={{ padding: '8px 12px' }}>Apply</button>
              <button
                type='button'
                onClick={resetHistoryDateRange}
                disabled={historyLoading || (!historyFromInput && !historyToInput && !historyFromApplied && !historyToApplied)}
                style={{ padding: '8px 12px' }}
              >
                Reset
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type='button'
                onClick={() => shiftHistoryYear(-1)}
                disabled={!historyYearMode || historyLoading}
                style={{ padding: '8px 12px' }}
              >
                Prev
              </button>
              <button
                type='button'
                aria-pressed={historyYearMode}
                onClick={toggleHistoryYear}
                disabled={historyLoading}
                style={{ padding: '8px 12px', border: '1px solid #9bbcf5', borderRadius: '6px', background: historyYearMode ? '#dceafe' : '#fff' }}
              >
                Year
              </button>
              <button type='button' onClick={() => shiftHistoryYear(1)} disabled={!historyYearMode || historyLoading} style={{ padding: '8px 12px' }}>Next</button>
            </div>
            {historyDateError && <p role='alert' style={{ margin: 0, color: '#b42318' }}>{historyDateError}</p>}
            {historyLoading && <p style={{ margin: 0, color: '#666' }}>Loading history...</p>}
            {historyError && <p role='alert' style={{ margin: 0, color: '#b42318' }}>{historyError}</p>}
            {(historyItems.length > 0 || historyOpeningItems.length > 0) && (
              <HistoryBarChart
                items={historyItems}
                openingItems={historyOpeningItems}
                periodType={historyPeriodType}
                currencies={currencies}
                fromDate={historyFromApplied}
                toDate={historyToApplied}
                show={historyShow}
                onBarClick={(from, to) => {
                  const isAccounts = historyShow === 'ACCOUNTS'
                  const transactionType = historyShow === 'PARTNER_ACCOUNTS' || historyShow === 'ASSETS' ? 'all' : isAccounts ? 'all' : historyShow
                  void openTransactionsFromExpenses(
                    transactionType,
                    isAccounts || historyCategory === HISTORY_TOTAL ? 'all' : historyCategory,
                    from,
                    to,
                    '',
                    isAccounts && historyCategory !== HISTORY_ALL ? historyCategory : 'all',
                  )
                }}
              />
            )}
            {!historyLoading && historyCategory && historyItems.length === 0 && historyOpeningItems.length === 0 && !historyError && (
              <p style={{ margin: 0, color: '#666' }}>No transactions found for this selection.</p>
            )}
          </div>
        )}

        {activeMenu === 'fixer-log' && <FixerLogView />}
        {activeMenu === 'add-bill' && <AddBill />}
        {activeMenu === 'new-note' && (
          <div className='new-note-form' style={{ display: 'grid', gap: '16px', maxWidth: '480px' }}>
            <label style={{ display: 'grid', gap: '6px' }}>
              <select
                aria-label='Type'
                value={newNoteType}
                onChange={(event) => {
                  const nextType = NEW_NOTE_TYPES.find((type) => type.value === event.target.value)
                  setNewNoteType(event.target.value)
                  setNewNoteSetting('')
                  setNewNoteCurrency(nextType?.settingsKey === 'meters'
                    ? ''
                    : nextType && !['accounts', 'partner_accounts', 'incomes', 'fix'].includes(nextType.settingsKey) ? referenceCurrency : '')
                  setNewNoteAccount('')
                  setNewNoteAccountValue('0')
                  setNewNoteAccountCurrency('')
                }}
                style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
              >
                <option value=''>Select type...</option>
                {NEW_NOTE_TYPES.map((type) => (
                  <option key={type.value} value={type.value}>{type.label}</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', alignItems: 'center', gap: '10px' }}>
              <span style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>On ...</span>
              <input
                aria-label='Date'
                type='date'
                value={newNoteDate}
                onChange={(event) => setNewNoteDate(event.target.value)}
                style={{ boxSizing: 'border-box', width: '100%', minWidth: 0, minHeight: '42px', padding: '8px 10px' }}
              />
            </label>
            {selectedNewNoteType && (
              <>
                <div
                  style={{
                    padding: '12px',
                    borderRadius: '8px',
                    background: selectedNewNoteType.background,
                    color: '#454545',
                    fontWeight: 600,
                    textAlign: 'left',
                  }}
                >
                  {selectedNewNoteType.phrase} ...
                </div>
                <label style={{ display: 'grid', gap: '6px' }}>
                  <select
                    aria-label='Select an option'
                    value={newNoteSetting}
                    onChange={(event) => {
                      const nextSetting = newNoteSettingOptions.find((entry) => String(entry.id) === event.target.value)
                      setNewNoteSetting(event.target.value)
                      if (usesSettingCurrency) {
                        setNewNoteCurrency(selectedNewNoteType?.settingsKey === 'meters'
                          ? nextSetting?.currency.trim() ?? ''
                          : nextSetting?.currency.trim().toUpperCase() ?? '')
                      }
                    }}
                    style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
                  >
                    <option value=''>
                      {newNoteSettingOptions.length > 0 ? 'Select...' : 'No enabled settings available'}
                    </option>
                    {newNoteSetting && !newNoteSettingOptions.some((entry) => String(entry.id) === newNoteSetting) && (
                      <option value={newNoteSetting} disabled>{selectedNewNoteSetting?.name ?? newNoteSetting}</option>
                    )}
                    {newNoteSettingOptions.map((entry) => (
                      <option key={entry.id} value={String(entry.id)}>{entry.name}</option>
                    ))}
                  </select>
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(100px, 0.7fr)', gap: '10px' }}>
                  <label style={{ display: 'grid', gap: '6px' }}>
                    <NoteAmountInput
                      label={isMeterIndex ? 'Meter index' : 'Note value'}
                      value={newNoteValue}
                      onChange={(event) => setNewNoteValue(event.target.value)}
                    />
                  </label>
                  {isMeterIndex ? (
                    <div aria-label='Meter unit' style={{ display: 'flex', alignItems: 'center', padding: '8px 10px', color: '#555' }}>
                      {selectedNewNoteSetting?.currency || newNoteCurrency || 'Unit'}
                    </div>
                  ) : (
                    <label style={{ display: 'grid', gap: '6px' }}>
                      <select
                        aria-label='Note currency'
                        value={newNoteCurrency || (!usesSettingCurrency ? referenceCurrency : '')}
                        onChange={(event) => setNewNoteCurrency(event.target.value)}
                        style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
                      >
                        <option value=''>Select...</option>
                        {newNoteCurrencyOptions.map((currency) => (
                          <option key={currency} value={currency}>{currency}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                {!isMeterIndex && (
                  <CurrencyConversionPreview
                    amount={newNoteValue}
                    storedValues={storedConversionValues(storedDestination)}
                    day={conversionDate}
                    fixerKey={fixerKey}
                    transactionCurrencies={transactionCurrencies}
                    ready={ratesReady}
                    currency={effectiveNoteCurrency}
                    base={currencyLabel(settingsMenuValues.basecurrency, '')}
                    reference={currencyLabel(settingsMenuValues.referencecurrency, '')}
                    source={isRemoteSource ? 'remote' : selectedDbFile}
                    cache={rateCacheRef}
                    generation={dbGeneration}
                    generationRef={dbGenerationRef}
                  />
                )}
                {!isBudgetNoteType(selectedNewNoteType.value) && selectedNewNoteType.value !== 'ASSET_ADJ' && selectedNewNoteType.value !== 'METER_INDEX' && (
                  <>
                    <div
                      style={{
                        padding: '12px',
                        borderRadius: '8px',
                        background: selectedNewNoteType.background,
                        color: '#454545',
                        fontWeight: 600,
                        textAlign: 'left',
                      }}
                    >
                      My account ...
                    </div>
                    <label style={{ display: 'grid', gap: '6px' }}>
                      <select
                        aria-label='My account'
                        value={newNoteAccount}
                        onChange={(event) => {
                          const account = newNoteAccountOptions.find((entry) => String(entry.id) === event.target.value)
                          setNewNoteAccount(event.target.value)
                          setNewNoteAccountCurrency(account?.currency.trim().toUpperCase() ?? '')
                        }}
                        style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
                      >
                        <option value=''>
                          {newNoteAccountOptions.length > 0 ? 'Select...' : 'No enabled accounts available'}
                        </option>
                        {newNoteAccount && !newNoteAccountOptions.some((entry) => String(entry.id) === newNoteAccount) && (
                          <option value={newNoteAccount} disabled>{selectedNewNoteAccount?.name ?? newNoteAccount}</option>
                        )}
                        {newNoteAccountOptions.map((entry) => (
                          <option key={entry.id} value={String(entry.id)}>{entry.name}</option>
                        ))}
                      </select>
                    </label>
                    <div style={{ fontSize: '13px', textAlign: 'left' }}>
                      {['INCOME', 'RECEIVED_FROM', 'LOAN'].includes(selectedNewNoteType.value)
                        ? 'has been credited (received) the amount:'
                        : 'has been debited (paid) the amount:'}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(100px, 0.7fr)', gap: '10px' }}>
                      <label style={{ display: 'grid', gap: '6px' }}>
                        <NoteAmountInput
                          label='My account value'
                          value={newNoteAccountValue}
                          onChange={(event) => {
                            accountValueEditRef.current += 1
                            setConversionError('')
                            setNewNoteAccountValue(event.target.value)
                          }}
                        />
                      </label>
                      <label style={{ display: 'grid', gap: '6px' }}>
                        <select
                          aria-label='My account currency'
                          value={newNoteAccountCurrency}
                          onChange={(event) => setNewNoteAccountCurrency(event.target.value)}
                          style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
                        >
                          <option value=''>Select...</option>
                          {newNoteCurrencyOptions.map((currency) => (
                            <option key={currency} value={currency}>{currency}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <CurrencyConversionPreview
                      amount={newNoteAccountValue}
                      storedValues={storedConversionValues(storedSource)}
                      day={conversionDate}
                      fixerKey={fixerKey}
                      transactionCurrencies={transactionCurrencies}
                      ready={ratesReady}
                      currency={newNoteAccountCurrency}
                      showRates
                      base={currencyLabel(settingsMenuValues.basecurrency, '')}
                      reference={currencyLabel(settingsMenuValues.referencecurrency, '')}
                      source={isRemoteSource ? 'remote' : selectedDbFile}
                      cache={rateCacheRef}
                      generation={dbGeneration}
                      generationRef={dbGenerationRef}
                    />
                    {conversionLoading && <div role='status' style={{ fontSize: '13px', textAlign: 'left' }}>Se incarca cursul valutar...</div>}
                    {conversionError && (
                      <div role='alert' style={{ fontSize: '13px', textAlign: 'left', color: '#b42318' }}>
                        {conversionError}{' '}
                        <button type='button' onClick={() => setConversionRetry((value) => value + 1)}>Reincearca</button>
                      </div>
                    )}
                  </>
                )}
                <div
                  style={{
                    padding: '12px',
                    borderRadius: '8px',
                    background: selectedNewNoteType.background,
                    color: '#454545',
                    fontWeight: 600,
                    textAlign: 'left',
                  }}
                >
                  Representing ...
                </div>
                <textarea
                  aria-label='Note description'
                  rows={2}
                  value={newNoteDescription}
                  onChange={(event) => setNewNoteDescription(event.target.value)}
                  style={{ boxSizing: 'border-box', width: '100%', padding: '8px 10px', resize: 'vertical' }}
                />
                {!isMeterIndex && !isAssetAdjustment && (
                  <>
                    <div style={{ fontSize: '13px', textAlign: 'left' }}>on the occasion of</div>
                    <select
                      aria-label='Event'
                      value={newNoteEvent}
                      onChange={(event) => setNewNoteEvent(event.target.value)}
                      style={{ boxSizing: 'border-box', width: '100%', minHeight: '42px', padding: '8px 10px' }}
                    >
                      <option value=''>No event</option>
                      {newNoteEvent && !newNoteEventOptions.some((entry) => String(entry.id) === newNoteEvent) && (
                        <option value={newNoteEvent} disabled>{settingsMenuValues.events.find((entry) => String(entry.id) === newNoteEvent)?.name ?? newNoteEvent}</option>
                      )}
                      {newNoteEventOptions.map((entry) => (
                        <option key={entry.id} value={String(entry.id)}>{entry.name}</option>
                      ))}
                    </select>
                  </>
                )}
                    <button
                      type='button'
                      className='new-note-create'
                      disabled={isNoteSaving}
                      onClick={() => void createNote()}
                      style={{
                        minHeight: '42px',
                        padding: '8px 16px',
                        border: '1px solid #ccc',
                        borderRadius: '6px',
                        background: '#fff',
                        cursor: 'pointer',
                      }}
                    >
                      {editingTransactionId !== null ? (isNoteSaving ? 'Updating...' : 'Update') : isNoteSaving ? 'Creating...' : 'Create'}
                    </button>
                    {noteMessage?.kind === 'error' && (
                      <div role='alert' style={{ fontSize: '13px', textAlign: 'left', color: '#b42318' }}>
                        {noteMessage.text}
                      </div>
                    )}
                    {noteMessage?.kind === 'ok' && (
                      <div
                        role='dialog'
                        aria-modal='true'
                        style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'grid', placeItems: 'center', zIndex: 1000, padding: '16px' }}
                      >
                        <div style={{ background: '#fff', color: '#111', borderRadius: '8px', padding: '20px', maxWidth: '320px', width: '100%', display: 'grid', gap: '16px', textAlign: 'center' }}>
                          <div>{noteMessage.text}</div>
                          <button type='button' autoFocus onClick={closeNotePopup} style={{ minHeight: '42px' }}>OK</button>
                        </div>
                      </div>
                    )}
              </>
            )}
          </div>
        )}
        {activeMenu === 'dashboard' && (
          <div style={{ display: 'grid', gap: '24px' }}>
            <div className='monthly-widget' style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <strong>Quick Shortcuts</strong>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <a
                  href='newnote?type=income'
                  onClick={(e) => {
                    e.preventDefault()
                    window.history.pushState({}, '', 'newnote?type=income')
                    resetNoteForm()
                    setNewNoteType('INCOME')
                    setActiveMenu('new-note')
                  }}
                  style={{ padding: '8px 14px', borderRadius: '6px', background: '#9bd6a9', color: '#111', textDecoration: 'none', fontWeight: 600, fontSize: '13px' }}
                >
                  New Income
                </a>
                <a
                  href='newnote?type=expense'
                  onClick={(e) => {
                    e.preventDefault()
                    window.history.pushState({}, '', 'newnote?type=expense')
                    resetNoteForm()
                    setNewNoteType('EXPENSE')
                    setActiveMenu('new-note')
                  }}
                  style={{ padding: '8px 14px', borderRadius: '6px', background: '#f3a5a5', color: '#111', textDecoration: 'none', fontWeight: 600, fontSize: '13px' }}
                >
                  New Expense
                </a>
                <a
                  href='newnote?type=budget_expense'
                  onClick={(e) => {
                    e.preventDefault()
                    window.history.pushState({}, '', 'newnote?type=budget_expense')
                    resetNoteForm()
                    setNewNoteType('BUDGET_EXPENSE')
                    setActiveMenu('new-note')
                  }}
                  style={{ padding: '8px 14px', borderRadius: '6px', background: '#a3c4f2', color: '#111', textDecoration: 'none', fontWeight: 600, fontSize: '13px' }}
                >
                  New Budget Expense
                </a>
                <a
                  href='newnote?type=budget_income'
                  onClick={(e) => {
                    e.preventDefault()
                    window.history.pushState({}, '', 'newnote?type=budget_income')
                    resetNoteForm()
                    setNewNoteType('BUDGET_INCOME')
                    setActiveMenu('new-note')
                  }}
                  style={{ padding: '8px 14px', borderRadius: '6px', background: '#9bd6a9', color: '#111', textDecoration: 'none', fontWeight: 600, fontSize: '13px' }}
                >
                  New Budget Income
                </a>
              </div>
            </div>
            <PeriodTotalsWidget title='Monthly' unit='month' isRemote={isRemoteSource} includeAssetExpenses={dashboardIncludeAssetExpenses} currencies={currencies} />
            <PeriodTotalsWidget title='Yearly' unit='year' isRemote={isRemoteSource} includeAssetExpenses={dashboardIncludeAssetExpenses} currencies={currencies} />
            <AccountsWidget
              isRemote={isRemoteSource}
              accountNames={settingsMenuValues.accounts.filter((entry) => entry.boEnabled && entry.name).map((entry) => entry.name)}
              currencies={currencies}
            />
            <LatestCurrenciesWidget isRemote={isRemoteSource} file={selectedDbFile} generation={dbGeneration} />
            <div className='app-version'>
              v{__APP_VERSION__} · Build {BUILD_DATE_FORMATTER.format(APP_BUILD_DATE)} · Commit {__GIT_COMMIT__}{__GIT_DIRTY__ ? ' *' : ''}
            </div>
          </div>
        )}
        {activeMenu === 'expenses' && (
          <ExpensesWidget
            isRemote={isRemoteSource}
            file={selectedDbFile}
            generation={dbGeneration}
            includeAssetExpenses={dashboardIncludeAssetExpenses}
            eventNames={[...new Set([
              ...availableTrEvents,
              ...settingsMenuValues.events.filter((entry) => entry.boEnabled && entry.name).map((entry) => entry.name),
            ])].sort((a, b) => a.localeCompare(b))}
            currencies={currencies}
            fromDate={appliedFromDate}
            toDate={appliedToDate}
            onDateRangeChange={synchronizeDateRange}
            onBarClick={(type, category, fromDate, toDate, eventName) => {
              void openTransactionsFromExpenses(type, category, fromDate, toDate, eventName)
            }}
          />
        )}
        {activeMenu === 'budget' && (
          <BudgetWidget
            isRemote={isRemoteSource}
            file={selectedDbFile}
            generation={dbGeneration}
            includeAssetExpenses={dashboardIncludeAssetExpenses}
            currencies={currencies}
            onCategoryClick={(category, fromDate, toDate) => {
              void openTransactionsFromExpenses('all', category, fromDate, toDate, '')
            }}
            onCreateBudget={(type) => {
              resetNoteForm()
              setNewNoteType(type)
              setNewNoteDate(getLocalDateInputValue())
              setActiveMenu('new-note')
              setIsCommandsOpen(false)
            }}
          />
        )}
        {activeMenu === 'meters' && (
          <MetersWidget
            isRemote={isRemoteSource}
            meters={settingsMenuValues.meters}
            fromDate={appliedFromDate}
            toDate={appliedToDate}
            onDateRangeChange={synchronizeDateRange}
          />
        )}
        {activeMenu === 'assets' && (
          <AssetsWidget
            isRemote={isRemoteSource}
            currencies={currencies}
            fixerKey={fixerKey}
            accounts={settingsMenuValues.accounts}
            assets={[...settingsMenuValues.fix, ...settingsMenuValues.financial]}
            partners={settingsMenuValues.partner_accounts}
            generation={dbGeneration}
          />
        )}        {activeMenu === 'sankey' && (
          <SankeyWidget
            isRemote={isRemoteSource}
            includeAssetExpenses={dashboardIncludeAssetExpenses}
            currencies={currencies}
            fromDate={appliedFromDate}
            toDate={appliedToDate}
            onDateRangeChange={synchronizeDateRange}
          />
        )}
        {activeMenu === 'comenzi' && (
          <div style={{ display: 'grid', gap: '12px' }}>
            <p style={{ margin: 0 }}>Comanda: incearca o baza de date SQLite din local.</p>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <button
                onClick={() => void connectToDbApi()}
                disabled={isDbLoading || !DB_API_URL}
                style={{
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid #ccc',
                  background: isDbLoading ? '#f2f2f2' : '#fff',
                  color: '#111',
                  cursor: isDbLoading ? 'not-allowed' : 'pointer',
                }}
              >
                {isDbLoading ? 'Incarcare...' : isRemoteSource ? 'Reincarca din API' : 'Conecteaza la API'}
              </button>
              <span style={{ color: '#666', wordBreak: 'break-all' }}>{DB_API_URL || 'VITE_DB_API_URL nu este setat.'}</span>
            </div>

            <div>
              <input
                ref={sqliteInputRef}
                type='file'
                onChange={handleSqliteFileChange}
                style={{ display: 'none' }}
              />

              <button
                onClick={() => sqliteInputRef.current?.click()}
                disabled={isDbLoading}
                style={{
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid #ccc',
                  background: isDbLoading ? '#f2f2f2' : '#fff',
                  cursor: isDbLoading ? 'not-allowed' : 'pointer',
                }}
              >
                {isDbLoading ? 'Incarcare...' : 'Incarca baza SQLite locala'}
              </button>
            </div>

            <p style={{ margin: 0, color: '#444' }}>{dbInfoMessage}</p>

            <p style={{ margin: 0, color: '#666' }}>
              Selectorul este permisiv ca sa mearga pe toate browserele; validarea SQLite se face dupa selectare.
            </p>

            {dbFileName && (
              <p style={{ margin: 0, color: '#666' }}>
                Fisier selectat: <strong>{dbFileName}</strong>
              </p>
            )}

            {dbError && (
              <p style={{ margin: 0, color: '#b00020' }}>
                {dbError}
              </p>
            )}

            {dbTables.length > 0 && (
              <div>
                <p style={{ margin: '0 0 8px 0' }}>Tabele detectate:</p>
                <ul style={{ margin: 0, paddingLeft: '18px' }}>
                  {dbTables.map((tableName) => (
                    <li key={tableName}>{tableName}</li>
                  ))}
                </ul>
              </div>
            )}

            {hasTransactionsTable && (
              <button
                onClick={() => setActiveMenu('tranzactii')}
                style={{
                  width: 'fit-content',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid #ccc',
                  background: '#fff',
                  cursor: 'pointer',
                }}
              >
                Vezi ultimele 10 tranzactii
              </button>
            )}
          </div>
        )}
        {activeMenu === 'tranzactii' && (
          <div style={{ display: 'grid', gap: '12px' }}>
            <section className='transactions-card'>
              <button
                type='button'
                className='finance-collapsible-heading'
                aria-expanded={!isTransactionsFiltersCollapsed}
                aria-controls='transactions-filters-content'
                onClick={() => setIsTransactionsFiltersCollapsed((collapsed) => !collapsed)}
              >
                <strong className='finance-collapsible-heading__title'>Filters</strong>
                <span aria-hidden='true'>{isTransactionsFiltersCollapsed ? '+' : '−'}</span>
              </button>
              <div
                id='transactions-filters-content'
                className='finance-collapsible-content'
                hidden={isTransactionsFiltersCollapsed}
              >
            {dbError && (
              <p role='alert' style={{ margin: 0, color: '#b42318' }}>
                {dbError}{' '}
                {transactionsRefresh && (
                  <button type='button' disabled={isTransactionsLoading} onClick={() => {
                    const id = ++transactionsRefreshId.current
                    setTransactionsRefresh((pending) => pending ? { ...pending, id } : null)
                  }}>Reincearca</button>
                )}
              </p>
            )}

            {!dbFileName && (
              <p style={{ margin: 0, color: '#666' }}>
                Incarca mai intai o baza SQLite din meniul Comenzi.
              </p>
            )}


            {dbFileName && !hasTransactionsTable && (
              <p style={{ margin: 0, color: '#b00020' }}>
                Tabelul <strong>transactions</strong> nu exista in baza selectata.
              </p>
            )}


            {dbFileName && hasTransactionsTable && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <label htmlFor='sort-column-select'>Sort:</label>
                <select
                  id='sort-column-select'
                  value={sortColumn}
                  onChange={handleSortColumnChange}
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: isTransactionsLoading ? '#f2f2f2' : '#fff',
                    cursor: isTransactionsLoading ? 'not-allowed' : 'pointer',
                    color: '#111',
                    WebkitTextFillColor: '#111',
                    colorScheme: 'light',
                  }}
                >
                  <option value='date'>Date</option>
                  <option value='value'>Value</option>
                </select>

                <button
                  onClick={handleSortDirectionToggle}
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: isTransactionsLoading ? '#f2f2f2' : '#fff',
                    cursor: isTransactionsLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  {sortDirection === 'asc' ? 'Asc ↑' : 'Desc ↓'}
                </button>
              </div>
            )}

            {dbFileName && hasTransactionsTable && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <label htmlFor='tr-type-filter'>Filtru trType:</label>
                <select
                  id='tr-type-filter'
                  value={selectedTrType}
                  onChange={handleTrTypeFilterChange}
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: isTransactionsLoading ? '#f2f2f2' : '#fff',
                    cursor: isTransactionsLoading ? 'not-allowed' : 'pointer',
                    color: '#111',
                    WebkitTextFillColor: '#111',
                    colorScheme: 'light',
                  }}
                >
                  <option value='all'>Toate</option>
                  {[...new Set([...availableTrTypes, 'ASSET_ADJ'])].map((typeValue) => (
                    <option key={typeValue} value={typeValue}>
                      {typeValue}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {dbFileName && hasTransactionsTable && availableTrEvents.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <label htmlFor='tr-event-filter'>Filtru trEvent:</label>
                <select
                  id='tr-event-filter'
                  value={selectedTrEvent}
                  onChange={handleTrEventFilterChange}
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: isTransactionsLoading ? '#f2f2f2' : '#fff',
                    cursor: isTransactionsLoading ? 'not-allowed' : 'pointer',
                    color: '#111',
                    WebkitTextFillColor: '#111',
                    colorScheme: 'light',
                  }}
                >
                  <option value='all'>Toate</option>
                  {availableTrEvents.map((eventValue) => (
                    <option key={eventValue} value={eventValue}>
                      {eventValue}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {dbFileName && hasTransactionsTable && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <label htmlFor='account-filter'>Accounts:</label>
                <select
                  id='account-filter'
                  value={selectedAccount}
                  onChange={handleAccountFilterChange}
                  disabled={isTransactionsLoading || availableAccounts.length === 0}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: isTransactionsLoading || availableAccounts.length === 0 ? '#f2f2f2' : '#fff',
                    cursor: isTransactionsLoading || availableAccounts.length === 0 ? 'not-allowed' : 'pointer',
                    color: '#111',
                    WebkitTextFillColor: '#111',
                    colorScheme: 'light',
                  }}
                >
                  <option value='all'>Toate</option>
                  {availableAccounts.map((accountValue) => (
                    <option key={accountValue} value={accountValue}>
                      {accountValue}
                    </option>
                  ))}
                </select>
                {availableAccounts.length === 0 && (
                  <span style={{ color: '#666' }}>Nu exista entries in Settings cu Type = "accounts".</span>
                )}
              </div>
            )}

            {dbFileName && hasTransactionsTable && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <label htmlFor='category-filter'>Categories:</label>
                <select
                  id='category-filter'
                  value={selectedCategory}
                  onChange={handleCategoryFilterChange}
                  disabled={isTransactionsLoading || availableCategories.length === 0}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: isTransactionsLoading || availableCategories.length === 0 ? '#f2f2f2' : '#fff',
                    cursor: isTransactionsLoading || availableCategories.length === 0 ? 'not-allowed' : 'pointer',
                    color: '#111',
                    WebkitTextFillColor: '#111',
                    colorScheme: 'light',
                  }}
                >
                  <option value='all'>Toate</option>
                  {availableCategories.map((categoryValue) => (
                    <option key={categoryValue} value={categoryValue}>
                      {categoryValue}
                    </option>
                  ))}
                </select>
                {availableCategories.length === 0 && (
                  <span style={{ color: '#666' }}>Nu exista entries in Settings cu Type = "categories".</span>
                )}
              </div>
            )}

            {dbFileName && hasTransactionsTable && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <label htmlFor='description-filter'>Search:</label>
                <input
                  id='description-filter'
                  type='text'
                  value={descriptionFilterInput}
                  onChange={(event) => setDescriptionFilterInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      void applyDescriptionFilter()
                    }
                  }}
                  placeholder='ex: SC'
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    minWidth: '220px',
                  }}
                />
                <button
                  onClick={() => void applyDescriptionFilter()}
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: isTransactionsLoading ? '#f2f2f2' : '#fff',
                    cursor: isTransactionsLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  Cauta
                </button>
                <button
                  onClick={() => void clearDescriptionFilter()}
                  disabled={isTransactionsLoading || (!appliedDescriptionFilter && !descriptionFilterInput)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background:
                      isTransactionsLoading || (!appliedDescriptionFilter && !descriptionFilterInput)
                        ? '#f2f2f2'
                        : '#fff',
                    cursor:
                      isTransactionsLoading || (!appliedDescriptionFilter && !descriptionFilterInput)
                        ? 'not-allowed'
                        : 'pointer',
                  }}
                >
                  Reset
                </button>
              </div>
            )}

            {dbFileName && hasTransactionsTable && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <input
                  id='from-date-filter'
                  type='date'
                  aria-label='From date'
                  value={fromDateInput}
                  onChange={(event) => handleTransactionsFromDateChange(event.target.value)}
                  onBlur={commitPendingTransactionsPeriodDate}
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                  }}
                />

                <label htmlFor='to-date-filter'>to</label>
                <input
                  id='to-date-filter'
                  type='date'
                  value={toDateInput}
                  onChange={(event) => {
                    clearTransactionsPeriodDateTimer()
                    pendingTransactionsPeriodDateRef.current = null
                    setTransactionsPeriodMode(null)
                    setToDateInput(event.target.value)
                  }}
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                  }}
                />

                <button
                  onClick={() => void applyDateRangeFilter()}
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: isTransactionsLoading ? '#f2f2f2' : '#fff',
                    cursor: isTransactionsLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  Aplica data
                </button>

                <button
                  onClick={() => void clearDateRangeFilter()}
                  disabled={
                    isTransactionsLoading ||
                    (!fromDateInput && !toDateInput && !appliedFromDate && !appliedToDate)
                  }
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background:
                      isTransactionsLoading ||
                      (!fromDateInput && !toDateInput && !appliedFromDate && !appliedToDate)
                        ? '#f2f2f2'
                        : '#fff',
                    cursor:
                      isTransactionsLoading ||
                      (!fromDateInput && !toDateInput && !appliedFromDate && !appliedToDate)
                        ? 'not-allowed'
                        : 'pointer',
                  }}
                >
                  Reset data
                </button>
              </div>
            )}

            {dbFileName && hasTransactionsTable && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type='button'
                  onClick={() => shiftTransactionsPeriod(-1)}
                  disabled={isTransactionsLoading || !transactionsPeriodMode}
                  style={{ padding: '8px 12px' }}
                >
                  Prev
                </button>
                {(['year', 'month', 'day'] as const).map((mode) => (
                  <button
                    key={mode}
                    type='button'
                    aria-pressed={transactionsPeriodMode === mode}
                    onClick={() => toggleTransactionsPeriodMode(mode)}
                    disabled={isTransactionsLoading}
                    style={{
                      padding: '8px 12px',
                      border: '1px solid #9bbcf5',
                      borderRadius: '6px',
                      background: transactionsPeriodMode === mode ? '#dceafe' : '#fff',
                      cursor: isTransactionsLoading ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {mode[0].toUpperCase() + mode.slice(1)}
                  </button>
                ))}
                <button
                  type='button'
                  onClick={() => shiftTransactionsPeriod(1)}
                  disabled={isTransactionsLoading || !transactionsPeriodMode}
                  style={{ padding: '8px 12px' }}
                >
                  Next
                </button>
              </div>
            )}

            {dbFileName && hasTransactionsTable && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <label htmlFor='transactions-page-size'>Tranzactii/pagina:</label>
                <input
                  id='transactions-page-size'
                  type='number'
                  inputMode='numeric'
                  min={1}
                  max={500}
                  step={1}
                  value={transactionsPageSizeInput}
                  onChange={(event) => setTransactionsPageSizeInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      void applyTransactionsPageSize()
                    }
                  }}
                  disabled={isTransactionsLoading}
                  style={{
                    width: '100px',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                  }}
                />
                <button
                  onClick={() => void applyTransactionsPageSize()}
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: isTransactionsLoading ? '#f2f2f2' : '#fff',
                    cursor: isTransactionsLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  Aplica
                </button>
              </div>
            )}
              </div>
            </section>
            <section className='transactions-card'>
              <h2>Transactions</h2>
            {dbFileName && hasTransactionsTable && (
              <div className='transactions-pagination'>
                <button
                  type='button'
                  onClick={() => {
                    if (isRemoteSource) clearRemoteTransactionPageCache()
                    void handleTransactionsPageChange(transactionsOffset, () => true, true)
                  }}
                  disabled={isTransactionsLoading}
                  aria-label='Reîncarcă tranzacțiile'
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: isTransactionsLoading ? '#f2f2f2' : '#fff',
                    cursor: isTransactionsLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  Reîncarcă
                </button>
                <button
                  onClick={() => handleTransactionsPageChange(Math.max(0, transactionsOffset - transactionsPageSize))}
                  disabled={!canGoPrev || isTransactionsLoading}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: !canGoPrev || isTransactionsLoading ? '#f2f2f2' : '#fff',
                    cursor: !canGoPrev || isTransactionsLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  Prev
                </button>

                <span style={{ color: '#666' }}>
                  {isTransactionsLoading
                    ? 'Incarcare tranzactii...'
                    : isServerPaged && !remotePageMeta?.totalIsExact
                      ? transactionsRows.length === 0
                        ? 'Nu mai sunt tranzactii.'
                        : `${transactionsStart}-${transactionsEnd}${transactionsHasMore ? ' (mai sunt)' : ' (final)'}`
                      : `${transactionsStart}-${transactionsEnd} din ${transactionsTotalRows}`}
                </span>

                <button
                  onClick={() => handleTransactionsPageChange(transactionsOffset + transactionsPageSize)}
                  disabled={!canGoNext || isTransactionsLoading}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: !canGoNext || isTransactionsLoading ? '#f2f2f2' : '#fff',
                    cursor: !canGoNext || isTransactionsLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  Next
                </button>
              </div>
            )}

            {dbFileName && hasTransactionsTable && transactionsRows.length === 0 && (
              <p style={{ margin: 0, color: '#666' }}>
                Nu exista tranzactii in tabel.
              </p>
            )}

            {transactionActionError && (
              <p role='alert' style={{ margin: 0, color: '#b42318' }}>{transactionActionError}</p>
            )}

            {transactionsRows.length > 0 && (
              <>
                <div className='finance-mobile-cards'>
                  <article className='finance-mobile-card transactions-mobile-total'>
                    <strong>Total</strong>
                    <div className='transactions-mobile-total__values'>
                      <div>
                        <span>{currencies.base}{remotePageMeta?.sumBaseScope === 'page' ? ' (pagina)' : ''}</span>
                        <strong>{TRANSACTION_AMOUNT_FORMATTER.format(sumTrValueBase)}</strong>
                      </div>
                      <div>
                        <span>{currencies.ref}{remotePageMeta?.sumRefScope === 'page' ? ' (pagina)' : ''}</span>
                        <strong>{TRANSACTION_AMOUNT_FORMATTER.format(sumTrValueRef)}</strong>
                      </div>
                    </div>
                  </article>
                  {transactionDisplayRows.map((row, rowIndex) => (
                    <article key={`txn-mobile-${rowIndex}`} className='finance-mobile-card'>
                      <div className='finance-mobile-card-grid'>
                        {isRemoteSource ? (
                          <details
                            className='finance-mobile-actions transaction-mobile-actions'
                            name='transaction-actions'
                            onKeyDown={(event) => {
                              if (event.key === 'Escape') {
                                event.currentTarget.open = false
                                event.currentTarget.querySelector('summary')?.focus()
                              }
                            }}
                          >
                            <summary className={`finance-mobile-type-badge ${getTypeBadgeClass(row.typeInitials)}`.trim()} aria-label='Actiuni tranzactie'>
                              <span className='finance-mobile-type'>{row.typeInitials}</span>
                            </summary>
                            <div className='finance-mobile-actions__menu'>
                              <button type='button' onClick={(event) => {
                                event.currentTarget.closest('details')?.removeAttribute('open')
                                openTransactionNote(row.raw, 'edit')
                              }}>Edit</button>
                              <button type='button' onClick={(event) => {
                                event.currentTarget.closest('details')?.removeAttribute('open')
                                openTransactionNote(row.raw, 'copy')
                              }}>Copy</button>
                              <button type='button' onClick={(event) => {
                                event.currentTarget.closest('details')?.removeAttribute('open')
                                void removeTransaction(row.id)
                              }}>Delete</button>
                            </div>
                          </details>
                        ) : (
                          <div className={`finance-mobile-type-badge ${getTypeBadgeClass(row.typeInitials)}`.trim()}>
                            <span className='finance-mobile-type'>{row.typeInitials}</span>
                          </div>
                        )}
                        <div className='finance-mobile-destination'>
                          {row.for || (row.type.toUpperCase() === 'BUDGET' ? row.account : '') || '-'}
                        </div>
                        <div className='finance-mobile-value'>
                          <div>{row.value || '-'}</div>
                        </div>
                        <div className='finance-mobile-date'>{row.date || '-'}</div>
                        <div className='finance-mobile-secondary-values'>{row.secondaryValue || '-'}</div>
                        <div className='finance-mobile-description'>{row.description || '-'}</div>
                      </div>
                    </article>
                  ))}
                </div>

                <div className='finance-table-wrap finance-desktop-table' style={{ overflowX: 'auto' }}>
                <table className='finance-table' style={{ borderCollapse: 'collapse', minWidth: '900px', width: '100%' }}>
                  <thead>
                    <tr>
                      {TRANSACTION_DESKTOP_HEADERS.map((columnName) => (
                        <th
                          key={columnName}
                          className='finance-table-th'
                          style={{
                            textAlign: columnName === 'Value' ? 'right' : 'left',
                            borderBottom: '1px solid #ddd',
                            padding: '8px',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {columnName === 'Date' || columnName === 'Value' ? (
                            <button
                              type='button'
                              onClick={() => handleSortClick(columnName === 'Date' ? 'date' : 'value')}
                              style={{
                                border: 'none',
                                background: 'transparent',
                                padding: 0,
                                cursor: 'pointer',
                                font: 'inherit',
                                color: 'inherit',
                                textAlign: columnName === 'Value' ? 'right' : 'left',
                              }}
                            >
                              <div>{columnName}</div>
                              <div>
                                {sortColumn === (columnName === 'Date' ? 'date' : 'value')
                                  ? sortDirection === 'asc'
                                    ? '(asc)'
                                    : '(desc)'
                                  : ''}
                              </div>
                              {columnName === 'Value' && (
                                <div style={{ fontSize: '11px', color: '#666', marginTop: '2px', lineHeight: 1.2 }}>
                                  <div>{TRANSACTION_AMOUNT_FORMATTER.format(sumTrValueBase)} {currencies.base}{remotePageMeta?.sumBaseScope === 'page' ? ' (pagina)' : ''}</div>
                                  <div>{TRANSACTION_AMOUNT_FORMATTER.format(sumTrValueRef)} {currencies.ref}{remotePageMeta?.sumRefScope === 'page' ? ' (pagina)' : ''}</div>
                                </div>
                              )}
                            </button>
                          ) : (
                            columnName
                          )}
                        </th>
                      ))}
                      {isRemoteSource && <th className='finance-table-th' style={{ borderBottom: '1px solid #ddd', padding: '8px' }} />}
                    </tr>
                  </thead>
                  <tbody>
                    {transactionDisplayRows.map((row, rowIndex) => (
                      <tr key={`txn-${rowIndex}`} className='finance-table-row'>
                        {[row.date, row.type, row.account, row.for, row.event, row.description, row.value].map((cellValue, cellIndex) => (
                          <td
                            key={`txn-${rowIndex}-${cellIndex}`}
                            className='finance-table-td'
                            data-label={TRANSACTION_DESKTOP_HEADERS[cellIndex]}
                            style={{
                              borderBottom: '1px solid #f0f0f0',
                              padding: '8px',
                              whiteSpace: cellIndex === 5 ? 'normal' : 'nowrap',
                              overflowWrap: cellIndex === 5 ? 'anywhere' : undefined,
                              maxWidth: cellIndex === 5 ? '320px' : undefined,
                              textAlign: cellIndex === 6 ? 'right' : 'left',
                            }}
                          >
                            {cellIndex === 6 ? (
                              <>
                                <div>{cellValue}</div>
                                {row.secondaryValue && <div className='finance-secondary-value'>{row.secondaryValue}</div>}
                              </>
                            ) : cellValue}
                          </td>
                        ))}
                        {isRemoteSource && (
                          <td className='finance-table-td' style={{ borderBottom: '1px solid #f0f0f0', padding: '8px', whiteSpace: 'nowrap' }}>
                            <DesktopActionsMenu
                              label='Actiuni tranzactie'
                              onEdit={() => openTransactionNote(row.raw, 'edit')}
                              onCopy={() => openTransactionNote(row.raw, 'copy')}
                              onDelete={() => void removeTransaction(row.id)}
                            />
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </>
            )}
            </section>
          </div>
        )}
        {activeMenu === 'setari' && (
          <div style={{ display: 'grid', gap: '12px' }}>
            {!isRemoteSource && selectedDbFile && <p style={{ margin: 0 }}>Pentru baza locala, switch-urile modifica doar afisarea, nu si fisierul.</p>}
            {settingsSaveError && <p role='alert' style={{ margin: 0, color: '#b00020' }}>{settingsSaveError}</p>}
            {isSettingsSaving && <p role='status' style={{ margin: 0 }}>Se salveaza...</p>}

            <div className='settings-search-controls' style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <label htmlFor='settings-search'>Search settings:</label>
              <input
                id='settings-search'
                type='text'
                value={settingsSearchInput}
                onChange={(event) => setSettingsSearchInput(event.target.value)}
                placeholder='Name / Description / subType / Currency'
                style={{
                  padding: '8px 10px',
                  borderRadius: '6px',
                  border: '1px solid #ccc',
                  minWidth: '220px',
                }}
              />
              <button
                onClick={clearSettingsSearch}
                disabled={!settingsSearchInput}
                style={{
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid #ccc',
                  background: !settingsSearchInput ? '#f2f2f2' : '#fff',
                  cursor: !settingsSearchInput ? 'not-allowed' : 'pointer',
                }}
              >
                Reset
              </button>
            </div>

            <div className='settings-submenu-buttons' style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {SETTINGS_SUBMENUS.map((submenu) => (
                <button
                  key={submenu.key}
                  onClick={() => setSelectedSettingsSubmenu(submenu.key)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                    background: selectedSettingsSubmenu === submenu.key ? '#e8f0ff' : '#fff',
                    cursor: 'pointer',
                  }}
                >
                  {submenu.label}
                </button>
              ))}
            </div>

            <div>
              <p style={{ margin: '0 0 8px 0', color: '#444' }}>
                {activeSettingsSubmenuLabel} ({filteredSettingsSubmenuValues.length})
              </p>

              {filteredSettingsSubmenuValues.length === 0 ? (
                <p style={{ margin: 0, color: '#666' }}>
                  {activeSettingsSubmenuValues.length === 0
                    ? `Nu exista valori pentru type = "${selectedSettingsSubmenu}".`
                    : 'Nu exista rezultate pentru filtrul curent.'}
                </p>
              ) : (
                <>
                  <div className='settings-mobile-cards'>
                    {filteredSettingsSubmenuValues.map((value, index) => (
                      <article key={`${selectedSettingsSubmenu}-mobile-${index}-${value.name}`} className='settings-mobile-card'>
                        <div className='settings-mobile-row-1'>
                          <span className='settings-mobile-name'>{value.name || '-'}</span>
                          <button
                            type='button'
                            className={`settings-switch ${value.boEnabled ? 'settings-switch--on' : 'settings-switch--off'}`}
                            onClick={() => void handleToggleSettingEnabled(selectedSettingsSubmenu, value)}
                            disabled={isSettingsSaving || isDbLoading}
                            aria-pressed={value.boEnabled}
                          >
                            <span className='settings-switch-track'>
                              <span className='settings-switch-thumb' />
                            </span>
                            <span className='settings-switch-label'>
                              {value.boEnabled ? 'Enabled' : 'Disabled'}
                            </span>
                          </button>
                        </div>
                        <div className='settings-mobile-row-2'>{value.description || '-'}</div>
                        <div className='settings-mobile-row-3'>
                          <span>{[value.subType, value.currency].filter(Boolean).join(' / ') || '-'}</span>
                          <details
                            className='finance-mobile-actions settings-mobile-actions'
                            name='setting-actions'
                            onKeyDown={(event) => {
                              if (event.key === 'Escape') {
                                event.currentTarget.open = false
                                event.currentTarget.querySelector('summary')?.focus()
                              }
                            }}
                          >
                            <summary aria-label={`Actiuni pentru ${value.name}`}>⋮</summary>
                            <div className='finance-mobile-actions__menu'>
                              <button type='button' disabled={!isRemoteSource || value.id === undefined} onClick={(event) => {
                                event.currentTarget.closest('details')?.removeAttribute('open')
                                openSettingsEdit(value, selectedSettingsSubmenu)
                              }}>Edit</button>
                              <button type='button' disabled={!isRemoteSource} onClick={(event) => {
                                event.currentTarget.closest('details')?.removeAttribute('open')
                                openSettingsEdit(value, selectedSettingsSubmenu, 'copy')
                              }}>Copy</button>
                              <button type='button' disabled={!isRemoteSource || value.id === undefined} onClick={(event) => {
                                event.currentTarget.closest('details')?.removeAttribute('open')
                                openSettingDelete(value)
                              }}>Delete</button>
                              {selectedSettingsSubmenu === 'meters' && (
                                <button type='button' disabled={!isRemoteSource || value.id === undefined} onClick={(event) => {
                                  event.currentTarget.closest('details')?.removeAttribute('open')
                                  openMeterTariffs(value)
                                }}>Tariffs</button>
                              )}
                            </div>
                          </details>
                        </div>
                      </article>
                    ))}
                  </div>

                  <div className='settings-desktop-table'>
                    <table className='finance-table' style={{ borderCollapse: 'collapse', width: '100%' }}>
                      <thead>
                        <tr>
                          {['Name', 'Description', 'subType', 'Currency', 'boEnabled'].map((columnName) => (
                            <th
                              key={columnName}
                              style={{
                                textAlign: 'left',
                                borderBottom: '1px solid #ddd',
                                padding: '8px',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {columnName}
                            </th>
                          ))}
                          <th aria-label='Actiuni' />
                        </tr>
                      </thead>
                      <tbody>
                        {filteredSettingsSubmenuValues.map((value, index) => (
                          <tr key={`${selectedSettingsSubmenu}-${index}-${value.name}`}>
                            <td
                              style={{
                                borderBottom: '1px solid #f0f0f0',
                                padding: '8px',
                                whiteSpace: 'nowrap',
                                textAlign: 'left',
                              }}
                            >
                              {value.name || '-'}
                            </td>
                            <td
                              style={{
                                borderBottom: '1px solid #f0f0f0',
                                padding: '8px',
                                whiteSpace: 'nowrap',
                                textAlign: 'left',
                              }}
                            >
                              {value.description || '-'}
                            </td>
                            <td
                              style={{
                                borderBottom: '1px solid #f0f0f0',
                                padding: '8px',
                                whiteSpace: 'nowrap',
                                textAlign: 'left',
                              }}
                            >
                              {value.subType || '-'}
                            </td>
                            <td
                              style={{
                                borderBottom: '1px solid #f0f0f0',
                                padding: '8px',
                                whiteSpace: 'nowrap',
                                textAlign: 'left',
                              }}
                            >
                              {value.currency || '-'}
                            </td>
                            <td
                              style={{
                                borderBottom: '1px solid #f0f0f0',
                                padding: '8px',
                                whiteSpace: 'nowrap',
                                textAlign: 'left',
                              }}
                            >
                              <button
                                type='button'
                                className={`settings-switch ${value.boEnabled ? 'settings-switch--on' : 'settings-switch--off'}`}
                                onClick={() => void handleToggleSettingEnabled(selectedSettingsSubmenu, value)}
                                disabled={isSettingsSaving || isDbLoading}
                                aria-pressed={value.boEnabled}
                              >
                                <span className='settings-switch-track'>
                                  <span className='settings-switch-thumb' />
                                </span>
                                <span className='settings-switch-label'>
                                  {value.boEnabled ? 'Enabled' : 'Disabled'}
                                </span>
                              </button>
                            </td>
                            <td style={{ borderBottom: '1px solid #f0f0f0', padding: '8px' }}>
                              <DesktopActionsMenu
                                label={`Actiuni pentru ${value.name}`}
                                onEdit={isRemoteSource && value.id !== undefined ? () => openSettingsEdit(value, selectedSettingsSubmenu) : undefined}
                                onCopy={isRemoteSource ? () => openSettingsEdit(value, selectedSettingsSubmenu, 'copy') : undefined}
                                onDelete={isRemoteSource && value.id !== undefined ? () => openSettingDelete(value) : undefined}
                                onTariffs={isRemoteSource && selectedSettingsSubmenu === 'meters' && value.id !== undefined ? () => openMeterTariffs(value) : undefined}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
        {isPasswordDialogOpen && (
          <div
            className='settings-edit-overlay'
            role='presentation'
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !isPasswordChanging) setIsPasswordDialogOpen(false)
            }}
          >
            <form className='settings-edit-dialog' role='dialog' aria-modal='true' aria-labelledby='change-password-title' onSubmit={(event) => void handleChangePassword(event)}>
              <h2 id='change-password-title'>Schimba parola</h2>
              {passwordChangeError && <p role='alert' className='settings-edit-error'>{passwordChangeError}</p>}
              {passwordChangeMessage ? (
                <p role='status' style={{ margin: 0, color: '#18794e' }}>{passwordChangeMessage}</p>
              ) : (
                <>
                  <label>
                    <span>Parola curenta</span>
                    <input
                      type='password'
                      autoComplete='current-password'
                      autoFocus
                      required
                      value={currentPasswordInput}
                      onChange={(event) => setCurrentPasswordInput(event.target.value)}
                    />
                  </label>
                  <label>
                    <span>Parola noua</span>
                    <input
                      type='password'
                      autoComplete='new-password'
                      minLength={8}
                      required
                      value={newPasswordInput}
                      onChange={(event) => setNewPasswordInput(event.target.value)}
                    />
                  </label>
                  <label>
                    <span>Confirma parola noua</span>
                    <input
                      type='password'
                      autoComplete='new-password'
                      minLength={8}
                      required
                      value={confirmPasswordInput}
                      onChange={(event) => setConfirmPasswordInput(event.target.value)}
                    />
                  </label>
                </>
              )}
              <div className='settings-edit-actions'>
                {!passwordChangeMessage && (
                  <button type='submit' disabled={isPasswordChanging}>
                    {isPasswordChanging ? 'Se schimba...' : 'Salveaza'}
                  </button>
                )}
                <button type='button' onClick={() => setIsPasswordDialogOpen(false)} disabled={isPasswordChanging}>
                  {passwordChangeMessage ? 'Inchide' : 'Anuleaza'}
                </button>
              </div>
            </form>
          </div>
        )}
        {meterTariffsTarget && (
          <MeterTariffsDialog meter={meterTariffsTarget} onClose={() => setMeterTariffsTarget(null)} />
        )}
        {editingSetting && (
          <div className='settings-edit-overlay' role='presentation' onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isSettingsSaving) setEditingSetting(null)
          }}>
            <form className='settings-edit-dialog' role='dialog' aria-modal='true' aria-labelledby='settings-edit-title' onSubmit={(event) => { event.preventDefault(); void saveSettingsEdit() }}>
              <h2 id='settings-edit-title'>{editingSetting.mode === 'copy' ? 'New Setting' : 'Edit Setting'}</h2>
              {settingsEditError && <p role='alert' className='settings-edit-error'>{settingsEditError}</p>}
              <label>
                <span>Name</span>
                <input autoFocus value={settingsEditDraft.name} onChange={(event) => setSettingsEditDraft((draft) => ({ ...draft, name: event.target.value }))} />
              </label>
              <label>
                <span>Description</span>
                <textarea rows={3} value={settingsEditDraft.description} onChange={(event) => setSettingsEditDraft((draft) => ({ ...draft, description: event.target.value }))} />
              </label>
              <label>
                <span>Type</span>
                <select value={settingsEditDraft.type} onChange={(event) => setSettingsEditDraft((draft) => {
                  const type = event.target.value as SettingsSubmenuKey
                  return { ...draft, type, subType: '', currency: (type === 'meters') !== (draft.type === 'meters') ? '' : draft.currency }
                })}>
                  {SETTINGS_SUBMENUS.map((submenu) => <option key={submenu.key} value={submenu.key}>{submenu.label}</option>)}
                </select>
              </label>
              <label>
                <span>subType</span>
                {SETTINGS_SUBTYPE_OPTIONS[settingsEditDraft.type] ? (
                  <select value={settingsEditDraft.subType} onChange={(event) => setSettingsEditDraft((draft) => {
                    const subType = event.target.value
                    return {
                      ...draft,
                      subType,
                      currency: draft.type === 'meters' ? METER_CURRENCY_BY_SUBTYPE[subType] ?? ''
                        : draft.type === 'currencies' && subType === 'ISO_CURRENCY' && !ISO_CURRENCY_CODES.includes(draft.currency) ? '' : draft.currency,
                    }
                  })}>
                    <option value=''>Select subtype...</option>
                    {settingsEditDraft.subType && !SETTINGS_SUBTYPE_OPTIONS[settingsEditDraft.type]?.includes(settingsEditDraft.subType) && <option value={settingsEditDraft.subType}>{settingsEditDraft.subType}</option>}
                    {SETTINGS_SUBTYPE_OPTIONS[settingsEditDraft.type]?.map((subType) => <option key={subType} value={subType}>{subType}</option>)}
                  </select>
                ) : (
                  <input value={settingsEditDraft.subType} onChange={(event) => setSettingsEditDraft((draft) => ({ ...draft, subType: event.target.value }))} />
                )}
              </label>
              {settingsEditDraft.type === 'meters' ? (
                <label>
                  <span>Unit of measure (Currency)</span>
                  <input
                    value={settingsEditDraft.currency}
                    onChange={(event) => setSettingsEditDraft((draft) => {
                      const currency = event.target.value
                      const subType = currency
                        ? meterSubtypeFromCurrency(currency, draft.subType) ?? draft.subType
                        : ''
                      return { ...draft, currency, subType }
                    })}
                    placeholder='m³, kWh, km, day'
                    required
                  />
                </label>
              ) : (
                <label>
                  <span>Currency</span>
                  {settingsEditDraft.type === 'currencies' && settingsEditDraft.subType === 'OWN' ? (
                    <input
                      value={settingsEditDraft.currency}
                      onChange={(event) => setSettingsEditDraft((draft) => ({ ...draft, currency: event.target.value }))}
                      placeholder='Enter your currency code'
                    />
                  ) : (
                  <select
                    value={settingsEditDraft.currency}
                    onChange={(event) => setSettingsEditDraft((draft) => ({ ...draft, currency: event.target.value }))}
                  >
                    <option value=''>Select currency...</option>
                    {settingsEditDraft.currency && !settingsCurrencyOptions.includes(settingsEditDraft.currency) && (
                      <option value={settingsEditDraft.currency}>{settingsEditDraft.currency}</option>
                    )}
                    {settingsCurrencyOptions.map((currency) => <option key={currency} value={currency}>{currency}</option>)}
                  </select>
                  )}
                </label>
              )}
              <div className='settings-edit-actions'>
                <button type='submit' disabled={isSettingsSaving}>{isSettingsSaving ? (editingSetting.mode === 'copy' ? 'Creating...' : 'Saving...') : editingSetting.mode === 'copy' ? 'Create' : 'Save'}</button>
                <button type='button' onClick={() => setEditingSetting(null)} disabled={isSettingsSaving}>Cancel</button>
              </div>
            </form>
          </div>
        )}
        {pendingSettingDelete && (
          <div className='settings-edit-overlay' role='presentation' onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isSettingsSaving) setPendingSettingDelete(null)
          }}>
            <div className='settings-edit-dialog' role='dialog' aria-modal='true' aria-labelledby='settings-delete-title'>
              <h2 id='settings-delete-title'>Confirm Delete</h2>
              <p>Delete setting “{pendingSettingDelete.name}”? This action cannot be undone.</p>
              {settingsDeleteError && <p role='alert' className='settings-edit-error'>{settingsDeleteError}</p>}
              <div className='settings-delete-actions'>
                <button type='button' onClick={() => setPendingSettingDelete(null)} disabled={isSettingsSaving}>Cancel</button>
                <button type='button' className='settings-delete-confirm' onClick={() => void confirmSettingDelete()} disabled={isSettingsSaving}>
                  {isSettingsSaving ? 'Deleting...' : 'Delete'}
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

function App() {
  const { data: session, isPending } = authClient.useSession()

  if (isPending) {
    return <AuthScreen />
  }

  if (!session) {
    return <AuthScreen />
  }

  return <FinanceApp />
}

export default App
