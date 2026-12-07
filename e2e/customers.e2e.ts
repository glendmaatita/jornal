import { expect, test } from "@playwright/test"

const backend = "http://127.0.0.1:8090"
test("paginates and searches customers, and resets the page when filters change", async ({ page, request }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const adminAuth = await request.post(`${backend}/api/collections/_superusers/auth-with-password`, { data: { identity: "e2e-admin@jornal.test", password: "StrongPass123!" } }); expect(adminAuth.ok()).toBeTruthy(); const admin = await adminAuth.json() as { token: string }
  const email = `customers-e2e-${Date.now()}@example.com`; const createdUser = await request.post(`${backend}/api/collections/users/records`, { headers: { Authorization: admin.token }, data: { email, verified: true, password: "UserPass123!", passwordConfirm: "UserPass123!" } }); expect(createdUser.ok()).toBeTruthy(); const user = await createdUser.json() as { id: string; email: string; verified: boolean; collectionId: string; collectionName: string }; const impersonated = await request.post(`${backend}/api/collections/users/impersonate/${user.id}`, { headers: { Authorization: admin.token } }); const auth = await impersonated.json() as { token: string }
  const setup = await request.post(`${backend}/api/jornal/companies/setup`, { headers: { Authorization: auth.token }, data: { name: "Toko Invoice Browser", creationKey: "customers-e2e-company", requestId: "customers-e2e-company", initialSetup: true, profile: { businessName: "Toko Invoice Browser", businessType: "INDIVIDUAL", businessStartDate: "2026-01-01", fiscalYear: 2026, taxScheme: "UMKM_FINAL", pkpStatus: false, useAccountTracking: false, openingBalance: 0, taxReserveConfirmed: 0, lastBalanceCheckIn: null, lastCheckedBalance: null, lastCheckInDelta: null, onboardingCompletedAt: "2026-01-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }, accounts: [
    { id: "browser-bca", name: "BCA Operasional", type: "BANK", bankName: "BCA", accountNumber: "1234567890", accountHolder: "Toko Invoice Browser", enabled: true, openingBalance: 0, includedInCash: true },
    { id: "browser-mandiri", name: "Mandiri Operasional", type: "BANK", bankName: "Mandiri", accountNumber: "9876543210", accountHolder: "Toko Invoice Browser", enabled: true, openingBalance: 0, includedInCash: true },
  ] } }); expect(setup.ok()).toBeTruthy(); const company = await setup.json() as { id: string }
  await page.addInitScript(({ token, record }) => localStorage.setItem("pocketbase_auth", JSON.stringify({ token, record })), { token: auth.token, record: user })
  for (let index = 1; index <= 26; index++) {
    const result = await request.post(`${backend}/api/jornal/invoicing/customers`, {
      headers: { Authorization: auth.token, "X-Jornal-Protocol": "3" },
      data: { companyId: company.id, dataEpoch: 1, commandKey: `customer-${index}`, name: `Pelanggan ${String(index).padStart(2, "0")}`, city: index === 26 ? "Jombang" : "Bogor" },
    })
    expect(result.ok()).toBeTruthy()
  }
  await page.goto(`/customers?company=${company.id}`)
  const pagination = page.getByRole("navigation", { name: "Pagination pelanggan" })
  await expect(pagination).toContainText("1–25 dari 26 pelanggan")
  await expect(pagination.getByRole("button", { name: "Sebelumnya" })).toBeDisabled()
  await pagination.getByRole("button", { name: "Berikutnya" }).click()
  await expect(pagination).toContainText("26–26 dari 26 pelanggan")
  await expect(page.getByRole("link", { name: /Pelanggan 26/ })).toBeVisible()
  await expect(page.getByRole("link", { name: /Pelanggan 01/ })).toHaveCount(0)
  await expect(pagination.getByRole("button", { name: "Berikutnya" })).toBeDisabled()
  await page.getByLabel("Cari nama, email, telepon, kota").fill("jOmBaNg")
  await expect(pagination).toContainText("1–1 dari 1 pelanggan")
  await expect(page.getByRole("link", { name: /Pelanggan 26/ })).toBeVisible()
  await expect(page.getByRole("alert")).toHaveCount(0)
  await page.getByLabel("Cari nama, email, telepon, kota").fill("tidak ditemukan")
  await expect(page.getByText("Tidak ada pelanggan yang cocok dengan pencarian.")).toBeVisible()
  await expect(pagination).toHaveCount(0)
  await page.getByLabel("Cari nama, email, telepon, kota").fill("")
  await pagination.getByRole("button", { name: "Berikutnya" }).click()
  await expect(pagination).toContainText("26–26 dari 26 pelanggan")
  await page.getByRole("button", { name: "Arsip", exact: true }).click()
  await expect(page.getByText("Belum ada pelanggan.")).toBeVisible()
  await page.getByRole("button", { name: "Aktif", exact: true }).click()
  await expect(pagination).toContainText("1–25 dari 26 pelanggan")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await pagination.getByRole("button", { name: "Berikutnya" }).click()
  await expect(pagination).toContainText("26–26 dari 26 pelanggan")
  await page.getByRole("button", { name: "Arsipkan", exact: true }).click()
  await expect(pagination).toContainText("1–25 dari 25 pelanggan")
})
