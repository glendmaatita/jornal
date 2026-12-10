import { expect, test } from "@playwright/test"

const backend = "http://127.0.0.1:8090"

test("audit mode isolates all reports, exports and deep links and restores the actual book", async ({ page, request, browser, context }, testInfo) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 360, height: 800 })
  const adminAuth = await request.post(`${backend}/api/collections/_superusers/auth-with-password`, { data: { identity: "e2e-admin@jornal.test", password: "StrongPass123!" } })
  expect(adminAuth.ok()).toBeTruthy()
  const admin = await adminAuth.json()
  const created = await request.post(`${backend}/api/collections/users/records`, { headers: { Authorization: admin.token }, data: { email: `audit-${Date.now()}@example.com`, verified: true, password: "UserPass123!", passwordConfirm: "UserPass123!" } })
  expect(created.ok()).toBeTruthy()
  const user = await created.json()
  const impersonated = await request.post(`${backend}/api/collections/users/impersonate/${user.id}`, { headers: { Authorization: admin.token } })
  const auth = await impersonated.json()
  const now = new Date().toISOString()
  const today = now.slice(0, 10)
  const setup = await request.post(`${backend}/api/jornal/companies/setup`, { headers: { Authorization: auth.token }, data: {
    name: "Audit Browser", creationKey: crypto.randomUUID(), requestId: crypto.randomUUID(), initialSetup: true,
    profile: { businessName: "Audit Browser", businessType: "INDIVIDUAL", businessStartDate: `${today.slice(0, 4)}-01-01`, fiscalYear: Number(today.slice(0, 4)), taxScheme: "NOT_CALCULATED", pkpStatus: false, useAccountTracking: true, openingBalance: 9_000_000, taxReserveConfirmed: 5_000_000, lastBalanceCheckIn: null, lastCheckedBalance: null, lastCheckInDelta: null, onboardingCompletedAt: now, createdAt: now, updatedAt: now },
    accounts: [{ id: "audit-bank", name: "Bank Audit", type: "BANK", enabled: true, openingBalance: 9_000_000, includedInCash: true, createdAt: now, updatedAt: now }],
  } })
  expect(setup.ok()).toBeTruthy()
  const company = await setup.json()
  const headers = { Authorization: auth.token, "X-Jornal-Protocol": "3", "X-Jornal-Company": company.id }
  const base = { companyId: company.id, dataEpoch: 1 }
  const ledger = (id: string, amount: number, description: string, auditIncluded: boolean) => ({ id, businessId: user.id, companyId: company.id, amount, description, auditIncluded, direction: "MONEY_IN", currency: "IDR", transactionDate: today, notes: "", categoryId: null, paymentMethod: "", supplierCustomer: "", tags: "", accountId: "audit-bank", transferAccountId: null, attachmentName: null, attachmentDataUrl: null, classification: "REVENUE", taxClassification: "REVENUE", businessRelevance: "BUSINESS", classificationSource: "USER", classificationConfidence: 1, reviewStatus: "ACCEPTED", createdAt: now, updatedAt: now })
  for (const payload of [ledger("chosen", 1_000_000, "PILIHAN AUDIT", false), ledger("hidden", 50_000_000, "KHUSUS AKTUAL", false)]) {
    const response = await request.post(`${backend}/api/collections/jornal_records/records`, { headers, data: { business_id: user.id, company_id: company.id, data_epoch: 1, entity: "transactions", app_id: payload.id, payload, revision: 1 } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
  // Include a locked invoice payment: marking it must sync without unlocking money edits.
  const command = async (path: string, data: Record<string, unknown>) => {
    const result = await request.post(`${backend}/api/jornal/invoicing${path}`, { headers, data: { ...base, commandKey: crypto.randomUUID(), ...data } })
    expect(result.ok(), await result.text()).toBeTruthy()
    return result.json()
  }
  const customer = await command("/customers", { name: "Invoice audit", email: "", phone: "", address: "", city: "", postalCode: "" })
  const draft = await command("/invoices", { customerId: customer.customer.id, issueDate: today, dueDate: today, items: [{ description: "Jasa audit", quantityScaled: 1000, unitLabel: "pcs", unitPrice: 100_000, sortOrder: 0 }] })
  const issued = await command(`/invoices/${draft.invoice.id}/issue`, { expectedRevision: draft.invoice.revision })
  await command(`/invoices/${draft.invoice.id}/mark-paid`, { expectedRevision: issued.invoice.revision, transactionId: "locked-invoice", paidOn: today, amount: 100_000, accountId: "audit-bank" })

  await page.addInitScript(({ token, record }) => localStorage.setItem("pocketbase_auth", JSON.stringify({ token, record })), { token: auth.token, record: user })
  const go = (path: string) => page.goto(`${path}?company=${company.id}`)
  await go("/settings")
  await expect(page.getByRole("switch", { name: "Aktifkan pembukuan audit" })).not.toBeChecked()
  await expect(page.getByRole("combobox", { name: "Pembukuan aktif" })).toHaveCount(0)
  for (const id of ["chosen", "locked-invoice"]) {
    await go(`/transactions/${id}`)
    const auditCheckbox = page.getByRole("checkbox", { name: /Masukkan ke pembukuan audit/ })
    await expect(auditCheckbox).not.toBeChecked()
    await auditCheckbox.click()
    await expect(auditCheckbox).toBeChecked()
    await expect.poll(async () => {
      const result = await request.get(`${backend}/api/collections/jornal_records/records?filter=${encodeURIComponent(`company_id='${company.id}' && entity='transactions' && app_id='${id}'`)}`, { headers })
      return (await result.json()).items?.[0]?.payload.auditIncluded
    }).toBe(true)
    if (id === "locked-invoice") {
      const response = await request.get(`${backend}/api/collections/jornal_records/records?filter=${encodeURIComponent(`company_id='${company.id}' && entity='transactions' && app_id='${id}'`)}`, { headers })
      const record = (await response.json()).items[0]
      const rejected = await request.patch(`${backend}/api/collections/jornal_records/records/${record.id}`, { headers, data: { business_id: user.id, company_id: company.id, data_epoch: 1, entity: "transactions", app_id: id, revision: record.revision + 1, payload: { ...record.payload, auditIncluded: false, amount: record.payload.amount + 1, invoiceRevenueAmount: record.payload.invoiceRevenueAmount + 1 } } })
      expect(rejected.status()).toBe(409)
    }
  }
  await go("/insights")
  const revenueChart = page.getByRole("group", { name: "Tren omzet per bulan", exact: true })
  await revenueChart.locator("[data-chart-trigger]").last().hover()
  await expect(page.getByRole("tooltip")).toContainText("Rp51.100.000")
  await expect(page.getByRole("tooltip")).toContainText("Bulan berjalan")
  const tooltipBox = await page.getByRole("tooltip").boundingBox()
  expect(tooltipBox!.x).toBeGreaterThanOrEqual(8)
  expect(tooltipBox!.x + tooltipBox!.width).toBeLessThanOrEqual(352)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("tooltip")).toHaveCount(0)
  await revenueChart.locator("button[aria-pressed]").last().focus()
  await expect(page.getByRole("tooltip")).toContainText("Rp51.100.000")
  await page.keyboard.press("Escape")
  const cashflowChart = page.getByRole("group", { name: "Grafik uang masuk dan keluar per bulan", exact: true })
  await cashflowChart.locator("[data-chart-trigger]").last().hover()
  await expect(page.getByRole("tooltip")).toContainText("Masuk")
  await expect(page.getByRole("tooltip")).toContainText("Keluar")
  await expect(page.getByRole("tooltip")).toContainText("+Rp51.100.000")
  await page.screenshot({ path: testInfo.outputPath("chart-tooltip-mobile.png") })
  await page.keyboard.press("Escape")
  const touchContext = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true, storageState: await context.storageState() })
  try {
    const touchPage = await touchContext.newPage()
    await touchPage.goto(`http://127.0.0.1:4173/insights?company=${company.id}`)
    await touchPage.getByRole("group", { name: "Tren omzet per bulan", exact: true }).locator("[data-chart-trigger]").last().tap()
    await expect(touchPage.getByRole("tooltip")).toContainText("Rp51.100.000")
    await touchPage.getByRole("heading", { name: "Insights", exact: true }).tap()
    await expect(touchPage.getByRole("tooltip")).toHaveCount(0)
  } finally { await touchContext.close() }
  await go("/settings")
  await page.getByRole("switch", { name: "Aktifkan pembukuan audit" }).click()
  await expect(page.getByText("Pembukuan audit aktif · hanya transaksi bertanda · saldo awal Rp0", { exact: true })).toBeVisible()
  await go("/")
  await expect(page.getByRole("heading", { name: "Beranda", exact: true })).toHaveCount(1)
  await expect(page.getByText("Rp1.100.000", { exact: true }).first()).toBeVisible()
  await expect(page.getByText("KHUSUS AKTUAL", { exact: true })).toHaveCount(0)
  await expect(page.getByText("Rp9.000.000", { exact: true })).toHaveCount(0)
  await go("/transactions")
  const downloadPromise = page.waitForEvent("download")
  await page.getByRole("button", { name: "Ekspor transaksi audit · CSV" }).click()
  const download = await downloadPromise
  const file = await download.path()
  const csv = await (await import("node:fs/promises")).readFile(file!, "utf8")
  expect(csv).toContain("PILIHAN AUDIT")
  expect(csv).not.toContain("KHUSUS AKTUAL")
  for (const path of ["/accounts", "/tax", "/safe-to-spend", "/forecast", "/insights", "/search", "/invoices", "/customers", "/settings/invoice", "/sync", "/inbox"]) {
    await go(path)
    await expect(page.getByText("Pembukuan audit aktif · hanya transaksi bertanda · saldo awal Rp0", { exact: true })).toBeVisible()
    await expect(page.locator("main h1")).toHaveCount(1)
    await expect(page.getByText("KHUSUS AKTUAL", { exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), path).toBe(true)
  }
  await go("/transactions/hidden")
  await expect(page.getByText("Transaksi tidak termasuk pembukuan audit.")).toBeVisible()
  await page.reload()
  await expect(page.getByText("Pembukuan audit aktif · hanya transaksi bertanda · saldo awal Rp0", { exact: true })).toBeVisible()
  await go("/insights")
  await expect(page.getByRole("heading", { name: "Tren Cashflow — 6 bulan", exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("audit-mobile.png"), fullPage: true })
  await go("/settings")
  await page.getByRole("switch", { name: "Aktifkan pembukuan audit" }).click()
  await expect(page.getByRole("switch", { name: "Aktifkan pembukuan audit" })).not.toBeChecked()
  await go("/transactions/hidden")
  await expect(page.getByText("KHUSUS AKTUAL", { exact: true })).toBeVisible()
  await expect(page.getByText("Rp50.000.000", { exact: false }).first()).toBeVisible()

  // Archiving must not trap a saved audit preference or require a settings write.
  await go("/settings")
  await page.getByRole("switch", { name: "Aktifkan pembukuan audit" }).click()
  await expect.poll(async () => {
    const result = await request.get(`${backend}/api/collections/jornal_records/records?filter=${encodeURIComponent(`company_id='${company.id}' && entity='settings'`)}`, { headers })
    return (await result.json()).items?.[0]?.payload.auditMode
  }).toBe(true)
  const archived = await request.patch(`${backend}/api/jornal/companies/${company.id}`, { headers, data: { revision: company.revision, requestId: crypto.randomUUID(), status: "ARCHIVED" } })
  expect(archived.ok(), await archived.text()).toBeTruthy()
  await page.evaluate(() => {
    // Discard the cached catalog so the next load obtains the archived status.
    for (const key of Object.keys(localStorage)) if (/companies\.v1$/.test(key)) localStorage.removeItem(key)
  })
  await go("/settings")
  await expect(page.getByText("Audit Browser diarsipkan. Data hanya dapat dilihat dan diekspor.", { exact: true })).toBeVisible()
  const auditSwitch = page.getByRole("switch", { name: "Aktifkan pembukuan audit" })
  await expect(auditSwitch).toBeEnabled()
  await expect(auditSwitch).toBeChecked()
  const writes: string[] = []
  page.on("request", (request) => {
    if (["POST", "PATCH", "PUT", "DELETE"].includes(request.method()) && request.url().includes("/api/collections/jornal_records")) writes.push(request.url())
  })
  await auditSwitch.click()
  await expect(page.getByText("Company arsip hanya dapat dilihat dan diekspor.")).toBeVisible()
  await expect(auditSwitch).not.toBeChecked()
  const archivedDownload = page.waitForEvent("download")
  await page.getByRole("button", { name: "Unduh backup Audit Browser" }).click()
  const backup = await archivedDownload
  const backupText = await (await import("node:fs/promises")).readFile((await backup.path())!, "utf8")
  expect(backupText).toContain("KHUSUS AKTUAL")
  await go("/transactions/hidden")
  await expect(page.getByText("KHUSUS AKTUAL", { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText("KHUSUS AKTUAL", { exact: true })).toBeVisible()
  await go("/settings")
  await page.getByRole("switch", { name: "Aktifkan pembukuan audit" }).click()
  await go("/transactions/hidden")
  await expect(page.getByText("Transaksi tidak termasuk pembukuan audit.")).toBeVisible()
  expect(writes).toEqual([])
})
