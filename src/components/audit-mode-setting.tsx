import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Card, CardContent } from "@/components/ui/card"
import { queryKeys } from "@/lib/queries"
import { loadSettings, saveSettings } from "@/lib/store"
import { setArchivedBookView, useAuditBookView } from "@/lib/audit-book-view"

export function AuditModeSetting() {
  const { settingsQuery, auditMode: enabled, archived } = useAuditBookView()
  const settings = settingsQuery.data
  const queryClient = useQueryClient()
  const [error, setError] = useState("")
  return <Card><CardContent className="space-y-3 p-5">
    <div className="flex items-center justify-between gap-4">
      <div><h2 className="text-lg font-semibold">Pembukuan audit</h2><p className="text-sm text-muted-foreground">{enabled ? "Aktif · hanya transaksi bertanda" : "Nonaktif · semua transaksi aktual"}</p></div>
      <button type="button" role="switch" aria-checked={enabled} aria-label="Aktifkan pembukuan audit" disabled={!settings}
        className={`relative h-8 w-14 shrink-0 rounded-full border transition-colors disabled:opacity-50 ${enabled ? "bg-primary" : "bg-secondary"}`}
        onClick={() => {
          try {
            if (archived) {
              setArchivedBookView(enabled ? "actual" : "audit")
              setError("")
              return
            }
            const next = { ...loadSettings(), auditMode: !enabled }
            saveSettings(next)
            queryClient.setQueryData(queryKeys.settings, next)
            void queryClient.invalidateQueries()
            setError("")
          } catch (cause) { setError(cause instanceof Error ? cause.message : "Gagal mengubah pembukuan") }
        }}><span className={`absolute top-0.5 size-6 rounded-full bg-white shadow transition-transform ${enabled ? "left-0.5 translate-x-6" : "left-0.5"}`} /></button>
    </div>
    {archived && <p className="text-xs text-muted-foreground">Pilihan tampilan untuk sesi ini. Data dan pengaturan company yang diarsipkan tetap hanya dapat dibaca.</p>}
    <p className="text-xs leading-relaxed text-muted-foreground">Saldo awal audit Rp0. Semua angka audit dihitung dari transaksi bertanda. Tandai transaksi dari detail transaksi pada pembukuan aktual. Cadangan dan invoice belum dibayar mulai dari nol.</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </CardContent></Card>
}
