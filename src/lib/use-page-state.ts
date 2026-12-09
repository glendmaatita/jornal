import { useEffect, useRef, useState, type SetStateAction } from "react"
import { useAuditBookView } from "./audit-book-view"
import { scopedStorageKey } from "./store"

/** URL values make reports shareable; session values restore a list after detail navigation. */
export function usePageState<T>(page: string, name: string, initial: T, valid?: (value: unknown) => value is T) {
  const { auditMode } = useAuditBookView()
  const storageKey = scopedStorageKey(`jornal.view.${page}.${auditMode ? "audit" : "actual"}.${name}`)
  const initialJson = JSON.stringify(initial)
  const [value, setValue] = useState<T>(() => {
    try {
      const parameter = new URL(window.location.href).searchParams.get(name)
      const raw = parameter ?? window.sessionStorage.getItem(storageKey)
      if (raw === null) return initial
      let candidate: unknown
      try { candidate = parameter !== null && typeof initial === "string" ? raw : JSON.parse(raw) } catch { candidate = raw }
      const acceptable = valid ? valid(candidate) : typeof candidate === typeof initial && candidate !== null
      return acceptable ? candidate as T : initial
    } catch { return initial }
  })
  useEffect(() => {
    try {
      const json = JSON.stringify(value)
      window.sessionStorage.setItem(storageKey, json)
      const url = new URL(window.location.href)
      if (json === initialJson) url.searchParams.delete(name)
      else url.searchParams.set(name, typeof value === "string" ? value : json)
      // This is shallow view state: do not restart route loaders or steal input
      // focus on each keystroke. Back/forward still read the native URL/state.
      if (url.href !== window.location.href) History.prototype.replaceState.call(window.history, window.history.state, "", url)
    } catch { /* A filter remains usable when browser storage is unavailable. */ }
  }, [value, storageKey, name, initialJson])
  return [value, setValue] as [T, (value: SetStateAction<T>) => void]
}

export function useRememberScroll(page: string, ready: boolean) {
  const { auditMode } = useAuditBookView()
  const key = scopedStorageKey(`jornal.scroll.${page}.${auditMode ? "audit" : "actual"}`)
  const restored = useRef(false)
  useEffect(() => {
    if (!ready || restored.current) return
    restored.current = true
    let frame = 0
    try {
      const y = Number(window.sessionStorage.getItem(key) || 0)
      frame = requestAnimationFrame(() => window.scrollTo({ top: Number.isFinite(y) ? y : 0, behavior: "instant" }))
    } catch { /* Optional view restoration. */ }
    const remember = () => { try { window.sessionStorage.setItem(key, String(window.scrollY)) } catch { /* Optional. */ } }
    window.addEventListener("scroll", remember, { passive: true })
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", remember) }
  }, [ready, key])
}
