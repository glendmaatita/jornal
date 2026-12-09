import { expect, test } from "@playwright/test"
import { createRequire } from "node:module"
import { readFile } from "node:fs/promises"
import { formatDateShort, toIsoDate } from "../src/lib/format"

const backend = "http://127.0.0.1:8090"
const ExcelJS = createRequire(import.meta.url)("exceljs/dist/exceljs.min.js") as typeof import("exceljs")

test("journal date ranges and real Excel downloads follow actual and audit books", async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const adminAuth = await request.post(`${backend}/api/collections/_superusers/auth-with-password`, { data: { identity: "e2e-admin@jornal.test", password: "StrongPass123!" } })
  const admin = await adminAuth.json()
  const created = await request.post(`${backend}/api/collections/users/records`, { headers: { Authorization: admin.token }, data: { email: `journal-${Date.now()}@example.com`, verified: true, password: "UserPass123!", passwordConfirm: "UserPass123!" } })
  expect(created.ok()).toBeTruthy()
  const user = await created.json()
  const auth = await (await request.post(`${backend}/api/collections/users/impersonate/${user.id}`, { headers: { Authorization: admin.token } })).json()
  const now = new Date().toISOString()
  const today = toIsoDate(new Date())
  const previousMonth = new Date(`${today}T12:00:00`)
  previousMonth.setMonth(previousMonth.getMonth() - 1, 1)
  const oldDate = toIsoDate(previousMonth)
  const tomorrow = new Date(`${today}T12:00:00`)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const setup = await request.post(`${backend}/api/jornal/companies/setup`, { headers: { Authorization: auth.token }, data: {
    name: "Journal Browser", creationKey: crypto.randomUUID(), requestId: crypto.randomUUID(), initialSetup: true,
    profile: { businessName: "Journal Browser", businessType: "INDIVIDUAL", businessStartDate: `${today.slice(0, 4)}-01-01`, fiscalYear: Number(today.slice(0, 4)), taxScheme: "NOT_CALCULATED", pkpStatus: false, useAccountTracking: false, openingBalance: 9_000_000, taxReserveConfirmed: 0, lastBalanceCheckIn: null, lastCheckedBalance: null, lastCheckInDelta: null, onboardingCompletedAt: now, createdAt: now, updatedAt: now }, accounts: [],
  } })
  expect(setup.ok()).toBeTruthy()
  const company = await setup.json()
  const headers = { Authorization: auth.token, "X-Jornal-Protocol": "3", "X-Jornal-Company": company.id }
  const ledger = (id: string, amount: number, description: string, date: string, auditIncluded: boolean, expense = false) => ({ id, businessId: user.id, companyId: company.id, amount, description, auditIncluded, direction: expense ? "MONEY_OUT" : "MONEY_IN", currency: "IDR", transactionDate: date, notes: "", categoryId: null, paymentMethod: "", supplierCustomer: "", tags: "", accountId: null, transferAccountId: null, attachmentName: null, attachmentDataUrl: null, classification: expense ? "OPERATING_EXPENSE" : "REVENUE", taxClassification: expense ? "OPERATING_EXPENSE" : "REVENUE", businessRelevance: "BUSINESS", classificationSource: "USER", classificationConfidence: 1, reviewStatus: "ACCEPTED", createdAt: now, updatedAt: now })
  for (const payload of [ledger("journal-picked", 100_000, "Pendapatan terpilih", today, true), ledger("journal-hidden", 40_000, "Biaya aktual saja", today, false, true), ledger("journal-old", 300_000, "Pendapatan bulan lalu", oldDate, true)]) {
    const response = await request.post(`${backend}/api/collections/jornal_records/records`, { headers, data: { business_id: user.id, company_id: company.id, data_epoch: 1, entity: "transactions", app_id: payload.id, payload, revision: 1 } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
  await page.addInitScript(({ token, record }) => localStorage.setItem("pocketbase_auth", JSON.stringify({ token, record })), { token: auth.token, record: user })
  const go = (path: string) => page.goto(`${path}?company=${company.id}`)
  await go("/")
  await page.getByRole("button", { name: "Menu", exact: true }).click()
  await page.getByRole("link", { name: "Jurnal Umum", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Jurnal Umum", exact: true })).toBeVisible()
  await expect(page.getByTestId("journal-total-debit")).toHaveText("Rp140.000")
  await expect(page.getByTestId("journal-total-credit")).toHaveText("Rp140.000")
  await expect(page.getByText("Pendapatan bulan lalu", { exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "Minggu ini", exact: true }).click()
  await expect(page.getByRole("button", { name: "Minggu ini", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByTestId("journal-total-debit")).toHaveText("Rp140.000")
  await page.getByRole("button", { name: "Rentang khusus", exact: true }).click()
  await page.getByRole("button", { name: "Dari", exact: true }).click()
  const calendar = page.getByRole("dialog", { name: "Pilih tanggal" })
  if (tomorrow.getMonth() !== new Date(`${today}T12:00:00`).getMonth()) await calendar.getByRole("button", { name: "Bulan berikutnya", exact: true }).click()
  await calendar.getByRole("button", { name: formatDateShort(toIsoDate(tomorrow)), exact: true }).click()
  await expect(page.getByRole("alert")).toContainText("rentang tanggal yang valid")
  await expect(page.getByRole("button", { name: "Ekspor Excel (.xlsx)", exact: true })).toBeDisabled()
  await page.getByRole("button", { name: "Dari", exact: true }).click()
  const monthGap = (tomorrow.getFullYear() - previousMonth.getFullYear()) * 12 + tomorrow.getMonth() - previousMonth.getMonth()
  for (let index = 0; index < monthGap; index++) await calendar.getByRole("button", { name: "Bulan sebelumnya", exact: true }).click()
  await calendar.getByRole("button", { name: formatDateShort(oldDate), exact: true }).click()
  await expect(page.getByTestId("journal-total-debit")).toHaveText("Rp440.000")
  await expect(page.getByRole("link", { name: "Pendapatan bulan lalu", exact: true })).toBeVisible()
  const exportWorkbook = async () => {
    const downloadPromise = page.waitForEvent("download")
    await page.getByRole("button", { name: "Ekspor Excel (.xlsx)", exact: true }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/)
    const workbook = new ExcelJS.Workbook()
    const bytes = await readFile((await download.path())!)
    await workbook.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    return { sheet: workbook.getWorksheet("Jurnal Umum")!, filename: download.suggestedFilename() }
  }
  const actual = await exportWorkbook()
  expect(actual.filename).toContain(`aktual-${oldDate}-${today}`)
  expect(actual.sheet.getCell("E13").value).toEqual({ formula: "SUM(E7:E12)", result: 440_000 })
  await page.getByRole("button", { name: "Bulan ini", exact: true }).click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath("journal-mobile.png"), fullPage: true })
  await go("/settings")
  await page.getByRole("switch", { name: "Aktifkan pembukuan audit" }).click()
  await go("/journal")
  await expect(page.getByText("Pembukuan audit · jurnal otomatis dari transaksi kas.", { exact: true })).toBeVisible()
  await expect(page.getByTestId("journal-total-debit")).toHaveText("Rp100.000")
  await expect(page.getByText("Biaya aktual saja", { exact: true })).toHaveCount(0)
  const audit = await exportWorkbook()
  expect(audit.filename).toContain("jurnal-umum-audit-")
  expect(JSON.stringify(audit.sheet.model)).not.toContain("Biaya aktual saja")
  expect(audit.sheet.getCell("E9").value).toEqual({ formula: "SUM(E7:E8)", result: 100_000 })
})
