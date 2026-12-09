// Local-first store per prd.md §57–58: every mutation emits the financial
// events that drive automatic recalculation downstream (Safe To Spend, tax).
// Data persists in localStorage (offline resilience, §66 item 17) and syncs
// across tabs.

import { CHANGED_EVENT } from "./types"
import { validateFinancialRecord } from "./financial-validation"
import { schedulePocketBaseSync } from "./pocketbase-sync"
import type {
  Account,
  AppSettings,
  BusinessProfile,
  CorrectionPattern,
  FinancialEvent,
  NewTransaction,
  RecurringRule,
  Reserve,
  Transaction,
} from "./types"
import { patternToken, DEFAULT_THRESHOLDS } from "./classification"
import { todayIsoDate } from "./format"
import { acknowledgeOutbox, clearMirroredState, clearMirroredStateByPrefix, mirrorState, persistState } from "./local-db"

export const KEYS = {
  transactions: "jornal.transactions.v1",
  transactionHistory: "jornal.transactions-history.v1",
  accounts: "jornal.accounts.v1",
  accountHistory: "jornal.accounts-history.v1",
  reserves: "jornal.reserves.v1",
  reserveHistory: "jornal.reserves-history.v1",
  profile: "jornal.profile.v1",
  profileHistory: "jornal.profile-history.v1",
  settings: "jornal.settings.v1",
  corrections: "jornal.corrections.v1",
  recurringRules: "jornal.recurring-rules.v1",
  syncConflicts: "jornal.sync-conflicts.v1",
} as const

let activeTenantId = "local"
let activeActorId = "local"
let activeCompanyId = "local"
let activeDataEpoch = 1
let activeMembershipRevision = 1
let activeCompanyWritable = true
let activeCompanyLegacyDefault = true
let activeCompanyName = ""
export const STORAGE_WARNING_EVENT = "jornal-storage-warning"
export const RESET_PENDING_KEY = "jornal.reset-pending.v1"

function notifyStorageWarning() {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(STORAGE_WARNING_EVENT))
}

/** Legacy test/local seam. Production should set tenant and company separately. */
export function setDataScope(scope: string | null | undefined) {
  activeActorId = scope?.trim() || "local"
  activeTenantId = activeActorId
  activeCompanyId = activeTenantId
  activeDataEpoch = 1
  activeCompanyWritable = true
  activeCompanyLegacyDefault = true
  activeCompanyName = ""
}

export function setTenantScope(tenantId: string | null | undefined) {
  activeActorId = tenantId?.trim() || "local"
  activeTenantId = activeActorId
  if (activeActorId === "local") activeCompanyId = "local"
}

export function setCompanyScope(companyId: string | null | undefined, dataEpoch = 1, ownerTenantId = activeActorId, membershipRevision = 1) {
  activeTenantId = ownerTenantId?.trim() || activeActorId
  activeCompanyId = companyId?.trim() || activeTenantId
  activeDataEpoch = Math.max(1, dataEpoch)
  activeMembershipRevision = Math.max(1, membershipRevision)
}

export function setCompanyWritable(writable: boolean) {
  activeCompanyWritable = writable
}

export function setCompanyLegacyDefault(legacyDefault: boolean) {
  activeCompanyLegacyDefault = legacyDefault
}

export function setCompanyDisplayName(name: string) {
  activeCompanyName = name.trim()
}

export function isCompanyWritable() {
  return activeCompanyWritable
}

function assertCompanyWritable() {
  if (!activeCompanyWritable) throw new Error("Company diarsipkan dan hanya dapat dilihat atau diekspor")
}

export function getCompanyScope() {
  return { actorUserId: activeActorId, ownerTenantId: activeTenantId, tenantId: activeTenantId, companyId: activeCompanyId, dataEpoch: activeDataEpoch, membershipRevision: activeMembershipRevision }
}

/** Current tenant partition, used to scope all client-side caches as well. */
export function getDataScope() {
  return `${activeActorId}:${activeTenantId}:${activeCompanyId}:${activeDataEpoch}:${activeMembershipRevision}`
}

/** The business identity must follow the active authenticated partition. */
function currentBusinessId() {
  return activeTenantId
}

function currentCompanyId() {
  return activeCompanyId
}

export function scopedStorageKey(key: string): string {
  return storageKeyForScope({ actorUserId: activeActorId, ownerTenantId: activeTenantId, tenantId: activeTenantId, companyId: activeCompanyId, dataEpoch: activeDataEpoch, membershipRevision: activeMembershipRevision }, key)
}

export function storageKeyForScope(scope: { actorUserId?: string; ownerTenantId?: string; tenantId: string; companyId: string; dataEpoch?: number; membershipRevision?: number }, key: string): string {
  if (scope.tenantId === "local" && scope.companyId === "local") return key
  const actor = scope.actorUserId || scope.tenantId
  const owner = scope.ownerTenantId || scope.tenantId
  return `jornal.v3.${actor}.${owner}.${scope.companyId}.${scope.dataEpoch || 1}.${scope.membershipRevision || 1}.${key}`
}

// ── Low-level helpers (SSR/private-mode safe) ──

const memoryState = new Map<string, { raw: string | null; value: unknown }>()

/** Keep the synchronous local-first API fast without reparsing large arrays
 * on every selector call. Storage events call this for cross-tab changes. */
export function invalidateLocalMemory(storageKey?: string | null) {
  if (storageKey) memoryState.delete(storageKey)
  else memoryState.clear()
}

function read<T>(key: string, fallback: T): T {
  const storageKey = scopedStorageKey(key)
  try {
    const stored = window.localStorage.getItem(storageKey)
    const cached = memoryState.get(storageKey)
    if (cached && cached.raw === stored) return cached.value as T
    if (!stored) return fallback
    const parsed = JSON.parse(stored) as T
    memoryState.set(storageKey, { raw: stored, value: parsed })
    return parsed
  } catch {
    return fallback
  }
}

function write<T>(key: string, value: T) {
  validateStoredFinancialData(key, value)
  const storageKey = scopedStorageKey(key)
  const serialized = JSON.stringify(value)
  memoryState.set(storageKey, { raw: serialized, value })
  try {
    window.localStorage.setItem(storageKey, serialized)
  } catch {
    // Storage unavailable — keep in-memory usage working for the session
    notifyStorageWarning()
  }
  // IndexedDB is asynchronous and unavailable in the test/SSR shims; it is a
  // durable second copy for browser restarts and quota recovery.
  void persistState(storageKey, value).catch(() => notifyStorageWarning())
}

function validateStoredFinancialData(key: string, value: unknown) {
  if (value === null) return
  const entity = Object.entries(KEYS).find(([, storageKey]) => storageKey === key)?.[0]
  if (!entity || !["profile", "settings", "accounts", "transactions", "reserves", "recurringRules", "profileHistory", "accountHistory", "transactionHistory", "reserveHistory"].includes(entity)) return
  for (const item of Array.isArray(value) ? value : [value]) validateFinancialRecord(entity, item)
}

// ── Event architecture (§57) ──

type Listener = (event: FinancialEvent) => void
const listeners = new Set<Listener>()

function unsubscribeFinancialEvents(listener: Listener) {
  listeners.delete(listener)
}

export function subscribeFinancialEvents(listener: Listener): () => void {
  listeners.add(listener)
  return unsubscribeFinancialEvents.bind(null, listener)
}

export function emitFinancialEvent(event: FinancialEvent) {
  for (const listener of listeners) listener(event)
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: event }))
}

function nowIso() {
  return new Date().toISOString()
}

function newId() {
  return crypto.randomUUID()
}

interface VersionRecord<T> {
  id: string
  effectiveAt: string
  deletedAt: string | null
  value: T
}

function loadVersionRecords<T>(key: string): VersionRecord<T>[] {
  return read<VersionRecord<T>[]>(key, [])
}

function writeVersionRecords<T>(key: string, records: VersionRecord<T>[]) {
  write(key, records)
}

function appendVersionRecord<T>(key: string, record: VersionRecord<T>) {
  const records = loadVersionRecords<T>(key)
  records.push(record)
  writeVersionRecords(key, records)
}

function resolveVersionRecordsAsOf<T>(records: VersionRecord<T>[], asOf: string): VersionRecord<T>[] {
  const latestById = new Map<string, VersionRecord<T>>()
  for (const record of records) {
    if (record.effectiveAt.slice(0, 10) > asOf) continue
    const current = latestById.get(record.id)
    // Later effectiveAt wins; on ties (same millisecond) the record appended later wins
    if (!current || current.effectiveAt <= record.effectiveAt) {
      latestById.set(record.id, record)
    }
  }
  return [...latestById.values()].filter((record) => !record.deletedAt || record.deletedAt.slice(0, 10) > asOf)
}

// ── Business profile (§41) ──

export function emptyProfile(): BusinessProfile {
  return {
    businessId: currentBusinessId(),
    companyId: currentCompanyId(),
    businessName: "",
    businessType: "INDIVIDUAL",
    pkpStatus: false,
    businessStartDate: null,
    fiscalYear: new Date().getFullYear(),
    taxScheme: "NOT_CALCULATED",
    taxReserveConfirmed: 0,
    openingBalance: 0,
    useAccountTracking: false,
    lastBalanceCheckIn: null,
    lastCheckedBalance: null,
    lastCheckInDelta: null,
    onboardingCompletedAt: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  }
}

function ensureProfileHistorySeed(profile: BusinessProfile) {
  if (loadVersionRecords<BusinessProfile>(KEYS.profileHistory).length > 0) return
  writeVersionRecords<BusinessProfile>(KEYS.profileHistory, [
    {
      id: profile.businessId,
      effectiveAt: profile.createdAt,
      deletedAt: null,
      value: profile,
    },
  ])
}

export function loadProfile(): BusinessProfile {
  const profile = read<BusinessProfile>(KEYS.profile, emptyProfile())
  return { ...profile, businessId: currentBusinessId(), companyId: currentCompanyId(), businessName: activeCompanyName || profile.businessName }
}

export function saveProfile(profile: BusinessProfile, event: FinancialEvent = "TAX_PROFILE_UPDATED") {
  assertCompanyWritable()
  const timestamp = nowIso()
  const nextProfile = { ...profile, businessId: currentBusinessId(), companyId: currentCompanyId(), updatedAt: timestamp }
  write(KEYS.profile, nextProfile)
  appendVersionRecord<BusinessProfile>(KEYS.profileHistory, {
    id: currentCompanyId(),
    effectiveAt: timestamp,
    deletedAt: null,
    value: nextProfile,
  })
  emitFinancialEvent(event)
  schedulePocketBaseSync()
}

export function loadProfileHistory(): VersionRecord<BusinessProfile>[] {
  const history = loadVersionRecords<BusinessProfile>(KEYS.profileHistory)
  if (history.length > 0) return history
  const profile = loadProfile()
  ensureProfileHistorySeed(profile)
  return loadVersionRecords<BusinessProfile>(KEYS.profileHistory)
}

// ── Accounts (§31) ──

export function loadAccounts(): Account[] {
  return read<Account[]>(KEYS.accounts, []).map((account) => ({
    ...account,
    bankName: account.bankName ?? null,
    accountHolder: account.accountHolder ?? null,
    accountNumber: account.accountNumber ?? null,
    enabled: account.enabled !== false,
  }))
}

export function saveAccounts(accounts: Account[]) {
  assertCompanyWritable()
  const timestamp = nowIso()
  write(KEYS.accounts, accounts)
  for (const account of accounts) {
    appendVersionRecord<Account>(KEYS.accountHistory, {
      id: account.id,
      effectiveAt: timestamp,
      deletedAt: null,
      value: { ...account, updatedAt: timestamp },
    })
  }
  emitFinancialEvent("ACCOUNT_BALANCE_UPDATED")
  schedulePocketBaseSync()
}

export function loadAccountHistory(): VersionRecord<Account>[] {
  const history = loadVersionRecords<Account>(KEYS.accountHistory)
  if (history.length > 0) return history
  const accounts = loadAccounts()
  if (accounts.length > 0) {
    writeVersionRecords<Account>(
      KEYS.accountHistory,
      accounts.map((account) => ({
        id: account.id,
        effectiveAt: account.createdAt,
        deletedAt: null,
        value: account,
      })),
    )
  }
  return loadVersionRecords<Account>(KEYS.accountHistory)
}

export function upsertAccount(account: Omit<Account, "id" | "createdAt" | "updatedAt"> & { id?: string }) {
  assertCompanyWritable()
  validateFinancialRecord("accounts", account)
  const accounts = loadAccounts()
  const existingIndex = account.id ? accounts.findIndex((candidate) => candidate.id === account.id) : -1
  if (existingIndex >= 0) {
    const updated = { ...accounts[existingIndex], ...account, updatedAt: nowIso() } as Account
    accounts[existingIndex] = updated
    saveAccounts(accounts)
    return updated
  }
  const created: Account = {
    ...account,
    id: newId(),
    createdAt: nowIso(),
    updatedAt: nowIso(),
  } as Account
  saveAccounts([...accounts, created])
  return created
}

export function deleteAccount(id: string) {
  assertCompanyWritable()
  if (loadTransactions().some((transaction) => transaction.accountId === id || transaction.transferAccountId === id)
    || loadRecurringRules().some((rule) => rule.accountId === id)) {
    throw new Error("Rekening masih digunakan oleh transaksi atau aturan berulang")
  }
  const now = nowIso()
  const accounts = loadAccounts()
  const target = accounts.find((account) => account.id === id)
  if (target) {
    appendVersionRecord<Account>(KEYS.accountHistory, {
      id,
      effectiveAt: now,
      deletedAt: now,
      value: { ...target, updatedAt: now },
    })
  }
  saveAccounts(accounts.filter((account) => account.id !== id))
  schedulePocketBaseSync()
}

// ── Transactions (§16–19) ──

export function loadTransactions(): Transaction[] {
  return read<Transaction[]>(KEYS.transactions, []).map(normalizeTransaction)
}

/** Change book membership without changing financial or server-owned fields. */
export function setTransactionAuditIncluded(id: string, included: boolean): Transaction {
  assertCompanyWritable()
  if (typeof included !== "boolean") throw new Error("Penanda audit tidak valid")
  const transactions = loadTransactions()
  const index = transactions.findIndex((transaction) => transaction.id === id)
  if (index < 0) throw new Error("Transaksi tidak ditemukan")
  const updated = { ...transactions[index], auditIncluded: included, updatedAt: nowIso() }
  validateFinancialRecord("transactions", updated)
  transactions[index] = updated
  persistTransactions(transactions)
  appendTransactionVersion(updated)
  emitFinancialEvent("TRANSACTION_UPDATED")
  schedulePocketBaseSync()
  return updated
}

function persistTransactions(transactions: Transaction[]) {
  write(KEYS.transactions, transactions.map(normalizeTransaction))
}

function normalizeTransaction(transaction: Transaction): Transaction {
  return {
    ...transaction,
    businessId: currentBusinessId(),
    companyId: currentCompanyId(),
    taxClassification: transaction.taxClassification ?? transaction.classification,
    attachmentDataUrl: transaction.attachmentDataUrl ?? null,
    receivableTransactionId: transaction.receivableTransactionId ?? null,
    receivableDueDate: transaction.receivableDueDate ?? null,
    relatedInvoiceId: transaction.relatedInvoiceId ?? null,
  }
}

export function loadTransactionHistory(): VersionRecord<Transaction>[] {
  const history = loadVersionRecords<Transaction>(KEYS.transactionHistory)
  if (history.length > 0) return history
  const transactions = loadTransactions()
  if (transactions.length > 0) {
    writeVersionRecords<Transaction>(
      KEYS.transactionHistory,
      transactions.map((transaction) => ({
        id: transaction.id,
        effectiveAt: transaction.createdAt,
        deletedAt: null,
        value: transaction,
      })),
    )
  }
  return loadVersionRecords<Transaction>(KEYS.transactionHistory)
}

function appendTransactionVersion(transaction: Transaction, deletedAt: string | null = null) {
  appendVersionRecord<Transaction>(KEYS.transactionHistory, {
    id: transaction.id,
    effectiveAt: deletedAt ?? transaction.updatedAt,
    deletedAt,
    value: transaction,
  })
}

export function createTransaction(input: NewTransaction): Transaction {
  return createTransactionRecord(input)
}

/** Reconcile a transaction that was atomically created by a backend command.
 * It is already persisted remotely, so this deliberately does not enqueue a
 * second sync mutation. */
export function reconcileServerTransaction(transaction: Transaction): boolean {
  if (transaction.businessId !== currentBusinessId() || transaction.companyId !== currentCompanyId()) return false
  const normalized = normalizeTransaction(transaction)
  const existing = loadTransactions()
  const previous = existing.find((item) => item.id === normalized.id)
  if (previous && JSON.stringify(previous) === JSON.stringify(normalized)) return true
  persistTransactions([normalized, ...existing.filter((item) => item.id !== normalized.id)])
  appendTransactionVersion(normalized)
  emitFinancialEvent(previous ? "TRANSACTION_UPDATED" : "TRANSACTION_CREATED")
  return true
}

/** Remove a transaction that a backend correction already tombstoned. This
 * mirrors the authoritative state without creating an outbox delete. */
export function reconcileServerTransactionDeletion(transaction: Transaction): boolean {
  if (transaction.businessId !== currentBusinessId() || transaction.companyId !== currentCompanyId()) return false
  const existing = loadTransactions(); const previous = existing.find((item) => item.id === transaction.id); if (!previous) return true
  persistTransactions(existing.filter((item) => item.id !== transaction.id)); appendTransactionVersion(previous, transaction.updatedAt || nowIso()); emitFinancialEvent("TRANSACTION_DELETED"); return true
}

function createTransactionRecord(input: NewTransaction, stableId: string = newId()): Transaction {
  return createTransactionBatch([{ input, id: stableId }])[0]
}

/** Validate every entry before saving a group of related payments. */
export function createTransactions(inputs: NewTransaction[]): Transaction[] {
  return createTransactionBatch(inputs.map((input) => ({ input, id: newId() })))
}

function createTransactionBatch(entries: { input: NewTransaction; id: string }[]): Transaction[] {
  assertCompanyWritable()
  if (!entries.length) return []
  const timestamp = nowIso()
  const transactions = entries.map(({ input, id }): Transaction => {
    validateFinancialRecord("transactions", input)
    validateTransactionLinks(input)
    return {
      ...input,
      taxClassification: input.taxClassification ?? input.classification,
      attachmentDataUrl: input.attachmentDataUrl ?? null,
      id,
      businessId: currentBusinessId(),
      companyId: currentCompanyId(),
      createdAt: timestamp,
      updatedAt: timestamp,
    }
  })
  persistTransactions([...transactions, ...loadTransactions()])
  for (const transaction of transactions) {
    appendTransactionVersion(transaction)
    if (transaction.classificationSource === "USER" && transaction.description.trim()) {
      recordCorrection(
        transaction.description,
        transaction.categoryId,
        transaction.classification,
        transaction.direction,
      )
    }
  }
  emitFinancialEvent("TRANSACTION_CREATED")
  schedulePocketBaseSync()
  return transactions
}

export function updateTransaction(id: string, patch: Partial<NewTransaction>): Transaction | null {
  assertCompanyWritable()
  const transactions = loadTransactions()
  const index = transactions.findIndex((candidate) => candidate.id === id)
  if (index < 0) return null
  const before = transactions[index]
  validateFinancialRecord("transactions", { ...before, ...patch })
  validateTransactionLinks({ ...before, ...patch }, id)
  const updated = normalizeTransaction({
    ...before,
    ...patch,
    // Changing the classification without an explicit tax override should
    // update the derived tax classification instead of retaining stale data.
    taxClassification: patch.taxClassification ?? (patch.classification !== undefined && patch.classification !== before.classification
      ? patch.classification
      : before.taxClassification ?? before.classification),
    updatedAt: nowIso(),
  })
  if (before.classification === "RECEIVABLE_CREATED" && updated.classification !== "RECEIVABLE_CREATED"
    && transactions.some((transaction) => transaction.id !== id && transaction.receivableTransactionId === id)) {
    throw new Error("Piutang masih memiliki pembayaran terkait")
  }
  transactions[index] = updated
  persistTransactions(transactions)
  appendTransactionVersion(updated)
  const reclassified =
    before.classification !== updated.classification || before.categoryId !== updated.categoryId
  if (updated.classificationSource === "USER" && updated.description.trim()) {
    recordCorrection(
      updated.description,
      updated.categoryId,
      updated.classification,
      updated.direction,
    )
  }
  emitFinancialEvent(reclassified ? "TRANSACTION_RECLASSIFIED" : "TRANSACTION_UPDATED")
  schedulePocketBaseSync()
  return updated
}

function validateTransactionLinks(transaction: Pick<Transaction, "accountId" | "transferAccountId" | "classification" | "direction" | "receivableTransactionId" | "relatedInvoiceId">, editingId?: string) {
  const accountIds = new Set(loadAccounts().map((account) => account.id))
  if (transaction.accountId && !accountIds.has(transaction.accountId)) throw new Error("Rekening bukan milik company aktif")
  if (transaction.transferAccountId && !accountIds.has(transaction.transferAccountId)) throw new Error("Rekening tujuan bukan milik company aktif")
  if (transaction.relatedInvoiceId && (transaction.direction !== "MONEY_OUT" || transaction.classification === "INTERNAL_TRANSFER")) {
    throw new Error("Hanya uang keluar yang dapat dikaitkan dengan invoice")
  }
  if (transaction.classification === "RECEIVABLE_PAYMENT") {
    const source = loadTransactions().find((item) => item.id !== editingId && item.id === transaction.receivableTransactionId)
    if (!source || source.classification !== "RECEIVABLE_CREATED" || source.companyId !== currentCompanyId()) {
      throw new Error("Piutang asal bukan milik company aktif")
    }
  }
}

export function deleteTransaction(id: string) {
  assertCompanyWritable()
  const now = nowIso()
  const transactions = loadTransactions()
  const target = transactions.find((transaction) => transaction.id === id)
  if (target?.classification === "RECEIVABLE_CREATED" && transactions.some((transaction) => transaction.receivableTransactionId === id)) {
    throw new Error("Piutang masih memiliki pembayaran terkait")
  }
  if (target) {
    appendTransactionVersion(target, now)
  }
  persistTransactions(transactions.filter((transaction) => transaction.id !== id))
  emitFinancialEvent("TRANSACTION_DELETED")
  schedulePocketBaseSync()
}

export function duplicateTransaction(id: string): Transaction | null {
  const source = loadTransactions().find((transaction) => transaction.id === id)
  if (!source) return null
  const rest: Omit<Transaction, "id" | "createdAt" | "updatedAt"> = {
    ...source,
    auditIncluded: false,
    description: `${source.description} (salinan)`,
    // A duplicate is a new entry draft for today; the original remains
    // unchanged and the user can edit the copy before saving it.
    transactionDate: todayIsoDate(),
  }
  return createTransaction(rest)
}

// ── Review queue (§24) ──

export function needsReviewTransactions(): Transaction[] {
  return loadTransactions().filter((transaction) => transaction.reviewStatus === "NEEDS_REVIEW")
}

/** Resolve a review-queue item by picking a classification (quick buttons, §24). */
export function resolveReview(id: string, classification: Transaction["classification"], categoryId: string | null) {
  return updateTransaction(id, {
    classification,
    taxClassification: classification,
    categoryId,
    classificationSource: "USER",
    classificationConfidence: 1,
    reviewStatus: "ACCEPTED",
  })
}

// ── Corrections / learning data (§25 — capture only; activation in Phase 2) ──

export function loadCorrections(): CorrectionPattern[] {
  return read<CorrectionPattern[]>(KEYS.corrections, [])
}

/**
 * When a user overrides a system suggestion, store the pattern so similar
 * descriptions get classified from HISTORICAL_PATTERN in the future.
 */
export function recordCorrection(
  description: string,
  categoryId: string | null,
  classification: Transaction["classification"],
  direction: Transaction["direction"],
) {
  assertCompanyWritable()
  const token = patternToken(description)
  if (!token) return
  const corrections = loadCorrections()
  const existing = corrections.find((candidate) => candidate.token === token)
  if (existing) {
    existing.occurrences += 1
    existing.categoryId = categoryId
    existing.classification = classification
    existing.direction = direction
    existing.updatedAt = nowIso()
  } else {
    corrections.push({
      id: newId(),
      token,
      categoryId,
      classification,
      direction,
      occurrences: 1,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    })
  }
  write(KEYS.corrections, corrections)
  schedulePocketBaseSync()
}

export function deleteCorrection(id: string) {
  assertCompanyWritable()
  write(KEYS.corrections, loadCorrections().filter((pattern) => pattern.id !== id))
  schedulePocketBaseSync()
}

export function clearCorrections() {
  assertCompanyWritable()
  write(KEYS.corrections, [])
  schedulePocketBaseSync()
}

// ── Reserves (§47) ──

export function loadReserves(): Reserve[] {
  return read<Reserve[]>(KEYS.reserves, [])
}

export function loadReserveHistory(): VersionRecord<Reserve>[] {
  const history = loadVersionRecords<Reserve>(KEYS.reserveHistory)
  if (history.length > 0) return history
  const reserves = loadReserves()
  if (reserves.length > 0) {
    writeVersionRecords<Reserve>(
      KEYS.reserveHistory,
      reserves.map((reserve) => ({
        id: reserve.id,
        effectiveAt: reserve.createdAt,
        deletedAt: null,
        value: reserve,
      })),
    )
  }
  return loadVersionRecords<Reserve>(KEYS.reserveHistory)
}

function appendReserveVersion(reserve: Reserve, deletedAt: string | null = null) {
  appendVersionRecord<Reserve>(KEYS.reserveHistory, {
    id: reserve.id,
    effectiveAt: deletedAt ?? reserve.updatedAt,
    deletedAt,
    value: reserve,
  })
}

export function createReserve(input: Omit<Reserve, "id" | "status" | "createdAt" | "updatedAt">): Reserve {
  assertCompanyWritable()
  const timestamp = nowIso()
  const reserve: Reserve = {
    ...input,
    id: newId(),
    status: "ACTIVE",
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  write(KEYS.reserves, [reserve, ...loadReserves()])
  appendReserveVersion(reserve)
  emitFinancialEvent("RESERVE_CREATED")
  schedulePocketBaseSync()
  return reserve
}

export function updateReserve(id: string, patch: Partial<Pick<Reserve, "name" | "amount" | "dueDate" | "status">>) {
  assertCompanyWritable()
  const reserves = loadReserves()
  const index = reserves.findIndex((reserve) => reserve.id === id)
  if (index < 0) return null
  validateFinancialRecord("reserves", { ...reserves[index], ...patch })
  reserves[index] = { ...reserves[index], ...patch, updatedAt: nowIso() }
  write(KEYS.reserves, reserves)
  appendReserveVersion(reserves[index])
  emitFinancialEvent(patch.status === "CANCELLED" ? "RESERVE_REMOVED" : "RESERVE_UPDATED")
  schedulePocketBaseSync()
  return reserves[index]
}

export function removeReserve(id: string) {
  assertCompanyWritable()
  const now = nowIso()
  const reserves = loadReserves()
  const target = reserves.find((reserve) => reserve.id === id)
  if (target) {
    appendReserveVersion(target, now)
  }
  write(KEYS.reserves, reserves.filter((reserve) => reserve.id !== id))
  emitFinancialEvent("RESERVE_REMOVED")
  schedulePocketBaseSync()
}

// ── Recurring rules (§30 — Phase 3 auto-creation, confirmation-gated) ──

export function loadRecurringRules(): RecurringRule[] {
  return read<RecurringRule[]>(KEYS.recurringRules, [])
}

function persistRecurringRules(rules: RecurringRule[]) {
  write(KEYS.recurringRules, rules)
}

export function createRecurringRule(
  input: Omit<RecurringRule, "id" | "lastRun" | "createdCount" | "createdAt" | "updatedAt">,
): RecurringRule {
  assertCompanyWritable()
  const timestamp = nowIso()
  const rule: RecurringRule = {
    ...input,
    id: newId(),
    lastRun: null,
    createdCount: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  persistRecurringRules([...loadRecurringRules(), rule])
  schedulePocketBaseSync()
  return rule
}

export function updateRecurringRule(id: string, patch: Partial<Pick<RecurringRule, "autoCreate" | "amount" | "nextRun" | "description">>) {
  assertCompanyWritable()
  const rules = loadRecurringRules()
  const index = rules.findIndex((rule) => rule.id === id)
  if (index < 0) return null
  validateFinancialRecord("recurringRules", { ...rules[index], ...patch })
  rules[index] = { ...rules[index], ...patch, updatedAt: nowIso() }
  persistRecurringRules(rules)
  schedulePocketBaseSync()
  return rules[index]
}

export function deleteRecurringRule(id: string) {
  assertCompanyWritable()
  persistRecurringRules(loadRecurringRules().filter((rule) => rule.id !== id))
  schedulePocketBaseSync()
}

export function resolveProfileAsOf(asOf: string, currentProfile = loadProfile()): BusinessProfile {
  const history = loadProfileHistory()
  const resolved = resolveVersionRecordsAsOf(history, asOf)
  return resolved.at(-1)?.value ?? currentProfile
}

export function resolveAccountsAsOf(asOf: string, currentAccounts = loadAccounts()): Account[] {
  const history = loadAccountHistory()
  if (history.length === 0) return currentAccounts
  return resolveVersionRecordsAsOf(history, asOf).map((record) => record.value)
}

export function resolveTransactionsAsOf(asOf: string, currentTransactions = loadTransactions()): Transaction[] {
  const history = loadTransactionHistory()
  if (history.length === 0) return currentTransactions.filter((transaction) => transaction.transactionDate <= asOf)
  return resolveVersionRecordsAsOf(history, asOf)
    .map((record) => record.value)
    .filter((transaction) => transaction.transactionDate <= asOf)
}

export function resolveReservesAsOf(asOf: string, currentReserves = loadReserves()): Reserve[] {
  const history = loadReserveHistory()
  if (history.length === 0) return currentReserves.filter((reserve) => reserve.createdAt.slice(0, 10) <= asOf)
  return resolveVersionRecordsAsOf(history, asOf).map((record) => record.value)
}

function addMonthsToIso(iso: string, months: number): string {
  const [year, month, day] = iso.split("-").map(Number)
  const date = new Date(year, month - 1 + months, 1)
  const daysInTarget = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  date.setDate(Math.min(Math.max(day, 1), 28, daysInTarget))
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

/**
 * §30 / ROADMAP Phase 3 — create transactions from confirmed recurring rules.
 * Only rules with `autoCreate: true` (explicitly enabled by the user, which is
 * the required confirmation step for the pattern) are processed. Idempotent:
 * safe to call on every app start.
 */
export function processRecurringRules(todayIso = todayIsoDate()): Transaction[] {
  if (!activeCompanyWritable) return []
  const created: Transaction[] = []
  const rules = loadRecurringRules()
  let changed = false
  for (const rule of rules) {
    if (!rule.autoCreate) continue
    let guard = 0
    while (rule.nextRun <= todayIso && guard < 3) {
      const occurrenceDate = rule.nextRun
      const occurrenceId = `recurring-${rule.id}-${occurrenceDate}`
      const alreadyCreated = loadTransactions().some((transaction) => transaction.id === occurrenceId)
      const createdTransaction = alreadyCreated ? null : createTransactionRecord({
        direction: rule.direction,
        amount: rule.amount,
        currency: "IDR",
        transactionDate: occurrenceDate,
        description: rule.description,
        notes: "Dibuat otomatis dari transaksi berulang",
        categoryId: rule.categoryId,
        paymentMethod: rule.paymentMethod,
        supplierCustomer: "",
        tags: "",
        accountId: rule.accountId,
        transferAccountId: null,
        attachmentName: null,
        attachmentDataUrl: null,
        classification: rule.classification,
        taxClassification: rule.classification,
        businessRelevance: "BUSINESS",
        classificationSource: "SYSTEM",
        classificationConfidence: 1,
        reviewStatus: "AUTO_ACCEPTED",
      }, occurrenceId)
      if (createdTransaction) created.push(createdTransaction)
      rule.lastRun = occurrenceDate
      rule.nextRun = addMonthsToIso(rule.nextRun, 1)
      rule.createdCount += 1
      changed = true
      guard += 1
    }
  }
  if (changed) persistRecurringRules(rules)
  if (changed) schedulePocketBaseSync()
  return created
}

// ── Settings (§22 — configurable thresholds) ──

export function loadSettings(): AppSettings {
  return read<AppSettings>(KEYS.settings, { autoAccept: DEFAULT_THRESHOLDS.autoAccept, needsReview: DEFAULT_THRESHOLDS.needsReview })
}

export function saveSettings(settings: AppSettings) {
  assertCompanyWritable()
  validateFinancialRecord("settings", settings)
  write(KEYS.settings, settings)
  emitFinancialEvent("SETTINGS_UPDATED")
  schedulePocketBaseSync()
}

// ── Onboarding / data management ──

export function isOnboarded(): boolean {
  return loadProfile().onboardingCompletedAt !== null
}

export async function resetAllData(options: { remoteAlreadyReset?: boolean } = {}) {
  assertCompanyWritable()
  const cleanup: Promise<unknown>[] = []
  const resetKey = scopedStorageKey(RESET_PENDING_KEY)
  if (!options.remoteAlreadyReset) {
    const resetAt = new Date().toISOString()
    try { window.localStorage.setItem(resetKey, resetAt) } catch { notifyStorageWarning() }
    cleanup.push(mirrorState(resetKey, resetAt).catch(() => notifyStorageWarning()))
  } else {
    try { window.localStorage.removeItem(resetKey) } catch { /* ignore */ }
    cleanup.push(clearMirroredState(resetKey).catch(() => undefined))
  }
  for (const key of Object.values(KEYS)) {
    const storageKey = scopedStorageKey(key)
    try {
      window.localStorage.removeItem(storageKey)
      memoryState.delete(storageKey)
    } catch {
      // ignore
    }
    cleanup.push(clearMirroredState(storageKey).catch(() => undefined))
  }
  const draftPrefix = scopedStorageKey("jornal.transaction-draft.")
  try {
    for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
      const key = window.localStorage.key(index)
      if (key?.startsWith(draftPrefix)) window.localStorage.removeItem(key)
    }
  } catch { /* storage may be unavailable; durable cleanup still runs */ }
  cleanup.push(clearMirroredStateByPrefix(draftPrefix).catch(() => undefined))
  cleanup.push(acknowledgeOutbox(Object.values(KEYS).map((key) => scopedStorageKey(key))).catch(() => undefined))
  emitFinancialEvent("TAX_PROFILE_UPDATED")
  await Promise.all(cleanup)
  if (!options.remoteAlreadyReset) schedulePocketBaseSync()
}

export interface LocalDataExport {
  format: "jornal-local-export"
  version: 1 | 2
  scope: string
  tenantId?: string
  companyId?: string
  companyName?: string
  dataEpoch?: number
  schemaVersion?: number
  exportedAt: string
  data: Record<string, unknown>
}

/** Create a credential-free backup of the active tenant's local data. */
export function exportLocalData(): LocalDataExport {
  const data: Record<string, unknown> = {}
  for (const key of Object.values(KEYS)) data[key] = read<unknown>(key, null)
  try {
    const prefix = scopedStorageKey("jornal.transaction-draft.")
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index)
      if (!key?.startsWith(prefix)) continue
      const raw = window.localStorage.getItem(key)
      if (raw) data[key] = JSON.parse(raw)
    }
  } catch { /* backups still include the core state when storage is restricted */ }
  return {
    format: "jornal-local-export", version: 2, scope: getDataScope(),
    tenantId: activeTenantId, companyId: activeCompanyId, companyName: activeCompanyName,
    dataEpoch: activeDataEpoch, schemaVersion: 2,
    exportedAt: nowIso(), data,
  }
}

/**
 * Validate and restore a backup into the currently selected tenant. The
 * envelope is checked before any write occurs; credentials and signed URLs
 * are intentionally not part of the export format.
 */
export function importLocalData(candidate: unknown): { imported: number } {
  assertCompanyWritable()
  if (!candidate || typeof candidate !== "object") throw new Error("File backup tidak valid")
  const envelope = candidate as Partial<LocalDataExport>
  if (envelope.format !== "jornal-local-export" || ![1, 2].includes(Number(envelope.version)) || !envelope.data || typeof envelope.data !== "object") {
    throw new Error("Format backup Jornal tidak dikenali")
  }
  const sameV2Scope = envelope.version === 2
    && envelope.scope === getDataScope()
    && envelope.tenantId === activeTenantId
    && envelope.companyId === activeCompanyId
  const acceptsLegacy = envelope.version === 1
    && activeCompanyLegacyDefault
    && (envelope.scope === activeTenantId || envelope.scope === getDataScope())
  if (!sameV2Scope && !acceptsLegacy) {
    throw new Error("Backup ini milik ruang data lain. Masuk ke akun yang sesuai lalu coba lagi.")
  }
  const draftPrefix = scopedStorageKey("jornal.transaction-draft.")
  const entries = Object.entries(envelope.data).filter(([key]) =>
    Object.values(KEYS).includes(key as typeof KEYS[keyof typeof KEYS]) || key.startsWith(draftPrefix),
  )
  if (entries.length === 0) throw new Error("Backup tidak berisi data Jornal")
  const arrayKeys = new Set<string>([
    KEYS.transactions, KEYS.transactionHistory, KEYS.accounts, KEYS.accountHistory, KEYS.profileHistory,
    KEYS.reserves, KEYS.reserveHistory, KEYS.corrections, KEYS.recurringRules, KEYS.syncConflicts,
  ])
  for (const [storageKey, value] of entries) {
    const valid = value === null || (storageKey.startsWith(draftPrefix)
      ? Boolean(value && typeof value === "object" && !Array.isArray(value))
      : arrayKeys.has(storageKey)
        ? Array.isArray(value)
        : typeof value === "object" && !Array.isArray(value))
    if (!valid) throw new Error(`Data backup untuk ${storageKey} tidak valid`)
    validateStoredFinancialData(storageKey, value)
  }
  const data = envelope.data
  const accounts = Array.isArray(data[KEYS.accounts]) ? data[KEYS.accounts] as Array<{ id?: unknown }> : []
  const transactions = Array.isArray(data[KEYS.transactions]) ? data[KEYS.transactions] as Array<Record<string, unknown>> : []
  const recurringRules = Array.isArray(data[KEYS.recurringRules]) ? data[KEYS.recurringRules] as Array<Record<string, unknown>> : []
  const accountIds = new Set(accounts.map((account) => String(account.id ?? "")).filter(Boolean))
  const transactionById = new Map(transactions.map((transaction) => [String(transaction.id ?? ""), transaction]))
  for (const item of [...transactions, ...recurringRules]) {
    for (const field of ["accountId", "transferAccountId"] as const) {
      if (item[field] && !accountIds.has(String(item[field]))) throw new Error(`Referensi ${field} berada di luar company backup`)
    }
  }
  for (const transaction of transactions) {
    if (transaction.businessId && transaction.businessId !== activeTenantId) throw new Error("Transaksi pada backup dimiliki tenant lain")
    if (transaction.companyId && transaction.companyId !== activeCompanyId) throw new Error("Transaksi pada backup berada di luar company aktif")
    if (transaction.classification !== "RECEIVABLE_PAYMENT") continue
    const source = transactionById.get(String(transaction.receivableTransactionId ?? ""))
    if (!source || source.classification !== "RECEIVABLE_CREATED") throw new Error("Referensi piutang pada backup tidak valid")
  }
  for (const [storageKey, value] of entries) {
    const key = Object.entries(KEYS).find(([, valueKey]) => valueKey === storageKey)?.[0] as keyof typeof KEYS | undefined
    if (key) write(KEYS[key], value)
    else {
      window.localStorage.setItem(storageKey, JSON.stringify(value))
      void mirrorState(storageKey, value).catch(() => undefined)
    }
  }
  emitFinancialEvent("TAX_PROFILE_UPDATED")
  schedulePocketBaseSync()
  return { imported: entries.length }
}
