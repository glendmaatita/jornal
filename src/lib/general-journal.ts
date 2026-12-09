import { categoryById } from "./categories"
import { assertSingleCompany } from "./company-scope"
import { assertMoney } from "./financial-validation"
import { inPeriod, type Period } from "./period"
import type { Account, Transaction, TransactionClassification } from "./types"

export interface JournalLine { account: string; debit: number; credit: number }
export interface JournalEntry {
  id: string
  date: string
  description: string
  needsReview: boolean
  lines: JournalLine[]
}
export interface GeneralJournal {
  entries: JournalEntry[]
  totalDebit: number
  totalCredit: number
}

const counterparts: Record<TransactionClassification, string> = {
  REVENUE: "Pendapatan usaha", OPERATING_EXPENSE: "Beban usaha",
  CAPITAL_INJECTION: "Modal pemilik", OWNER_WITHDRAWAL: "Prive pemilik",
  LOAN_RECEIVED: "Utang pinjaman", LOAN_PAYMENT: "Utang pinjaman",
  ASSET_PURCHASE: "Aset usaha", RECEIVABLE_CREATED: "Piutang", RECEIVABLE_PAYMENT: "Piutang",
  TAX_PAYMENT: "Beban pajak", REFUND: "Pengembalian dana",
  OTHER_INCOME: "Pendapatan lain", OTHER_OUTFLOW: "Beban lain",
  UNKNOWN: "Akun belum diklasifikasi", OPENING_BALANCE: "Saldo awal", INTERNAL_TRANSFER: "Transfer antar rekening",
}

export function validJournalRange(start: string, end: string): boolean {
  const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(`${date}T00:00:00Z`))
    && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date
  return validDate(start) && validDate(end) && start <= end
}

/** Cash-based entries derived from existing classifications, without adjustment
 * journals or creating a second ledger. Stored opening balances are not reposted.
 */
export function buildGeneralJournal(transactions: Transaction[], accounts: Account[], period: Period, auditMode: boolean): GeneralJournal {
  if (!validJournalRange(period.start, period.end)) throw new Error("Pilih rentang tanggal yang valid; tanggal awal harus sebelum atau sama dengan tanggal akhir.")
  assertSingleCompany(transactions)
  const names = new Map(accounts.map((account) => [account.id, account.name]))
  const entries = transactions
    .filter((transaction) => (!auditMode || transaction.auditIncluded === true) && transaction.classification !== "OPENING_BALANCE" && inPeriod(transaction.transactionDate, period))
    .sort((a, b) => a.transactionDate.localeCompare(b.transactionDate) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((transaction): JournalEntry => {
      assertMoney(transaction.amount, "Nominal transaksi", 1)
      const category = categoryById(transaction.categoryId)
      const account = transaction.accountId ? names.get(transaction.accountId) ?? "Rekening tidak tersedia" : "Kas / bank"
      let needsReview = transaction.classification === "UNKNOWN" || transaction.reviewStatus === "NEEDS_REVIEW" || Boolean(transaction.accountId && !names.has(transaction.accountId))
      const lines: JournalLine[] = []
      const line = (name: string, debit: number, credit: number) => { if (debit || credit) lines.push({ account: name, debit, credit }) }
      if (transaction.classification === "INTERNAL_TRANSFER") {
        line(transaction.transferAccountId ? names.get(transaction.transferAccountId) ?? "Rekening tujuan tidak tersedia" : "Rekening tujuan belum dipilih", transaction.amount, 0)
        line(account, 0, transaction.amount)
        needsReview ||= !transaction.accountId || !transaction.transferAccountId || !names.has(transaction.transferAccountId)
      } else {
        let counterpart = counterparts[transaction.classification] ?? counterparts.UNKNOWN
        if ((transaction.classification === "REVENUE" && category?.kind === "income") || (transaction.classification === "OPERATING_EXPENSE" && category?.kind === "expense")) counterpart += ` · ${category.name}`
        if (transaction.direction === "MONEY_IN") {
          line(account, transaction.amount, 0)
          if (transaction.classification === "REVENUE" && transaction.invoiceRevenueAmount != null && transaction.invoiceTaxAmount != null) {
            const revenue = transaction.invoiceRevenueAmount
            const tax = transaction.invoiceTaxAmount
            const overpaid = transaction.invoiceOverpaidAmount ?? 0
            for (const amount of [revenue, tax, overpaid]) assertMoney(amount, "Alokasi invoice")
            if (revenue + tax + overpaid !== transaction.amount) throw new Error("Alokasi invoice tidak sesuai nominal transaksi.")
            line(counterpart, 0, revenue)
            line("Utang pajak invoice", 0, tax)
            line("Kelebihan pembayaran pelanggan", 0, overpaid)
          } else line(counterpart, 0, transaction.amount)
        } else {
          line(counterpart, transaction.amount, 0)
          line(account, 0, transaction.amount)
        }
      }
      return { id: transaction.id, date: transaction.transactionDate, description: transaction.description || "(tanpa deskripsi)", needsReview, lines }
    })
  let totalDebit = 0
  let totalCredit = 0
  for (const entry of entries) for (const line of entry.lines) {
    totalDebit += line.debit
    totalCredit += line.credit
    assertMoney(totalDebit, "Total debit")
    assertMoney(totalCredit, "Total kredit")
  }
  return { entries, totalDebit, totalCredit }
}
