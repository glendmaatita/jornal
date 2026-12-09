import { useMemo, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate, useSearch } from "@tanstack/react-router"
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome"
import { faFilter } from "@fortawesome/free-solid-svg-icons/faFilter"
import { faReceipt } from "@fortawesome/free-solid-svg-icons/faReceipt"
import { RefreshCw, Search, ShieldQuestion } from "lucide-react"

import { TransactionItem } from "@/components/transaction-item"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { DateField } from "@/components/ui/date-field"
import { SelectField } from "@/components/ui/select-field"
import { TextField } from "@/components/ui/text-field"
import { categoriesForKind } from "@/lib/categories"
import { formatGroupLabel, todayIsoDate } from "@/lib/format"
import { queryKeys, useTransactions } from "@/lib/queries"
import { refreshPocketBaseFromServer } from "@/lib/pocketbase-sync"
import { isCompanyWritable, resolveReview, setTransactionAuditIncluded } from "@/lib/store"
import type { TransactionClassification, TransactionDirection } from "@/lib/types"
import { CLASSIFICATION_LABELS } from "@/lib/types"
import { cn } from "@/lib/utils"

const QUICK_CLASSIFICATIONS_IN: TransactionClassification[] = [
  "REVENUE",
  "CAPITAL_INJECTION",
  "LOAN_RECEIVED",
  "REFUND",
  "OTHER_INCOME",
]

const QUICK_CLASSIFICATIONS_OUT: TransactionClassification[] = [
  "OPERATING_EXPENSE",
  "OWNER_WITHDRAWAL",
  "ASSET_PURCHASE",
  "LOAN_PAYMENT",
  "TAX_PAYMENT",
  "OTHER_OUTFLOW",
]

function defaultCategoryForReview(classification: TransactionClassification): string | null {
  switch (classification) {
    case "OPERATING_EXPENSE":
      return categoriesForKind("expense").at(-1)?.id ?? null
    case "TAX_PAYMENT":
      return "exp-tax"
    case "REVENUE":
      return categoriesForKind("income")[0]?.id ?? null
    case "OTHER_INCOME":
      return "inc-other-income"
    case "OTHER_OUTFLOW":
      return "exp-other"
    default:
      return null
  }
}

export function TransactionsPage() {
  const search = useSearch({ from: "/_app/transactions" }) as { filter?: string }
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: transactions = [], isPending, isError, refetch } = useTransactions()

  const [query, setQuery] = useState("")
  const [direction, setDirection] = useState<TransactionDirection | "">("")
  const [categoryId, setCategoryId] = useState<string>("")
  const [classification, setClassification] = useState<TransactionClassification | "">("")
  const [dateRange, setDateRange] = useState<{ start: string; end: string } | null>(null)
  const [amountRange, setAmountRange] = useState<{ min: string; max: string } | null>(null)
  const [reviewOnly, setReviewOnly] = useState(false)
  const [visibleCount, setVisibleCount] = useState(100)
  const [refreshing, setRefreshing] = useState(false)
  const [manageAudit, setManageAudit] = useState(false)
  const markAudit = useMutation({
    mutationFn: async ({ id, included }: { id: string; included: boolean }) => setTransactionAuditIncluded(id, included),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.transactions }),
  })

  const isReviewMode = search.filter === "review"
  const hasActiveFilters = Boolean(
    query.trim() || direction || categoryId || classification || dateRange?.start || dateRange?.end
    || amountRange?.min || amountRange?.max || reviewOnly,
  )

  const clearFilters = () => {
    setQuery("")
    setDirection("")
    setCategoryId("")
    setClassification("")
    setDateRange(null)
    setAmountRange(null)
    setReviewOnly(false)
    setVisibleCount(100)
  }

  const refreshTransactions = async () => {
    setRefreshing(true)
    try {
      await refreshPocketBaseFromServer()
      await refetch()
    } finally {
      setRefreshing(false)
    }
  }

  const filtered = useMemo(() => {
    let result = [...transactions]
    if (isReviewMode) {
      result = result.filter((transaction) => transaction.reviewStatus === "NEEDS_REVIEW")
    } else if (reviewOnly) {
      result = result.filter((transaction) => transaction.reviewStatus === "NEEDS_REVIEW")
    }
    if (direction) {
      result = result.filter((transaction) => transaction.direction === direction && transaction.classification !== "INTERNAL_TRANSFER")
    }
    if (categoryId) {
      result = result.filter((transaction) => transaction.categoryId === categoryId)
    }
    if (classification) {
      result = result.filter((transaction) => transaction.classification === classification)
    }
    if (dateRange) {
      if (dateRange.start) result = result.filter((transaction) => transaction.transactionDate >= dateRange.start)
      if (dateRange.end) result = result.filter((transaction) => transaction.transactionDate <= dateRange.end)
    }
    if (amountRange) {
      const min = Number(amountRange.min.replace(/[^\d]/g, ""))
      const max = Number(amountRange.max.replace(/[^\d]/g, ""))
      if (min > 0) result = result.filter((transaction) => transaction.amount >= min)
      if (max > 0) result = result.filter((transaction) => transaction.amount <= max)
    }
    if (query.trim()) {
      const text = query.trim().toLowerCase()
      result = result.filter(
        (transaction) =>
          transaction.description.toLowerCase().includes(text) ||
          String(transaction.amount).includes(text) ||
          formatGroupLabel(transaction.transactionDate).toLowerCase().includes(text),
      )
    }
    return result.sort((a, b) => b.transactionDate.localeCompare(a.transactionDate) || b.createdAt.localeCompare(a.createdAt))
  }, [transactions, isReviewMode, reviewOnly, direction, categoryId, classification, dateRange, amountRange, query])

  const grouped = useMemo(() => {
    const groups = new Map<string, typeof filtered>()
    for (const transaction of filtered.slice(0, visibleCount)) {
      const list = groups.get(transaction.transactionDate) ?? []
      list.push(transaction)
      groups.set(transaction.transactionDate, list)
    }
    return [...groups.entries()]
  }, [filtered, visibleCount])

  const reviewItems = useMemo(
    () => transactions.filter((transaction) => transaction.reviewStatus === "NEEDS_REVIEW"),
    [transactions],
  )

  const resolve = useMutation({
    mutationFn: ({ id, classification }: { id: string; classification: TransactionClassification }) => {
      const categoryId = defaultCategoryForReview(classification)
      return Promise.resolve(resolveReview(id, classification, categoryId))
    },
    onSuccess: () => {
      for (const key of [queryKeys.transactions, queryKeys.corrections]) {
        void queryClient.invalidateQueries({ queryKey: key })
      }
    },
  })

  return (
    <div className="space-y-3 pb-8">
      {/* Review queue banner (§24) */}
      {reviewItems.length > 0 && !isReviewMode && (
        <button
          type="button"
          onClick={() => void navigate({ to: "/transactions", search: { filter: "review" } })}
          className="flex w-full items-center gap-3 rounded-2xl border border-amber-300/70 bg-amber-50 p-4 text-left"
        >
          <ShieldQuestion className="size-5 shrink-0 text-amber-700" aria-hidden="true" />
          <span className="flex-1 text-sm font-medium text-amber-900">
            Butuh Konfirmasi · {reviewItems.length} transaksi
          </span>
          <Badge className="bg-amber-200 text-amber-900">{reviewItems.length}</Badge>
        </button>
      )}
      {isReviewMode && (
        <div className="flex items-center justify-between">
          <h1 className="flex items-center gap-2 text-xl"><FontAwesomeIcon icon={faReceipt} className="size-4 text-primary" aria-hidden="true" />Butuh Konfirmasi</h1>
          <Button variant="ghost" size="sm" onClick={() => void navigate({ to: "/transactions" })}>
            Tutup
          </Button>
        </div>
      )}

      {!isReviewMode && (
        <>
          <div className="relative">
            <label htmlFor="transaction-search" className="sr-only">Cari transaksi</label>
            <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-[var(--placeholder)]" aria-hidden="true" />
            <input
              id="transaction-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Cari deskripsi atau nominal…"
              className="field-shell h-[50px] w-full !py-0 pl-10 text-[15px] outline-none placeholder:text-[var(--placeholder)]"
            />
          </div>

          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary" aria-label="Filter transaksi"><FontAwesomeIcon icon={faFilter} className="size-3.5" aria-hidden="true" /></span>
            <FilterChip active={direction === ""} onClick={() => setDirection("")}>Semua</FilterChip>
            <FilterChip active={direction === "MONEY_IN"} onClick={() => setDirection(direction === "MONEY_IN" ? "" : "MONEY_IN")}>Masuk</FilterChip>
            <FilterChip active={direction === "MONEY_OUT"} onClick={() => setDirection(direction === "MONEY_OUT" ? "" : "MONEY_OUT")}>Keluar</FilterChip>
            <SelectField
              aria-label="Filter kategori"
              size="compact"
              value={categoryId}
              onChange={setCategoryId}
              placeholder="Semua kategori"
              options={[...categoriesForKind("income"), ...categoriesForKind("expense")].map((category) => ({ value: category.id, label: category.name }))}
              className="shrink-0"
              shellClassName="!rounded-full"
            />
            <SelectField
              aria-label="Filter klasifikasi"
              size="compact"
              value={classification}
              onChange={(value) => setClassification(value as TransactionClassification | "")}
              placeholder="Semua klasifikasi"
              options={Object.entries(CLASSIFICATION_LABELS).map(([value, label]) => ({ value, label }))}
              className="shrink-0"
              shellClassName="!rounded-full"
            />
            <FilterChip active={dateRange !== null} onClick={() => setDateRange(dateRange ? null : { start: "", end: "" })}>
              Tanggal
            </FilterChip>
            <FilterChip active={amountRange !== null} onClick={() => setAmountRange(amountRange ? null : { min: "", max: "" })}>
              Nominal
            </FilterChip>
            <FilterChip active={reviewOnly} onClick={() => setReviewOnly(!reviewOnly)}>Perlu Review</FilterChip>
          </div>

          {dateRange && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <DateField value={dateRange.start} onChange={(start) => setDateRange({ ...dateRange, start })} label="Dari tanggal" />
              <DateField value={dateRange.end} onChange={(end) => setDateRange({ ...dateRange, end })} label="Sampai tanggal" />
            </div>
          )}
          {amountRange && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <TextField label="Nominal min" type="numeric" prefix="Rp" value={amountRange.min} onChange={(min) => setAmountRange({ ...amountRange, min })} />
              <TextField label="Nominal maks" type="numeric" prefix="Rp" value={amountRange.max} onChange={(max) => setAmountRange({ ...amountRange, max })} />
            </div>
          )}
        </>
      )}

      {isReviewMode && reviewItems.length === 0 && (
        <Card className="border-dashed">
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            Tidak ada transaksi yang perlu dikonfirmasi. 🎉
          </CardContent>
        </Card>
      )}

      {isReviewMode && reviewItems.length > 0 && (
        <div className="space-y-3">
          {reviewItems.map((transaction) => (
            <ReviewCard
              key={transaction.id}
              transaction={transaction}
              onResolve={(classification) => resolve.mutate({ id: transaction.id, classification })}
            />
          ))}
        </div>
      )}

      {!isReviewMode && hasActiveFilters && !isPending && !isError && filtered.length > 0 && (
        <p className="px-2 text-xs text-muted-foreground" role="status">
          {filtered.length} dari {transactions.length} transaksi ditampilkan.
        </p>
      )}

      {!isReviewMode && isCompanyWritable() && <Button variant="outline" size="sm" aria-pressed={manageAudit} onClick={() => setManageAudit((value) => !value)}>{manageAudit ? "Selesai menandai audit" : "Kelola tanda audit"}</Button>}
      {markAudit.isError && <p role="alert" className="text-sm text-destructive">{markAudit.error.message}</p>}
      {!isReviewMode &&
        grouped.map(([date, items]) => (
          <section key={date}>
            <h2 className="mb-1 px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {formatGroupLabel(date, todayIsoDate())}
            </h2>
            <Card>
              <CardContent className="divide-y divide-border/40 p-2">
                {items.map((transaction) => (
                  <div key={transaction.id} className="flex items-center gap-1">
                    {manageAudit && <input type="checkbox" className="ml-2 size-4 shrink-0" aria-label={`Audit: ${transaction.description || transaction.id}`} checked={markAudit.isPending && markAudit.variables?.id === transaction.id ? markAudit.variables.included : transaction.auditIncluded === true} disabled={markAudit.isPending} onChange={(event) => markAudit.mutate({ id: transaction.id, included: event.target.checked })} />}
                    <div className="min-w-0 flex-1"><TransactionItem transaction={transaction} /></div>
                  </div>
                ))}
              </CardContent>
            </Card>
          </section>
        ))}

      {!isReviewMode && filtered.length > visibleCount && (
        <Button type="button" variant="outline" className="w-full" onClick={() => setVisibleCount((count) => count + 100)}>
          Tampilkan 100 transaksi lagi
        </Button>
      )}

      {!isReviewMode && (isPending || isError || filtered.length === 0) && (
        <Card className="border-dashed">
          <CardContent className="p-8 text-center">
            <p className="text-sm text-muted-foreground" role="status">
              {isPending
                ? "Memuat transaksi…"
                : isError
                  ? "Transaksi gagal dimuat. Coba segarkan data."
                  : transactions.length === 0
                    ? "Belum ada transaksi yang dimuat untuk perusahaan ini."
                    : `Tidak ada transaksi yang cocok dengan filter ini (0 dari ${transactions.length}).`}
            </p>
            {!isPending && (
              <div className="mt-3 flex flex-wrap justify-center gap-4">
                {transactions.length > 0 && hasActiveFilters && (
                  <button type="button" onClick={clearFilters} className="text-sm font-medium text-primary underline">
                    Hapus filter
                  </button>
                )}
                {(transactions.length === 0 || isError) && (
                  <button type="button" onClick={() => void refreshTransactions()} disabled={refreshing} className="inline-flex items-center gap-1 text-sm font-medium text-primary underline disabled:opacity-50">
                    <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} aria-hidden="true" />
                    {refreshing ? "Menyegarkan…" : "Segarkan data"}
                  </button>
                )}
                {transactions.length === 0 && (
                  <Link to="/add" className="text-sm font-medium text-primary underline">
                    Catat transaksi
                  </Link>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  )
}

function ReviewCard({
  transaction,
  onResolve,
}: {
  transaction: { id: string; amount: number; description: string; transactionDate: string; direction: TransactionDirection }
  onResolve: (classification: TransactionClassification) => void
}) {
  const quickClassifications = transaction.direction === "MONEY_IN" ? QUICK_CLASSIFICATIONS_IN : QUICK_CLASSIFICATIONS_OUT
  return (
    <Card className="border-amber-300/70">
      <CardContent className="p-4">
        <p className="text-lg font-semibold tabular-nums">Rp{transaction.amount.toLocaleString("id-ID")}</p>
        <p className="text-sm text-muted-foreground">{transaction.description || "(tanpa deskripsi)"}</p>
        <p className="mt-1 text-xs text-amber-800">Ini transaksi apa?</p>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {quickClassifications.map((classification) => (
            <Button key={classification} variant="outline" size="sm" onClick={() => onResolve(classification)}>
              {CLASSIFICATION_LABELS[classification]}
            </Button>
          ))}
        </div>
        <Link
          to="/transactions/$transactionId"
          params={{ transactionId: transaction.id }}
          className="mt-2 block text-center text-xs text-muted-foreground underline"
        >
          Buka detail & edit manual
        </Link>
      </CardContent>
    </Card>
  )
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "h-10 shrink-0 rounded-full border px-3 text-sm font-medium transition-colors",
        active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  )
}
