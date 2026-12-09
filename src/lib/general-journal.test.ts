import { expect, test } from "bun:test"
import ExcelJS from "exceljs"
import { buildGeneralJournal, validJournalRange } from "./general-journal"
import { generalJournalExcel } from "./general-journal-excel"
import type { Account, Transaction, TransactionClassification } from "./types"

const period = { label: "Desember", start: "2026-12-01", end: "2026-12-31" }
const accounts: Account[] = ["bank", "cash"].map((id) => ({ id, name: id, type: "BANK", openingBalance: 9_000_000, includedInCash: true, createdAt: "", updatedAt: "" }))
const transaction = (patch: Partial<Transaction> = {}): Transaction => ({
  id: crypto.randomUUID(), businessId: "local", companyId: "local", amount: 100_000, direction: "MONEY_IN", currency: "IDR", transactionDate: "2026-12-09", description: "Penjualan", notes: "", categoryId: "inc-sales", paymentMethod: "", supplierCustomer: "", tags: "", accountId: "bank", transferAccountId: null, attachmentName: null, attachmentDataUrl: null,
  classification: "REVENUE", taxClassification: "REVENUE", businessRelevance: "BUSINESS", classificationSource: "USER", classificationConfidence: 1, reviewStatus: "ACCEPTED", createdAt: "2026-12-09T00:00:00Z", updatedAt: "2026-12-09T00:00:00Z", ...patch,
})

test("journal balances income, expenses, transfers, capital, loans and receivables", () => {
  const outgoing: TransactionClassification[] = ["OPERATING_EXPENSE", "OWNER_WITHDRAWAL", "ASSET_PURCHASE", "LOAN_PAYMENT", "TAX_PAYMENT", "RECEIVABLE_CREATED", "OTHER_OUTFLOW"]
  const incoming: TransactionClassification[] = ["REVENUE", "CAPITAL_INJECTION", "LOAN_RECEIVED", "REFUND", "OTHER_INCOME", "RECEIVABLE_PAYMENT", "UNKNOWN"]
  const report = buildGeneralJournal([
    ...outgoing.map((classification) => transaction({ classification, direction: "MONEY_OUT" })),
    ...incoming.map((classification) => transaction({ classification })),
    transaction({ classification: "INTERNAL_TRANSFER", direction: "MONEY_OUT", transferAccountId: "cash" }),
  ], accounts, period, false)
  expect(report.entries).toHaveLength(15)
  expect(report.totalDebit).toBe(1_500_000)
  expect(report.totalCredit).toBe(1_500_000)
  for (const entry of report.entries) expect(entry.lines.reduce((sum, line) => sum + line.debit - line.credit, 0)).toBe(0)
  expect(report.entries.some((entry) => entry.needsReview)).toBe(true)
  expect(report.entries.find((entry) => entry.lines[0].account === "cash")?.lines[1]).toEqual({ account: "bank", debit: 0, credit: 100_000 })
})

test("audit membership, inclusive date boundaries and order match the visible report", () => {
  const first = transaction({ id: "first", auditIncluded: true, transactionDate: period.start })
  const last = transaction({ id: "last", auditIncluded: true, transactionDate: period.end })
  const items = [last, transaction({ id: "actual-only" }), transaction({ transactionDate: "2027-01-01", auditIncluded: true }), first, transaction({ classification: "OPENING_BALANCE", auditIncluded: true })]
  const report = buildGeneralJournal(items, accounts, period, true)
  expect(report.entries.map((entry) => entry.id)).toEqual(["first", "last"])
  expect(buildGeneralJournal(items, accounts, period, false).entries).toHaveLength(3)
  expect(items[0].id).toBe("last")
})

test("invoice revenue, collected tax and overpayment are separate credit lines", () => {
  const report = buildGeneralJournal([transaction({ amount: 120_000, invoiceRevenueAmount: 100_000, invoiceTaxAmount: 10_000, invoiceOverpaidAmount: 10_000 })], accounts, period, false)
  expect(report.entries[0].lines.map((line) => line.credit)).toEqual([0, 100_000, 10_000, 10_000])
  expect(report.totalDebit).toBe(report.totalCredit)
  expect(() => buildGeneralJournal([transaction({ invoiceRevenueAmount: 5, invoiceTaxAmount: 10 })], accounts, period, false)).toThrow("Alokasi invoice")
})

test("invalid ranges, overflow and mixed company data fail without producing an exportable report", () => {
  expect(validJournalRange("2026-02-30", "2026-03-01")).toBe(false)
  expect(validJournalRange("", period.end)).toBe(false)
  expect(() => buildGeneralJournal([], [], { ...period, start: period.end, end: period.start }, false)).toThrow()
  expect(() => buildGeneralJournal([transaction({ amount: Number.MAX_SAFE_INTEGER }), transaction()], accounts, period, false)).toThrow()
  expect(() => buildGeneralJournal([transaction(), transaction({ companyId: "foreign" })], accounts, period, false)).toThrow()
  expect(buildGeneralJournal([], accounts, period, false)).toEqual({ entries: [], totalDebit: 0, totalCredit: 0 })
})

test("export creates a real XLSX with numeric money, dates, audit scope and cached formula totals", async () => {
  const journal = buildGeneralJournal([transaction({ description: "=SUM(A1)", auditIncluded: true }), transaction({ description: "PRIVATE ACTUAL" })], accounts, period, true)
  const buffer = await generalJournalExcel({ journal, companyName: "Toko Test", auditMode: true, start: period.start, end: period.end })
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  const sheet = workbook.getWorksheet("Jurnal Umum")!
  expect(sheet.getCell("A2").value).toBe("Toko Test · Pembukuan audit")
  expect(sheet.getCell("A7").value).toEqual(new Date("2026-12-09T00:00:00Z"))
  expect(sheet.getCell("C7").value).toBe("=SUM(A1)")
  expect(sheet.getCell("C7").type).toBe(ExcelJS.ValueType.String)
  expect(sheet.getCell("E7").value).toBe(100_000)
  expect(sheet.getCell("F8").value).toBe(100_000)
  expect(sheet.getCell("E9").value).toEqual({ formula: "SUM(E7:E8)", result: 100_000 })
  expect(JSON.stringify(sheet.model)).not.toContain("PRIVATE ACTUAL")
})
