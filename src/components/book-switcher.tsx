import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useAuditBookView, setArchivedBookView } from "@/lib/audit-book-view"
import { queryKeys } from "@/lib/queries"
import { loadSettings, saveSettings } from "@/lib/store"
import { ArrowLeftRight } from "lucide-react"

export function BookSwitcher({ action = false, compact = false }: { action?: boolean; compact?: boolean }) {
  const { auditMode, archived, settingsQuery } = useAuditBookView()
  const client = useQueryClient()
  const [error, setError] = useState("")
  const change = (audit: boolean) => {
    try {
      if (archived) setArchivedBookView(audit ? "audit" : "actual")
      else {
        const next = { ...loadSettings(), auditMode: audit }
        saveSettings(next)
        client.setQueryData(queryKeys.settings, next)
        void client.invalidateQueries()
      }
      setError("")
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Pembukuan gagal diganti.") }
  }
  return <div>
    {action ? <button type="button" aria-label="Beralih ke aktual" className={compact ? "absolute -top-7 left-1/2 flex size-[52px] -translate-x-1/2 flex-col items-center justify-center rounded-full border bg-secondary text-primary shadow-sm" : "rounded-lg border bg-white px-3 py-2 text-sm font-semibold text-primary"} onClick={() => change(false)} disabled={settingsQuery.isPending}>{compact ? <><ArrowLeftRight className="size-4" aria-hidden="true" /><span className="text-[10px] font-semibold">Aktual</span></> : "Beralih ke aktual"}</button> : <label className="flex flex-wrap items-center gap-2 text-sm font-medium"><span>Buku:</span><select aria-label="Pembukuan aktif" className="min-h-10 rounded-lg border bg-white px-3 font-semibold text-primary" value={auditMode ? "audit" : "actual"} disabled={!settingsQuery.data} onChange={(event) => change(event.target.value === "audit")}><option value="actual">Aktual</option><option value="audit">Audit</option></select><span className="text-xs font-normal text-muted-foreground">{auditMode ? "Transaksi bertanda · saldo awal Rp0" : "Semua transaksi"}{archived ? " · arsip, hanya baca" : ""}</span></label>}
    {error && <p role="alert" className="mt-1 text-xs text-destructive">{error}</p>}
  </div>
}

export function AuditReadOnlyNotice() {
  return <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-secondary p-4"><p className="text-sm">Anda sedang melihat laporan audit. Pencatatan dan perubahan data dilakukan di buku aktual.</p><BookSwitcher action /></div>
}
