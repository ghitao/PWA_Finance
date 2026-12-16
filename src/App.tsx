import { type ChangeEvent, useEffect, useRef, useState } from 'react'
import { inspectLocalSqlite, type InspectLocalSqliteOptions } from './sqlite/localSqlite'
import {
  clearRemoteDbCache,
  DB_API_URL,
  getAccountTotals,
  getMonthlyTotals,
  getYearlyTotals,
  getStoredDbApiKey,
  inspectRemoteDb,
  storeDbApiKey,
  updateSettingEnabled,
  type AccountTotal,
  type MonthlyTotals,
  type MonthlyTotalsKey,
} from './api/dbApi'

type MenuItem = 'dashboard' | 'comenzi' | 'tranzactii' | 'setari'
type SortColumn = 'date' | 'value'
type SortDirection = 'asc' | 'desc'
type SettingsSubmenuKey = 'accounts' | 'partner_accounts' | 'categories' | 'events' | 'incomes' | 'currencies'
const TRANSACTION_TABLE_HEADERS = ['Date', 'Type', 'For', 'Description', 'Value'] as const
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

type InspectedDbInfo = Awaited<ReturnType<typeof inspectLocalSqlite>>
type SettingsMenuEntry = InspectedDbInfo['settingsMenu'][SettingsSubmenuKey][number]

const EMPTY_SETTINGS_MENU: Record<SettingsSubmenuKey, SettingsMenuEntry[]> = {
  accounts: [],
  partner_accounts: [],
  categories: [],
  events: [],
  incomes: [],
  currencies: [],
}

const SETTINGS_SUBMENUS: Array<{ key: SettingsSubmenuKey; label: string }> = [
  { key: 'accounts', label: 'Accounts' },
  { key: 'partner_accounts', label: 'Partners' },
  { key: 'categories', label: 'Categories' },
  { key: 'events', label: 'Events' },
  { key: 'incomes', label: 'Incomes' },
  { key: 'currencies', label: 'Currencies' },
]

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
// Dashboard widget: Income / Expenses / Budget for one month or one year, with prev/next arrows.
function PeriodTotalsWidget({
  title,
  unit,
  isRemote,
  includeAssetExpenses,
}: {
  title: string
  unit: 'month' | 'year'
  isRemote: boolean
  includeAssetExpenses: boolean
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
  const maxBase = Math.max(1, ...PERIOD_ROWS.map((row) => Math.abs(totals?.[row.key].base ?? 0)))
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
      {!isRemote && <p className='monthly-widget__note'>Conecteaza-te la API (Comenzi) ca sa vezi totalurile.</p>}
      {error && <p className='monthly-widget__note monthly-widget__note--error'>{error}</p>}
      {isRemote && (
        <div className={`monthly-widget__rows${isLoading ? ' monthly-widget__rows--loading' : ''}`}>
          {PERIOD_ROWS.map(({ key, label: rowLabel }) => {
            const base = Math.abs(totals?.[key].base ?? 0)
            const ref = Math.abs(totals?.[key].ref ?? 0)
            return (
              <div key={key} className='monthly-row'>
                <div className='monthly-row__label'>{rowLabel}</div>
                <div className='monthly-bar'>
                  <div className={`monthly-bar__fill monthly-bar__fill--${key}`} style={{ width: `${(base / maxBase) * 100}%` }} />
                  <span className='monthly-bar__value'>
                    Base: {VALUE_SUM_FORMATTER.format(base)} / Ref: {VALUE_SUM_FORMATTER.format(ref)}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
// Dashboard widget: value (sum trValueBase / trValueRef where trSource = account) for each enabled account.
function AccountsWidget({ isRemote, accountNames }: { isRemote: boolean; accountNames: string[] }) {
  const [totals, setTotals] = useState<AccountTotal[]>([])
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const namesKey = accountNames.join('|')
  useEffect(() => {
    if (!isRemote || accountNames.length === 0) {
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
  }, [isRemote, namesKey])
  const maxBase = Math.max(1, ...totals.map((item) => Math.abs(item.base)))
  // Positive values first (largest to smallest), negative values last.
  const sortedTotals = [...totals].sort((x, y) => Number(y.base >= 0) - Number(x.base >= 0) || y.base - x.base)
  return (
    <div className='monthly-widget'>
      <div className='monthly-widget__header'>
        <div className='monthly-widget__title'>
          <strong>Accounts</strong>
          <span>{accountNames.length} active</span>
        </div>
      </div>
      {!isRemote && <p className='monthly-widget__note'>Conecteaza-te la API (Comenzi) ca sa vezi conturile.</p>}
      {isRemote && accountNames.length === 0 && <p className='monthly-widget__note'>Nu exista conturi active.</p>}
      {error && <p className='monthly-widget__note monthly-widget__note--error'>{error}</p>}
      {isRemote && (
        <div className={`monthly-widget__rows${isLoading ? ' monthly-widget__rows--loading' : ''}`}>
          {sortedTotals.map((item) => (
            <div key={item.name} className='monthly-row'>
              <div className='monthly-row__label'>{item.name}</div>
              <div className='monthly-bar'>
                <div
                  className={`monthly-bar__fill monthly-bar__fill--${item.base < 0 ? 'expense' : 'income'}`}
                  style={{ width: `${(Math.abs(item.base) / maxBase) * 100}%` }}
                />
                <span className='monthly-bar__value'>
                  Base: {VALUE_SUM_FORMATTER.format(item.base)} / Ref: {VALUE_SUM_FORMATTER.format(item.ref)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
function App() {
  const [activeMenu, setActiveMenu] = useState<MenuItem>('dashboard')
  const [isCommandsOpen, setIsCommandsOpen] = useState(false)
  const [isDbLoading, setIsDbLoading] = useState(false)
  const [dbFileName, setDbFileName] = useState('')
  const [dbInfoMessage, setDbInfoMessage] = useState('Nicio baza SQLite incarcata.')
  const [dbTables, setDbTables] = useState<string[]>([])
  const [selectedDbFile, setSelectedDbFile] = useState<File | null>(null)
  const [isRemoteSource, setIsRemoteSource] = useState(false)
  const [transactionsColumns, setTransactionsColumns] = useState<string[]>([])
  const [transactionsRows, setTransactionsRows] = useState<string[][]>([])
  const [transactionsOrderedBy, setTransactionsOrderedBy] = useState('')
  const [availableTrTypes, setAvailableTrTypes] = useState<string[]>([])
  const [availableTrEvents, setAvailableTrEvents] = useState<string[]>([])
  const [availableAccounts, setAvailableAccounts] = useState<string[]>([])
  const [availableCategories, setAvailableCategories] = useState<string[]>([])
  const [selectedTrType, setSelectedTrType] = useState('all')
  const [selectedTrEvent, setSelectedTrEvent] = useState('all')
  const [selectedAccount, setSelectedAccount] = useState('all')
  const [selectedCategory, setSelectedCategory] = useState('all')
  const [settingsMenuValues, setSettingsMenuValues] = useState<Record<SettingsSubmenuKey, SettingsMenuEntry[]>>(EMPTY_SETTINGS_MENU)
  const [selectedSettingsSubmenu, setSelectedSettingsSubmenu] = useState<SettingsSubmenuKey>('accounts')
  const [settingsSearchInput, setSettingsSearchInput] = useState('')
  const [settingsSaveError, setSettingsSaveError] = useState('')
  const [isSettingsSaving, setIsSettingsSaving] = useState(false)
  const settingsSavingRef = useRef(false)
  const dbGenerationRef = useRef(0)
  const [apiKeyInput, setApiKeyInput] = useState(() => getStoredDbApiKey())
  const [isApiKeyVisible, setIsApiKeyVisible] = useState(false)
  const [apiKeyMessage, setApiKeyMessage] = useState('')
  const [transactionsPageSizeInput, setTransactionsPageSizeInput] = useState(String(DEFAULT_TRANSACTIONS_PAGE_SIZE))
  const [transactionsPageSize, setTransactionsPageSize] = useState(DEFAULT_TRANSACTIONS_PAGE_SIZE)
  const [descriptionFilterInput, setDescriptionFilterInput] = useState('')
  const [appliedDescriptionFilter, setAppliedDescriptionFilter] = useState('')
  const [fromDateInput, setFromDateInput] = useState('')
  const [toDateInput, setToDateInput] = useState('')
  const [appliedFromDate, setAppliedFromDate] = useState('')
  const [appliedToDate, setAppliedToDate] = useState('')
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
  const [dbError, setDbError] = useState('')
  const [dashboardIncludeAssetExpenses, setDashboardIncludeAssetExpenses] = useState(false)
  const menuContainerRef = useRef<HTMLDivElement | null>(null)
  const sqliteInputRef = useRef<HTMLInputElement | null>(null)
  const hasTransactionsTable = dbTables.some((tableName) => tableName.toLowerCase() === 'transactions')
  const hasDbSource = isRemoteSource || selectedDbFile !== null

  // Single entry point: queries either the remote db-api or the locally opened SQLite file.
  const inspectCurrentDb = (options: InspectLocalSqliteOptions) => {
    if (isRemoteSource) {
      return inspectRemoteDb(options).then((dbInfo) => {
        applyRemotePageMeta(dbInfo)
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
  const trDestinationIndex = getColumnIndex(transactionsColumns, 'trDestination')
  const trDescriptionIndex = getColumnIndex(transactionsColumns, 'trDescription')
  const trValueIndex = getColumnIndex(transactionsColumns, 'trValue')
  const trCurrencyDestIndex = getColumnIndex(transactionsColumns, 'trCurrency_Dest')
  const transactionDisplayRows = transactionsRows.map((row) => {
    const dateValue = trDateIndex >= 0 ? formatTrDateValue(row[trDateIndex] ?? '') : ''
    const typeValue = trTypeIndex >= 0 ? row[trTypeIndex] ?? '' : ''
    const accountValue = trSourceIndex >= 0 ? row[trSourceIndex] ?? '' : ''
    const forValue = trDestinationIndex >= 0 ? row[trDestinationIndex] ?? '' : ''
    const descriptionValue = trDescriptionIndex >= 0 ? row[trDescriptionIndex] ?? '' : ''
    const valuePart = trValueIndex >= 0 ? row[trValueIndex] ?? '' : ''
    const currencyPart = trCurrencyDestIndex >= 0 ? row[trCurrencyDestIndex] ?? '' : ''
    const combinedValue = [valuePart, currencyPart].filter(Boolean).join(' ')

    return {
      date: dateValue,
      type: typeValue,
      typeInitials: getTypeInitials(typeValue),
      account: accountValue,
      for: forValue,
      description: descriptionValue,
      value: combinedValue,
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
  const activeToDateFilter =
    appliedFromDate.trim().length > 0 && appliedToDate.trim().length > 0 ? appliedToDate : undefined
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
    dbGenerationRef.current += 1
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
    setFromDateInput('')
    setToDateInput('')
    setAppliedFromDate('')
    setAppliedToDate('')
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
      })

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

  const handleTransactionsPageChange = async (nextOffset: number) => {
    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    setIsTransactionsLoading(true)
    setDbError('')

    try {
      const dbInfo = await inspectCurrentDb({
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
      setDbError('Nu s-a putut incarca pagina de tranzactii.')
    } finally {
      setIsTransactionsLoading(false)
    }
  }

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

  const applyDateRangeFilter = async () => {
    if (!hasDbSource || !hasTransactionsTable) {
      return
    }

    const nextFromDate = fromDateInput.trim()
    const nextToDate = toDateInput.trim()

    if (!nextFromDate) {
      setDbError('Selecteaza cel putin data From pentru filtrul de data.')
      return
    }

    if (nextToDate && nextFromDate > nextToDate) {
      setDbError('Data From trebuie sa fie mai mica sau egala cu data To.')
      return
    }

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
        transactionsFromDate: nextFromDate,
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

  const saveApiKey = () => {
    try {
      storeDbApiKey(apiKeyInput.trim())
      setApiKeyInput(apiKeyInput.trim())
      setApiKeyMessage('Cheia a fost salvata pe acest dispozitiv.')
      setDbError('')
      if (isRemoteSource || !selectedDbFile) {
        void connectToDbApi()
      }
    } catch {
      setApiKeyMessage('Nu am putut salva cheia in stocarea locala a browserului.')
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

  return (
    <div className='finance-app' style={{ padding: '20px', fontFamily: 'Arial, sans-serif' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h1 className='finance-title' style={{ margin: 0 }}>Finance PWA</h1>

        <div ref={menuContainerRef} style={{ position: 'relative' }}>
          <button
            onClick={() => setIsCommandsOpen((prev) => !prev)}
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
                  setActiveMenu('comenzi')
                  setIsCommandsOpen(false)
                }}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: activeMenu === 'comenzi' ? '#e8f0ff' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                Comenzi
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
                Tranzactii
              </button>

              <button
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
                Setari
              </button>
            </div>
          )}
        </div>
      </div>

      <p className='finance-subtitle' style={{ color: '#666', marginTop: '12px' }}>
        Apasa pe meniul cu trei puncte pentru comenzi.
      </p>

      <section
        className='finance-panel'
        style={{
          padding: '16px',
          border: '1px solid #ddd',
          borderRadius: '8px',
          minHeight: '120px',
        }}
      >
        {activeMenu === 'dashboard' && (
          <div style={{ display: 'grid', gap: '24px' }}>
            <label className='dashboard-filter'>
              <input type='checkbox' checked={dashboardIncludeAssetExpenses} onChange={(event) => setDashboardIncludeAssetExpenses(event.target.checked)} />
              <span>Include Asset Expenses</span>
            </label>
            <PeriodTotalsWidget title='Monthly' unit='month' isRemote={isRemoteSource} includeAssetExpenses={dashboardIncludeAssetExpenses} />
            <PeriodTotalsWidget title='Yearly' unit='year' isRemote={isRemoteSource} includeAssetExpenses={dashboardIncludeAssetExpenses} />
            <AccountsWidget
              isRemote={isRemoteSource}
              accountNames={settingsMenuValues.accounts.filter((entry) => entry.boEnabled && entry.name).map((entry) => entry.name)}
            />
          </div>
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
            <p style={{ margin: 0 }}>Comanda: ultimele 10 tranzactii (ordonate desc dupa ultima adaugare).</p>

            {!dbFileName && (
              <p style={{ margin: 0, color: '#666' }}>
                Incarca mai intai o baza SQLite din meniul Comenzi.
              </p>
            )}

            {dbFileName && (
              <p style={{ margin: 0, color: '#666' }}>
                Baza curenta: <strong>{dbFileName}</strong>
              </p>
            )}

            {dbFileName && !hasTransactionsTable && (
              <p style={{ margin: 0, color: '#b00020' }}>
                Tabelul <strong>transactions</strong> nu exista in baza selectata.
              </p>
            )}

            {dbFileName && hasTransactionsTable && transactionsOrderedBy && (
              <p style={{ margin: 0, color: '#444' }}>
                Ordonare folosita: <strong>{transactionsOrderedBy}</strong> {sortDirection}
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

            {dbFileName && hasTransactionsTable && availableTrTypes.length > 0 && (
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
                  {availableTrTypes.map((typeValue) => (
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
                <label htmlFor='from-date-filter'>From:</label>
                <input
                  id='from-date-filter'
                  type='date'
                  value={fromDateInput}
                  onChange={(event) => setFromDateInput(event.target.value)}
                  disabled={isTransactionsLoading}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #ccc',
                  }}
                />

                <label htmlFor='to-date-filter'>To:</label>
                <input
                  id='to-date-filter'
                  type='date'
                  value={toDateInput}
                  onChange={(event) => setToDateInput(event.target.value)}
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

                <span style={{ color: '#666' }}>
                  {isTransactionsLoading
                    ? 'Incarcare tranzactii...'
                    : isServerPaged && !remotePageMeta?.totalIsExact
                      ? transactionsRows.length === 0
                        ? 'Nu mai sunt tranzactii.'
                        : `Afisare ${transactionsStart}-${transactionsEnd}${transactionsHasMore ? ' (mai sunt)' : ' (final)'}`
                      : `Afisare ${transactionsStart}-${transactionsEnd} din ${transactionsTotalRows}`}
                </span>
              </div>
            )}

            {dbFileName && hasTransactionsTable && transactionsRows.length === 0 && (
              <p style={{ margin: 0, color: '#666' }}>
                Nu exista tranzactii in tabel.
              </p>
            )}

            {transactionsRows.length > 0 && (
              <>
                <div className='finance-mobile-cards'>
                  {transactionDisplayRows.map((row, rowIndex) => (
                    <article key={`txn-mobile-${rowIndex}`} className='finance-mobile-card'>
                      <div className='finance-mobile-card-grid'>
                        <div className={`finance-mobile-type-badge ${getTypeBadgeClass(row.typeInitials)}`.trim()}>
                          <span className='finance-mobile-type'>{row.typeInitials}</span>
                        </div>
                        <div className='finance-mobile-account'>{row.account || '-'}</div>
                        <div className='finance-mobile-value'>{row.value || '-'}</div>
                        <div className='finance-mobile-description'>{row.description || '-'}</div>
                        <div className='finance-mobile-date'>{row.date || '-'}</div>
                      </div>
                    </article>
                  ))}
                </div>

                <div className='finance-table-wrap finance-desktop-table' style={{ overflowX: 'auto' }}>
                <table className='finance-table' style={{ borderCollapse: 'collapse', minWidth: '640px', width: '100%' }}>
                  <thead>
                    <tr>
                      {TRANSACTION_TABLE_HEADERS.map((columnName) => (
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
                                  <div>Base{remotePageMeta?.sumBaseScope === 'page' ? ' (pagina)' : ''}: {VALUE_SUM_FORMATTER.format(sumTrValueBase)}</div>
                                  <div>Ref{remotePageMeta?.sumRefScope === 'page' ? ' (pagina)' : ''}: {VALUE_SUM_FORMATTER.format(sumTrValueRef)}</div>
                                </div>
                              )}
                            </button>
                          ) : (
                            columnName
                          )}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {transactionDisplayRows.map((row, rowIndex) => (
                      <tr key={`txn-${rowIndex}`} className='finance-table-row'>
                        {[row.date, row.type, row.for, row.description, row.value].map((cellValue, cellIndex) => (
                          <td
                            key={`txn-${rowIndex}-${cellIndex}`}
                            className='finance-table-td'
                            data-label={TRANSACTION_TABLE_HEADERS[cellIndex]}
                            style={{
                              borderBottom: '1px solid #f0f0f0',
                              padding: '8px',
                              whiteSpace: 'nowrap',
                              textAlign: cellIndex === 4 ? 'right' : 'left',
                            }}
                          >
                            {cellValue}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </>
            )}
          </div>
        )}
        {activeMenu === 'setari' && (
          <div style={{ display: 'grid', gap: '12px' }}>
            <p style={{ margin: 0 }}>Setari disponibile din tabela settings (filtrate pe type).</p>
            {!isRemoteSource && selectedDbFile && <p style={{ margin: 0 }}>Pentru baza locala, switch-urile modifica doar afisarea, nu si fisierul.</p>}
            {settingsSaveError && <p role='alert' style={{ margin: 0, color: '#b00020' }}>{settingsSaveError}</p>}
            {isSettingsSaving && <p role='status' style={{ margin: 0 }}>Se salveaza...</p>}

            <section className='api-key-settings' aria-labelledby='api-key-heading'>
              <h2 id='api-key-heading' style={{ margin: '0 0 8px', fontSize: '1.05rem' }}>Cheie API</h2>
              <div className='api-key-controls'>
                <input
                  type={isApiKeyVisible ? 'text' : 'password'}
                  value={apiKeyInput}
                  onChange={(event) => {
                    setApiKeyInput(event.target.value)
                    setApiKeyMessage('')
                  }}
                  autoComplete='off'
                  spellCheck={false}
                  aria-label='Cheie API db-api'
                  placeholder='Introdu cheia x-cortex-key'
                />
                <button type='button' onClick={() => setIsApiKeyVisible((visible) => !visible)}>
                  {isApiKeyVisible ? 'Ascunde' : 'Afiseaza'}
                </button>
                <button type='button' onClick={saveApiKey} disabled={!apiKeyInput.trim()}>
                  Salveaza cheia
                </button>
              </div>
              <p className='api-key-help'>
                Cheia se stocheaza doar in acest browser/dispozitiv. Nu se sincronizeaza automat cu alte dispozitive.
                Fiind folosita de o aplicatie web, poate fi vazuta de cineva care are acces la acest dispozitiv.
              </p>
              {apiKeyMessage && <p className='api-key-message' role='status'>{apiKeyMessage}</p>}
            </section>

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
                          <span>{value.subType || '-'}</span>
                          <span>{value.currency || '-'}</span>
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
      </section>
    </div>
  )
}

export default App
