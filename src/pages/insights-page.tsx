import { usePageState } from "@/lib/use-page-state"
import { useAuditBookView } from "@/lib/audit-book-view"
import { ReportsNav } from "@/components/reports-nav"
import { useMemo } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { AlertTriangle, Info, Repeat, Trash2, TrendingDown, TrendingUp, ChartNoAxesCombined, Lightbulb } from "lucide-react"

import { BarChart, DualBarChart, LineChart } from "@/components/charts"
import { PeriodSelector } from "@/components/period-selector"
import { inPeriod, resolvePeriod, type PeriodPreset } from "@/lib/period"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useAppDialog } from "@/components/ui/app-dialog-context"
import { Card, CardContent } from "@/components/ui/card"
import { PageLoading } from "@/components/loading-screen"
import { ALL_CATEGORIES } from "@/lib/categories"
import { classifyTransaction } from "@/lib/classification"
import { nextOccurrenceAfter } from "@/lib/forecast"
import { formatRupiah, formatCompactRupiah, formatShortDateLabel, formatDateShort, todayIsoDate } from "@/lib/format"
import { stsHistory } from "@/lib/history"
import { queryKeys, useAccounts, useProfile, useRecurringRules, useReserves, useTransactions } from "@/lib/queries"
import { createRecurringRule, deleteRecurringRule, updateRecurringRule } from "@/lib/store"
import { detectRecurring, generateInsights, isRecurringCandidateRecent, monthlyTrends, type RecurringCandidate } from "@/lib/trends"
import { transactionRevenueAmount } from "@/lib/transaction-revenue"

export function InsightsPage() {
  const { auditMode } = useAuditBookView()
  const transactionsQuery = useTransactions()
  const accountsQuery = useAccounts()
  const reservesQuery = useReserves()
  const profileQuery = useProfile()
  const transactions = useMemo(() => transactionsQuery.data ?? [], [transactionsQuery.data])
  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data])
  const reserves = useMemo(() => reservesQuery.data ?? [], [reservesQuery.data])
  const profile = profileQuery.data
  const [preset, setPreset] = usePageState<PeriodPreset>("insights", "period", "month", (v): v is PeriodPreset => ["today", "week", "month", "last_month", "year", "custom"].includes(String(v)))
  const [custom, setCustom] = usePageState("insights", "range", { start: todayIsoDate(), end: todayIsoDate() }, (v): v is {start: string; end: string} => !!v && typeof v === "object" && typeof (v as {start?: unknown}).start === "string" && typeof (v as {end?: unknown}).end === "string")

  const period = useMemo(() => resolvePeriod(preset, custom), [preset, custom])
  const validPeriod = period.start <= period.end
  const periodTransactions = useMemo(
    () => validPeriod ? transactions.filter((transaction) => inPeriod(transaction.transactionDate, period)) : [],
    [transactions, period, validPeriod],
  )

  const revenue = periodTransactions
    .filter((transaction) => transaction.classification === "REVENUE")
    .reduce((sum, transaction) => sum + transactionRevenueAmount(transaction), 0)
  const businessExpense = periodTransactions
    .filter((transaction) => transaction.classification === "OPERATING_EXPENSE")
    .reduce((sum, transaction) => sum + transaction.amount, 0)
  const operatingSurplus = revenue - businessExpense

  const trends = useMemo(() => monthlyTrends(transactions, 6), [transactions])
  const insights = useMemo(() => generateInsights(transactions, 6), [transactions])

  const stsHistoryData = useMemo(() => {
    if (!profile) return []
    return stsHistory({ transactions, accounts, profile, reserves, auditMode }, 30)
  }, [transactions, accounts, profile, reserves, auditMode])

  const stsSeries = useMemo(
    () => stsHistoryData.map((snapshot) => ({ label: formatShortDateLabel(snapshot.date), value: snapshot.safeToSpend })),
    [stsHistoryData],
  )

  const stsDeltaMonth = useMemo(() => {
    if (!profile) return null
    const history = stsHistoryData
    if (history.length === 0) return null
    const current = history[history.length - 1]
    const monthStart = history.find((snapshot) => snapshot.date === current.date.slice(0, 7) + "-01")
    if (!monthStart) return null
    return { delta: current.safeToSpend - monthStart.safeToSpend, current: current.safeToSpend }
  }, [profile, stsHistoryData])

  const expenseBreakdown = useMemo(() => {
    const byCategory = new Map<string, number>()
    for (const transaction of periodTransactions) {
      if (transaction.classification !== "OPERATING_EXPENSE") continue
      const name = ALL_CATEGORIES.find((category) => category.id === transaction.categoryId)?.name ?? "Tanpa Kategori"
      byCategory.set(name, (byCategory.get(name) ?? 0) + transaction.amount)
    }
    const total = [...byCategory.values()].reduce((sum, value) => sum + value, 0)
    return [...byCategory.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, amount]) => ({ name, amount, percent: total > 0 ? Math.round((amount / total) * 100) : 0 }))
  }, [periodTransactions])

  if (transactionsQuery.isPending || accountsQuery.isPending || reservesQuery.isPending || profileQuery.isPending) {
    return <PageLoading label="Memuat insight keuangan…" />
  }

  const currentMonth = todayIsoDate().slice(0, 7)
  const chartMonths = trends.map((point) => ({ ...point, label: `${point.label} ${point.key.slice(2, 4)}`, partial: point.key === currentMonth }))

  return (
    <div className="space-y-4 pb-8">
      <div>
        <h1 className="flex items-center gap-2 text-xl tracking-tight"><ChartNoAxesCombined className="size-5 text-primary" aria-hidden="true" />Insights</h1>
        <p className="text-sm text-muted-foreground">Apa yang sedang terjadi dengan bisnis Anda?</p>
      </div>

      <ReportsNav active="insights" />
      <section aria-label="Ringkasan periode">
        <h2 className="mb-2 text-sm font-semibold">Ringkasan & kategori pengeluaran</h2>
        <p className="mb-2 text-xs text-muted-foreground">Filter ini mengubah ringkasan dan kategori. Grafik tren memakai enam bulan terakhir.</p>
        <PeriodSelector preset={preset} custom={custom} onChange={setPreset} onCustomChange={setCustom} />
      </section>
      {!validPeriod && (
        <p role="alert" className="text-sm text-destructive">Tanggal awal harus sebelum atau sama dengan tanggal akhir.</p>
      )}

      {/* Monthly overview (§34) */}
      {validPeriod && <Card>
        <CardContent className="p-5">
          <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{period.label}</h2>
          <div className="mt-3 space-y-3">
            <OverviewRow label="Omzet" value={formatRupiah(revenue)} />
            <OverviewRow label="Biaya usaha" value={formatRupiah(businessExpense)} />
            <OverviewRow label="Surplus operasional" value={formatRupiah(operatingSurplus)} strong />
          </div>
        </CardContent>
      </Card>}

      {/* Expense breakdown (§35) */}
      {validPeriod && <Card>
        <CardContent className="p-5">
          <h2 className="text-lg tracking-tight">Pengeluaran Bisnis · {period.label}</h2>
          {expenseBreakdown.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">Belum ada pengeluaran bisnis pada periode ini.</p>
          ) : (
            <div className="mt-3 space-y-2.5">
              {expenseBreakdown.map((item) => (
                <div key={item.name}>
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 break-words">{item.name}</span>
                    <span className="shrink-0 tabular-nums">
                      {formatCompactRupiah(item.amount)} <span className="text-muted-foreground">· {item.percent}%</span>
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary">
                    <div className="h-full rounded-full bg-primary" style={{ width: `${item.percent}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>}

{insights.sufficientData ? (      <Card>
        <CardContent className="p-5">
          <h2 className="flex items-center gap-2 text-lg tracking-tight">
            <Lightbulb className="size-4 text-primary" aria-hidden="true" />
            Insight Otomatis
          </h2>
          {!insights.sufficientData ? (
            <p className="mt-3 rounded-[10px] bg-secondary/60 p-3 text-sm leading-relaxed text-muted-foreground">
              Butuh transaksi pada 3 bulan yang sudah selesai, termasuk 2 bulan terakhir, sebelum insight otomatis ditampilkan.
            </p>
          ) : insights.insights.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">Tidak ada perubahan yang melewati ambang insight pada dua bulan selesai terakhir.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {insights.insights.map((insight) => (
                <li
                  key={insight.id}
                  className={`flex items-start gap-2 rounded-[10px] p-3 text-sm leading-relaxed ${
                    insight.severity === "warning"
                      ? "bg-amber-50 text-amber-900"
                      : insight.severity === "positive"
                        ? "bg-[color-mix(in_oklab,var(--mint)_10%,white)] text-[var(--main-dark)]"
                        : "bg-secondary/60"
                  }`}
                >
                  {insight.severity === "warning" ? (
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  ) : insight.severity === "positive" ? (
                    <TrendingUp className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  )}
                  {insight.text}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>) : <p className="rounded-[10px] bg-secondary/60 p-3 text-sm text-muted-foreground">Insight otomatis tersedia setelah ada transaksi pada tiga bulan selesai, termasuk dua bulan terakhir.</p>}
      <div>
        <h2 className="text-sm font-semibold">Tren 6 bulan terakhir</h2>
        <p className="text-xs text-muted-foreground">Grafik selalu menampilkan 6 bulan terakhir. Bulan berjalan berisi data sementara.</p>
      </div>
      {/* Trends (§36–38) */}
      <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardContent className="p-5">
          <h2 className="flex items-center gap-2 text-lg tracking-tight"><TrendingUp className="size-4 text-emerald-500" aria-hidden="true" />Tren Omzet — 6 bulan</h2>
          <div className="mt-3">
            <BarChart data={chartMonths.map((point) => ({ label: point.label, value: point.revenue, partial: point.partial }))} ariaLabel="Tren omzet per bulan" valueLabel="Omzet" />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-5">
          <h2 className="flex items-center gap-2 text-lg tracking-tight"><TrendingDown className="size-4 text-amber-700" aria-hidden="true" />Tren Pengeluaran Bisnis — 6 bulan</h2>
          <div className="mt-3">
            <BarChart data={chartMonths.map((point) => ({ label: point.label, value: point.businessExpense, partial: point.partial }))} color="#b45309" ariaLabel="Tren pengeluaran bisnis per bulan" valueLabel="Biaya usaha" />
          </div>
        </CardContent>
      </Card>

      <Card className="lg:col-span-2">
        <CardContent className="p-5">
          <h2 className="flex items-center gap-2 text-lg tracking-tight"><ChartNoAxesCombined className="size-4 text-primary" aria-hidden="true" />Tren Cashflow — 6 bulan</h2>
          <div className="mt-3">
            <DualBarChart data={chartMonths.map((point) => ({ label: point.label, in: point.moneyIn, out: point.moneyOut, partial: point.partial }))} />
          </div>
        </CardContent>
      </Card>

      </div>
      {/* Safe To Spend trend (§60) */}
      {stsSeries.length >= 2 && (
        <Card>
          <CardContent className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 className="text-lg tracking-tight">Safe To Spend — 30 hari</h2>
              {stsDeltaMonth && (
                <span className={`flex items-center gap-1 whitespace-nowrap text-xs font-medium ${stsDeltaMonth.delta >= 0 ? "money-in" : "text-destructive"}`}>
                  {stsDeltaMonth.delta >= 0 ? (
                    <TrendingUp className="size-3.5" aria-hidden="true" />
                  ) : (
                    <TrendingDown className="size-3.5" aria-hidden="true" />
                  )}
                  {formatCompactRupiah(Math.abs(stsDeltaMonth.delta))} bulan ini
                </span>
              )}
            </div>
            <div className="mt-3">
              <LineChart data={stsSeries} />
            </div>
            <Link to="/safe-to-spend" className="mt-2 inline-block text-xs font-medium text-primary underline">
              Lihat rincian Safe To Spend
            </Link>
          </CardContent>
        </Card>
      )}

      {!auditMode && <RecurringAutomationCard />}
    </div>
  )
}

// ── §30 Phase 3 — recurring transactions: detection → automation (confirmation-gated) ──

function RecurringAutomationCard() {
  const dialog = useAppDialog()
  const queryClient = useQueryClient()
  const { data: transactions = [] } = useTransactions()
  const { data: rules = [] } = useRecurringRules()

  const candidates = useMemo(() => {
    const automated = new Set(rules.map((rule) => `${rule.direction}:${rule.description.toLowerCase()}`))
    return detectRecurring(transactions)
      .filter((candidate) => isRecurringCandidateRecent(candidate) && !automated.has(`${candidate.direction}:${candidate.description.toLowerCase()}`))
      .slice(0, 3)
  }, [transactions, rules])

  const enableAutomation = async (candidate: RecurringCandidate) => {
    const today = todayIsoDate()
    const nextRun = nextOccurrenceAfter(candidate.lastDate, today)
    const confirmed = await dialog.confirm({
      title: `Aktifkan “${candidate.description}”?`,
      description: `Transaksi terakhir ${formatDateShort(candidate.lastDate)}. Transaksi ${candidate.direction === "MONEY_IN" ? "pemasukan" : "pengeluaran"} sebesar ${formatRupiah(candidate.amount)} akan dibuat setiap bulan mulai ${formatDateShort(nextRun)}. Anda bisa menjeda atau menghapus aturannya kapan saja.`,
      confirmLabel: "Aktifkan otomatis",
    })
    if (!confirmed) return
    const suggestion = classifyTransaction(candidate.description, candidate.direction)
    createRecurringRule({
      direction: candidate.direction,
      description: candidate.description,
      amount: candidate.amount,
      categoryId: suggestion.categoryId,
      classification: suggestion.classification,
      paymentMethod: "",
      accountId: null,
      dayOfMonth: Math.min(Math.max(Number(candidate.lastDate.slice(8, 10)), 1), 28),
      nextRun,
      autoCreate: true,
    })
    void queryClient.invalidateQueries({ queryKey: queryKeys.recurringRules })
  }

  return (
    <Card>
      <CardContent className="p-5">
        <h2 className="flex items-center gap-2 text-lg tracking-tight">
          <Repeat className="size-4 text-primary" aria-hidden="true" />
          Transaksi Berulang
        </h2>

        {candidates.length > 0 && (
          <div className="mt-3 space-y-2">
            <p className="text-xs text-muted-foreground">Sistem mendeteksi pola berulang — aktifkan otomatisasi jika ingin:</p>
            {candidates.map((candidate) => (
              <div key={candidate.description} className="flex items-center gap-2 rounded-[10px] bg-secondary/40 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{candidate.description}</p>
                  <p className="text-xs text-muted-foreground">
                    ~{formatRupiah(candidate.amount)} · {candidate.occurrences}× dalam {candidate.months.length} bulan
                  </p>
                  <p className="text-xs text-muted-foreground">Terakhir {formatDateShort(candidate.lastDate)} · berikutnya {formatDateShort(nextOccurrenceAfter(candidate.lastDate, todayIsoDate()))}</p>
                </div>
                <Button variant="outline" size="sm" onClick={() => void enableAutomation(candidate)}>
                  Aktifkan Otomatis
                </Button>
              </div>
            ))}
          </div>
        )}

        {rules.length > 0 ? (
          <div className="mt-3 divide-y divide-border/40">
            {rules.map((rule) => (
              <div key={rule.id} className="flex items-center gap-2 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {rule.description}{" "}
                    {rule.autoCreate ? (
                      <Badge className="bg-[color-mix(in_oklab,var(--mint)_16%,white)] text-[var(--mint)]">aktif</Badge>
                    ) : (
                      <Badge>jeda</Badge>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    ~{formatRupiah(rule.amount)} · berikutnya {formatDateShort(rule.nextRun)} · {rule.createdCount}× dibuat
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    updateRecurringRule(rule.id, { autoCreate: !rule.autoCreate })
                    void queryClient.invalidateQueries({ queryKey: queryKeys.recurringRules })
                  }}
                  className="rounded-full px-2 py-1 text-[11px] font-medium text-primary hover:bg-accent"
                >
                  {rule.autoCreate ? "Jeda" : "Lanjutkan"}
                </button>
                <button
                  type="button"
                  onClick={() => void dialog.confirm({
                    title: `Hapus otomatisasi “${rule.description}”?`,
                    description: "Transaksi yang sudah dibuat tetap tersimpan. Transaksi berikutnya tidak akan dibuat otomatis.",
                    confirmLabel: "Hapus otomatisasi",
                    tone: "destructive",
                  }).then((confirmed) => {
                    if (!confirmed) return
                    deleteRecurringRule(rule.id)
                    void queryClient.invalidateQueries({ queryKey: queryKeys.recurringRules })
                  })}
                  className="grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  aria-label={`Hapus otomatisasi ${rule.description}`}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        ) : (
          candidates.length === 0 && (
            <p className="mt-3 rounded-[10px] bg-secondary/60 p-3 text-xs text-muted-foreground">
              Belum ada pola berulang. Setelah Anda mencatat transaksi yang sama beberapa bulan berturut-turut, pola akan
              muncul di sini.
            </p>
          )
        )}
      </CardContent>
    </Card>
  )
}

function OverviewRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-center justify-between ${strong ? "border-t border-border/60 pt-3" : ""}`}>
      <span className={strong ? "font-medium" : "text-muted-foreground"}>{label}</span>
      <span className={`tabular-nums ${strong ? "text-lg font-semibold" : "font-medium"}`}>{value}</span>
    </div>
  )
}
