import initSqlJs, { type QueryExecResult, type SqlJsStatic } from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import { currencyDateMatches, currencyDateTimestamp } from './currencyDate'
import { selectLatestCurrencyRows, type LatestCurrencyRow } from './currencyRows'

export type LocalSqliteInfo = {
  sqliteVersion: string
  tableNames: string[]
  latestTransactions: TransactionsPreview | null
  settingsMenu: SettingsMenuValues
  settingsError?: string
}

export type SettingsMenuEntry = {
  id?: number
  name: string
  description: string
  subType: string
  currency: string
  boEnabled: boolean
}

export type CurrencyRate = { value: number; referenceCurrency: string; date: number }

export type SettingsMenuValues = {
  accounts: SettingsMenuEntry[]
  partner_accounts: SettingsMenuEntry[]
  categories: SettingsMenuEntry[]
  meters: SettingsMenuEntry[]
  events: SettingsMenuEntry[]
  incomes: SettingsMenuEntry[]
  currencies: SettingsMenuEntry[]
  basecurrency: SettingsMenuEntry[]
  referencecurrency: SettingsMenuEntry[]
  fix: SettingsMenuEntry[]
  financial: SettingsMenuEntry[]
  'dashboard preferences': SettingsMenuEntry[]
  'advisor preferences': SettingsMenuEntry[]
  fixerio_key: SettingsMenuEntry[]
}

export type TransactionsPreview = {
  columns: string[]
  rows: string[][]
  orderedBy: string
  offset: number
  limit: number
  totalRows: number
  sumTrValueBase: number
  sumTrValueRef: number
  availableTrTypes: string[]
  availableTrEvents: string[]
  availableAccounts: string[]
  availableCategories: string[]
  /** Set by the remote API source: paging is done on the server and the exact total is unknown. */
  isServerPaged?: boolean
  /** Remote API only: true when there is at least one more page after the current one. */
  hasMore?: boolean
  /** Remote API only: false when totalRows is just "rows seen so far" (API returned no total). */
  totalIsExact?: boolean
  /** Remote API only: 'all' = sum over whole filtered result, 'page' = current page only. */
  sumBaseScope?: 'all' | 'page'
  sumRefScope?: 'all' | 'page'
}

export type InspectLocalSqliteOptions = {
  transactionsOffset?: number
  transactionsLimit?: number
  transactionsTypeFilter?: string
  transactionsEventFilter?: string
  transactionsAccountFilter?: string
  transactionsCategoryFilter?: string
  transactionsDescriptionFilter?: string
  transactionsFromDate?: string
  transactionsToDate?: string
  transactionsSortColumn?: 'date' | 'value'
  transactionsSortDirection?: 'asc' | 'desc'
}

let sqlJsLoader: Promise<SqlJsStatic> | null = null

const SQLITE_HEADER = 'SQLite format 3\u0000'

function hasSqliteHeader(data: Uint8Array): boolean {
  if (data.length < SQLITE_HEADER.length) {
    return false
  }

  const headerText = new TextDecoder().decode(data.subarray(0, SQLITE_HEADER.length))
  return headerText === SQLITE_HEADER
}

async function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsLoader) {
    sqlJsLoader = initSqlJs({
      locateFile: () => wasmUrl,
    })
  }

  return sqlJsLoader
}

function getSingleValue(result: QueryExecResult[], fallback: string): string {
  if (!result[0] || !result[0].values[0] || result[0].values[0][0] === undefined) {
    return fallback
  }

  return String(result[0].values[0][0])
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

function quoteSqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

/** Read the latest currency rows from a local SQLite file without changing it. */
export async function getLatestLocalCurrencyRows(file: File): Promise<LatestCurrencyRow[]> {
  const SQL = await getSqlJs()
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!hasSqliteHeader(bytes)) throw new Error('Fisierul selectat nu are antet SQLite valid.')
  const db = new SQL.Database(bytes)
  try {
    const rows = db.exec('SELECT "Date", "refCurrency", "Currency", "Value" FROM "currencies";')[0]?.values ?? []
    return selectLatestCurrencyRows(rows.map(([date, referenceCurrency, currency, value]) => ({ date, referenceCurrency, currency, value })))
  } finally {
    db.close()
  }
}

export type LocalExpenseDestinationTotal = {
  name: string
  expenseBase: number
  expenseRef: number
  budgetBase: number
  budgetRef: number
}

/** Sums local EXPENSE and BUDGET transactions grouped by trDestination. */
export async function getLocalExpenseDestinationTotals(
  file: File,
  includeAssetExpenses = false,
  fromDate?: string,
  toDate?: string,
  eventFilter?: string,
): Promise<LocalExpenseDestinationTotal[]> {
  const SQL = await getSqlJs()
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!hasSqliteHeader(bytes)) throw new Error('Fisierul selectat nu are antet SQLite valid.')
  const db = new SQL.Database(bytes)
  try {
    const tableNames = db.exec("SELECT name FROM sqlite_master WHERE type='table';")[0]?.values
      .map((row) => String(row[0] ?? ''))
      .filter(Boolean) ?? []
    const tableName = tableNames.find((name) => name.toLowerCase() === 'transactions')
    if (!tableName) return []

    const columnNames = getColumnNamesFromPragma(db.exec(`PRAGMA table_info(${quoteIdentifier(tableName)});`))
    const findColumn = (expected: string) => columnNames.find((name) => name.toLowerCase() === expected)
    const typeColumn = findColumn('trtype')
    const destinationColumn = findColumn('trdestination')
    if (!typeColumn || !destinationColumn) return []
    const eventColumn = findColumn('trevent')
    if (eventFilter?.trim() && !eventColumn) return []

    const baseExpression = trValueBaseDestinationExpression(columnNames)
    const refExpression = trValueRefDestinationExpression(columnNames)
    const dateColumn = findColumn('trdate')
    const remindColumn = findColumn('boremindme')
    const typeExpression = `UPPER(TRIM(${quoteIdentifier(typeColumn)}))`
    const filters = [`${typeExpression} IN ('EXPENSE', 'BUDGET')`]
    if (eventFilter?.trim() && eventColumn) {
      filters.push(`${quoteIdentifier(eventColumn)} = ${quoteSqlString(eventFilter.trim())}`)
    }
    if (dateColumn && fromDate?.trim()) {
      const dateExpression = `date(CASE WHEN typeof(${quoteIdentifier(dateColumn)}) IN ('integer', 'real') THEN datetime(CASE WHEN CAST(${quoteIdentifier(dateColumn)} AS REAL) > 9999999999 THEN CAST(${quoteIdentifier(dateColumn)} AS REAL) / 1000 ELSE CAST(${quoteIdentifier(dateColumn)} AS REAL) END, 'unixepoch') ELSE datetime(CAST(${quoteIdentifier(dateColumn)} AS TEXT)) END)`
      filters.push(`${dateExpression} >= date(${quoteSqlString(fromDate.trim())})`)
      if (toDate?.trim()) filters.push(`${dateExpression} <= date(${quoteSqlString(toDate.trim())})`)
    }
    if (!includeAssetExpenses && remindColumn) {
      filters.push(`TRIM(CAST(${quoteIdentifier(remindColumn)} AS TEXT)) IN ('0', '')`)
    }
    const rows = db.exec(
      `SELECT TRIM(CAST(${quoteIdentifier(destinationColumn)} AS TEXT)) AS destination,
        ${baseExpression ? `COALESCE(SUM(CASE WHEN ${typeExpression} = 'EXPENSE' THEN ${baseExpression} ELSE 0 END), 0)` : '0'} AS expenseBase,
        ${refExpression ? `COALESCE(SUM(CASE WHEN ${typeExpression} = 'EXPENSE' THEN ${refExpression} ELSE 0 END), 0)` : '0'} AS expenseRef,
        ${baseExpression ? `COALESCE(SUM(CASE WHEN ${typeExpression} = 'BUDGET' THEN ${baseExpression} ELSE 0 END), 0)` : '0'} AS budgetBase,
        ${refExpression ? `COALESCE(SUM(CASE WHEN ${typeExpression} = 'BUDGET' THEN ${refExpression} ELSE 0 END), 0)` : '0'} AS budgetRef
      FROM ${quoteIdentifier(tableName)}
      WHERE ${filters.join(' AND ')}
      GROUP BY TRIM(CAST(${quoteIdentifier(destinationColumn)} AS TEXT));`,
    )[0]?.values ?? []
    return rows
      .map(([name, expenseBase, expenseRef, budgetBase, budgetRef]) => ({
        name: String(name ?? '').trim(),
        expenseBase: Number(expenseBase) || 0,
        expenseRef: Number(expenseRef) || 0,
        budgetBase: Number(budgetBase) || 0,
        budgetRef: Number(budgetRef) || 0,
      }))
      .filter((item) => item.name)
  } finally {
    db.close()
  }
}

export type LocalBudgetDestinationTotal = {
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

/** Sums local INCOME/EXPENSE and subtype-specific BUDGET transactions by trDestination. */
export async function getLocalBudgetDestinationTotals(
  file: File,
  includeAssetExpenses = false,
  fromDate?: string,
  toDate?: string,
): Promise<LocalBudgetDestinationTotal[]> {
  const SQL = await getSqlJs()
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!hasSqliteHeader(bytes)) throw new Error('Fisierul selectat nu are antet SQLite valid.')
  const db = new SQL.Database(bytes)
  try {
    const tableNames = db.exec("SELECT name FROM sqlite_master WHERE type='table';")[0]?.values
      .map((row) => String(row[0] ?? ''))
      .filter(Boolean) ?? []
    const tableName = tableNames.find((name) => name.toLowerCase() === 'transactions')
    if (!tableName) return []

    const columnNames = getColumnNamesFromPragma(db.exec(`PRAGMA table_info(${quoteIdentifier(tableName)});`))
    const findColumn = (expected: string) => columnNames.find((name) => name.toLowerCase() === expected)
    const typeColumn = findColumn('trtype')
    const subTypeColumn = findColumn('trsubtype')
    const destinationColumn = findColumn('trdestination')
    if (!typeColumn || !destinationColumn) return []
    if (!subTypeColumn) throw new Error('Coloana trSubType lipseste din transactions; nu se pot separa bugetele Income si Expense.')
    const dateColumn = findColumn('trdate')
    if ((fromDate?.trim() || toDate?.trim()) && !dateColumn) {
      throw new Error('Coloana trDate lipseste din transactions; nu se poate filtra bugetul pe luna.')
    }

    const baseExpression = trValueBaseDestinationExpression(columnNames)
    const refExpression = trValueRefDestinationExpression(columnNames)
    const remindColumn = findColumn('boremindme')
    const typeExpression = `UPPER(TRIM(${quoteIdentifier(typeColumn)}))`
    const subTypeExpression = `UPPER(TRIM(${quoteIdentifier(subTypeColumn)}))`
    const filters = [`${typeExpression} IN ('INCOME', 'EXPENSE', 'BUDGET')`]
    if (dateColumn && fromDate?.trim()) {
      const dateExpression = `date(CASE WHEN typeof(${quoteIdentifier(dateColumn)}) IN ('integer', 'real') THEN datetime(CASE WHEN CAST(${quoteIdentifier(dateColumn)} AS REAL) > 9999999999 THEN CAST(${quoteIdentifier(dateColumn)} AS REAL) / 1000 ELSE CAST(${quoteIdentifier(dateColumn)} AS REAL) END, 'unixepoch') ELSE datetime(CAST(${quoteIdentifier(dateColumn)} AS TEXT)) END)`
      filters.push(`${dateExpression} >= date(${quoteSqlString(fromDate.trim())})`)
      if (toDate?.trim()) filters.push(`${dateExpression} <= date(${quoteSqlString(toDate.trim())})`)
    }
    if (!includeAssetExpenses && remindColumn) {
      filters.push(`TRIM(CAST(${quoteIdentifier(remindColumn)} AS TEXT)) IN ('0', '')`)
    }
    const sumForType = (type: string, expression: string, subType?: string) => expression
      ? `COALESCE(SUM(CASE WHEN ${typeExpression} = '${type}'${subType ? ` AND ${subTypeExpression} = '${subType}'` : ''} THEN ${expression} ELSE 0 END), 0)`
      : '0'
    const countForType = (type: string, subType?: string) =>
      `SUM(CASE WHEN ${typeExpression} = '${type}'${subType ? ` AND ${subTypeExpression} = '${subType}'` : ''} THEN 1 ELSE 0 END)`
    const rows = db.exec(
      `SELECT TRIM(CAST(${quoteIdentifier(destinationColumn)} AS TEXT)) AS destination,
        ${sumForType('INCOME', baseExpression)} AS incomeBase,
        ${sumForType('INCOME', refExpression)} AS incomeRef,
        ${sumForType('EXPENSE', baseExpression)} AS expenseBase,
        ${sumForType('EXPENSE', refExpression)} AS expenseRef,
        ${sumForType('BUDGET', baseExpression, 'INCOME')} AS incomeBudgetBase,
        ${sumForType('BUDGET', refExpression, 'INCOME')} AS incomeBudgetRef,
        ${sumForType('BUDGET', baseExpression, 'EXPENSE')} AS expenseBudgetBase,
        ${sumForType('BUDGET', refExpression, 'EXPENSE')} AS expenseBudgetRef,
        ${countForType('INCOME')} AS incomeCount,
        ${countForType('EXPENSE')} AS expenseCount,
        ${countForType('BUDGET', 'INCOME')} AS incomeBudgetCount,
        ${countForType('BUDGET', 'EXPENSE')} AS expenseBudgetCount
      FROM ${quoteIdentifier(tableName)}
      WHERE ${filters.join(' AND ')}
      GROUP BY TRIM(CAST(${quoteIdentifier(destinationColumn)} AS TEXT));`,
    )[0]?.values ?? []
    return rows
      .map(([name, incomeBase, incomeRef, expenseBase, expenseRef, incomeBudgetBase, incomeBudgetRef, expenseBudgetBase, expenseBudgetRef, incomeCount, expenseCount, incomeBudgetCount, expenseBudgetCount]) => ({
        name: String(name ?? '').trim(),
        incomeBase: Number(incomeBase) || 0,
        incomeRef: Number(incomeRef) || 0,
        expenseBase: Number(expenseBase) || 0,
        expenseRef: Number(expenseRef) || 0,
        incomeBudgetBase: Number(incomeBudgetBase) || 0,
        incomeBudgetRef: Number(incomeBudgetRef) || 0,
        expenseBudgetBase: Number(expenseBudgetBase) || 0,
        expenseBudgetRef: Number(expenseBudgetRef) || 0,
        hasIncome: Number(incomeCount) > 0,
        hasExpense: Number(expenseCount) > 0,
        hasIncomeBudget: Number(incomeBudgetCount) > 0,
        hasExpenseBudget: Number(expenseBudgetCount) > 0,
      }))
      .filter((item) => item.name)
  } finally {
    db.close()
  }
}

/** Local files are read-only; a missing historical rate cannot be persisted to them. */
export async function getLocalCurrencyRate(file: File, currency: string, day: string): Promise<CurrencyRate> {
  currencyDateTimestamp(day)
  const SQL = await getSqlJs()
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!hasSqliteHeader(bytes)) {
    throw new Error('Fisierul selectat nu are antet SQLite valid.')
  }

  const db = new SQL.Database(bytes)
  try {
    const rows = db.exec(
      `SELECT "Value", "refCurrency", "Date" FROM "currencies" WHERE UPPER(TRIM("Currency")) = ${quoteSqlString(currency.toUpperCase())} AND UPPER(TRIM("refCurrency")) = 'EUR' ORDER BY CAST("Date" AS REAL) DESC;`,
    )[0]?.values ?? []
    const row = rows.find((item) => currencyDateMatches(item[2], day))
    const value = Number(String(row?.[0] ?? '').replace(',', '.'))
    const referenceCurrency = String(row?.[1] ?? '').trim().toUpperCase()
    if (!row || !Number.isFinite(value) || value <= 0 || referenceCurrency !== 'EUR') {
      throw new Error(`Cursul EUR/${currency} pentru ${day} lipseste sau este invalid in baza locala, care este doar pentru citire.`)
    }
    return { value, referenceCurrency, date: currencyDateTimestamp(day) }
  } finally {
    db.close()
  }
}

function normalizeValue(value: unknown): string {
  if (value === null || value === undefined) {
    return ''
  }

  if (typeof value === 'object') {
    return JSON.stringify(value)
  }

  return String(value)
}

function getColumnNamesFromPragma(result: QueryExecResult[]): string[] {
  if (!result[0]) {
    return []
  }

  return result[0].values
    .map((row) => String(row[1] ?? ''))
    .filter((name) => name.length > 0)
}

function getOrderCandidates(columnNames: string[]): string[] {
  const preferredOrderColumns = [
    'trDate',
    'tr_date',
    'created_at',
    'createdAt',
    'inserted_at',
    'timestamp',
    'transaction_date',
    'date',
    'id',
  ]

  const matches = preferredOrderColumns
    .map((preferredName) =>
      columnNames.find((columnName) => columnName.toLowerCase() === preferredName.toLowerCase()),
    )
    .filter((name): name is string => Boolean(name))

  const fallbackColumn = columnNames[0] ? [columnNames[0]] : []

  return [...new Set([...matches, ...fallbackColumn, 'rowid'])]
}

function getDistinctValues(
  db: InstanceType<SqlJsStatic['Database']>,
  tableName: string,
  columnName: string,
  alias: string,
): string[] {
  return (
    db.exec(
      `SELECT DISTINCT ${quoteIdentifier(columnName)} AS ${quoteIdentifier(alias)} FROM ${quoteIdentifier(tableName)} WHERE ${quoteIdentifier(columnName)} IS NOT NULL AND TRIM(CAST(${quoteIdentifier(columnName)} AS TEXT)) <> '' ORDER BY ${quoteIdentifier(columnName)} ASC;`,
    )[0]?.values
      .map((row) => String(row[0]))
      .filter((value) => value.length > 0) ?? []
  )
}

function normalizeDistinctValues(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0))]
}

function toBooleanLike(value: unknown): boolean {
  const normalized = String(value ?? '').trim().toLowerCase()

  return /^1(?:\.0+)?$/.test(normalized) || ['true', 'yes', 'y', 'enabled', 'on'].includes(normalized)
}

function loadSettingsRowsByType(
  db: InstanceType<SqlJsStatic['Database']>,
  settingType: string,
): SettingsMenuEntry[] {
  const settingsTableResult = db.exec(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND lower(name) = 'settings' LIMIT 1;",
  )
  const settingsTableName = settingsTableResult[0]?.values[0]?.[0]

  if (!settingsTableName) {
    return []
  }

  const tableName = String(settingsTableName)
  const pragmaResult = db.exec(`PRAGMA table_info(${quoteIdentifier(tableName)});`)
  const settingsColumns = getColumnNamesFromPragma(pragmaResult)
  const typeColumn = settingsColumns.find((columnName) => columnName.toLowerCase() === 'type')

  if (!typeColumn) {
    return []
  }

  const pickColumn = (candidates: string[], exclude: string[] = []): string | undefined => {
    const excluded = exclude.map((item) => item.toLowerCase())

    return (
      candidates
        .map((candidate) =>
          settingsColumns.find((columnName) => columnName.toLowerCase() === candidate.toLowerCase()),
        )
        .find((columnName): columnName is string => Boolean(columnName)) ??
      settingsColumns.find((columnName) => !excluded.includes(columnName.toLowerCase()))
    )
  }

  const nameColumn = pickColumn(['name', 'value', 'account', 'data', 'settingvalue'], ['type'])
  const descriptionColumn = pickColumn(['description', 'desc', 'details'], ['type', nameColumn ?? ''])
  const subTypeColumn = pickColumn(['subtype', 'sub_type'], ['type', nameColumn ?? '', descriptionColumn ?? ''])
  const currencyColumn = settingsColumns.find((columnName) => ['currency', 'currenry'].includes(columnName.toLowerCase()))
  const boEnabledColumn = pickColumn(
    ['boenabled', 'bo_enabled', 'enabled', 'isenabled'],
    ['type', nameColumn ?? '', descriptionColumn ?? '', subTypeColumn ?? '', currencyColumn ?? ''],
  )

  const nameExpr = nameColumn ? `CAST(${quoteIdentifier(nameColumn)} AS TEXT)` : `''`
  const descriptionExpr = descriptionColumn ? `CAST(${quoteIdentifier(descriptionColumn)} AS TEXT)` : `''`
  const subTypeExpr = subTypeColumn ? `CAST(${quoteIdentifier(subTypeColumn)} AS TEXT)` : `''`
  const currencyExpr = currencyColumn ? `CAST(${quoteIdentifier(currencyColumn)} AS TEXT)` : `''`
  const boEnabledExpr = boEnabledColumn ? `CAST(${quoteIdentifier(boEnabledColumn)} AS TEXT)` : `'0'`

  const result = db.exec(
    `SELECT ${nameExpr} AS name, ${descriptionExpr} AS description, ${subTypeExpr} AS subType, ${currencyExpr} AS currency, ${boEnabledExpr} AS boEnabled FROM ${quoteIdentifier(tableName)} WHERE lower(trim(CAST(${quoteIdentifier(typeColumn)} AS TEXT))) = ${quoteSqlString(settingType.toLowerCase())} ORDER BY name ASC;`,
  )

  const rows = result[0]?.values ?? []

  return rows.map((row) => ({
    name: String(row[0] ?? '').trim(),
    description: String(row[1] ?? '').trim(),
    subType: String(row[2] ?? '').trim(),
    currency: String(row[3] ?? '').trim(),
    boEnabled: toBooleanLike(row[4]),
  }))
}

function loadAvailableAccountsFromSettings(db: InstanceType<SqlJsStatic['Database']>): string[] {
  return normalizeDistinctValues(loadSettingsRowsByType(db, 'accounts').map((row) => row.name))
}

function loadAvailableCategoriesFromSettings(db: InstanceType<SqlJsStatic['Database']>): string[] {
  return normalizeDistinctValues(loadSettingsRowsByType(db, 'categories').map((row) => row.name))
}

function loadSettingsMenuValues(db: InstanceType<SqlJsStatic['Database']>): SettingsMenuValues {
  return {
    accounts: loadSettingsRowsByType(db, 'accounts'),
    partner_accounts: loadSettingsRowsByType(db, 'partner_accounts'),
    categories: loadSettingsRowsByType(db, 'categories'),
    meters: loadSettingsRowsByType(db, 'meters'),
    events: loadSettingsRowsByType(db, 'events'),
    incomes: loadSettingsRowsByType(db, 'incomes'),
    currencies: loadSettingsRowsByType(db, 'currencies'),
    basecurrency: loadSettingsRowsByType(db, 'basecurrency'),
    referencecurrency: loadSettingsRowsByType(db, 'referencecurrency'),
    fix: loadSettingsRowsByType(db, 'asset').filter((row) => row.subType.toLowerCase() === 'fix'),
    financial: loadSettingsRowsByType(db, 'asset').filter((row) => row.subType.toLowerCase() === 'financial'),
    'dashboard preferences': loadSettingsRowsByType(db, 'dashboard preferences'),
    'advisor preferences': loadSettingsRowsByType(db, 'advisor preferences'),
    fixerio_key: loadSettingsRowsByType(db, 'fixerio_key'),
  }
}

function loadLatestTransactions(
  db: InstanceType<SqlJsStatic['Database']>,
  offset: number,
  limit: number,
  trTypeFilter?: string,
  trEventFilter?: string,
  accountFilter?: string,
  categoryFilter?: string,
  descriptionFilter?: string,
  fromDateFilter?: string,
  toDateFilter?: string,
  sortColumn: 'date' | 'value' = 'date',
  sortDirection: 'asc' | 'desc' = 'desc',
): TransactionsPreview | null {
  const tableExistsResult = db.exec(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND lower(name) = 'transactions' LIMIT 1;",
  )

  const tableName = tableExistsResult[0]?.values[0]?.[0]

  if (!tableName) {
    return null
  }

  const tableNameText = String(tableName)
  const pragmaResult = db.exec(`PRAGMA table_info(${quoteIdentifier(tableNameText)});`)
  const columnNames = getColumnNamesFromPragma(pragmaResult)
  const trTypeColumnName = columnNames.find((columnName) => columnName.toLowerCase() === 'trtype')
  const trEventColumnName = columnNames.find((columnName) => columnName.toLowerCase() === 'trevent')
  const trSourceColumnName = columnNames.find((columnName) => columnName.toLowerCase() === 'trsource')
  const trDateColumnName = columnNames.find((columnName) => columnName.toLowerCase() === 'trdate')
  const trDescriptionColumnName = columnNames.find(
    (columnName) => columnName.toLowerCase() === 'trdescription',
  )
  const trDestinationColumnName = columnNames.find(
    (columnName) => columnName.toLowerCase() === 'trdestination',
  )
  const orderCandidates = getOrderCandidates(columnNames)
  const hasTypeFilter = Boolean(trTypeColumnName && trTypeFilter && trTypeFilter.trim().length > 0)
  const hasEventFilter = Boolean(trEventColumnName && trEventFilter && trEventFilter.trim().length > 0)
  const hasAccountFilter = Boolean(
    trSourceColumnName && accountFilter && accountFilter.trim().length > 0,
  )
  const hasCategoryFilter = Boolean(
    trDestinationColumnName && categoryFilter && categoryFilter.trim().length > 0,
  )
  const hasDescriptionFilter = Boolean(
    trDescriptionColumnName && descriptionFilter && descriptionFilter.trim().length > 0,
  )
  const hasFromDateFilter = Boolean(fromDateFilter && fromDateFilter.trim().length > 0)
  const hasToDateFilter = Boolean(toDateFilter && toDateFilter.trim().length > 0)
  const filters: string[] = []
  const trDateNormalizationExpression = trDateColumnName
    ? `date(CASE WHEN typeof(${quoteIdentifier(trDateColumnName)}) IN ('integer', 'real') THEN datetime(CASE WHEN CAST(${quoteIdentifier(trDateColumnName)} AS REAL) > 9999999999 THEN CAST(${quoteIdentifier(trDateColumnName)} AS REAL) / 1000 ELSE CAST(${quoteIdentifier(trDateColumnName)} AS REAL) END, 'unixepoch') ELSE datetime(CAST(${quoteIdentifier(trDateColumnName)} AS TEXT)) END)`
    : ''
  const trDateOrderExpression = trDateColumnName
    ? `(CASE WHEN typeof(${quoteIdentifier(trDateColumnName)}) IN ('integer', 'real') THEN CASE WHEN CAST(${quoteIdentifier(trDateColumnName)} AS REAL) > 9999999999 THEN CAST(${quoteIdentifier(trDateColumnName)} AS REAL) / 1000 ELSE CAST(${quoteIdentifier(trDateColumnName)} AS REAL) END ELSE CAST(strftime('%s', CAST(${quoteIdentifier(trDateColumnName)} AS TEXT)) AS REAL) END)`
    : ''
  // Value sort prefers trValueBase (base currency) so different currencies compare correctly; fallback trValue.
  const trValueOrderExpression = trValueBaseExpression(columnNames) || trValueExpression(columnNames)

  if (hasTypeFilter) {
    filters.push(`${quoteIdentifier(trTypeColumnName!)} = ${quoteSqlString(trTypeFilter!.trim())}`)
  }

  if (hasEventFilter) {
    filters.push(`${quoteIdentifier(trEventColumnName!)} = ${quoteSqlString(trEventFilter!.trim())}`)
  }

  if (hasAccountFilter) {
    filters.push(`${quoteIdentifier(trSourceColumnName!)} = ${quoteSqlString(accountFilter!.trim())}`)
  }

  if (hasCategoryFilter) {
    filters.push(
      `${quoteIdentifier(trDestinationColumnName!)} = ${quoteSqlString(categoryFilter!.trim())}`,
    )
  }

  if (hasDescriptionFilter) {
    filters.push(
      `instr(lower(CAST(${quoteIdentifier(trDescriptionColumnName!)} AS TEXT)), lower(${quoteSqlString(descriptionFilter!.trim())})) > 0`,
    )
  }

  if (trDateColumnName && hasFromDateFilter) {
    filters.push(`${trDateNormalizationExpression} >= date(${quoteSqlString(fromDateFilter!.trim())})`)
  }

  if (trDateColumnName && hasFromDateFilter && hasToDateFilter) {
    filters.push(`${trDateNormalizationExpression} <= date(${quoteSqlString(toDateFilter!.trim())})`)
  }

  const filterSql = filters.length > 0 ? ` WHERE ${filters.join(' AND ')}` : ''
  const totalRowsResult = db.exec(
    `SELECT COUNT(*) AS totalRows FROM ${quoteIdentifier(tableNameText)}${filterSql};`,
  )
  const totalRows = Number(getSingleValue(totalRowsResult, '0')) || 0
  const trValueBaseNumericExpression = trValueBaseExpression(columnNames)
  const trValueRefNumericExpression = trValueRefExpression(columnNames)
  const sumsQueryResult = db.exec(
    `SELECT ${trValueBaseNumericExpression ? `COALESCE(SUM(${trValueBaseNumericExpression}), 0)` : '0'} AS sumTrValueBase, ${trValueRefNumericExpression ? `COALESCE(SUM(${trValueRefNumericExpression}), 0)` : '0'} AS sumTrValueRef FROM ${quoteIdentifier(tableNameText)}${filterSql};`,
  )
  const sumTrValueBase = Number(sumsQueryResult[0]?.values[0]?.[0] ?? 0) || 0
  const sumTrValueRef = Number(sumsQueryResult[0]?.values[0]?.[1] ?? 0) || 0
  const availableTrTypes = trTypeColumnName
    ? getDistinctValues(db, tableNameText, trTypeColumnName, 'trType')
    : []
  const availableTrEvents = trEventColumnName
    ? getDistinctValues(db, tableNameText, trEventColumnName, 'trEvent')
    : []
  const availableAccounts = loadAvailableAccountsFromSettings(db)
  const availableCategories = loadAvailableCategoriesFromSettings(db)
  const safeSortDirection = sortDirection === 'asc' ? 'ASC' : 'DESC'

  const preferredOrderClauses: Array<{ label: string; expression: string }> = []
  if (sortColumn === 'date' && trDateOrderExpression) {
    preferredOrderClauses.push({ label: 'date', expression: trDateOrderExpression })
  }
  if (sortColumn === 'value' && trValueOrderExpression) {
    preferredOrderClauses.push({ label: 'value', expression: trValueOrderExpression })
  }

  const fallbackOrderClauses = orderCandidates.map((orderByColumn) => ({
    label: orderByColumn,
    expression: orderByColumn === 'rowid' ? 'rowid' : quoteIdentifier(orderByColumn),
  }))
  const orderClauses = [...preferredOrderClauses, ...fallbackOrderClauses]
  const seenOrderExpressions = new Set<string>()

  for (const orderClause of orderClauses) {
    if (seenOrderExpressions.has(orderClause.expression)) {
      continue
    }
    seenOrderExpressions.add(orderClause.expression)

    try {
      const queryResult = db.exec(
        `SELECT * FROM ${quoteIdentifier(tableNameText)}${filterSql} ORDER BY ${orderClause.expression} ${safeSortDirection} LIMIT ${limit} OFFSET ${offset};`,
      )

      const firstResult = queryResult[0]

      return {
        columns: firstResult?.columns ?? [],
        rows: firstResult?.values.map((row) => row.map((value) => normalizeValue(value))) ?? [],
        orderedBy: orderClause.label,
        offset,
        limit,
        totalRows,
        sumTrValueBase,
        sumTrValueRef,
        availableTrTypes,
        availableTrEvents,
        availableAccounts,
        availableCategories,
      }
    } catch {
      // Try next fallback column if current ORDER BY is not valid for this schema.
    }
  }

  const fallbackResult = db.exec(
    `SELECT * FROM ${quoteIdentifier(tableNameText)}${filterSql} LIMIT ${limit} OFFSET ${offset};`,
  )
  const firstResult = fallbackResult[0]

  return {
    columns: firstResult?.columns ?? [],
    rows: firstResult?.values.map((row) => row.map((value) => normalizeValue(value))) ?? [],
    orderedBy: 'fara_ordonare',
    offset,
    limit,
    totalRows,
    sumTrValueBase,
    sumTrValueRef,
    availableTrTypes,
    availableTrEvents,
    availableAccounts,
    availableCategories,
  }
}

function numericColumnExpression(columnName: string): string {
  return `CAST(REPLACE(REPLACE(CAST(${quoteIdentifier(columnName)} AS TEXT), ' ', ''), ',', '.') AS REAL)`
}

function trValueExpression(columnNames: string[]): string {
  const trValueColumnName = columnNames.find((columnName) => columnName.toLowerCase() === 'trvalue')
  const trValueDestColumnName = columnNames.find((columnName) => columnName.toLowerCase() === 'trvalue_dest')

  const sourceColumn = trValueColumnName ?? trValueDestColumnName

  if (!sourceColumn) {
    return ''
  }

  return numericColumnExpression(sourceColumn)
}

function trValueBaseExpression(columnNames: string[]): string {
  const trValueBaseColumnName = columnNames.find(
    (columnName) => columnName.toLowerCase() === 'trvaluebase' || columnName.toLowerCase() === 'trvalue_base',
  )

  if (!trValueBaseColumnName) {
    return ''
  }

  return numericColumnExpression(trValueBaseColumnName)
}

function trValueRefExpression(columnNames: string[]): string {
  const trValueRefColumnName = columnNames.find(
    (columnName) => columnName.toLowerCase() === 'trvalueref' || columnName.toLowerCase() === 'trvalue_ref',
  )

  if (!trValueRefColumnName) {
    return ''
  }

  return numericColumnExpression(trValueRefColumnName)
}

function trValueBaseDestinationExpression(columnNames: string[]): string {
  const columnName = columnNames.find((name) =>
    ['trvaluebase_dest', 'trvalue_base_dest'].includes(name.toLowerCase()),
  )
  return columnName ? numericColumnExpression(columnName) : ''
}

function trValueRefDestinationExpression(columnNames: string[]): string {
  const columnName = columnNames.find((name) =>
    ['trvalueref_dest', 'trvalue_ref_dest'].includes(name.toLowerCase()),
  )
  return columnName ? numericColumnExpression(columnName) : ''
}

export async function inspectLocalSqlite(
  file: File,
  options: InspectLocalSqliteOptions = {},
): Promise<LocalSqliteInfo> {
  const SQL = await getSqlJs()
  const fileBuffer = await file.arrayBuffer()
  const bytes = new Uint8Array(fileBuffer)
  const transactionsOffset = Math.max(0, options.transactionsOffset ?? 0)
  const transactionsLimit = Math.max(1, options.transactionsLimit ?? 10)
  const transactionsTypeFilter = options.transactionsTypeFilter?.trim()
  const transactionsEventFilter = options.transactionsEventFilter?.trim()
  const transactionsAccountFilter = options.transactionsAccountFilter?.trim()
  const transactionsCategoryFilter = options.transactionsCategoryFilter?.trim()
  const transactionsDescriptionFilter = options.transactionsDescriptionFilter?.trim()
  const transactionsFromDate = options.transactionsFromDate?.trim()
  const transactionsToDate = options.transactionsToDate?.trim()
  const transactionsSortColumn = options.transactionsSortColumn ?? 'date'
  const transactionsSortDirection = options.transactionsSortDirection ?? 'desc'

  if (!hasSqliteHeader(bytes)) {
    throw new Error('Fisierul selectat nu are antet SQLite valid.')
  }

  const db = new SQL.Database(bytes)

  try {
    const versionResult = db.exec('SELECT sqlite_version() AS version;')
    const tableResult = db.exec(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name;",
    )

    const tableNames = tableResult[0]?.values.map((row) => String(row[0])) ?? []
    const settingsMenu = loadSettingsMenuValues(db)
    const latestTransactions = loadLatestTransactions(
      db,
      transactionsOffset,
      transactionsLimit,
      transactionsTypeFilter,
      transactionsEventFilter,
      transactionsAccountFilter,
      transactionsCategoryFilter,
      transactionsDescriptionFilter,
      transactionsFromDate,
      transactionsToDate,
      transactionsSortColumn,
      transactionsSortDirection,
    )

    return {
      sqliteVersion: getSingleValue(versionResult, 'necunoscuta'),
      tableNames,
      latestTransactions,
      settingsMenu,
    }
  } finally {
    db.close()
  }
}

