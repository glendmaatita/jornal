import type { Account, BusinessProfile, Transaction } from "./types"

/** A projection only: never write these zero-based balances back to the store. */
export function auditBook(transactions: Transaction[], accounts: Account[], profile: BusinessProfile) {
  return {
    transactions: transactions.filter((transaction) => transaction.auditIncluded === true),
    accounts: accounts.map((account) => ({ ...account, openingBalance: 0 })),
    profile: {
      ...profile,
      openingBalance: 0,
      taxReserveConfirmed: 0,
      lastBalanceCheckIn: null,
      lastCheckedBalance: null,
      lastCheckInDelta: null,
    },
    reserves: [],
  }
}

/** CSV is a report of the active audit book, never a restorable full backup. */
export function auditBookCsv(transactions: Transaction[]): string {
  const cell = (value: string | number) => {
    const text = String(value)
    // Neutralize spreadsheet formulas in user-supplied text.
    return `"${(/^[=+@\-\t\r]/.test(text) && typeof value === "string" ? "'" : "") + text.replaceAll('"', '""')}"`
  }
  const rows: (string | number)[][] = [["Pembukuan", "Tanggal", "ID", "Deskripsi", "Arah", "Klasifikasi", "Nominal IDR"]]
  for (const transaction of transactions.filter((item) => item.auditIncluded === true)) {
    rows.push(["Audit", transaction.transactionDate, transaction.id, transaction.description, transaction.direction, transaction.classification, transaction.amount])
  }
  return "\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\r\n")
}
