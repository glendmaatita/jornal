import { useMemo, useState } from "react"
import { AuditReadOnlyNotice } from "./audit-read-only-notice"
import { PageLoading } from "./loading-screen"
import { PeriodSelector } from "./period-selector"
import { TransactionItem } from "./transaction-item"
import { Button } from "./ui/button"
import { Card, CardContent } from "./ui/card"
import { auditBookCsv } from "@/lib/audit-book"
import { todayIsoDate } from "@/lib/format"
import { inPeriod, resolvePeriod, type PeriodPreset } from "@/lib/period"
import { useTransactions } from "@/lib/queries"

/** Operational documents have their own lifecycle. Audit reports show only
 * selected ledger movements rather than opening actual document balances.
 * All common financial pages use the same components for both books.
 */
export function AuditBookWorkspace({ pathname }: { pathname: string }) {
  const { data: transactions = [], isPending, isError } = useTransactions()
  const [preset, setPreset] = useState<PeriodPreset>("month")
  const [custom, setCustom] = useState(() => ({ start: todayIsoDate().slice(0, 7) + "-01", end: todayIsoDate() }))
  const period = useMemo(() => resolvePeriod(preset, custom), [preset, custom])
  const documentKind = pathname.startsWith("/invoices") ? "invoice" : pathname.startsWith("/customers") ? "customer" : pathname.startsWith("/inbox") ? "document" : null
  const id = pathname.split("/")[2]
  const isEntry = pathname === "/add" || id === "new" || pathname.endsWith("/edit") || pathname.endsWith("/preview")
  const showRecords = Boolean(documentKind) && !isEntry
  const title = documentKind === "invoice" ? "Invoice" : documentKind === "customer" ? "Pelanggan" : documentKind === "document" ? "Inbox dokumen" : "Kelola data"
  const items = transactions.filter((transaction) => {
    if (!inPeriod(transaction.transactionDate, period)) return false
    if (documentKind === "invoice") return id ? transaction.invoiceId === id || transaction.relatedInvoiceId === id : Boolean(transaction.invoiceId || transaction.relatedInvoiceId)
    if (documentKind === "customer") return id ? transaction.customerId === id : Boolean(transaction.customerId || transaction.supplierCustomer)
    return id ? transaction.documentId === id : Boolean(transaction.documentId)
  }).sort((a, b) => b.transactionDate.localeCompare(a.transactionDate))
  const valid = period.start <= period.end
  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([auditBookCsv(items)], { type: "text/csv;charset=utf-8" }))
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = `jornal-audit-${documentKind}-${period.start}-${period.end}.csv`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <div className="space-y-4 pb-8">
    <header><h1 className="text-xl font-semibold">{title}</h1><p className="text-sm text-muted-foreground">{showRecords ? "Transaksi bertanda audit yang terkait dokumen ini." : "Pencatatan dan pengaturan operasional dilakukan dari buku aktual."}</p></header>
    <AuditReadOnlyNotice />
    {showRecords && <>
      <PeriodSelector preset={preset} custom={custom} onChange={setPreset} onCustomChange={setCustom} />
      {!valid && <p role="alert" className="text-sm text-destructive">Tanggal awal harus sebelum atau sama dengan tanggal akhir.</p>}
      <Button variant="outline" onClick={exportCsv} disabled={!valid || isPending || isError}>Ekspor transaksi audit · CSV</Button>
      <Card><CardContent className="p-4">
        <p className="mb-3 text-xs text-muted-foreground">Nilai dokumen dan tagihan belum dibayar tidak dibawa dari buku aktual. Laporan ini mengikuti transaksi audit dengan saldo awal Rp0.</p>
        {isPending ? <PageLoading /> : isError ? <p role="alert">Transaksi belum tersedia. Muat ulang halaman.</p> : valid && items.length ? items.map((transaction) => <TransactionItem key={transaction.id} transaction={transaction} />) : valid && <p className="py-4 text-sm text-muted-foreground">Belum ada transaksi audit terkait pada periode ini.</p>}
      </CardContent></Card>
    </>}
  </div>
}
