import { useMemo, useState } from "react"
import { Link } from "@tanstack/react-router"
import { AuditModeSetting } from "./audit-mode-setting"
import { PageLoading } from "./loading-screen"
import { TransactionItem } from "./transaction-item"
import { BarChart, DualBarChart, LineChart } from "./charts"
import { PeriodSelector } from "./period-selector"
import { Card, CardContent } from "./ui/card"
import { Button } from "./ui/button"
import { useAccounts, useProfile, useTransactions } from "@/lib/queries"
import { auditBook, auditBookCsv } from "@/lib/audit-book"
import { currentAccountBalance } from "@/lib/account-balance"
import { computeSafeToSpend } from "@/lib/safe-to-spend"
import { computeSnapshotAsOf } from "@/lib/history"
import { computeForecast } from "@/lib/forecast"
import { generateInsights, monthlyTrends } from "@/lib/trends"
import { businessExpenseYTD, computeTaxOverviewAsOf, revenueYTD, taxPaidYTD } from "@/lib/tax"
import { receivablesFromTransactions } from "@/lib/receivables"
import { transactionRevenueAmount } from "@/lib/transaction-revenue"
import { formatDateShort, formatRupiah, todayIsoDate, toIsoDate } from "@/lib/format"
import { inPeriod, resolvePeriod, type PeriodPreset } from "@/lib/period"
import { CLASSIFICATION_LABELS, type Transaction } from "@/lib/types"

function Amount({ label, value }: { label: string; value: number }) {
  return <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/40 py-2 last:border-0"><dt className="text-sm text-muted-foreground">{label}</dt><dd className="font-semibold tabular-nums">{formatRupiah(value)}</dd></div>
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return <Card><CardContent className="p-5"><h2 className="mb-3 text-lg font-semibold">{title}</h2>{children}</CardContent></Card>
}

/** Isolated report surface: no operational API/cache or actual history is read here.
 * The actual outlet is unmounted while this book is selected, including deep links.
 */
export function AuditBookWorkspace({ pathname }: { pathname: string }) {
  const transactionsQuery = useTransactions()
  const accountsQuery = useAccounts()
  const profileQuery = useProfile()
  const [preset, setPreset] = useState<PeriodPreset>("month")
  const [custom, setCustom] = useState(() => ({ start: todayIsoDate(), end: todayIsoDate() }))
  const [search, setSearch] = useState("")
  const [visibleCount, setVisibleCount] = useState(100)
  const [horizon, setHorizon] = useState(30)
  const book = useMemo(() => profileQuery.data ? auditBook(transactionsQuery.data ?? [], accountsQuery.data ?? [], profileQuery.data) : null,
    [transactionsQuery.data, accountsQuery.data, profileQuery.data])

  if (transactionsQuery.isError || accountsQuery.isError || profileQuery.isError) {
    return <p role="alert">Pembukuan audit gagal dimuat. Muat ulang aplikasi untuk mencoba lagi.</p>
  }
  if (!book || transactionsQuery.isPending || accountsQuery.isPending || profileQuery.isPending) return <PageLoading label="Memuat pembukuan audit…" />

  const today = todayIsoDate()
  const period = resolvePeriod(preset, custom)
  const validPeriod = period.start <= period.end
  const current = book.transactions.filter((transaction) => transaction.transactionDate <= today)
  const periodTransactions = book.transactions.filter((transaction) => inPeriod(transaction.transactionDate, period))
  const cashTransactions = periodTransactions.filter((transaction) => !["OPENING_BALANCE", "INTERNAL_TRANSFER"].includes(transaction.classification))
  const sum = (items: Transaction[]) => items.reduce((total, transaction) => total + transaction.amount, 0)
  const revenue = periodTransactions.reduce((total, transaction) => total + transactionRevenueAmount(transaction), 0)
  const expense = sum(periodTransactions.filter((transaction) => transaction.classification === "OPERATING_EXPENSE"))
  const safe = computeSafeToSpend(book)
  const overview = computeTaxOverviewAsOf(book.profile, current, today, false)
  const forecast = pathname === "/forecast" ? computeForecast(book, { horizonDays: horizon }) : null
  const trends = monthlyTrends(book.transactions, 6).map((point) => ({ ...point, label: `${point.label} ${point.key.slice(2, 4)}`, partial: point.key === today.slice(0, 7) }))
  const insights = generateInsights(book.transactions)
  const history = pathname === "/safe-to-spend" ? Array.from({ length: 30 }, (_, index) => {
    const date = new Date(`${today}T00:00:00`)
    date.setDate(date.getDate() - (29 - index))
    const iso = toIsoDate(date)
    return { label: formatDateShort(iso), value: computeSnapshotAsOf(book, iso, false).safeToSpend }
  }) : []
  const exportCsv = () => {
    const blob = new Blob([auditBookCsv(periodTransactions)], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = `jornal-audit-${period.start}-${period.end}.csv`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const transactionId = pathname.startsWith("/transactions/") ? decodeURIComponent(pathname.split("/")[2]) : null
  const transaction = transactionId ? book.transactions.find((item) => item.id === transactionId) : undefined
  const headings: Record<string, string> = { "/": "Ringkasan", "/transactions": "Transaksi", "/insights": "Insights", "/accounts": "Rekening", "/tax": "Pajak", "/safe-to-spend": "Safe To Spend", "/forecast": "Proyeksi", "/receivables": "Piutang", "/search": "Pencarian", "/invoices": "Penerimaan invoice", "/customers": "Pelanggan", "/settings": "Pengaturan" }
  const title = transactionId ? "Detail transaksi" : headings[pathname] ?? "Pembukuan audit"
  const ledgerView = ["/", "/transactions", "/search"].includes(pathname)
  const showPeriod = ledgerView || ["/insights", "/invoices", "/customers"].includes(pathname)
  const needle = search.trim().toLocaleLowerCase("id")
  const filtered = periodTransactions.filter((item) => !needle || [item.description, item.supplierCustomer, item.notes, item.invoiceNumber].some((value) => value?.toLocaleLowerCase("id").includes(needle)))
    .sort((a, b) => b.transactionDate.localeCompare(a.transactionDate) || b.createdAt.localeCompare(a.createdAt))

  return <div className="space-y-4 pb-8">
    <header><h1 className="text-xl font-semibold">{title} · Audit</h1><p className="mt-1 text-xs text-muted-foreground">Saldo awal Rp0 · hanya transaksi bertanda · tampilan laporan</p></header>
    <nav className="flex flex-wrap gap-2 text-sm" aria-label="Laporan audit">
      <Link to="/journal">Jurnal Umum</Link>
      <Link to="/">Ringkasan</Link><Link to="/transactions">Transaksi</Link><Link to="/accounts">Rekening</Link><Link to="/tax">Pajak</Link><Link to="/safe-to-spend">Safe To Spend</Link><Link to="/forecast">Proyeksi</Link><Link to="/receivables">Piutang</Link><Link to="/settings">Pengaturan</Link>
    </nav>

    {pathname === "/settings" && <><AuditModeSetting /><p className="text-sm text-muted-foreground">Nonaktifkan mode audit untuk mengelola data aktual atau memilih transaksi tambahan.</p></>}

    {showPeriod && <>
      <PeriodSelector preset={preset} custom={custom} onChange={setPreset} onCustomChange={setCustom} />
      {validPeriod ? <Button variant="outline" onClick={exportCsv}>Ekspor transaksi audit · CSV</Button> : <p role="alert" className="text-sm text-destructive">Tanggal awal harus sebelum atau sama dengan tanggal akhir.</p>}
    </>}

    {pathname === "/" && validPeriod && <>
      <Panel title={period.label}><dl><Amount label="Omzet" value={revenue} /><Amount label="Biaya usaha" value={expense} /><Amount label="Surplus operasional" value={revenue - expense} /><Amount label="Uang masuk" value={sum(cashTransactions.filter((item) => item.direction === "MONEY_IN"))} /><Amount label="Uang keluar" value={sum(cashTransactions.filter((item) => item.direction === "MONEY_OUT"))} /></dl></Panel>
      <Panel title="Posisi hari ini"><dl><Amount label="Kas tersedia" value={safe.cashPosition} /><Amount label="Cadangan pajak yang disarankan" value={safe.recommendedTaxReserve} /><Amount label="Dana cadangan lain" value={0} /><Amount label="Safe To Spend" value={safe.safeToSpend} /><Amount label="Invoice belum dibayar" value={0} /></dl></Panel>
    </>}

    {ledgerView && validPeriod && <Panel title={`Transaksi · ${period.label}`}>
      <label className="mb-3 block text-sm">Cari transaksi<input type="search" value={search} onChange={(event) => { setSearch(event.target.value); setVisibleCount(100) }} className="mt-1 w-full rounded-lg border bg-white p-2" /></label>
      {filtered.length === 0 ? <p className="text-sm text-muted-foreground">Belum ada transaksi audit pada periode ini. Tandai transaksi dari pembukuan aktual.</p> : <><p className="mb-2 text-xs text-muted-foreground">{filtered.length} transaksi</p>{filtered.slice(0, visibleCount).map((item) => <TransactionItem key={item.id} transaction={item} />)}{filtered.length > visibleCount && <Button variant="outline" onClick={() => setVisibleCount((count) => count + 100)}>Tampilkan berikutnya</Button>}</>}
    </Panel>}

    {transactionId && <Panel title="Transaksi audit">{transaction ? <><dl><Amount label="Nominal" value={transaction.amount} /></dl><p className="mt-3 break-words text-sm">{transaction.description}</p><p className="text-xs text-muted-foreground">{formatDateShort(transaction.transactionDate)} · {CLASSIFICATION_LABELS[transaction.classification]}</p><p className="mt-3 text-xs text-muted-foreground">Ubah data atau penanda transaksi melalui pembukuan aktual.</p></> : <p className="text-sm text-muted-foreground">Transaksi tidak termasuk pembukuan audit.</p>}</Panel>}

    {pathname === "/accounts" && <Panel title="Saldo rekening audit hari ini"><dl>{book.accounts.map((account) => <Amount key={account.id} label={account.name} value={currentAccountBalance(account, book.transactions)} />)}</dl>{book.accounts.length === 0 && <p className="text-sm text-muted-foreground">Belum ada rekening.</p>}<p className="mt-3 text-xs text-muted-foreground">Setiap rekening dimulai dari Rp0, lalu ditambah atau dikurangi transaksi audit.</p></Panel>}

    {pathname === "/tax" && <Panel title={`Proyeksi pajak ${today.slice(0, 4)}`}><dl><Amount label="Omzet tahun ini" value={revenueYTD(current, Number(today.slice(0, 4)))} /><Amount label="Biaya usaha tahun ini" value={businessExpenseYTD(current, Number(today.slice(0, 4)))} /><Amount label="Pajak terbayar" value={taxPaidYTD(current, Number(today.slice(0, 4)), book.profile.taxScheme)} /><Amount label="Estimasi pajak" value={overview.estimatedTax} /><Amount label="Sisa estimasi pajak" value={overview.remainingEstimatedTax} /></dl><p className="mt-3 text-xs text-muted-foreground">{overview.explanation} Angka ini merupakan proyeksi pembukuan audit. Agenda dan tagihan pajak aktual dikelola pada pembukuan aktual.</p></Panel>}

    {pathname === "/safe-to-spend" && <><Panel title="Dana aman dipakai"><dl>{safe.breakdown.map((line, index) => <Amount key={index} label={line.label} value={line.amount} />)}<Amount label="Safe To Spend" value={safe.safeToSpend} /></dl><p className="mt-3 text-xs text-muted-foreground">Estimasi berdasarkan transaksi audit, saldo awal Rp0, dan cadangan pajak yang dihitung dari transaksi audit.</p></Panel><Panel title="Safe To Spend · 30 hari"><LineChart data={history} /></Panel></>}

    {forecast && <Panel title="Proyeksi Safe To Spend"><label className="text-sm">Horizon<select className="ml-2 rounded border p-2" value={horizon} onChange={(event) => setHorizon(Number(event.target.value))}><option value={14}>14 hari</option><option value={30}>30 hari</option><option value={60}>60 hari</option></select></label><dl><Amount label="Safe To Spend saat ini" value={safe.safeToSpend} /><Amount label="Proyeksi Safe To Spend" value={forecast.projectedSafeToSpend} /></dl><p className="mt-3 text-xs text-muted-foreground">Estimasi dari pola transaksi audit; dana cadangan aktual tidak disertakan.</p></Panel>}

    {pathname === "/receivables" && <Panel title="Piutang audit"><dl>{receivablesFromTransactions(current).map((item) => <Amount key={item.transaction.id} label={item.transaction.description} value={item.outstanding} />)}</dl><p className="mt-3 text-xs text-muted-foreground">Hanya piutang dan pembayaran bertanda audit yang diperhitungkan.</p></Panel>}

    {pathname === "/insights" && <>
      <Panel title="Insight otomatis">{!insights.sufficientData ? <p className="text-sm text-muted-foreground">Butuh transaksi audit pada 3 bulan selesai, termasuk 2 bulan terakhir.</p> : insights.insights.length === 0 ? <p className="text-sm text-muted-foreground">Tidak ada perubahan yang melewati ambang insight pada dua bulan selesai terakhir.</p> : <ul className="space-y-2 text-sm">{insights.insights.map((item) => <li key={item.id}>{item.text}</li>)}</ul>}</Panel>
      {validPeriod && <Panel title={`Ringkasan · ${period.label}`}><dl><Amount label="Omzet" value={revenue} /><Amount label="Biaya usaha" value={expense} /><Amount label="Surplus operasional" value={revenue - expense} /></dl></Panel>}
      <p className="text-xs text-muted-foreground">Grafik memakai 6 bulan terakhir; bulan berjalan berisi data sementara.</p>
      <Panel title="Tren omzet"><BarChart ariaLabel="Omzet audit" valueLabel="Omzet" data={trends.map((point) => ({ label: point.label, value: point.revenue, partial: point.partial }))} /></Panel>
      <Panel title="Tren biaya usaha"><BarChart ariaLabel="Biaya usaha audit" valueLabel="Biaya usaha" data={trends.map((point) => ({ label: point.label, value: point.businessExpense, partial: point.partial }))} color="#b45309" /></Panel>
      <Panel title="Tren cashflow"><DualBarChart data={trends.map((point) => ({ label: point.label, in: point.moneyIn, out: point.moneyOut, partial: point.partial }))} /></Panel>
    </>}

    {(pathname.startsWith("/invoices") || pathname.startsWith("/customers")) && <Panel title="Transaksi terkait dalam pembukuan audit">
      <p className="mb-3 text-xs text-muted-foreground">Nilai laporan berasal dari pembayaran yang ditandai, dengan piutang invoice awal Rp0. Dokumen invoice aktual dikelola pada pembukuan aktual.</p>
      {validPeriod && periodTransactions.filter((item) => {
        const id = pathname.split("/")[2]
        if (pathname.startsWith("/invoices")) return id ? item.invoiceId === id || item.relatedInvoiceId === id : Boolean(item.invoiceId || item.relatedInvoiceId)
        return id ? item.customerId === id : Boolean(item.customerId || item.supplierCustomer)
      }).map((item) => <TransactionItem key={item.id} transaction={item} />)}
    </Panel>}

    {!headings[pathname] && !transactionId && !pathname.startsWith("/invoices") && !pathname.startsWith("/customers") && <Panel title="Kelola dari pembukuan aktual"><p className="text-sm text-muted-foreground">Pencatatan transaksi, dokumen, dan pengaturan operasional dikelola dari pembukuan aktual. Nonaktifkan pembukuan audit di Pengaturan untuk melanjutkan.</p><Link to="/settings" className="mt-3 inline-block text-sm text-primary underline">Buka Pengaturan</Link></Panel>}
  </div>
}
