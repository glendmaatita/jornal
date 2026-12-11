import { useMemo, useState } from "react"
import { Link } from "@tanstack/react-router"
import { ArrowLeft, CalendarClock, FlaskConical, ShieldCheck, Telescope } from "lucide-react"

import { Card, CardContent } from "@/components/ui/card"
import { PageLoading } from "@/components/loading-screen"
import { TextField } from "@/components/ui/text-field"
import { formatRupiah, formatDateShort, parseAmountInput } from "@/lib/format"
import { computeForecast, detectUpcomingObligations, type ScenarioInput } from "@/lib/forecast"
import { useAccounts, useProfile, useReserves, useTaxComplianceSnapshot, useTransactions } from "@/lib/queries"
import { cn } from "@/lib/utils"

const HORIZONS = [
  { days: 14, label: "14 hari" },
  { days: 30, label: "30 hari" },
  { days: 60, label: "60 hari" },
]

export function ForecastPage() {
  const { data: transactions = [] } = useTransactions()
  const { data: accounts = [] } = useAccounts()
  const { data: reserves = [] } = useReserves()
  const { data: profile } = useProfile()
  const taxCompliance = useTaxComplianceSnapshot()

  const [horizonDays, setHorizonDays] = useState(30)
  const [scenarioDraft, setScenarioDraft] = useState({ extraIncome: "", extraExpense: "", extraReserve: "" })
  const scenario = useMemo<ScenarioInput>(() => ({
    extraIncome: parseAmountInput(scenarioDraft.extraIncome),
    extraExpense: parseAmountInput(scenarioDraft.extraExpense),
    extraReserve: parseAmountInput(scenarioDraft.extraReserve),
  }), [scenarioDraft])
  const scenarioValid = Object.values(scenario).every((value) => Number.isSafeInteger(value) && value >= 0)

  const input = useMemo(
    () => (profile ? { transactions, accounts, profile, reserves, taxCompliance } : null),
    [transactions, accounts, profile, reserves, taxCompliance],
  )

  const baseline = useMemo(
    () => (input ? computeForecast(input, { horizonDays }) : null),
    [input, horizonDays],
  )
  const withScenario = useMemo(() => {
    const active =
      scenario.extraIncome > 0 || scenario.extraExpense > 0 || scenario.extraReserve > 0
    return input && active && scenarioValid ? computeForecast(input, { horizonDays, scenario }) : null
  }, [input, horizonDays, scenario, scenarioValid])

  const obligations = useMemo(
    () => (input ? detectUpcomingObligations(input, horizonDays) : []),
    [input, horizonDays],
  )

  if (!input || !baseline) return <PageLoading label="Menyiapkan proyeksi…" />

  const scenarioDelta = withScenario ? withScenario.projectedSafeToSpend - baseline.projectedSafeToSpend : 0

  return (
    <div className="space-y-4 pb-8">
      <Link to="/safe-to-spend" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden="true" />
        Safe To Spend
      </Link>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl tracking-tight"><Telescope className="size-5 shrink-0 text-primary" aria-hidden="true" />Proyeksi Safe To Spend</h1>
          <p className="text-xs text-muted-foreground">Perkiraan dana ke depan (§61, §63).</p>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Horizon proyeksi">
          {HORIZONS.map((horizon) => (
            <button
              key={horizon.days}
              type="button"
              onClick={() => setHorizonDays(horizon.days)}
              className={cn(
                "rounded-[10px] border px-2.5 py-1 text-xs font-medium transition-colors",
                horizonDays === horizon.days
                  ? "teofin-gradient border-transparent text-white"
                  : "border-border bg-card text-muted-foreground",
              )}
            >
              {horizon.label}
            </button>
          ))}
        </div>
      </div>

      {/* Projection (§61 formula) */}
      <Card>
        <CardContent className="p-6">
          <p className="text-xs text-muted-foreground">Proyeksi Safe To Spend ({horizonDays} hari)</p>
          <p
            className={cn(
              "mt-2 text-4xl font-medium tracking-tight tabular-nums",
              baseline.projectedSafeToSpend < 0 && "text-destructive",
            )}
          >
            ~{formatRupiah(baseline.projectedSafeToSpend)}
          </p>

          <div className="mt-5 space-y-1.5 border-t border-border/60 pt-4 text-sm">
            <Row label="Posisi kas hari ini" value={formatRupiah(baseline.cashPosition)} />
            <Row label={`Pemasukan diharapkan (${baseline.flows.filter((flow) => flow.direction === "MONEY_IN").length})`} value={`+ ${formatRupiah(baseline.expectedIn)}`} />
            <Row label={`Pengeluaran diharapkan (${baseline.flows.filter((flow) => flow.direction === "MONEY_OUT").length})`} value={`− ${formatRupiah(baseline.expectedOut)}`} />
            <Row label="Proyeksi dana pajak" value={`− ${formatRupiah(baseline.projectedTaxReserve)}`} />
            <Row label="Kewajiban tereservasi" value={`− ${formatRupiah(baseline.reservedObligations)}`} />
            <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5 font-semibold">
              <span className="min-w-0">Proyeksi Safe To Spend</span>
              <span className={cn("tabular-nums", baseline.projectedSafeToSpend < 0 && "text-destructive")}>
                {formatRupiah(baseline.projectedSafeToSpend)}
              </span>
            </div>
            <p className="pt-1 text-xs text-muted-foreground">Safe To Spend hari ini: {formatRupiah(baseline.currentSafeToSpend)}</p>
          </div>

          {/* Expected flows (explainability, §49 spirit) */}
          {baseline.flows.length > 0 && (
            <div className="mt-4 divide-y divide-border/40 rounded-[10px] bg-secondary/40 p-3">
              <p className="pb-2 text-xs font-semibold text-muted-foreground">Asumsi arus kas</p>
              {baseline.flows.map((flow) => (
                <div key={flow.id} className="flex items-center justify-between gap-2 py-1.5 text-xs">
                  <span className="min-w-0 flex-1 truncate">
                    {formatDateShort(flow.expectedDate)} · {flow.label}
                  </span>
                  <span className={cn("shrink-0 tabular-nums", flow.direction === "MONEY_IN" ? "money-in" : "")}>
                    {flow.direction === "MONEY_IN" ? "+" : "−"}
                    {formatRupiah(flow.amount)}
                  </span>
                </div>
              ))}
            </div>
          )}

          <ul className="mt-4 list-inside list-disc space-y-1 rounded-[10px] bg-secondary/60 p-3 text-[11px] leading-relaxed text-muted-foreground">
            {baseline.assumptions.map((assumption) => (
              <li key={assumption}>{assumption}</li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {/* Upcoming obligations (§64 P2 — automatic detection) */}
      <Card>
        <CardContent className="p-5">
          <h2 className="flex items-center gap-2 text-lg tracking-tight">
            <CalendarClock className="size-4 text-primary" aria-hidden="true" />
            Kewajiban Mendatang
          </h2>
          {obligations.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">
              Tidak ada kewajiban terdeteksi dalam {horizonDays} hari ke depan.
            </p>
          ) : (
            <div className="mt-3 divide-y divide-border/40">
              {obligations.map((obligation) => (
                <div key={obligation.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">
                    <span className="text-xs text-muted-foreground">{formatDateShort(obligation.date)}</span>{" "}
                    {obligation.label}
                  </span>
                  <span className="shrink-0 tabular-nums">{formatRupiah(obligation.amount)}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Scenario simulation (§64 P2) — transient, never saved */}
      <Card>
        <CardContent className="p-5">
          <h2 className="flex items-center gap-2 text-lg tracking-tight">
            <FlaskConical className="size-4 text-primary" aria-hidden="true" />
            Simulasi Skenario
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Uji "bagaimana jika" — angka hanya untuk simulasi ini dan tidak disimpan.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <TextField
              label="Pemasukan ekstra"
              type="amount"
              prefix="Rp"
              value={scenarioDraft.extraIncome}
              onChange={(value) => setScenarioDraft((current) => ({ ...current, extraIncome: value }))}
            />
            <TextField
              label="Pengeluaran ekstra"
              type="amount"
              prefix="Rp"
              value={scenarioDraft.extraExpense}
              onChange={(value) => setScenarioDraft((current) => ({ ...current, extraExpense: value }))}
            />
            <TextField
              label="Reserve baru"
              type="amount"
              prefix="Rp"
              value={scenarioDraft.extraReserve}
              onChange={(value) => setScenarioDraft((current) => ({ ...current, extraReserve: value }))}
            />
          </div>

          {withScenario && (
            <div className="mt-4 rounded-[10px] bg-primary/10 p-4">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium">Proyeksi dengan skenario</span>
                <span className="font-semibold tabular-nums">~{formatRupiah(withScenario.projectedSafeToSpend)}</span>
              </div>
              <p className={cn("mt-1 text-xs font-medium", scenarioDelta >= 0 ? "money-in" : "text-destructive")}>
                {scenarioDelta >= 0 ? "+" : "−"}
                {formatRupiah(Math.abs(scenarioDelta))} dibanding proyeksi tanpa skenario
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      <p className="flex items-start gap-1.5 px-1 text-[11px] leading-relaxed text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        Proyeksi dihitung konservatif: pemasukan diharapkan sudah dipotong estimasi pajak, dan kewajiban yang belum
        selesai tetap dianggap tereservasi. Sistem tidak mengetahui tagihan yang belum Anda catat.
      </p>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  )
}
