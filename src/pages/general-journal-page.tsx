import { ReportsNav } from "@/components/reports-nav"
import { usePageState, useRememberScroll } from "@/lib/use-page-state"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link } from "@tanstack/react-router"
import { BookOpen, Download } from "lucide-react"
import { PageLoading } from "@/components/loading-screen"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { DateField } from "@/components/ui/date-field"
import { useAuditBookView } from "@/lib/audit-book-view"
import { activeCompany } from "@/lib/companies"
import { formatDateShort, formatRupiah, todayIsoDate } from "@/lib/format"
import { buildGeneralJournal, validJournalRange } from "@/lib/general-journal"
import { resolvePeriod } from "@/lib/period"
import { useAccounts, useProfile, useTransactions } from "@/lib/queries"
import { getDataScope } from "@/lib/store"
import { cn } from "@/lib/utils"

export function GeneralJournalPage() {
  const transactionsQuery = useTransactions()
  const accountsQuery = useAccounts()
  const { data: profile } = useProfile()
  const { auditMode, settingsQuery } = useAuditBookView()
  const [preset, setPreset] = usePageState<"week" | "month" | "custom">("journal", "period", "month", (v): v is "week" | "month" | "custom" => ["week", "month", "custom"].includes(String(v)))
  const [custom, setCustom] = usePageState("journal", "range", { start: todayIsoDate().slice(0, 7) + "-01", end: todayIsoDate() }, (v): v is {start: string; end: string} => !!v && typeof v === "object" && typeof (v as {start?: unknown}).start === "string" && typeof (v as {end?: unknown}).end === "string")
  const [visibleCount, setVisibleCount] = useState(100)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState("")
  const period = useMemo(() => resolvePeriod(preset, custom), [preset, custom])
  const validRange = validJournalRange(preset === "custom" ? custom.start : period.start, preset === "custom" ? custom.end : period.end)
  const contextKey = `${getDataScope()}:${auditMode}`
  const exportContext = useRef(contextKey)
  useEffect(() => {
    exportContext.current = contextKey
    return () => { exportContext.current = "" }
  }, [contextKey])
  const result = useMemo(() => {
    try {
      if (!validRange) throw new Error("Pilih rentang tanggal yang valid; tanggal awal harus sebelum atau sama dengan tanggal akhir.")
      return { journal: buildGeneralJournal(transactionsQuery.data ?? [], accountsQuery.data ?? [], period, auditMode), error: "" }
    } catch (cause) { return { journal: null, error: cause instanceof Error ? cause.message : "Jurnal belum bisa dihitung." } }
  }, [transactionsQuery.data, accountsQuery.data, period, auditMode, validRange])

  useRememberScroll("journal", !transactionsQuery.isPending && !accountsQuery.isPending)
  if (transactionsQuery.isError || accountsQuery.isError || settingsQuery.isError) return <p role="alert">Jurnal gagal dimuat. Muat ulang aplikasi untuk mencoba lagi.</p>
  if (transactionsQuery.isPending || accountsQuery.isPending || settingsQuery.isPending) return <PageLoading label="Memuat jurnal umum…" />
  const journal = result.journal
  const mode = auditMode ? "audit" : "aktual"

  const exportExcel = async () => {
    if (!journal || exporting) return
    setExporting(true)
    setExportError("")
    try {
      const { generalJournalExcel } = await import("@/lib/general-journal-excel")
      const buffer = await generalJournalExcel({ journal, companyName: activeCompany()?.name ?? profile?.businessName ?? "Company", auditMode, start: period.start, end: period.end })
      if (exportContext.current !== contextKey) return
      const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }))
      const anchor = document.createElement("a")
      anchor.href = url
      anchor.download = `jurnal-umum-${mode}-${period.start}-${period.end}.xlsx`
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (cause) { setExportError(cause instanceof Error ? cause.message : "Ekspor gagal. Silakan coba lagi.") }
    finally { setExporting(false) }
  }

  return <div className="space-y-4 pb-8">
    <header><h1 className="flex items-center gap-2 text-xl font-semibold"><BookOpen className="size-5 text-primary" aria-hidden="true" />Jurnal Umum</h1><p className="mt-1 text-sm text-muted-foreground">Pembukuan {mode} · jurnal otomatis dari transaksi kas.</p></header>
    <ReportsNav active="journal" />
    <fieldset disabled={exporting} className="space-y-3">
      <legend className="sr-only">Periode jurnal</legend>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Pilih periode jurnal">
        {([{ value: "week", label: "Minggu ini" }, { value: "month", label: "Bulan ini" }, { value: "custom", label: "Rentang khusus" }] as const).map((option) => <button key={option.value} type="button" aria-pressed={preset === option.value} onClick={() => { setPreset(option.value); setVisibleCount(100); setExportError("") }} className={cn("rounded-full border px-3 py-2 text-sm font-semibold", preset === option.value ? "border-transparent bg-[var(--main-dark)] text-white" : "bg-white")}>{option.label}</button>)}
      </div>
      {preset === "custom" && <div className="grid gap-3 sm:grid-cols-2"><DateField label="Dari" value={custom.start} onChange={(start) => { setCustom((range) => ({ ...range, start })); setVisibleCount(100) }} /><DateField label="Sampai" value={custom.end} onChange={(end) => { setCustom((range) => ({ ...range, end })); setVisibleCount(100) }} /></div>}
    </fieldset>
    {validRange && <p className="text-xs text-muted-foreground">{formatDateShort(period.start)} – {formatDateShort(period.end)} · tanggal transaksi, termasuk kedua batas tanggal.</p>}
    <Button variant="outline" className="w-full sm:w-auto" disabled={!journal || exporting} onClick={() => void exportExcel()}><Download className="size-4" aria-hidden="true" />{exporting ? "Menyiapkan Excel…" : "Ekspor Excel (.xlsx)"}</Button>
    {(result.error || exportError) && <p role="alert" className="text-sm text-destructive">{result.error || exportError}</p>}
    {journal && <>
      <Card><CardContent className="p-5"><p className="mb-3 text-sm font-medium">{journal.totalDebit === journal.totalCredit ? "Seimbang" : "Perlu diperiksa"} · {journal.entries.length} transaksi · {journal.entries.filter((entry) => entry.needsReview).length} perlu ditinjau</p><dl className="grid grid-cols-1 gap-3 sm:grid-cols-2"><div><dt className="text-xs text-muted-foreground">Total debit</dt><dd className="font-semibold tabular-nums" data-testid="journal-total-debit">{formatRupiah(journal.totalDebit)}</dd></div><div><dt className="text-xs text-muted-foreground">Total kredit</dt><dd className="font-semibold tabular-nums" data-testid="journal-total-credit">{formatRupiah(journal.totalCredit)}</dd></div></dl><p className="mt-3 text-xs text-muted-foreground">Akun mengikuti klasifikasi transaksi. Saldo awal rekening tidak diposting ulang; jurnal penyesuaian belum termasuk.</p></CardContent></Card>
      {journal.entries.length === 0 && <Card><CardContent className="p-6 text-center text-sm text-muted-foreground">Belum ada transaksi pada periode ini.{auditMode && " Hanya transaksi bertanda audit yang ditampilkan."}</CardContent></Card>}
      <div className="hidden max-h-[65vh] overflow-auto rounded-2xl border bg-white lg:block"><table className="w-full text-sm tabular-nums"><thead className="sticky top-0 bg-secondary text-left"><tr>{["Tanggal", "Keterangan / Referensi", "Akun", "Debit (Rp)", "Kredit (Rp)"].map((heading) => <th key={heading} scope="col" className="p-3 font-semibold">{heading}</th>)}</tr></thead><tbody>{journal.entries.slice(0, visibleCount).flatMap((entry) => entry.lines.map((line, index) => <tr key={`${entry.id}:${index}`} className={index === 0 ? "border-t" : ""}><td className="px-3 py-2 align-top whitespace-nowrap">{index === 0 ? formatDateShort(entry.date) : ""}</td><td className="max-w-64 px-3 py-2 align-top">{index === 0 && <><Link to="/transactions/$transactionId" params={{ transactionId: entry.id }} className="font-medium text-primary underline">{entry.description}</Link><span className="mt-1 block break-all text-xs text-muted-foreground">{entry.id}</span>{entry.needsReview && <span className="block text-xs text-amber-800">Perlu ditinjau</span>}</>}</td><td className="px-3 py-2">{line.account}</td><td className="px-3 py-2 text-right whitespace-nowrap">{line.debit ? formatRupiah(line.debit).slice(2) : "—"}</td><td className="px-3 py-2 text-right whitespace-nowrap">{line.credit ? formatRupiah(line.credit).slice(2) : "—"}</td></tr>))}</tbody></table></div>
      <div className="space-y-3 lg:hidden">
      {journal.entries.slice(0, visibleCount).map((entry) => <Card key={entry.id}><CardContent className="p-4">
        <div className="mb-3"><p className="text-xs text-muted-foreground">{formatDateShort(entry.date)} · <span title={entry.id}>Ref: {entry.id.slice(0, 12)}</span></p><Link to="/transactions/$transactionId" params={{ transactionId: entry.id }} className="mt-1 block break-words text-sm font-semibold text-primary underline decoration-primary/30">{entry.description}</Link>{entry.needsReview && <p className="mt-1 text-xs text-amber-700">Perlu ditinjau · periksa klasifikasi dan rekening transaksi.</p>}</div>
        <table className="w-full table-fixed text-xs tabular-nums"><caption className="sr-only">Debit dan kredit untuk {entry.description}</caption><thead><tr className="border-b"><th scope="col" className="w-[40%] pb-2 text-left font-medium text-muted-foreground">Akun</th><th scope="col" className="pb-2 text-right font-medium text-muted-foreground">Debit (Rp)</th><th scope="col" className="pb-2 text-right font-medium text-muted-foreground">Kredit (Rp)</th></tr></thead><tbody>{entry.lines.map((line, index) => <tr key={index} className="border-b border-border/40 last:border-0"><td className="break-words py-2 pr-2 align-top">{line.account}</td><td className="break-all py-2 pl-1 text-right align-top">{line.debit ? formatRupiah(line.debit).slice(2) : "—"}</td><td className="break-all py-2 pl-1 text-right align-top">{line.credit ? formatRupiah(line.credit).slice(2) : "—"}</td></tr>)}</tbody></table>
      </CardContent></Card>)}
      </div>
      {journal.entries.length > visibleCount && <Button variant="outline" className="w-full" onClick={() => setVisibleCount((count) => count + 100)}>Tampilkan berikutnya</Button>}
    </>}
  </div>
}
