import { Link } from "@tanstack/react-router"
import { ArrowDownLeft, ArrowUpRight, ArrowLeftRight, HelpCircle } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { formatRupiah, formatDateShort } from "@/lib/format"
import { categoryName } from "@/lib/categories"
import { type Transaction } from "@/lib/types"
import { cn } from "@/lib/utils"

export function TransactionItem({ transaction }: { transaction: Transaction }) {
  const isTransfer = transaction.classification === "INTERNAL_TRANSFER"
  const Icon = isTransfer ? ArrowLeftRight : transaction.direction === "MONEY_IN" ? ArrowDownLeft : ArrowUpRight
  const needsReview = transaction.reviewStatus === "NEEDS_REVIEW"
  const amountColor = isTransfer
    ? "text-foreground"
    : transaction.direction === "MONEY_IN"
      ? "money-in"
      : "text-foreground"

  return (
    <Link
      to="/transactions/$transactionId"
      params={{ transactionId: transaction.id }}
      className="grid grid-cols-[36px_minmax(0,1fr)] items-center gap-x-3 rounded-[10px] bg-white px-3 py-2.5 transition-colors hover:bg-[var(--soft-blue)]"
    >
      <span
        className={cn(
          "row-span-2 grid size-9 shrink-0 place-items-center rounded-full",
          isTransfer ? "bg-[var(--soft-blue)]" : transaction.direction === "MONEY_IN" ? "bg-[color-mix(in_oklab,var(--mint)_16%,white)]" : "bg-[var(--soft-blue)]",
        )}
      >
        <Icon className={cn("size-4", transaction.direction === "MONEY_IN" && !isTransfer && "money-in")} aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><span className="min-w-[120px] flex-1 break-words text-sm font-semibold leading-snug">{transaction.description || "(tanpa deskripsi)"}</span><span className={cn("shrink-0 text-sm font-semibold tabular-nums", amountColor)}>{isTransfer ? "" : transaction.direction === "MONEY_IN" ? "+" : "−"}{formatRupiah(transaction.amount)}</span></span>
        <span className="mt-[2px] flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-[var(--body-text)]"><span className="min-w-0 break-words">{categoryName(transaction.categoryId)}</span><span className="shrink-0">{formatDateShort(transaction.transactionDate)}</span></span>
        {(needsReview || transaction.auditIncluded === true) && <span className="mt-1 flex items-center gap-2">{transaction.auditIncluded === true && <Badge className="text-[10px]">Audit</Badge>}{needsReview && <span className="flex items-center gap-1 text-xs text-amber-800"><HelpCircle className="size-3" aria-hidden="true" />Perlu ditinjau</span>}</span>}
      </span>
    </Link>
  )
}

export function ConfidenceBadge({ status }: { status: "HIGH_CONFIDENCE" | "MEDIUM_CONFIDENCE" | "LOW_CONFIDENCE" }) {
  const config = {
    HIGH_CONFIDENCE: { label: "Keyakinan data: Tinggi", className: "bg-[color-mix(in_oklab,var(--mint)_16%,white)] text-[var(--mint)]" },
    MEDIUM_CONFIDENCE: { label: "Keyakinan data: Sedang", className: "bg-amber-100 text-amber-800 border-amber-200" },
    LOW_CONFIDENCE: { label: "Keyakinan data: Rendah", className: "bg-red-100 text-red-800 border-red-200" },
  }[status]
  return <Badge className={cn("whitespace-nowrap", config.className)}>{config.label}</Badge>
}
