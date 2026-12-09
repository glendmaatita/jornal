import { beforeEach, expect, test } from "bun:test"
import { resetStorage } from "./test-setup"
import { auditBook, auditBookCsv } from "./audit-book"
import { computeSafeToSpend } from "./safe-to-spend"
import { computeSnapshotAsOf } from "./history"
import { currentAccountBalance } from "./account-balance"
import { createTransaction, emptyProfile, getCompanyScope, loadSettings, loadTransactions, saveProfile, saveSettings, setCompanyScope, setCompanyWritable, setDataScope, setTransactionAuditIncluded, upsertAccount } from "./store"
import { validateFinancialRecord } from "./financial-validation"
import type { Transaction } from "./types"

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { isAuditMarkerOnlyUpdate } = require("../../backend/pocketbase/pb_hooks/audit_book_helpers.js")

const now = new Date("2026-12-09T12:00:00")
const transaction = (patch: Partial<Transaction> = {}): Transaction => ({
  id: crypto.randomUUID(), businessId: "local", companyId: "local", amount: 1_000_000, direction: "MONEY_IN", currency: "IDR", transactionDate: "2026-12-01", description: "Pendapatan pilihan", notes: "", categoryId: null, paymentMethod: "", supplierCustomer: "", tags: "", accountId: null, transferAccountId: null, attachmentName: null, attachmentDataUrl: null,
  classification: "REVENUE", taxClassification: "REVENUE", businessRelevance: "BUSINESS", classificationSource: "USER", classificationConfidence: 1, reviewStatus: "ACCEPTED", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", ...patch,
})

beforeEach(() => { resetStorage(); setDataScope("local"); setCompanyWritable(true) })

test("audit projections start at zero and never mutate the actual balances or history", () => {
  const profile = { ...emptyProfile(), companyId: "local", openingBalance: 90_000_000, taxScheme: "NOT_CALCULATED" as const, taxReserveConfirmed: 50_000_000, useAccountTracking: true }
  saveProfile(profile)
  const account = upsertAccount({ name: "Bank", type: "BANK", includedInCash: true, openingBalance: 90_000_000 })
  const picked = transaction({ auditIncluded: true, accountId: account.id })
  const hidden = transaction({ amount: 50_000_000, accountId: account.id })
  const book = auditBook([picked, hidden], [account], profile)
  expect(book.transactions.map((item) => item.id)).toEqual([picked.id])
  expect(book.profile.openingBalance).toBe(0)
  expect(book.profile.taxReserveConfirmed).toBe(0)
  expect(book.reserves).toEqual([])
  expect(computeSafeToSpend({ ...book, now }).cashPosition).toBe(1_000_000)
  expect(currentAccountBalance(book.accounts[0], book.transactions, "2026-12-09")).toBe(1_000_000)
  expect(computeSnapshotAsOf(book, "2026-12-09", false).cashPosition).toBe(1_000_000)
  expect(computeSnapshotAsOf({ ...book, auditMode: true }, "2026-12-09", true).cashPosition).toBe(1_000_000)
  expect(auditBook([], [account], profile).accounts[0].openingBalance).toBe(0)
  expect(profile.openingBalance).toBe(90_000_000)
  expect(account.openingBalance).toBe(90_000_000)
})

test("membership persists independently of mode and companies and preserves invoice fields", () => {
  expect(loadSettings().auditMode === true).toBe(false)
  const input = transaction({ invoiceId: "invoice-owned", invoicePaymentId: "payment-owned", invoiceRevenueAmount: 900_000, invoiceTaxAmount: 100_000 })
  const saved = createTransaction(input)
  const marked = setTransactionAuditIncluded(saved.id, true)
  expect(marked).toMatchObject({ amount: input.amount, invoiceId: input.invoiceId, invoicePaymentId: input.invoicePaymentId, auditIncluded: true })
  saveSettings({ ...loadSettings(), auditMode: true })
  expect(loadTransactions()).toHaveLength(1)
  expect(auditBook(loadTransactions(), [], emptyProfile()).transactions).toHaveLength(1)
  setTransactionAuditIncluded(saved.id, false)
  expect(auditBook(loadTransactions(), [], emptyProfile()).transactions).toHaveLength(0)
  const previous = getCompanyScope()
  setCompanyScope("other", 1, "local", 1)
  expect(loadSettings().auditMode === true).toBe(false)
  expect(loadTransactions()).toEqual([])
  setCompanyScope(previous.companyId, previous.dataEpoch, previous.tenantId, previous.membershipRevision)
  expect(loadTransactions()[0].auditIncluded).toBe(false)
})

test("CSV contains only audit members and escapes formulas and multiline text", () => {
  const picked = transaction({ auditIncluded: true, description: '=SUM(A1)\n"quoted"' })
  const csv = auditBookCsv([picked, transaction({ description: "PRIVATE ACTUAL" })])
  expect(csv).not.toContain("PRIVATE ACTUAL")
  expect(csv).toContain("'" + '=SUM(A1)\n""quoted""')
})

test("only an isolated boolean membership change can bypass invoice/document locks", () => {
  const before = transaction({ invoiceId: "locked", documentId: "locked-document" })
  const after = { ...before, auditIncluded: true, updatedAt: "2026-12-09T00:00:00Z" }
  expect(isAuditMarkerOnlyUpdate(before, after)).toBe(true)
  expect(isAuditMarkerOnlyUpdate(before, { ...before, relatedInvoiceId: null, attachmentName: "" })).toBe(true)
  for (const patch of [{ amount: 1 }, { invoiceId: null }, { documentId: null }, { direction: "MONEY_OUT" }, { taxClassification: "UNKNOWN" }, { auditIncluded: "true" }]) {
    expect(isAuditMarkerOnlyUpdate(before, { ...after, ...patch })).toBe(false)
  }
  expect(() => validateFinancialRecord("transactions", { ...before, auditIncluded: 1 })).toThrow()
  expect(() => validateFinancialRecord("settings", { ...loadSettings(), auditMode: "true" })).toThrow()
})
