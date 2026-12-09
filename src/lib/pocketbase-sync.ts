import type { Account, AppSettings, BusinessProfile, CompanyScope, CorrectionPattern, RecurringRule, Reserve, Transaction } from "./types"
import { getCompanyScope, invalidateLocalMemory, KEYS, RESET_PENDING_KEY, scopedStorageKey, storageKeyForScope } from "./store"
import { pb } from "./pb"
import { acknowledgeOutboxSnapshots, clearMirroredState, listOutbox, mirrorState, persistState, restoreState } from "./local-db"

type EntityName =
  | "profile"
  | "settings"
  | "accounts"
  | "transactions"
  | "reserves"
  | "corrections"
  | "recurringRules"
  | "profileHistory"
  | "accountHistory"
  | "transactionHistory"
  | "reserveHistory"

type LocalStateMap = {
  profile: BusinessProfile | null
  settings: AppSettings | null
  accounts: Account[]
  transactions: Transaction[]
  reserves: Reserve[]
  corrections: CorrectionPattern[]
  recurringRules: RecurringRule[]
  profileHistory: Array<{ id: string; effectiveAt: string; deletedAt: string | null; value: BusinessProfile }>
  accountHistory: Array<{ id: string; effectiveAt: string; deletedAt: string | null; value: Account }>
  transactionHistory: Array<{ id: string; effectiveAt: string; deletedAt: string | null; value: Transaction }>
  reserveHistory: Array<{ id: string; effectiveAt: string; deletedAt: string | null; value: Reserve }>
}

interface PocketBaseRecord {
  id: string
  entity: EntityName
  app_id: string
  business_id: string
  company_id?: string
  data_epoch?: number
  payload: unknown
  attachment?: string | null
  updated: string
  created: string
  revision?: number
  deleted_at?: string | null
}

const COLLECTION = "jornal_records"
export const CLIENT_UPDATE_REQUIRED_EVENT = "jornal:client-update-required"

function companyScope(): CompanyScope {
  const scope = getCompanyScope()
  return scope
}

function sameScope(a: CompanyScope, b = companyScope()) {
  return a.actorUserId === b.actorUserId && a.ownerTenantId === b.ownerTenantId && a.companyId === b.companyId && a.dataEpoch === b.dataEpoch && a.membershipRevision === b.membershipRevision
}

let testUrlOverride: string | null = null
let syncGeneration = 0
const activeRequestControllers = new Set<AbortController>()
export type SyncStatus = "idle" | "syncing" | "synced" | "retrying" | "failed"
export interface SyncConflict {
  id: string
  message: string
  entity?: string
  appId?: string
  localPayload?: unknown
  remotePayload?: unknown
  remoteRevision?: number
  occurredAt: string
}

const CONFLICT_ENTITY_LABELS: Record<string, string> = {
  profile: "profil usaha",
  settings: "pengaturan",
  accounts: "akun keuangan",
  transactions: "transaksi",
  reserves: "dana cadangan",
  corrections: "pola klasifikasi",
  recurringRules: "transaksi berulang",
  profileHistory: "riwayat profil",
  accountHistory: "riwayat akun",
  transactionHistory: "riwayat transaksi",
  reserveHistory: "riwayat dana cadangan",
}

function conflictPayloadItem(payload: unknown, appId?: string, entity?: string) {
  if (!appId || !Array.isArray(payload)) return payload
  return payload.find((item) => item && typeof item === "object" && (
    (item as { id?: string }).id === appId
    || (entity ? entityAppId(entity as EntityName, item) === appId : false)
  ))
}

/** Human-readable conflict name. Internal record IDs must never be user-facing. */
export function syncConflictLabel(conflict: SyncConflict) {
  const label = CONFLICT_ENTITY_LABELS[conflict.entity ?? ""] ?? "data"
  const payload = conflictPayloadItem(conflict.localPayload, conflict.appId, conflict.entity)
    ?? conflictPayloadItem(conflict.remotePayload, conflict.appId, conflict.entity)
  if (!payload || typeof payload !== "object") return label
  const value = payload as { name?: unknown; businessName?: unknown; description?: unknown; value?: unknown }
  const nested = value.value && typeof value.value === "object"
    ? value.value as { name?: unknown; businessName?: unknown; description?: unknown }
    : undefined
  const detail = [value.name, value.businessName, value.description, nested?.name, nested?.businessName, nested?.description]
    .find((candidate) => typeof candidate === "string" && candidate.trim())
  return detail ? `${label} “${String(detail).trim()}”` : label
}

const INTERNAL_CONFLICT_FIELDS = new Set([
  "id", "businessId", "companyId", "tenantId", "dataEpoch", "membershipRevision",
  "revision", "createdAt", "updatedAt", "attachmentDataUrl", "attachmentRemoteUrl",
])

function redactConflictPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactConflictPayload)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !INTERNAL_CONFLICT_FIELDS.has(key))
      .map(([key, item]) => [key, redactConflictPayload(item)]),
  )
}

export function syncConflictDisplayPayload(conflict: SyncConflict, source: "local" | "remote") {
  const payload = source === "local" ? conflict.localPayload : conflict.remotePayload
  return redactConflictPayload(conflictPayloadItem(payload, conflict.appId, conflict.entity))
}
interface ScopeRuntime {
  syncQueued: boolean
  hydrationStarted: boolean
  hydrationState: "idle" | "ready" | "unavailable"
  syncStatus: SyncStatus
  running?: Promise<unknown>
  hydration?: Promise<boolean>
}

const scopeRuntimes = new Map<string, ScopeRuntime>()
const syncStatusListeners = new Set<(status: SyncStatus) => void>()
const revisionMemory = new Map<string, Record<string, number>>()

function scopeId(scope: CompanyScope) {
  return `${scope.actorUserId}:${scope.ownerTenantId}:${scope.companyId}:${scope.dataEpoch}:${scope.membershipRevision}`
}

function runtimeFor(scope = companyScope()) {
  const id = scopeId(scope)
  let runtime = scopeRuntimes.get(id)
  if (!runtime) {
    runtime = { syncQueued: false, hydrationStarted: false, hydrationState: "idle", syncStatus: "idle" }
    scopeRuntimes.set(id, runtime)
  }
  return runtime
}

function revisionKey(scope: CompanyScope) { return storageKeyForScope(scope, "remote-revisions.v1") }
function fingerprintKey(scope: CompanyScope) { return storageKeyForScope(scope, "remote-payload-fingerprints.v1") }
function revisionId(entity: EntityName, appId: string) { return `${entity}:${appId}` }
function loadRevisions(scope: CompanyScope): Record<string, number> {
  const key = revisionKey(scope)
  const cached = revisionMemory.get(key)
  if (cached) return cached
  try {
    const revisions = JSON.parse(window.localStorage.getItem(key) || "{}") as Record<string, number>
    revisionMemory.set(key, revisions)
    return revisions
  } catch { return {} }
}
function baseRevision(scope: CompanyScope, entity: EntityName, appId: string) { return loadRevisions(scope)[revisionId(entity, appId)] }
function persistRevisions(scope: CompanyScope, revisions: Record<string, number>) {
  revisionMemory.set(revisionKey(scope), revisions)
  try { window.localStorage.setItem(revisionKey(scope), JSON.stringify(revisions)) } catch { /* conflicts still fail closed when storage is unavailable */ }
  void mirrorState(revisionKey(scope), revisions).catch(() => undefined)
}
function saveBaseRevision(scope: CompanyScope, entity: EntityName, appId: string, revision: number) {
  const revisions = loadRevisions(scope); revisions[revisionId(entity, appId)] = revision
  persistRevisions(scope, revisions)
}

function loadFingerprints(scope: CompanyScope): Record<string, string> {
  try { return JSON.parse(window.localStorage.getItem(fingerprintKey(scope)) || "{}") as Record<string, string> } catch { return {} }
}

function saveFingerprints(scope: CompanyScope, fingerprints: Record<string, string>) {
  try { window.localStorage.setItem(fingerprintKey(scope), JSON.stringify(fingerprints)) } catch { /* optional optimization */ }
  void mirrorState(fingerprintKey(scope), fingerprints).catch(() => undefined)
}

/** Register a transaction already committed by an atomic backend command.
 * The local reconciliation may enqueue its containing array, but the next
 * sync must treat this exact server revision as its base instead of reporting
 * a false cross-device conflict. */
export function acceptServerTransactionRevision(appId: string, revision: number, scope = companyScope()) {
  if (!appId || !Number.isInteger(revision) || revision < 1) return
  saveBaseRevision(scope, "transactions", appId, revision)
}

export function getSyncStatus() {
  return runtimeFor().syncStatus
}
export function getLastSyncAt(scope = companyScope()) { try { return window.localStorage.getItem(storageKeyForScope(scope, "sync-last-success.v1")) } catch { return null } }

/** Distinguishes a known empty account from a backend we could not reach. */
export function getHydrationState() {
  return runtimeFor().hydrationState
}

export function subscribeSyncStatus(listener: (status: SyncStatus) => void) {
  syncStatusListeners.add(listener)
  return () => { syncStatusListeners.delete(listener) }
}

function setSyncStatus(status: SyncStatus, scope = companyScope()) {
  runtimeFor(scope).syncStatus = status
  if (sameScope(scope)) for (const listener of syncStatusListeners) listener(status)
}

export function loadSyncConflicts(scope = companyScope()): SyncConflict[] {
  try {
    const raw = window.localStorage.getItem(storageKeyForScope(scope, KEYS.syncConflicts))
    return raw ? JSON.parse(raw) as SyncConflict[] : []
  } catch { return [] }
}

export async function resolveSyncConflict(id: string, choice: "local" | "remote", scope = companyScope(), scheduleAfter = true) {
  const runtime = runtimeFor(scope)
  // A focus/reconnect sync may still be running when the user taps a choice.
  // Wait for it, then reserve the same per-company lane so a background sync
  // cannot race the conflict PATCH and invalidate its freshly read revision.
  if (runtime.running) await runtime.running.catch(() => undefined)
  const run = resolveSyncConflictUnsafe(id, choice, scope)
  runtime.running = run
  let resolved = false
  try {
    resolved = await run
    return resolved
  } finally {
    if (runtime.running === run) runtime.running = undefined
    // The chosen record is already reconciled atomically. A later sync can
    // safely advance the shared array outbox and surface the next record (if
    // any) without racing this resolution.
    if (resolved && scheduleAfter) schedulePocketBaseSync(scope)
  }
}

async function resolveSyncConflictUnsafe(id: string, choice: "local" | "remote", scope: CompanyScope) {
  const conflicts = loadSyncConflicts(scope)
  const conflict = conflicts.find((item) => item.id === id)
  if (!conflict || !conflict.entity) return false
  const entity = conflict.entity as EntityName
  const key = entityKey(entity)
  const storageKey = storageKeyForScope(scope, key)
  const current = localJson<unknown>(key, null, scope)
  const currentLocalValue = Array.isArray(current) && conflict.appId
    ? conflictPayloadItem(current, conflict.appId, entity)
    : current
  const capturedLocalValue = conflictPayloadItem(conflict.localPayload, conflict.appId, entity)
  let remotePayload = conflict.remotePayload
  let remoteRevision = conflict.remoteRevision
  if (conflict.appId) {
    try {
      const live = (await listRecords(entity, conflict.appId, scope)).find((record) => record.app_id === conflict.appId)
      if (!live) throw new Error("Data konflik di server sudah berubah. Muat ulang aplikasi lalu coba lagi.")
      remotePayload = live.payload
      remoteRevision = Number(live.revision || 0)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Data konflik")) throw error
      // Keep the conflict until the current server revision can be verified.
      throw new Error("Server belum dapat dihubungi. Periksa koneksi lalu coba lagi.", { cause: error })
    }
  }
  const selected = choice === "remote" ? remotePayload : capturedLocalValue ?? currentLocalValue
  if (selected === undefined) throw new Error("Data konflik tidak lengkap. Muat ulang aplikasi lalu coba lagi.")
  const remoteUpdatedAt = remotePayload && typeof remotePayload === "object"
    ? Date.parse(String((remotePayload as { updatedAt?: unknown }).updatedAt ?? ""))
    : Number.NaN
  const resolutionTime = new Date(Math.max(Date.now(), Number.isFinite(remoteUpdatedAt) ? remoteUpdatedAt + 1 : 0)).toISOString()
  const value = choice === "local" && selected && typeof selected === "object"
    ? { ...(selected as Record<string, unknown>), updatedAt: resolutionTime }
    : selected
  try {
    if (Array.isArray(current) && value && typeof value === "object" && "id" in value) {
      const selectedId = conflict.appId ?? entityAppId(entity, value)
      const found = current.some((item) => entityAppId(entity, item) === selectedId)
      const next = found
        ? current.map((item) => entityAppId(entity, item) === selectedId ? value : item)
        : [...current, value]
      window.localStorage.setItem(storageKey, JSON.stringify(next))
      await persistState(storageKey, next)
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(value))
      await persistState(storageKey, value)
    }
  } catch {
    throw new Error("Pilihan belum dapat disimpan di perangkat. Pastikan ruang penyimpanan browser tersedia lalu coba lagi.")
  }
  if (conflict.appId && Number.isFinite(remoteRevision)) saveBaseRevision(scope, entity, conflict.appId, Number(remoteRevision))

  const remaining = conflicts.filter((item) => item.id !== id)
  // Array states share one outbox row. Syncing that entire row here can race
  // the next conflict and invalidate this record's revision. Submit only the
  // chosen local record; the exclusive wrapper schedules the shared outbox
  // after this resolution has left the per-company sync lane.
  try {
    if (choice === "local" && conflict.appId) await upsertRecord(entity, conflict.appId, value, scope)
  } catch (error) {
    const changedAgain = String(error).includes("Conflict") || String(error).includes("PocketBase 409")
    throw new Error(changedAgain
      ? "Data di server berubah lagi. Muat ulang aplikasi lalu pilih versi yang ingin dipakai."
      : "Server belum menerima pilihan ini. Data perangkat tetap aman; coba lagi atau muat ulang aplikasi.", { cause: error })
  }

  const conflictStorageKey = storageKeyForScope(scope, KEYS.syncConflicts)
  try {
    window.localStorage.setItem(conflictStorageKey, JSON.stringify(remaining))
    await mirrorState(conflictStorageKey, remaining)
  } catch {
    throw new Error("Pilihan sudah dikirim, tetapi status konflik belum dapat disimpan di perangkat. Kosongkan ruang penyimpanan lalu coba lagi.")
  }
  setSyncStatus(remaining.length > 0 ? "failed" : "synced", scope)
  return true
}

function recordSyncConflict(error: unknown, details?: Partial<SyncConflict>, scope = companyScope()) {
  const errorText = String(error)
  if (!errorText.startsWith("Error: Conflict") && !errorText.startsWith("Conflict") && !errorText.includes("PocketBase 409")) return
  const existing = localJson<SyncConflict[]>(KEYS.syncConflicts, [], scope)
  const message = errorText.replace(/^Error:\s*/, "")
  const duplicate = existing.findIndex((item) =>
    details?.entity && details.appId
      ? item.entity === details.entity && item.appId === details.appId
      : item.message === message,
  )
  if (duplicate >= 0) {
    existing[duplicate] = { ...existing[duplicate], message, occurredAt: new Date().toISOString(), ...details }
    try { window.localStorage.setItem(storageKeyForScope(scope, KEYS.syncConflicts), JSON.stringify(existing.slice(-20))) } catch { /* local work remains available */ }
    return
  }
  const conflicts = [...existing, {
    id: crypto.randomUUID(),
    message,
    occurredAt: new Date().toISOString(),
    ...details,
  }]
  try {
    window.localStorage.setItem(storageKeyForScope(scope, KEYS.syncConflicts), JSON.stringify(conflicts.slice(-20)))
  } catch { /* local work remains available even when storage is full */ }
}

/** Test seam: override/clear the configured PocketBase URL at runtime. */
export function setPocketBaseUrl(url: string | null) {
  testUrlOverride = url
  for (const controller of activeRequestControllers) controller.abort("PocketBase endpoint changed")
  activeRequestControllers.clear()
  scopeRuntimes.clear()
  revisionMemory.clear()
  syncGeneration += 1
}

/** Test seam: reset once-per-session hydration/sync guards. */
export function resetPocketBaseSyncState() {
  for (const controller of activeRequestControllers) controller.abort("Authentication session changed")
  activeRequestControllers.clear()
  scopeRuntimes.clear()
  revisionMemory.clear()
  syncGeneration += 1
  setSyncStatus("idle")
}

/** Read lazily so tests can toggle the endpoint at runtime. */
function configuredUrl(): string {
  if (testUrlOverride !== null) return testUrlOverride
  // Must be a direct import.meta.env.VITE_* access: Vite only statically
  // replaces that exact expression at build time, so the URL gets baked in.
  return import.meta.env.VITE_POCKETBASE_URL?.trim() ?? ""
}


function enabled() {
  return configuredUrl().length > 0
}

function baseUrl() {
  return configuredUrl().replace(/\/+$/, "")
}

function localJson<T>(key: string, fallback: T, scope?: CompanyScope): T {
  try {
    const raw = window.localStorage.getItem(scope ? storageKeyForScope(scope, key) : scopedStorageKey(key))
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeLocalJson<T>(key: string, value: T, scope?: CompanyScope) {
  const storageKey = scope ? storageKeyForScope(scope, key) : scopedStorageKey(key)
  invalidateLocalMemory(storageKey)
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(value))
  } catch {
    // ignore
  }
  void mirrorState(storageKey, value).catch(() => undefined)
}

async function restoreMissingLocalState(scope = companyScope()) {
  await Promise.all(Object.values(KEYS).map(async (key) => {
    const storageKey = storageKeyForScope(scope, key)
    if (window.localStorage.getItem(storageKey) !== null) return
    const value = await restoreState(storageKey).catch(() => undefined)
    if (value === undefined) return
    invalidateLocalMemory(storageKey)
    try { window.localStorage.setItem(storageKey, JSON.stringify(value)) } catch { /* quota remains unavailable */ }
  }))
}

export function hasCachedCompanyState(scope = companyScope()) {
  return [KEYS.profile, KEYS.settings, KEYS.accounts, KEYS.transactions]
    .some((key) => window.localStorage.getItem(storageKeyForScope(scope, key)) !== null)
}

function mergeLocalArray(remotePayloads: unknown[], key: string, scope?: CompanyScope, deletedAppIds: Set<string> = new Set(), preserveLocal = false): unknown[] {
  if (!preserveLocal) return remotePayloads
  const local = localJson<unknown[]>(key, [], scope)
  const identity = (value: unknown) => {
    if (!value || typeof value !== "object") return String(value)
    const candidate = value as { id?: string; effectiveAt?: string; deletedAt?: string | null }
    if (key.toLowerCase().includes("history")) return `${candidate.id ?? ""}:${candidate.effectiveAt ?? ""}:${candidate.deletedAt ?? "live"}`
    return candidate.id ?? JSON.stringify(value)
  }
  const merged = new Map(local.map((value) => [identity(value), value]))
  if (!preserveLocal) for (const deletedId of deletedAppIds) merged.delete(deletedId)
  for (const value of remotePayloads) {
    const id = identity(value)
    if (!preserveLocal || !merged.has(id)) merged.set(id, value)
  }
  return [...merged.values()]
}

function stablePayload(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stablePayload).join(",")}]`
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stablePayload(item)}`)
    .join(",")}}`
}

function payloadFingerprint(value: unknown) {
  const text = stablePayload(value)
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

function payloadForRemote(entity: EntityName, payload: unknown) {
  return entity === "transactions" && payload && typeof payload === "object"
    ? transactionPayloadForRemote(payload as Transaction)
    : payload
}

function isDataUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && value.startsWith("data:")
}

function dataUrlToFile(dataUrl: string, filename: string): File {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
  if (!match) {
    throw new Error("Invalid data URL")
  }
  const mimeType = match[1]
  const base64 = match[2]
  let binary: string
  try {
    binary = atob(base64)
  } catch {
    throw new Error("Invalid data URL")
  }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return new File([bytes], filename, { type: mimeType })
}

function entityAppId(entity: EntityName, value: unknown) {
  if (!value || typeof value !== "object") return entity
  const candidate = value as {
    id?: string
    effectiveAt?: string
    deletedAt?: string | null
  }
  if (entity.endsWith("History")) {
    const id = candidate.id ?? entity
    const effectiveAt = candidate.effectiveAt ?? ""
    const deletedAt = candidate.deletedAt ?? "live"
    return `${id}:${effectiveAt}:${deletedAt}`
  }
  return candidate.id ?? entity
}

function entityKey(entity: EntityName): string {
  switch (entity) {
    case "profile":
      return KEYS.profile
    case "settings":
      return KEYS.settings
    case "accounts":
      return KEYS.accounts
    case "transactions":
      return KEYS.transactions
    case "reserves":
      return KEYS.reserves
    case "corrections":
      return KEYS.corrections
    case "recurringRules":
      return KEYS.recurringRules
    case "profileHistory":
      return KEYS.profileHistory
    case "accountHistory":
      return KEYS.accountHistory
    case "transactionHistory":
      return KEYS.transactionHistory
    case "reserveHistory":
      return KEYS.reserveHistory
  }
}

function historyKey(entity: EntityName): string | null {
  if (entity === "profile") return KEYS.profileHistory
  if (entity === "accounts") return KEYS.accountHistory
  if (entity === "transactions") return KEYS.transactionHistory
  if (entity === "reserves") return KEYS.reserveHistory
  return null
}

async function requestJson<T>(path: string, init?: RequestInit, scope = companyScope()): Promise<T> {
  const headers = new Headers(init?.headers ?? {})
  if (!(init?.body instanceof FormData)) {
    headers.set("Content-Type", "application/json")
  }
  // The API rules scope records to business_id = @request.auth.id, so every
  // request must carry the auth token of the logged-in tenant.
  if (pb.authStore.isValid) {
    headers.set("Authorization", pb.authStore.token)
  }
  headers.set("X-Jornal-Protocol", "3")
  headers.set("X-Jornal-Company", scope.companyId)
  headers.set("X-Jornal-Data-Epoch", String(scope.dataEpoch))
  const controller = new AbortController()
  activeRequestControllers.add(controller)
  const timeout = setTimeout(() => controller.abort(), 15_000)
  const externalSignal = init?.signal
  const abortFromCaller = () => controller.abort(externalSignal?.reason)
  if (externalSignal) {
    if (externalSignal.aborted) abortFromCaller()
    else externalSignal.addEventListener("abort", abortFromCaller, { once: true })
  }
  let response: Response
  try {
    response = await fetch(`${baseUrl()}${path}`, {
      ...init,
      headers,
      signal: controller.signal,
      cache: "no-store",
    })
  } catch (error) {
    clearTimeout(timeout)
    externalSignal?.removeEventListener("abort", abortFromCaller)
    activeRequestControllers.delete(controller)
    throw error
  }
  clearTimeout(timeout)
  externalSignal?.removeEventListener("abort", abortFromCaller)
  activeRequestControllers.delete(controller)
  if (!response.ok) {
    const text = await response.text().catch(() => "")
    if (response.status === 426 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(CLIENT_UPDATE_REQUIRED_EVENT))
    }
    throw new Error(`PocketBase ${response.status}: ${text}`)
  }
  if (response.status === 204) return undefined as T
  const text = await response.text()
  return (text ? JSON.parse(text) : undefined) as T
}

function recordFileUrl(record: PocketBaseRecord, fileToken: string, fileGrant: string): string | null {
  if (!record.attachment) return null
  // Protected files (collection has a viewRule) need a short-lived file token.
  const query = new URLSearchParams({ protocol: "3", company: record.company_id ?? companyScope().companyId })
  if (fileToken) query.set("token", fileToken)
  if (fileGrant) query.set("grant", fileGrant)
  return `${baseUrl()}/api/files/${COLLECTION}/${record.id}/${encodeURIComponent(record.attachment)}?${query.toString()}`
}

function transactionPayloadForRemote(transaction: Transaction) {
  const payload = { ...transaction }
  delete payload.attachmentRemoteUrl
  if (!isDataUrl(transaction.attachmentDataUrl)) return payload
  return { ...payload, attachmentDataUrl: null }
}

function transactionPayloadForLocal(record: PocketBaseRecord, payload: Transaction, fileToken: string, fileGrant: string): Transaction {
  const remoteFileUrl = recordFileUrl(record, fileToken, fileGrant)
  let stableRemoteFileUrl: string | null = null
  if (remoteFileUrl) {
    const parsed = new URL(remoteFileUrl)
    parsed.searchParams.delete("token")
    parsed.searchParams.delete("grant")
    stableRemoteFileUrl = parsed.toString()
  }
  return {
    ...payload,
    attachmentName: payload.attachmentName ?? (record.attachment || null),
    attachmentDataUrl: payload.attachmentDataUrl ?? null,
    attachmentRemoteUrl: payload.attachmentDataUrl?.startsWith("data:") ? null : stableRemoteFileUrl,
  }
}

async function listRecords(entity: EntityName, appId?: string, requestedScope = companyScope()): Promise<PocketBaseRecord[]> {
  const records: PocketBaseRecord[] = []
  let page = 1
  const perPage = 200
  while (true) {
    const query = new URLSearchParams({
      perPage: String(perPage),
      page: String(page),
      sort: "-updated",
      filter: `business_id = "${requestedScope.tenantId}" && company_id = "${requestedScope.companyId}" && entity = "${entity}"${appId ? ` && app_id = "${appId}"` : ""}`,
    })
    const result = await requestJson<{ items: PocketBaseRecord[]; totalPages?: number }>(
      `/api/collections/${COLLECTION}/records?${query.toString()}`,
      undefined,
      requestedScope,
    )
    records.push(...result.items)
    const totalPages = result.totalPages
    if ((totalPages != null && page >= totalPages) || result.items.length < perPage) break
    page += 1
  }
  return records
}

async function upsertRecord(entity: EntityName, appId: string, payload: unknown, requestedScope = companyScope()): Promise<void> {
  // Look up only the tenant/entity/app key being written. Full entity scans
  // made a 100-row sync issue hundreds of unnecessary reads and enlarged the
  // race window between two devices.
  const existing = await listRecords(entity, appId, requestedScope)
  const found = existing.find((record) => record.app_id === appId)
  const base = baseRevision(requestedScope, entity, appId)
  const sanitizedPayload = payloadForRemote(entity, payload)
  const body = {
    business_id: requestedScope.tenantId,
    company_id: requestedScope.companyId,
    data_epoch: requestedScope.dataEpoch,
    entity,
    app_id: appId,
    payload: sanitizedPayload,
    revision: found ? (base ?? 0) + 1 : 1,
    deleted_at: null,
  }
  if (found && (base === undefined || base !== Number(found.revision || 0))) {
    const error = new Error(`Conflict: ${entity}/${appId} berubah di perangkat lain`)
    recordSyncConflict(error, { entity, appId, localPayload: sanitizedPayload, remotePayload: found.payload, remoteRevision: Number(found.revision || 0) }, requestedScope)
    throw error
  }
  if (found && stablePayload(found.payload) === stablePayload(sanitizedPayload)) {
    saveBaseRevision(requestedScope, entity, appId, Number(found.revision || 0))
    return
  }
  if (found && found.payload && payload && typeof found.payload === "object" && typeof payload === "object") {
    const remoteUpdatedAt = (found.payload as { updatedAt?: unknown }).updatedAt
    const localUpdatedAt = (payload as { updatedAt?: unknown }).updatedAt
    if (typeof remoteUpdatedAt === "string" && typeof localUpdatedAt === "string") {
      if (remoteUpdatedAt > localUpdatedAt) {
        recordSyncConflict(new Error(`Conflict: remote ${entity}/${appId} is newer`), {
          entity,
          appId,
          localPayload: sanitizedPayload,
          remotePayload: found.payload,
          remoteRevision: Number(found.revision || 0),
        }, requestedScope)
        throw new Error(`Conflict: remote ${entity}/${appId} is newer`)
      }
    }
  }
  const formData = new FormData()
  formData.append("business_id", requestedScope.tenantId)
  formData.append("company_id", requestedScope.companyId)
  formData.append("data_epoch", String(requestedScope.dataEpoch))
  formData.append("entity", entity)
  formData.append("app_id", appId)
  formData.append("payload", JSON.stringify(sanitizedPayload))
  formData.append("revision", String(body.revision))
  formData.append("deleted_at", "")
  if (entity === "transactions" && payload && typeof payload === "object") {
    const transaction = payload as Transaction
    if (isDataUrl(transaction.attachmentDataUrl)) {
      const filename = transaction.attachmentName ?? "attachment"
      formData.append("attachment", dataUrlToFile(transaction.attachmentDataUrl, filename))
    }
  }
  const hasAttachment = entity === "transactions" && payload && typeof payload === "object" && isDataUrl((payload as Transaction).attachmentDataUrl)
  try {
    if (found) {
      const saved = await requestJson<PocketBaseRecord>(
        `/api/collections/${COLLECTION}/records/${found.id}`,
        hasAttachment
          ? { method: "PATCH", body: formData }
          : { method: "PATCH", body: JSON.stringify(body) },
        requestedScope,
      )
      saveBaseRevision(requestedScope, entity, appId, Number(saved.revision || body.revision))
    } else {
      const saved = await requestJson<PocketBaseRecord>(
        `/api/collections/${COLLECTION}/records`,
        hasAttachment
          ? { method: "POST", body: formData }
          : { method: "POST", body: JSON.stringify(body) },
        requestedScope,
      )
      saveBaseRevision(requestedScope, entity, appId, Number(saved.revision || 1))
    }
  } catch (error) {
    if (String(error).includes("PocketBase 409")) {
      recordSyncConflict(error, {
        entity,
        appId,
        localPayload: sanitizedPayload,
        remotePayload: found?.payload,
        remoteRevision: found ? Number(found.revision || 0) : undefined,
      }, requestedScope)
    }
    throw error
  }
}

async function pruneExplicitlyDeleted(entity: EntityName, requestedScope = companyScope()) {
  const key = historyKey(entity)
  if (!key) return
  const history = localJson<Array<{ id?: string; deletedAt?: string | null }>>(key, [], requestedScope)
  const deletedIds = new Set(history.filter((record) => record.deletedAt).map((record) => record.id).filter(Boolean))
  if (deletedIds.size === 0) return
  const remote = await listRecords(entity, undefined, requestedScope)
  await Promise.all(
    remote
      .filter((record) => deletedIds.has(record.app_id))
      .map((record) => {
        const base = baseRevision(requestedScope, entity, record.app_id)
        if (base === undefined || base !== Number(record.revision || 0)) {
          const error = new Error(`Conflict: penghapusan ${entity}/${record.app_id} memakai revisi lama`)
          recordSyncConflict(error, { entity, appId: record.app_id, remotePayload: record.payload, remoteRevision: Number(record.revision || 0) }, requestedScope)
          return Promise.reject(error)
        }
        return requestJson(`/api/collections/${COLLECTION}/records/${record.id}`, { method: "DELETE", headers: { "X-Jornal-Revision": String(base) } }, requestedScope)
      }),
  )
}

async function processPendingReset(runScope: CompanyScope) {
  const markerKey = storageKeyForScope(runScope, RESET_PENDING_KEY)
  // The marker is an ISO string written directly so it remains readable even
  // if a previous localStorage JSON payload was corrupted.
  if (!window.localStorage.getItem(markerKey)) return false
  for (const entity of ["profile", "settings", "accounts", "transactions", "reserves", "corrections", "recurringRules", "profileHistory", "accountHistory", "transactionHistory", "reserveHistory"] as EntityName[]) {
    const records = await listRecords(entity, undefined, runScope)
    for (const record of records) {
      try {
        await requestJson(`/api/collections/${COLLECTION}/records/${record.id}`, { method: "DELETE", headers: { "X-Jornal-Revision": String(record.revision || 0) } }, runScope)
      } catch (error) {
        // A concurrent device may have deleted the row already; reset remains
        // idempotent. Other failures must keep the marker for retry.
        if (!String(error).includes("PocketBase 404")) throw error
      }
    }
  }
  try { window.localStorage.removeItem(markerKey) } catch { /* durable mirror cleanup still follows */ }
  await clearResetMarker(markerKey)
  return true
}

async function clearResetMarker(markerKey: string) {
  await clearMirroredState(markerKey).catch(() => undefined)
}

async function syncToPocketBaseUnsafe(runGeneration: number, runScope: CompanyScope) {
  if (!enabled() || typeof window === "undefined") return
  const resetProcessed = await processPendingReset(runScope)
  if (resetProcessed) return
  const scopePrefix = storageKeyForScope(runScope, "")
  const queuedRows = (await listOutbox()).filter((row) => row.key.startsWith(scopePrefix))
  // Browsers use the durable outbox as the source of pending work. The
  // no-IndexedDB branch retains the legacy full scan for SSR/test shims and
  // exceptionally constrained WebViews.
  if (queuedRows.length === 0 && typeof indexedDB !== "undefined") return
  const queuedKeys = new Set(queuedRows.map((row) => row.key))
  const fingerprints = loadFingerprints(runScope)
  const states: Partial<LocalStateMap> = {
    profile: localJson(KEYS.profile, null, runScope),
    settings: localJson(KEYS.settings, null, runScope),
    accounts: localJson(KEYS.accounts, [], runScope),
    transactions: localJson(KEYS.transactions, [], runScope),
    reserves: localJson(KEYS.reserves, [], runScope),
    corrections: localJson(KEYS.corrections, [], runScope),
    recurringRules: localJson(KEYS.recurringRules, [], runScope),
    profileHistory: localJson(KEYS.profileHistory, [], runScope),
    accountHistory: localJson(KEYS.accountHistory, [], runScope),
    transactionHistory: localJson(KEYS.transactionHistory, [], runScope),
    reserveHistory: localJson(KEYS.reserveHistory, [], runScope),
  }

  for (const [entity, value] of Object.entries(states) as Array<[EntityName, unknown]>) {
    if (queuedRows.length > 0 && !queuedKeys.has(storageKeyForScope(runScope, entityKey(entity)))) continue
    // Never continue a request sequence after logout or tenant switch.
    if (runGeneration !== syncGeneration) {
      throw new Error("Sync cancelled: session changed")
    }
    if (value == null) continue
    if (Array.isArray(value)) {
      const items = entity === "transactions"
        ? [...value].sort((a, b) => Number((a as Transaction).classification === "RECEIVABLE_PAYMENT") - Number((b as Transaction).classification === "RECEIVABLE_PAYMENT"))
        : value
      for (const item of items as Array<{ id?: string }>) {
        const appId = entityAppId(entity, item)
        const fingerprintId = revisionId(entity, appId)
        const fingerprint = payloadFingerprint(payloadForRemote(entity, item))
        if (fingerprints[fingerprintId] === fingerprint) continue
        await upsertRecord(entity, appId, item, runScope)
        fingerprints[fingerprintId] = fingerprint
      }
      // A missing item is ambiguous across devices. Only explicit tombstones
      // may delete a remote record.
      await pruneExplicitlyDeleted(entity, runScope)
    } else {
      const fingerprintId = revisionId(entity, entity)
      const fingerprint = payloadFingerprint(payloadForRemote(entity, value))
      if (fingerprints[fingerprintId] !== fingerprint) {
        await upsertRecord(entity, entity, value, runScope)
        fingerprints[fingerprintId] = fingerprint
      }
      await pruneExplicitlyDeleted(entity, runScope)
    }
  }
  saveFingerprints(runScope, fingerprints)
  await acknowledgeOutboxSnapshots(queuedRows)
}

export async function syncToPocketBase(runScope = companyScope()) {
  const runGeneration = syncGeneration
  const runtime = runtimeFor(runScope)
  if (runtime.running) return runtime.running
  setSyncStatus("syncing", runScope)
  const run = (async () => {
  try {
    const result = await syncToPocketBaseUnsafe(runGeneration, runScope)
    try { window.localStorage.setItem(storageKeyForScope(runScope, "sync-last-success.v1"), new Date().toISOString()) } catch { /* diagnostic only */ }
    setSyncStatus("synced", runScope)
    return result
  } catch (error) {
    recordSyncConflict(error, undefined, runScope)
    setSyncStatus("failed", runScope)
    throw error
  } finally {
    runtime.running = undefined
  }
  })()
  runtime.running = run
  return run
}

function retryableSyncError(error: unknown) {
  const status = Number(String(error).match(/PocketBase (\d{3})/)?.[1] ?? 0)
  return status === 0 || status === 408 || status === 425 || status === 429 || status >= 500
}

async function syncWithRetry(scope = companyScope()) {
  let conflictPasses = 0
  for (let attempt = 0; attempt < 3;) {
    let resolvingConflict = false
    try {
      for (const conflict of loadSyncConflicts(scope)) {
        if (!conflict.entity || !conflict.appId) continue
        resolvingConflict = true
        await resolveSyncConflict(conflict.id, "remote", scope, false)
      }
      resolvingConflict = false
      await syncToPocketBase(scope)
      return
    } catch (error) {
      const resolvable = loadSyncConflicts(scope).filter((conflict) => conflict.entity && conflict.appId)
      if (!resolvingConflict && resolvable.length > 0 && conflictPasses < 20) {
        conflictPasses += 1
        continue
      }
      attempt += 1
      if (!retryableSyncError(error) || attempt === 3) throw error
      setSyncStatus("retrying", scope)
      const exponentialDelay = 400 * 2 ** attempt
      const jitter = Math.floor(Math.random() * 200)
      await new Promise((resolve) => setTimeout(resolve, Math.min(5_000, exponentialDelay + jitter)))
    }
  }
}

async function syncBeforeHydration(scope: CompanyScope) {
  const generation = syncGeneration
  try {
    await syncWithRetry(scope)
  } catch (error) {
    if (generation !== syncGeneration || !sameScope(scope)) throw error
    // A failed company reset may have removed only some remote entities.
    // Keep its marker and do not repopulate local state from that partial set.
    if (window.localStorage.getItem(storageKeyForScope(scope, RESET_PENDING_KEY))) throw error
    // Ordinary failed uploads stay in the outbox; they must not block a pull.
  }
  if (generation !== syncGeneration || !sameScope(scope)) throw new Error("Hydration cancelled: session changed")
}

export async function hydrateFromPocketBase(runScope = companyScope()) {
  if (!enabled() || typeof window === "undefined") return false
  const runGeneration = syncGeneration
  const entities: EntityName[] = [
    "profile",
    "settings",
    "accounts",
    "transactions",
    "reserves",
    "corrections",
    "recurringRules",
    "profileHistory",
    "accountHistory",
    "transactionHistory",
    "reserveHistory",
  ]

  let foundAny = false
  // Files are protected by the collection view rule; a short-lived token lets
  // payload URLs render attachments. Empty token = public files (local dev).
  const fileAccessPromise = getCompanyFileAccess(runScope).catch(() => ({ token: "", grant: "" }))
  const fingerprints = loadFingerprints(runScope)
  const revisions = loadRevisions(runScope)
  let cursor = 0
  const hydrateEntity = async (entity: EntityName) => {
    if (runGeneration !== syncGeneration) throw new Error("Hydration cancelled: session changed")
    const remote = await listRecords(entity, undefined, runScope)
    if (runGeneration !== syncGeneration) throw new Error("Hydration cancelled: session changed")
    const key = entityKey(entity)
    const fileAccess = entity === "transactions" ? await fileAccessPromise : { token: "", grant: "" }
    // A local edit can arrive while the server request is in flight. Check
    // the current outbox immediately before replacing this entity's cache.
    const entityIsDirty = (await listOutbox()).some((row) => row.key === storageKeyForScope(runScope, key))
    if (runGeneration !== syncGeneration) throw new Error("Hydration cancelled: session changed")
    if (remote.length === 0) {
      if (!entityIsDirty) writeLocalJson(key, entity === "profile" || entity === "settings" ? null : [], runScope)
      return
    }
    foundAny = true
    if (!entityIsDirty) for (const record of remote) {
      revisions[revisionId(entity, record.app_id)] = Number(record.revision || 0)
      fingerprints[revisionId(entity, record.app_id)] = payloadFingerprint(record.payload)
    }
    else {
      const localState = localJson<unknown>(key, null, runScope)
      for (const record of remote) {
        const knownRevision = baseRevision(runScope, entity, record.app_id)
        if (knownRevision === Number(record.revision || 0)) continue
        recordSyncConflict(new Error(`Perubahan lokal ${entity}/${record.app_id} perlu ditinjau setelah migrasi cache`), {
          entity,
          appId: record.app_id,
          localPayload: conflictPayloadItem(localState, record.app_id, entity),
          remotePayload: record.payload,
          remoteRevision: Number(record.revision || 0),
        }, runScope)
      }
    }
    if (entity === "profile" || entity === "settings") {
      const current = remote.find((record) => !record.deleted_at)
      const payload = current?.payload ?? null
      if (!entityIsDirty) writeLocalJson(key, payload, runScope)
      return
    }
    writeLocalJson(
      key,
      mergeLocalArray(
        remote
        .filter((record) => !record.deleted_at)
        .map((record) => {
          const payload = record.payload
          if (!payload || typeof payload !== "object") return payload
          if (entity === "transactions") {
            return transactionPayloadForLocal(record, payload as Transaction, fileAccess.token, fileAccess.grant)
          }
          return payload
        })
        .filter((payload) => payload !== null && payload !== undefined),
        key,
        runScope,
        new Set(remote.filter((record) => Boolean(record.deleted_at)).map((record) => record.app_id)),
        entityIsDirty,
      ),
      runScope,
    )
  }
  const worker = async () => {
    while (cursor < entities.length) {
      const entity = entities[cursor++]
      await hydrateEntity(entity)
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  persistRevisions(runScope, revisions)
  saveFingerprints(runScope, fingerprints)
  return foundAny
}

export async function getCompanyFileAccess(scope = companyScope()) {
  return requestJson<{ token: string; grant: string; expiresIn: number }>(`/api/jornal/companies/${encodeURIComponent(scope.companyId)}/file-token`, { method: "POST", body: "{}" }, scope)
}

export function schedulePocketBaseSync(scope = companyScope()) {
  if (!enabled() || typeof window === "undefined") return
  const runtime = runtimeFor(scope)
  if (runtime.syncQueued) return
  runtime.syncQueued = true
  queueMicrotask(() => {
    runtime.syncQueued = false
    void syncWithRetry(scope).catch(() => {
      // Keep pending local data available for the next reconnect, focus, or
      // scheduled background attempt.
    })
  })
}

/** Retry pending mutations for every cached active company of the logged-in
 * tenant. Runs at most two scopes concurrently and never changes UI scope. */
export async function syncPendingCompanies() {
  if (!enabled() || typeof window === "undefined" || !pb.authStore.isValid) return
  const [{ loadCachedCompanies }, rows] = await Promise.all([
    import("./companies"),
    listOutbox(),
  ])
  const actorUserId = pb.authStore.record?.id ?? ""
  const scopes = loadCachedCompanies()
    .filter((company) => company.status === "ACTIVE")
    .filter((company) => {
      const scope = { actorUserId, ownerTenantId: company.tenantId, tenantId: company.tenantId, companyId: company.id, dataEpoch: company.dataEpoch, membershipRevision: company.membershipRevision }
      const prefix = storageKeyForScope(scope, "")
      const resetKey = storageKeyForScope(scope, RESET_PENDING_KEY)
      return rows.some((row) => row.key.startsWith(prefix)) || window.localStorage.getItem(resetKey) !== null
    })
    .map((company) => ({ actorUserId, ownerTenantId: company.tenantId, tenantId: company.tenantId, companyId: company.id, dataEpoch: company.dataEpoch, membershipRevision: company.membershipRevision }))
  let cursor = 0
  const worker = async () => {
    while (cursor < scopes.length) {
      const scope = scopes[cursor++]
      await syncWithRetry(scope).catch(() => undefined)
    }
  }
  await Promise.all([worker(), worker()])
}

export async function preparePocketBaseLocalState() {
  if (typeof window === "undefined") return false
  const runScope = companyScope()
  await restoreMissingLocalState(runScope)
  const cached = hasCachedCompanyState(runScope)
  if (cached) runtimeFor(runScope).hydrationState = "ready"
  return cached
}

export async function initializePocketBaseSync() {
  if (typeof window === "undefined") return false
  const runScope = companyScope()
  const runtime = runtimeFor(runScope)
  if (runtime.hydration) return runtime.hydration
  // A later consumer may mount after the router's background hydration has
  // already completed. Report that completed hydration as successful so it
  // can invalidate queries that may have read the earlier local snapshot.
  if (runtime.hydrationStarted) return runtime.hydrationState === "ready"
  runtime.hydrationStarted = true
  const hydration = (async () => { try {
    await preparePocketBaseLocalState()
    if (navigator.onLine === false) {
      runtime.hydrationStarted = false
      runtime.hydrationState = hasCachedCompanyState(runScope) ? "ready" : "unavailable"
      return false
    }
    if (!enabled()) {
      runtime.hydrationStarted = false
      runtime.hydrationState = "ready"
      return false
    }
    await syncBeforeHydration(runScope)
    await hydrateFromPocketBase(runScope)
    runtime.hydrationState = "ready"
    return true
  } catch {
    runtime.hydrationStarted = false
    runtime.hydrationState = hasCachedCompanyState(runScope) ? "ready" : "unavailable"
    if (runtime.hydrationState === "ready") setSyncStatus("failed", runScope)
    return false
  } finally {
    runtime.hydration = undefined
  } })()
  runtime.hydration = hydration
  return hydration
}

/** Refresh the active company quietly after reconnect, focus, or a timed check. */
export async function refreshPocketBaseFromServer(runScope = companyScope()) {
  if (!enabled() || typeof window === "undefined" || navigator.onLine === false) return false
  const runtime = runtimeFor(runScope)
  if (runtime.hydration) return runtime.hydration
  const refresh = (async () => {
    try {
      await syncBeforeHydration(runScope)
      await hydrateFromPocketBase(runScope)
      runtime.hydrationState = "ready"
      return true
    } catch {
      setSyncStatus("failed", runScope)
      return false
    } finally {
      runtime.hydration = undefined
    }
  })()
  runtime.hydration = refresh
  return refresh
}
