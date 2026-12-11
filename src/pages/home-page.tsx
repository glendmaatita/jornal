import { useAuditBookView } from "@/lib/audit-book-view"
import { usePageState } from "@/lib/use-page-state"
import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"

import { AlertTriangle, ArrowRight, CalendarClock, FileText, HandCoins, Inbox, Users, CalendarDays, ChartNoAxesCombined, ClipboardList, PiggyBank, Plus, ShieldCheck, TrendingDown, TrendingUp } from "lucide-react"

import { TransactionItem } from "@/components/transaction-item"
import { PeriodSelector } from "@/components/period-selector"
import { inPeriod, resolvePeriod, type PeriodPreset } from "@/lib/period"
import { buttonVariants } from "@/components/ui/button-variants"
import { Card, CardContent } from "@/components/ui/card"
import { formatDateShort, formatPeriodLabel, formatRupiah, formatSignedRupiah, todayIsoDate } from "@/lib/format"
import { getInvoiceSummary } from "@/lib/invoice-client"
import { useProfile, useReserves, useSafeToSpendResult, useTransactions } from "@/lib/queries"
import { receivablesFromTransactions } from "@/lib/receivables"
import { transactionRevenueAmount } from "@/lib/transaction-revenue"
import { useTaxAgenda } from "@/lib/tax-compliance-queries"
import { ActionCenter } from "@/components/action-center"
import { PageLoading } from "@/components/loading-screen"
export function HomePage() {
  const { auditMode } = useAuditBookView()
  const [preset, setPreset] = usePageState<PeriodPreset>("home", "period", "month", (v): v is PeriodPreset => ["today", "week", "month", "last_month", "year", "custom"].includes(String(v)))
  const [custom, setCustom] = usePageState("home", "range", { start: todayIsoDate(), end: todayIsoDate() }, (v): v is {start: string; end: string} => !!v && typeof v === "object" && typeof (v as {start?: unknown}).start === "string" && typeof (v as {end?: unknown}).end === "string")

  const { data: transactions = [] } = useTransactions()
  const { data: reserves = [] } = useReserves()
  const { data: profile } = useProfile()
  const safeQuery = useSafeToSpendResult()
  const { data: safeToSpend } = safeQuery
  const { data: taxAgenda } = useTaxAgenda()
  const invoiceSummary = useQuery({ queryKey: ["invoice", "summary"], queryFn: getInvoiceSummary, enabled: !auditMode })

  const period = useMemo(() => resolvePeriod(preset, custom), [preset, custom])
  const periodTransactions = useMemo(
    () => transactions.filter((transaction) => inPeriod(transaction.transactionDate, period) && transaction.classification !== "INTERNAL_TRANSFER" && transaction.classification !== "OPENING_BALANCE"),
    [transactions, period],
  )
  const taxPending = safeToSpend?.taxReserveSource === "PROJECTED" && profile?.taxScheme === "NOT_CALCULATED"
  const validPeriod = period.start <= period.end
  const recent = useMemo(() => [...transactions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5), [transactions])
  const needsReview = useMemo(() => transactions.filter((transaction) => transaction.reviewStatus === "NEEDS_REVIEW"), [transactions])
  const outstandingReceivables = useMemo(() => receivablesFromTransactions(transactions).reduce((sum, item) => sum + item.outstanding, 0), [transactions])

  // §64 P1 — reserve due reminders on Home
  const dueReserves = useMemo(() => {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    return reserves
      .filter((reserve) => reserve.status === "ACTIVE" && reserve.dueDate)
      .map((reserve) => ({
        reserve,
        days: Math.round((new Date(`${reserve.dueDate}T00:00:00`).getTime() - today.getTime()) / 86_400_000),
      }))
      .filter(({ days }) => days <= 7)
      .sort((a, b) => a.days - b.days)
  }, [reserves])

  const moneyIn = periodTransactions.filter((t) => t.direction === "MONEY_IN").reduce((sum, t) => sum + t.amount, 0)
  const moneyOut = periodTransactions.filter((t) => t.direction === "MONEY_OUT").reduce((sum, t) => sum + t.amount, 0)
  const netCashFlow = moneyIn - moneyOut

  const revenue = periodTransactions.filter((t) => t.classification === "REVENUE").reduce((sum, t) => sum + transactionRevenueAmount(t), 0)
  const businessExpense = periodTransactions.filter((t) => t.classification === "OPERATING_EXPENSE").reduce((sum, t) => sum + t.amount, 0)

  const nextTax = useMemo(() => [
    ...(taxAgenda?.obligations ?? []).filter((item) => !["PAID", "OVERPAID", "NOT_REQUIRED"].includes(item.paymentStatus) && item.effectiveDueDate).map((item) => ({ id: item.id, label: item.kind.replaceAll("_", " "), period: item.period, due: item.effectiveDueDate!, action: item.amountState === "UNKNOWN" ? "Lengkapi nominal" : "Bayar", amount: item.remainingPayable })),
    ...(taxAgenda?.filings ?? []).filter((item) => !["FILED", "FULFILLED_BY_PAYMENT", "NOT_REQUIRED"].includes(item.status) && item.effectiveDueDate).map((item) => ({ id: item.id, label: item.filingGroup.replaceAll("_", " "), period: item.period, due: item.effectiveDueDate!, action: "Lapor", amount: null as number | null })),
  ].sort((a, b) => a.due.localeCompare(b.due))[0] ?? null, [taxAgenda])

  if (!profile) return <PageLoading label="Memuat ringkasan keuangan…" />

  return (
    <div className="space-y-4 pb-8">
      <h1 className="sr-only">Beranda</h1>
      {/* Safe To Spend — the core differentiator (§46, §48), calm navy card */}
      {safeToSpend && (
        <Link to="/safe-to-spend" className="block" aria-label="Lihat rincian Safe To Spend">
          <Card
            className="bg-[linear-gradient(135deg,#1b1d4d_0%,#16579d_100%)] text-white shadow-[0_12px_32px_rgb(27_29_77/0.22)] transition-transform active:scale-[0.99]"
          >
            <CardContent className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="flex items-center gap-1.5 text-xs font-semibold tracking-[2px] text-white/75 uppercase">
                    <ShieldCheck className="size-3.5" aria-hidden="true" />
                    Dana aman dipakai
                  </p>
                  <p className="mt-2 text-[clamp(1.65rem,6vw,2.5rem)] font-bold tracking-tight tabular-nums break-all">
                    {safeToSpend.confidence !== "HIGH_CONFIDENCE" && "~"}
                    {formatRupiah(safeToSpend.safeToSpend)}
                  </p>
                  <p className="mt-1 text-xs text-white/75">Estimasi dana yang aman digunakan hari ini</p>
                </div>
                <ArrowRight className="mt-1 size-5 shrink-0 text-white/60" aria-hidden="true" />
              </div>
              {safeToSpend.confidence !== "HIGH_CONFIDENCE" && <div className="mt-3 rounded-lg border border-white/25 bg-white/10 p-3 text-xs leading-relaxed"><p className="font-semibold">Estimasi · perlu melengkapi data</p><p className="mt-1 text-white/85">{taxPending ? "Pajak belum dapat dihitung. Lengkapi profil sebelum memakai estimasi dana ini." : safeToSpend.confidenceReasons[0] ?? "Periksa profil dan klasifikasi transaksi untuk memperbaiki estimasi."}</p><span className="mt-1 inline-block font-semibold underline">Lihat rincian dan langkah perbaikan →</span></div>}
              <div className="mt-4 grid grid-cols-2 gap-3 border-t border-white/20 pt-3.5 text-xs">
                <div>
                  <p className="text-white/60">Kas tersedia</p>
                  <p className="mt-0.5 font-semibold tabular-nums">{formatRupiah(safeToSpend.cashPosition)}</p>
                </div>
                <div>
                  <p className="text-white/60">{taxPending ? "Cadangan lain" : "Direservasi"}</p>
                  <p className="mt-0.5 font-semibold tabular-nums">
                    {formatRupiah((taxPending ? 0 : safeToSpend.recommendedTaxReserve) + safeToSpend.otherReservedFunds)}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </Link>
      )}
      {!safeToSpend && <Card><CardContent className="p-5"><p role="status">{safeQuery.isPending ? "Memuat posisi kas…" : "Posisi kas belum tersedia. Periksa data rekening dan profil bisnis."}</p></CardContent></Card>}
      {!auditMode && <ActionCenter />}
      <div className="pt-1"><h2 className="mb-2 text-sm font-semibold">Ringkasan periode</h2><PeriodSelector preset={preset} custom={custom} onChange={setPreset} onCustomChange={setCustom} /></div>
      {!auditMode && nextTax && <Link to="/tax" className="block" aria-label="Lihat agenda pajak berikutnya"><Card><CardContent className="flex items-center justify-between gap-3 p-4"><div className="flex min-w-0 items-start gap-3"><span className="rounded-[10px] bg-amber-50 p-2 text-amber-700"><CalendarClock className="size-5" /></span><div className="min-w-0"><p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Pajak berikutnya · {nextTax.action}</p><p className="truncate font-semibold">{nextTax.label} · {formatPeriodLabel(nextTax.period)}</p><p className="text-xs text-muted-foreground">{formatDateShort(nextTax.due.slice(0, 10))} · {nextTax.amount === null ? "nominal belum tersedia/tidak berlaku" : formatRupiah(nextTax.amount)}</p></div></div><ArrowRight className="size-4 shrink-0 text-muted-foreground" /></CardContent></Card></Link>}

      {outstandingReceivables > 0 && (
        <Link to="/receivables" className="flex items-center justify-between rounded-[10px] border border-[var(--link)]/20 bg-[var(--pink-soft)] px-4 py-3 text-sm">
          <span className="flex items-center gap-2"><HandCoins className="size-4 shrink-0 text-[var(--pink-deep)]" aria-hidden="true" /><span><strong className="text-[var(--pink-deep)]">Piutang berjalan</strong><span className="ml-2 text-muted-foreground">Uang yang masih harus dikembalikan</span></span></span>
          <strong className="shrink-0 text-[var(--pink-deep)]">{formatRupiah(outstandingReceivables)}</strong>
        </Link>
      )}

      {/* Reserve due reminders (§64 P1) */}
      {dueReserves.length > 0 && (
        <Link to="/safe-to-spend" className="block">
          <Card className="border-primary/30 bg-primary/5 transition-transform active:scale-[0.99]">
            <CardContent className="p-4">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                    <CalendarDays className="size-3.5" aria-hidden="true" />
                Pengingat reserve
              </p>
              <ul className="mt-1.5 space-y-1 text-xs">
                {dueReserves.slice(0, 3).map(({ reserve, days }) => (
                  <li key={reserve.id} className="flex justify-between gap-2">
                    <span>
                      {reserve.name} — {days < 0 ? `terlewat ${-days} hari` : days === 0 ? "jatuh tempo hari ini" : `jatuh tempo ${days} hari lagi`}
                    </span>
                    <span className="tabular-nums">{formatRupiah(reserve.amount)}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </Link>
      )}

      {/* Needs attention (§10.7) */}
      {needsReview.length > 0 && (
        <Link to="/transactions" search={{ filter: "review" }} className="block">
          <Card className="border-amber-300/70 bg-amber-50 transition-transform active:scale-[0.99]">
            <CardContent className="flex items-center gap-3 p-4">
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-amber-100">
                <AlertTriangle className="size-4 text-amber-700" aria-hidden="true" />
              </span>
              <p className="flex-1 text-sm font-medium text-amber-900">
                {needsReview.length} transaksi membutuhkan konfirmasi
              </p>
              <ArrowRight className="size-4 text-amber-700" aria-hidden="true" />
            </CardContent>
          </Card>
        </Link>
      )}

      {/* Cash summary (§10.2) */}
      {!validPeriod && <p role="alert" className="text-sm text-destructive">Tanggal awal harus sebelum atau sama dengan tanggal akhir.</p>}
      {validPeriod && <Card>
        <CardContent className="p-5">
          <div className="flex items-center justify-between">
            <h2 className="type-h4 flex items-center gap-2"><ChartNoAxesCombined className="size-4 text-primary" aria-hidden="true" />{period.label}</h2>

          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 text-center sm:grid-cols-3">
            <div className="rounded-[10px] bg-secondary/60 p-3">
              <p className="flex items-center justify-center gap-1.5 text-[11px] font-medium text-muted-foreground"><TrendingUp className="size-3 text-emerald-500" aria-hidden="true" />Uang Masuk</p>
              <p className="mt-1 text-sm font-semibold money-in tabular-nums">{formatRupiah(moneyIn)}</p>
            </div>
            <div className="rounded-[10px] bg-secondary/60 p-3">
              <p className="flex items-center justify-center gap-1.5 text-[11px] font-medium text-muted-foreground"><TrendingDown className="size-3 text-amber-700" aria-hidden="true" />Uang Keluar</p>
              <p className="mt-1 text-sm font-semibold tabular-nums">{formatRupiah(moneyOut)}</p>
            </div>
            <div className="col-span-2 rounded-[10px] bg-secondary/60 p-3 sm:col-span-1">
              <p className="text-[11px] font-medium text-muted-foreground">Arus kas bersih</p>
              <p className={cnNet(netCashFlow, "mt-1 text-sm font-semibold tabular-nums")}>{formatSignedRupiah(netCashFlow)}</p>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-border/60 pt-3.5 sm:grid-cols-3">
            <div>
              <p className="text-xs text-muted-foreground">Omzet</p>
              <p className="mt-0.5 font-semibold tabular-nums">{formatRupiah(revenue)}</p>

            </div>
            <div>
              <p className="text-xs text-muted-foreground">Pengeluaran Bisnis</p>
              <p className="mt-0.5 font-semibold tabular-nums">{formatRupiah(businessExpense)}</p>

            </div>
            <Link to="/invoices" className="group col-span-2 rounded-lg transition-colors sm:col-span-1 hover:bg-secondary/50 sm:-my-1 sm:p-1" aria-label="Lihat invoice belum dibayar">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <CalendarClock className="size-3.5 text-amber-600" aria-hidden="true" />
                Invoice belum dibayar
              </p>
              <p className="mt-0.5 font-semibold tabular-nums">{auditMode ? formatRupiah(0) : invoiceSummary.isPending ? "Memuat…" : invoiceSummary.data ? formatRupiah(invoiceSummary.data.unpaidTotal) : "Belum tersedia"}</p>
              <p className="text-[11px] text-muted-foreground">{auditMode ? "Tidak dihitung dalam buku audit" : invoiceSummary.data ? `${invoiceSummary.data.unpaidCount} invoice · semua periode` : "Periksa koneksi untuk memuat tagihan"}</p>
            </Link>
          </div>
        </CardContent>
      </Card>}

            <nav className="grid grid-cols-3 gap-2" aria-label="Fitur bisnis">
        <Link to="/invoices" className="flex flex-col items-center gap-2 rounded-[10px] bg-white px-2 py-3 text-center text-sm font-semibold text-[var(--main-dark)] shadow-[0_1px_2px_rgb(27_29_77/0.04)] transition-transform active:scale-[0.98]"><span className="grid size-10 place-items-center rounded-full bg-[var(--mint)] text-white"><FileText className="size-4" aria-hidden="true" /></span>Invoice</Link>
        <Link to="/customers" className="flex flex-col items-center gap-2 rounded-[10px] bg-white px-2 py-3 text-center text-sm font-semibold text-[var(--main-dark)] shadow-[0_1px_2px_rgb(27_29_77/0.04)] transition-transform active:scale-[0.98]"><span className="grid size-10 place-items-center rounded-full bg-[var(--sky)] text-white"><Users className="size-4" aria-hidden="true" /></span>Pelanggan</Link>
        <Link to="/inbox" className="flex flex-col items-center gap-2 rounded-[10px] bg-white px-2 py-3 text-center text-sm font-semibold text-[var(--main-dark)] shadow-[0_1px_2px_rgb(27_29_77/0.04)] transition-transform active:scale-[0.98]"><span className="grid size-10 place-items-center rounded-full bg-[var(--coral)] text-white"><Inbox className="size-4" aria-hidden="true" /></span>Inbox</Link>
      </nav>

      {/* Tax reserve widget (§10.5) */}
      {safeToSpend && (
        <Link to="/tax" className="block">
          <Card className="transition-transform active:scale-[0.99]">
            <CardContent className="flex items-center gap-3 p-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10">
                <PiggyBank className="size-5 text-primary" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted-foreground">{safeToSpend.taxReserveSource === "ACTUAL_OBLIGATIONS" ? "Kewajiban Pajak Aktual" : safeToSpend.taxReserveSource === "SHARED_SUBJECT_UNATTRIBUTED" ? "Pajak Subject Bersama" : "Estimasi Dana Pajak"}</p>
                <p className="font-semibold tabular-nums">{safeToSpend.taxReserveSource === "SHARED_SUBJECT_UNATTRIBUTED" ? "Belum dialokasikan" : (safeToSpend.taxReserveSource === "PROJECTED" && profile.taxScheme === "NOT_CALCULATED" ? "Belum tersedia" : formatRupiah(safeToSpend.recommendedTaxReserve))}</p>
                <p className="text-[11px] text-muted-foreground">{safeToSpend.taxReserveSource === "ACTUAL_OBLIGATIONS" ? "Berasal dari agenda, tanpa menambah reserve kedua" : safeToSpend.taxReserveSource === "SHARED_SUBJECT_UNATTRIBUTED" ? "Atur atribusi sebelum memakai angka per-company" : "Proyeksi, bukan nominal kewajiban aktual"}</p>
              </div>
              <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </CardContent>
          </Card>
        </Link>
      )}

      {/* Recent transactions (§10.6) */}
      <section>
        <div className="flex items-center justify-between px-1 pb-2">
          <h2 className="type-h4 flex items-center gap-2 text-[var(--main-dark)]"><ClipboardList className="size-4 text-[var(--brand-blue)]" aria-hidden="true" />Transaksi Terbaru</h2>
          <Link to="/transactions" className="text-sm font-semibold text-[var(--link)]">Lihat semua</Link>
        </div>
        {recent.length > 0 ? (
          <div className="space-y-1.5">
            {recent.map((transaction) => (
              <TransactionItem key={transaction.id} transaction={transaction} />
            ))}
          </div>
        ) : (
          <Card>
            <div className="px-2 py-8 text-center">
              <ClipboardList className="mx-auto mb-2 size-8 text-muted-foreground/50" aria-hidden="true" />
              <p className="text-sm text-muted-foreground">Belum ada transaksi.</p>
              <Link to="/add" className={buttonVariants({ size: "sm", className: "mt-3" })}>
                <Plus className="size-3.5" aria-hidden="true" />
                Catat transaksi pertama
              </Link>
            </div>
          </Card>
        )}
      </section>
    </div>
  )
}

function cnNet(value: number, base: string) {
  return `${base} ${value >= 0 ? "money-in" : "text-destructive"}`
}
