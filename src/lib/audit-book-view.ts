import { useSyncExternalStore } from "react"
import { useQuery } from "@tanstack/react-query"
import { activeCompany, subscribeCompanies } from "./companies"
import { getDataScope, loadSettings, scopedStorageKey } from "./store"

type BookView = "audit" | "actual"
const eventName = "jornal:archived-book-view"
const fallback = new Map<string, BookView>()
const viewKey = () => scopedStorageKey("jornal.archived-book-view.v1")

export function archivedBookView(): BookView | null {
  const key = viewKey()
  try {
    const value = window.sessionStorage.getItem(key)
    return value === "audit" || value === "actual" ? value : fallback.get(key) ?? null
  } catch { return fallback.get(key) ?? null }
}

/** A session-only viewing preference; never changes company settings or outbox. */
export function setArchivedBookView(view: BookView) {
  if (view !== "audit" && view !== "actual") throw new Error("Tampilan pembukuan tidak valid")
  const key = viewKey()
  fallback.set(key, view)
  try { window.sessionStorage.setItem(key, view) } catch { /* In-memory selection remains available. */ }
  window.dispatchEvent(new Event(eventName))
}

function subscribe(listener: () => void) {
  window.addEventListener(eventName, listener)
  window.addEventListener("storage", listener)
  const unsubscribe = subscribeCompanies(listener)
  return () => {
    window.removeEventListener(eventName, listener)
    window.removeEventListener("storage", listener)
    unsubscribe()
  }
}

const snapshot = () => `${activeCompany()?.status ?? "ACTIVE"}:${archivedBookView() ?? "default"}`

export function currentAuditBookMode() {
  const view = archivedBookView()
  return activeCompany()?.status === "ARCHIVED" && view !== null ? view === "audit" : loadSettings().auditMode === true
}

export function useAuditBookView() {
  const settingsQuery = useQuery({ queryKey: ["jornal", getDataScope(), "settings"], queryFn: loadSettings, staleTime: Number.POSITIVE_INFINITY })
  const [status, view] = useSyncExternalStore(subscribe, snapshot, () => "ACTIVE:default").split(":")
  const archived = status === "ARCHIVED"
  const auditMode = archived && view !== "default" ? view === "audit" : settingsQuery.data?.auditMode === true
  return { settingsQuery, auditMode, archived }
}
