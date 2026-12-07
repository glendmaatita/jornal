import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const pocketBaseBin = process.env.POCKETBASE_BIN;
const integrationTest = pocketBaseBin && process.env.RUN_POCKETBASE_INTEGRATION === "1" ? test : test.skip;
let server: ReturnType<typeof Bun.spawn> | null = null;
let dataDirectory = "";

afterAll(async () => {
  server?.kill();
  if (server) await server.exited.catch(() => undefined);
  if (dataDirectory) await rm(dataDirectory, { recursive: true, force: true });
});

integrationTest(
  "invoice commands are scoped, idempotent, and create cash exactly once",
  async () => {
    const isoDateAtOffset = (days: number) =>
      new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const today = isoDateAtOffset(0);
    const yesterday = isoDateAtOffset(-1);
    const twoDaysAgo = isoDateAtOffset(-2);
    const nextWeek = isoDateAtOffset(7);
    dataDirectory = await mkdtemp(
      join(tmpdir(), "jornal-invoice-integration-"),
    );
    const migrations = resolve(import.meta.dir, "../pb_migrations");
    const hooks = resolve(import.meta.dir, "../pb_hooks");
    const run = (args: string[]) => {
      const result = Bun.spawnSync([pocketBaseBin!, ...args], {
        stdout: "pipe",
        stderr: "pipe",
      });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    };
    run([
      "migrate",
      "up",
      "--dir",
      dataDirectory,
      "--migrationsDir",
      migrations,
      "--hooksDir",
      hooks,
    ]);
    run([
      "superuser",
      "upsert",
      "admin@example.com",
      "StrongPass123!",
      "--dir",
      dataDirectory,
    ]);
    const port = 34_000 + Math.floor(Math.random() * 1_000);
    const origin = `http://127.0.0.1:${port}`;
    server = Bun.spawn(
      [
        pocketBaseBin!,
        "serve",
        "--dir",
        dataDirectory,
        "--migrationsDir",
        migrations,
        "--hooksDir",
        hooks,
        `--http=127.0.0.1:${port}`,
      ],
      {
        stdout: "inherit",
        stderr: "inherit",
        env: {
          ...process.env,
          JORNAL_CRON_ENABLED: "false",
          JORNAL_AI_CAPTURE_ENABLED: "true",
          JORNAL_PUSH_ENABLED: "true",
          JORNAL_PUSH_VAPID_PUBLIC_KEY: "test-public",
          JORNAL_PUSH_WORKER_SECRET: "test-push-secret",
        },
      },
    );
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if ((await fetch(`${origin}/api/health`).catch(() => null))?.ok) break;
      await Bun.sleep(50);
    }
    const send = async (path: string, init: RequestInit = {}) => {
      const response = await fetch(`${origin}${path}`, init);
      return {
        response,
        data: (await response.json().catch(() => ({}))) as Record<
          string,
          unknown
        >,
      };
    };
    const admin = await send(
      "/api/collections/_superusers/auth-with-password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity: "admin@example.com",
          password: "StrongPass123!",
        }),
      },
    );
    const headers = (token: string) => ({
      Authorization: token,
      "Content-Type": "application/json",
      "X-Jornal-Protocol": "3",
    });
    const createUser = async (email: string) => {
      const user = await send("/api/collections/users/records", {
        method: "POST",
        headers: headers(String(admin.data.token)),
        body: JSON.stringify({
          email,
          verified: true,
          password: "UserPass123!",
          passwordConfirm: "UserPass123!",
        }),
      });
      const auth = await send(
        `/api/collections/users/impersonate/${user.data.id}`,
        {
          method: "POST",
          headers: { Authorization: String(admin.data.token) },
        },
      );
      return { id: String(user.data.id), token: String(auth.data.token) };
    };
    const owner = await createUser("invoice-owner@example.com");
    const setup = await send("/api/jornal/companies/setup", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({
        name: "Toko Invoice",
        creationKey: "invoice-company",
        requestId: "setup",
        initialSetup: true,
        profile: {
          businessName: "Toko Invoice",
          businessType: "INDIVIDUAL",
          taxScheme: "UMKM_FINAL",
        },
        accounts: [
          {
            id: "bank-a",
            name: "Bank A",
            type: "BANK",
            bankName: "BCA",
            accountNumber: "1234567890",
            accountHolder: "Toko Invoice",
            enabled: true,
            openingBalance: 0,
            includedInCash: true,
          },
          {
            id: "bank-b",
            name: "Bank B",
            type: "BANK",
            bankName: "Mandiri",
            accountNumber: "9876543210",
            accountHolder: "Toko Invoice",
            enabled: true,
            openingBalance: 0,
            includedInCash: true,
          },
          {
            id: "bank-disabled",
            name: "Bank Nonaktif",
            type: "BANK",
            bankName: "Bank Nonaktif",
            accountNumber: "0000000000",
            accountHolder: "Toko Invoice",
            enabled: false,
            openingBalance: 0,
            includedInCash: true,
          },
        ],
      }),
    });
    expect(setup.response.status).toBe(201);
    const companyId = String(setup.data.id);
    const base = { companyId, dataEpoch: 1 };
    const settingsResult = await send(
      `/api/jornal/invoicing/settings?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    const settings = settingsResult.data.settings as Record<string, unknown>;
    const updatedSettings = await send("/api/jornal/invoicing/settings", {
      method: "PUT",
      headers: headers(owner.token),
      body: JSON.stringify({
        ...settings,
        ...base,
        commandKey: "settings-payment-accounts",
        expectedRevision: settings.revision,
        paymentInstructions: [
          { accountId: "bank-a", name: "BCA", accountNumber: "1234567890", accountHolder: "Toko Invoice" },
          { accountId: "bank-b", name: "Mandiri", accountNumber: "9876543210", accountHolder: "Toko Invoice" },
        ],
      }),
    });
    expect(updatedSettings.response.status).toBe(200);
    const customer = await send("/api/jornal/invoicing/customers", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({
        ...base,
        commandKey: "customer-1",
        name: "Pelanggan A",
        email: "A@EXAMPLE.COM",
        phone: "0813 3272 7791",
        city: "Jombang",
        postalCode: "00123",
      }),
    });
    if (customer.response.status !== 201)
      throw new Error(
        `customer failed ${customer.response.status}: ${JSON.stringify(customer.data)}`,
      );
    expect(customer.response.status).toBe(201);
    const customerId = String(
      (customer.data.customer as Record<string, unknown>).id,
    );
    const npwpPdf = btoa("%PDF-1.4\nNPWP test document")
    const pkpCustomer = await send("/api/jornal/invoicing/customers", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "customer-pkp", name: "Pelanggan PKP", pkpStatus: true, npwp: "1234567890123456", npwpDocument: { filename: "npwp.pdf", contentBase64: npwpPdf } }),
    })
    expect(pkpCustomer.response.status).toBe(201)
    for (const term of ["PELANGGAN A", "a@example.com", "JoMbAnG", "0813 3272", "  pelanggan a  "]) {
      const result = await send(`/api/jornal/invoicing/customers?${new URLSearchParams({ companyId, dataEpoch: "1", search: term })}`, { headers: headers(owner.token) })
      expect(result.response.status).toBe(200)
      expect((result.data.items as { id: string }[]).map((item) => item.id)).toEqual([customerId])
    }
    for (const term of ["tidak ditemukan", "' || name != ''"]) {
      const result = await send(`/api/jornal/invoicing/customers?${new URLSearchParams({ companyId, dataEpoch: "1", search: term })}`, { headers: headers(owner.token) })
      expect(result.response.status).toBe(200)
      expect(result.data.items).toEqual([])
      expect(result.data.totalItems).toBe(0)
    }
    const customerPages: string[] = []
    for (const page of [1, 2]) {
      const result = await send(`/api/jornal/invoicing/customers?companyId=${companyId}&dataEpoch=1&page=${page}&perPage=1`, { headers: headers(owner.token) })
      expect(result.response.status).toBe(200)
      expect(result.data.page).toBe(page)
      expect(result.data.totalItems).toBe(2)
      expect(result.data.totalPages).toBe(2)
      expect((result.data.items as { id: string }[]).length).toBe(1)
      customerPages.push((result.data.items as { id: string }[])[0].id)
    }
    expect(customerPages).toEqual([customerId, (pkpCustomer.data.customer as { id: string }).id])
    const pkp = pkpCustomer.data.customer as Record<string, unknown>
    expect(pkp.pkpStatus).toBe(true)
    expect(pkp.npwp).toBe("1234567890123456")
    expect((pkp.npwpDocument as Record<string, unknown>).filename).toBe("npwp.pdf")
    expect(JSON.stringify(pkp)).not.toContain(npwpPdf)
    const npwpDocumentResponse = await send(`/api/jornal/invoicing/customers/${pkp.id}/npwp-document?companyId=${companyId}&dataEpoch=1`, { headers: headers(owner.token) })
    expect(npwpDocumentResponse.response.status).toBe(200)
    expect(npwpDocumentResponse.data.contentBase64).toBe(npwpPdf)
    const editedPkp = await send(`/api/jornal/invoicing/customers/${pkp.id}`, {
      method: "PATCH", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "customer-pkp-edit", expectedRevision: pkp.revision, name: "Pelanggan PKP Diedit", pkpStatus: true, npwp: "9876543210123456" }),
    })
    expect(editedPkp.response.status).toBe(200)
    expect((editedPkp.data.customer as Record<string, unknown>).npwp).toBe("9876543210123456")
    const retainedDocument = await send(`/api/jornal/invoicing/customers/${pkp.id}/npwp-document?companyId=${companyId}&dataEpoch=1`, { headers: headers(owner.token) })
    expect(retainedDocument.data.contentBase64).toBe(npwpPdf)
    const missingDocument = await send("/api/jornal/invoicing/customers", {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "customer-pkp-missing-document", name: "PKP tanpa dokumen", pkpStatus: true, npwp: "1234567890123456" }),
    })
    expect(missingDocument.response.status).toBe(400)
    const draftBody = {
      ...base,
      commandKey: "draft-1",
      customerId,
      issueDate: today,
      dueDate: nextWeek,
      timezone: "Asia/Jakarta",
      items: [
        {
          description: "Barang",
          quantityScaled: 2_000,
          unitLabel: "Lusin",
          unitPrice: 100_000,
          sortOrder: 0,
        },
      ],
      discountAmount: 0,
      shippingAmount: 0,
      taxRateBps: 0,
    };
    const draft = await send("/api/jornal/invoicing/invoices", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify(draftBody),
    });
    if (draft.response.status !== 201)
      throw new Error(
        `draft failed ${draft.response.status}: ${JSON.stringify(draft.data)}`,
      );
    expect(draft.response.status).toBe(201);
    expect((draft.data.invoice as Record<string, unknown>).grandTotal).toBe(
      200_000,
    );
    const invoice = draft.data.invoice as Record<string, unknown>;
    for (const term of ["pelanggan a", "a@example.com", "00123"]) {
      const found = await send(
        `/api/jornal/invoicing/invoices?companyId=${companyId}&dataEpoch=1&search=${encodeURIComponent(term)}`,
        { headers: headers(owner.token) },
      );
      expect(found.response.status).toBe(200);
      const match = (found.data.items as Record<string, unknown>[]).find((item) => item.id === invoice.id);
      expect(match).toBeDefined();
      expect((match?.customerSnapshot as Record<string, unknown>).name).toBe("Pelanggan A");
    }
    const issued = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}/issue`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "issue-1",
          expectedRevision: invoice.revision,
        }),
      },
    );
    if (issued.response.status !== 200)
      throw new Error(
        `issue failed ${issued.response.status}: ${JSON.stringify(issued.data)}`,
      );
    expect(issued.response.status).toBe(200);
    const unpaid = issued.data.invoice as Record<string, unknown>;
    expect(unpaid.invoiceNumber).toBe(`${today.slice(0, 7).replace("-", "/")}/INV/001`);
    expect(unpaid.paymentInstructionsSnapshot).toEqual([
      { accountId: "bank-a", name: "BCA", accountNumber: "1234567890", accountHolder: "Toko Invoice" },
      { accountId: "bank-b", name: "Mandiri", accountNumber: "9876543210", accountHolder: "Toko Invoice" },
    ]);
    const productSuggestions = await send(
      `/api/jornal/invoicing/products?companyId=${companyId}&dataEpoch=1&search=bar&limit=20`,
      { headers: headers(owner.token) },
    );
    expect(productSuggestions.response.status).toBe(200);
    expect(productSuggestions.data.items).toEqual([
      {
        productKey: "barang",
        description: "Barang",
        unitId: null,
        unitLabel: "Lusin",
        unitPrice: 100_000,
        lastUsedAt: expect.any(String),
      },
    ]);
    const issuedSettings = updatedSettings.data.settings as Record<string, unknown>;
    const changedNumbering = await send("/api/jornal/invoicing/settings", {
      method: "PUT",
      headers: headers(owner.token),
      body: JSON.stringify({
        ...issuedSettings,
        ...base,
        commandKey: "settings-numbering-after-issue",
        expectedRevision: issuedSettings.revision,
        numberingPrefix: "BARU-",
        numberingPadding: 5,
      }),
    });
    expect(changedNumbering.response.status).toBe(200);
    const revised = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}`,
      {
        method: "PATCH",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...draftBody,
          commandKey: "revise-unpaid-1",
          expectedRevision: unpaid.revision,
          shippingMethod: "Kurir revisi",
          items: [{
            productKey: "barang",
            description: "Produk Premium",
            quantityScaled: 1_000,
            unitLabel: "box",
            unitPrice: 200_000,
            sortOrder: 0,
          }],
        }),
      },
    );
    expect(revised.response.status).toBe(200);
    const revisedUnpaid = revised.data.invoice as Record<string, unknown>;
    expect(revisedUnpaid.status).toBe("UNPAID");
    expect(revisedUnpaid.invoiceNumber).toBe(unpaid.invoiceNumber);
    expect(revisedUnpaid.shippingMethod).toBe("Kurir revisi");
    const updatedProductSuggestions = await send(
      `/api/jornal/invoicing/products?companyId=${companyId}&dataEpoch=1&search=produk&limit=20`,
      { headers: headers(owner.token) },
    );
    expect(updatedProductSuggestions.response.status).toBe(200);
    expect(updatedProductSuggestions.data.items).toEqual([{
      productKey: "barang",
      description: "Produk Premium",
      unitId: null,
      unitLabel: "box",
      unitPrice: 200_000,
      lastUsedAt: expect.any(String),
    }]);
    const staleProductSuggestions = await send(
      `/api/jornal/invoicing/products?companyId=${companyId}&dataEpoch=1&search=barang&limit=20`,
      { headers: headers(owner.token) },
    );
    expect(staleProductSuggestions.response.status).toBe(200);
    expect(staleProductSuggestions.data.items).toEqual([]);
    const settingsAfterNumbering = changedNumbering.data.settings as Record<string, unknown>;
    const contactSettings = await send("/api/jornal/invoicing/settings", {
      method: "PUT",
      headers: headers(owner.token),
      body: JSON.stringify({
        ...settingsAfterNumbering,
        ...base,
        commandKey: "settings-contact-fallback",
        expectedRevision: settingsAfterNumbering.revision,
        senderPhone: "+62 857-6401-1028",
        senderEmail: "marketing@dropify.id",
      }),
    });
    expect(contactSettings.response.status).toBe(200);
    const detailWithContactFallback = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect((detailWithContactFallback.data.invoice as Record<string, unknown>).senderSnapshot).toMatchObject({
      phone: "+62 857-6401-1028",
      email: "marketing@dropify.id",
    });
    const documentWithContactFallback = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}/document?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect((documentWithContactFallback.data.invoice as Record<string, unknown>).senderSnapshot).toMatchObject({
      phone: "+62 857-6401-1028",
      email: "marketing@dropify.id",
    });
    const disabledAccountPayment = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}/mark-paid`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "pay-disabled-account",
          expectedRevision: revisedUnpaid.revision,
          paidOn: today,
          transactionId: "invoice-disabled-account",
          accountId: "bank-disabled",
          mode: "CREATE",
        }),
      },
    );
    expect(disabledAccountPayment.response.status).toBe(409);
    const paymentBody = {
      ...base,
      commandKey: "pay-1",
      expectedRevision: revisedUnpaid.revision,
      paidOn: today,
      transactionId: "invoice-cash-1",
      accountId: "bank-a",
      mode: "CREATE",
    };
    const paid = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}/mark-paid`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify(paymentBody),
      },
    );
    expect(paid.response.status).toBe(200);
    expect(
      (paid.data.ledgerTransaction as Record<string, unknown>).amount,
    ).toBe(200_000);
    const rejectedPaidRevision = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}`,
      {
        method: "PATCH",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...draftBody,
          commandKey: "revise-paid-rejected",
          expectedRevision: (paid.data.invoice as Record<string, unknown>).revision,
        }),
      },
    );
    expect(rejectedPaidRevision.response.status).toBe(409);
    const replay = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}/mark-paid`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify(paymentBody),
      },
    );
    expect(replay.response.status).toBe(200);
    const ledger = await send(
      "/api/collections/jornal_records/records?filter=app_id%3D%27invoice-cash-1%27",
      {
        headers: {
          Authorization: owner.token,
          "X-Jornal-Protocol": "3",
          "X-Jornal-Company": companyId,
        },
      },
    );
    expect(ledger.data.items as unknown[]).toHaveLength(1);
    const payment = paid.data.payment as Record<string, unknown>;
    const correction = await send(
      `/api/jornal/invoicing/payments/${payment.id}/correct`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "correct-1",
          expectedRevision: payment.revision,
          reason: "Salah pilih pembayaran",
        }),
      },
    );
    if (correction.response.status !== 200)
      throw new Error(
        `correction failed ${correction.response.status}: ${JSON.stringify(correction.data)}`,
      );
    expect(correction.response.status).toBe(200);
    expect((correction.data.invoice as Record<string, unknown>).status).toBe(
      "UNPAID",
    );
    const partial = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}/mark-paid`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "pay-partial-1",
          expectedRevision: (correction.data.invoice as Record<string, unknown>).revision,
          paidOn: today,
          transactionId: "invoice-partial-1",
          amount: 80_000,
          mode: "CREATE",
        }),
      },
    );
    expect(partial.response.status).toBe(200);
    expect((partial.data.invoice as Record<string, unknown>).status).toBe("UNPAID");
    expect((partial.data.invoice as Record<string, unknown>).paidAmount).toBe(80_000);
    expect((partial.data.invoice as Record<string, unknown>).remainingAmount).toBe(120_000);
    const partialSummary = await send(
      `/api/jornal/invoicing/summary?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect(partialSummary.data.unpaidTotal).toBe(120_000);
    const partialCustomer = await send(
      `/api/jornal/invoicing/customers/${customerId}?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect((partialCustomer.data.summary as Record<string, unknown>).paidTotal).toBe(80_000);
    expect((partialCustomer.data.summary as Record<string, unknown>).unpaidTotal).toBe(120_000);
    const overpayment = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}/mark-paid`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "pay-overpayment-rejected",
          expectedRevision: (partial.data.invoice as Record<string, unknown>).revision,
          paidOn: today,
          transactionId: "invoice-overpayment-rejected",
          amount: 130_000,
          mode: "CREATE",
        }),
      },
    );
    expect(overpayment.response.status).toBe(400);
    const completed = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}/mark-paid`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "pay-partial-2",
          expectedRevision: (partial.data.invoice as Record<string, unknown>).revision,
          paidOn: today,
          transactionId: "invoice-partial-2",
          amount: 120_000,
          mode: "CREATE",
        }),
      },
    );
    expect(completed.response.status).toBe(200);
    expect((completed.data.invoice as Record<string, unknown>).status).toBe("PAID");
    const detailWithPayments = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect((detailWithPayments.data.payments as unknown[]).length).toBe(2);
    const correctedPartial = await send(
      `/api/jornal/invoicing/payments/${(partial.data.payment as Record<string, unknown>).id}/correct`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({ ...base, commandKey: "correct-partial-1", expectedRevision: 1, reason: "Salah nominal" }),
      },
    );
    expect(correctedPartial.response.status).toBe(200);
    expect((correctedPartial.data.invoice as Record<string, unknown>).paidAmount).toBe(120_000);
    const correctedLast = await send(
      `/api/jornal/invoicing/payments/${(completed.data.payment as Record<string, unknown>).id}/correct`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({ ...base, commandKey: "correct-partial-2", expectedRevision: 1, reason: "Salah nominal" }),
      },
    );
    expect(correctedLast.response.status).toBe(200);
    expect((correctedLast.data.invoice as Record<string, unknown>).paidAmount).toBe(0);
    const voided = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}/void`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "void-1",
          expectedRevision: (correctedLast.data.invoice as Record<string, unknown>)
            .revision,
          reason: "Invoice diganti",
        }),
      },
    );
    expect(voided.response.status).toBe(200);
    const duplicate = await send(
      `/api/jornal/invoicing/invoices/${invoice.id}/duplicate`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({ ...base, commandKey: "duplicate-1" }),
      },
    );
    expect(duplicate.response.status).toBe(201);
    expect((duplicate.data.invoice as Record<string, unknown>).status).toBe(
      "DRAFT",
    );
    const duplicateDraft = duplicate.data.invoice as Record<string, unknown>;
    const issuedDuplicate = await send(
      `/api/jornal/invoicing/invoices/${duplicateDraft.id}/issue`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "issue-2",
          expectedRevision: duplicateDraft.revision,
        }),
      },
    );
    expect(issuedDuplicate.response.status).toBe(200);
    const existingTransaction = {
      id: "existing-cash-1",
      businessId: owner.id,
      companyId,
      direction: "MONEY_IN",
      amount: 80_000,
      currency: "IDR",
      transactionDate: today,
      description: "Transfer pelanggan",
      classification: "REVENUE",
      businessRelevance: "BUSINESS",
      reviewStatus: "ACCEPTED",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const createdExisting = await send(
      "/api/collections/jornal_records/records",
      {
        method: "POST",
        headers: {
          ...headers(owner.token),
          "X-Jornal-Protocol": "3",
          "X-Jornal-Company": companyId,
        },
        body: JSON.stringify({
          business_id: owner.id,
          company_id: companyId,
          data_epoch: 1,
          entity: "transactions",
          app_id: existingTransaction.id,
          payload: existingTransaction,
          revision: 1,
        }),
      },
    );
    expect(createdExisting.response.status).toBe(200);
    const unpaidDuplicate = issuedDuplicate.data.invoice as Record<
      string,
      unknown
    >;
    const relatedExpense = { ...existingTransaction, id: "invoice-expense-1", direction: "MONEY_OUT", classification: "OPERATING_EXPENSE", description: "Biaya supplier", relatedInvoiceId: duplicateDraft.id };
    const createLedgerRecord = (transaction: Record<string, unknown>) => send("/api/collections/jornal_records/records", {
      method: "POST",
      headers: { ...headers(owner.token), "X-Jornal-Company": companyId },
      body: JSON.stringify({ business_id: owner.id, company_id: companyId, data_epoch: 1, entity: "transactions", app_id: transaction.id, payload: transaction, revision: 1 }),
    });
    expect((await createLedgerRecord(relatedExpense)).response.status).toBe(200);
    expect((await createLedgerRecord({ ...relatedExpense, id: "invoice-expense-invalid", relatedInvoiceId: "missing-invoice" })).response.status).toBe(404);
    expect((await createLedgerRecord({ ...relatedExpense, id: "invoice-income-invalid", direction: "MONEY_IN" })).response.status).toBe(400);
    const linked = await send(
      `/api/jornal/invoicing/invoices/${duplicateDraft.id}/mark-paid`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "pay-link-1",
          expectedRevision: unpaidDuplicate.revision,
          transactionId: existingTransaction.id,
          expectedTransactionRevision: 1,
          mode: "LINK_EXISTING",
        }),
      },
    );
    if (linked.response.status !== 200)
      throw new Error(
        `link payment failed ${linked.response.status}: ${JSON.stringify(linked.data)}`,
      );
    expect(linked.response.status).toBe(200);
    expect((linked.data.payment as Record<string, unknown>).origin).toBe(
      "LINKED",
    );
    expect((linked.data.invoice as Record<string, unknown>).remainingAmount).toBe(120_000);
    const linkedPayment = linked.data.payment as Record<string, unknown>;
    const linkedAdjustment = await send(`/api/jornal/invoicing/invoices/${duplicateDraft.id}/set-paid-amount`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "adjust-linked-payment", expectedRevision: (linked.data.invoice as Record<string, unknown>).revision, paidAmount: 40_000, reason: "Nilai transfer dikoreksi" }),
    });
    expect(linkedAdjustment.response.status).toBe(200);
    expect(linkedAdjustment.data.invoice).toMatchObject({ status: "UNPAID", paidAmount: 40_000 });
    expect((linkedAdjustment.data.ledgerChanges as Array<Record<string, unknown>>)[0].transaction).toMatchObject({ amount: 40_000 });
    const linkedIncrease = await send(`/api/jornal/invoicing/invoices/${duplicateDraft.id}/set-paid-amount`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "reject-linked-increase", expectedRevision: (linkedAdjustment.data.invoice as Record<string, unknown>).revision, paidAmount: 50_000, reason: "Jumlah transaksi tertaut berbeda" }),
    });
    expect(linkedIncrease.response.status).toBe(409);
    const adjustedLinkedDetail = await send(`/api/jornal/invoicing/invoices/${duplicateDraft.id}?companyId=${companyId}&dataEpoch=1`, { headers: headers(owner.token) });
    const adjustedLinkedPayment = (adjustedLinkedDetail.data.payments as Array<Record<string, unknown>>)[0];
    const unlink = await send(
      `/api/jornal/invoicing/payments/${linkedPayment.id}/correct`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "correct-link-1",
          expectedRevision: adjustedLinkedPayment.revision,
          reason: "Transfer bukan untuk invoice ini",
        }),
      },
    );
    expect(unlink.response.status).toBe(200);
    expect((unlink.data.ledgerTransaction as Record<string, unknown>).amount).toBe(40_000);
    const voidDuplicate = await send(
      `/api/jornal/invoicing/invoices/${duplicateDraft.id}/void`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "void-2",
          expectedRevision: (unlink.data.invoice as Record<string, unknown>)
            .revision,
          reason: "Dibatalkan setelah koreksi",
        }),
      },
    );
    expect(voidDuplicate.response.status).toBe(200);
    const list = await send(
      `/api/jornal/invoicing/invoices?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect((list.data.items as unknown[]).length).toBe(2);
    const summary = await send(
      `/api/jornal/invoicing/summary?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect(summary.data).toMatchObject({ unpaidTotal: 0, unpaidCount: 0 });
    const archivedCustomer = await send(
      `/api/jornal/invoicing/customers/${customerId}/archive`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "archive-customer-1",
          expectedRevision: 1,
        }),
      },
    );
    if (archivedCustomer.response.status !== 200)
      throw new Error(
        `archive failed ${archivedCustomer.response.status}: ${JSON.stringify(archivedCustomer.data)}`,
      );
    expect(archivedCustomer.response.status).toBe(200);
    expect(
      (archivedCustomer.data.customer as Record<string, unknown>).status,
    ).toBe("ARCHIVED");

    const tinyPng =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const pngBytes = Uint8Array.from(atob(tinyPng), (value) =>
      value.charCodeAt(0),
    );
    const logoForm = new FormData();
    logoForm.set("revision", String(setup.data.revision));
    logoForm.set("requestId", "logo-1");
    logoForm.set("filename", "logo.png");
    logoForm.set("contentBase64", tinyPng);
    logoForm.set(
      "file",
      new File([pngBytes], "logo.png", { type: "image/png" }),
    );
    const logo = await send(`/api/jornal/companies/${companyId}/logo`, {
      method: "PUT",
      headers: { Authorization: owner.token },
      body: logoForm,
    });
    if (logo.response.status !== 200)
      throw new Error(
        `logo failed ${logo.response.status}: ${JSON.stringify(logo.data)}`,
      );
    expect(logo.response.status).toBe(200);
    const logoAssetId = String(
      (logo.data.company as Record<string, unknown>).logoAssetId,
    );
    expect(logoAssetId).toBeTruthy();
    const logoAsset = await send(
      `/api/jornal/companies/${companyId}/assets/${logoAssetId}`,
      { headers: headers(owner.token) },
    );
    expect(logoAsset.response.status).toBe(200);
    expect(logoAsset.data.contentBase64).toBe(tinyPng);
    const documentForm = new FormData();
    documentForm.set("companyId", companyId);
    documentForm.set("dataEpoch", "1");
    documentForm.set("source", "UPLOAD");
    documentForm.set("filename", "receipt.png");
    documentForm.set("contentBase64", tinyPng);
    documentForm.set(
      "file",
      new File([pngBytes], "receipt.png", { type: "image/png" }),
    );
    const document = await send("/api/jornal/documents", {
      method: "POST",
      headers: { Authorization: owner.token, "X-Jornal-Protocol": "3" },
      body: documentForm,
    });
    expect(document.response.status).toBe(201);
    const documentId = String(
      (document.data.document as Record<string, unknown>).id,
    );
    const documentDetail = await send(
      `/api/jornal/documents/${documentId}?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect(documentDetail.response.status).toBe(200);
    expect(documentDetail.data.contentBase64).toBe(tinyPng);
    const queued = await send(`/api/jornal/documents/${documentId}/extract`, {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({ ...base, requestKey: "extract-1" }),
    });
    expect(queued.response.status).toBe(202);
    expect((queued.data.job as Record<string, unknown>).status).toBe("QUEUED");
    const confirmed = await send(
      `/api/jornal/documents/${documentId}/confirm`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "document-confirm-1",
          expectedRevision: 1,
          mode: "CREATE_TRANSACTION",
          transactionId: "document-cash-1",
          direction: "MONEY_OUT",
          amount: 55_000,
          transactionDate: today,
          description: "Belanja dari struk",
        }),
      },
    );
    if (confirmed.response.status !== 200)
      throw new Error(
        `document confirm failed ${confirmed.response.status}: ${JSON.stringify(confirmed.data)}`,
      );
    expect((confirmed.data.document as Record<string, unknown>).status).toBe(
      "LINKED",
    );
    const confirmedReplay = await send(
      `/api/jornal/documents/${documentId}/confirm`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "document-confirm-1",
          expectedRevision: 1,
          mode: "CREATE_TRANSACTION",
          transactionId: "document-cash-1",
          direction: "MONEY_OUT",
          amount: 55_000,
          transactionDate: today,
          description: "Belanja dari struk",
        }),
      },
    );
    expect(confirmedReplay.response.status).toBe(200);
    const documentLedger = await send(
      "/api/collections/jornal_records/records?filter=app_id%3D%27document-cash-1%27",
      {
        headers: {
          Authorization: owner.token,
          "X-Jornal-Protocol": "3",
          "X-Jornal-Company": companyId,
        },
      },
    );
    expect(documentLedger.data.items as unknown[]).toHaveLength(1);
    const unlinked = await send(`/api/jornal/documents/${documentId}/unlink`, {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({
        ...base,
        commandKey: "document-unlink-1",
        expectedRevision: 2,
        reason: "Dokumen salah",
      }),
    });
    expect(unlinked.response.status).toBe(200);
    expect(unlinked.data.ledgerDeleted).toBe(true);

    const other = await createUser("invoice-other@example.com");
    const forbiddenLogo = await send(
      `/api/jornal/companies/${companyId}/assets/${logoAssetId}`,
      { headers: headers(other.token) },
    );
    expect(forbiddenLogo.response.status).toBe(404);
    const forbiddenDocument = await send(
      `/api/jornal/documents/${documentId}?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(other.token) },
    );
    expect(forbiddenDocument.response.status).toBe(404);

    const reminderCustomer = await send("/api/jornal/invoicing/customers", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({
        ...base,
        commandKey: "customer-reminder",
        name: "Pelanggan Reminder",
      }),
    });
    if (reminderCustomer.response.status !== 201)
      throw new Error(
        `reminder customer failed ${reminderCustomer.response.status}: ${JSON.stringify(reminderCustomer.data)}`,
      );
    const reminderCustomerId = String(
      (reminderCustomer.data.customer as Record<string, unknown>).id,
    );
    const overdueDraft = await send("/api/jornal/invoicing/invoices", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({
        ...base,
        commandKey: "draft-overdue",
        customerId: reminderCustomerId,
        issueDate: twoDaysAgo,
        dueDate: yesterday,
        timezone: "Asia/Jakarta",
        items: [
          {
            description: "Jasa overdue",
            quantityScaled: 1_000,
            unitLabel: "pcs",
            unitPrice: 75_000,
            sortOrder: 0,
          },
        ],
      }),
    });
    const overdueInvoice = overdueDraft.data.invoice as Record<string, unknown>;
    const overdueIssued = await send(
      `/api/jornal/invoicing/invoices/${overdueInvoice.id}/issue`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "issue-overdue",
          expectedRevision: overdueInvoice.revision,
        }),
      },
    );
    expect(overdueIssued.response.status).toBe(200);
    const subscription = await send("/api/jornal/push/subscriptions", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({
        endpoint: "https://push.example.test/device-1",
        keys: { p256dh: "key", auth: "auth" },
        companyIds: [companyId],
        preferences: {
          invoice: true,
          tax: true,
          documents: true,
          hideAmounts: true,
        },
        timezone: "Asia/Jakarta",
        quietStartHour: 1,
        quietEndHour: 1,
      }),
    });
    expect(subscription.response.status).toBe(201);
    const reminderSettings = await send(
      `/api/jornal/invoicing/settings?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    const reminderSetting = reminderSettings.data.settings as Record<string, unknown>;
    const reminderUpdate = await send("/api/jornal/invoicing/settings", {
      method: "PUT",
      headers: headers(owner.token),
      body: JSON.stringify({
        ...base,
        commandKey: "reminder-clock-deterministic",
        expectedRevision: reminderSetting.revision,
        senderName: reminderSetting.senderName,
        numberingStart: reminderSetting.numberingStart,
        numberingPadding: reminderSetting.numberingPadding,
        reminderEnabled: true,
        reminderTimezone: new Date(Date.now() + 7 * 3_600_000).getUTCHours() === 0 ? "UTC" : "Asia/Jakarta",
        reminderHour: 1,
        reminderRepeatDays: 7,
      }),
    });
    if (reminderUpdate.response.status !== 200) throw new Error(`reminder settings failed ${reminderUpdate.response.status}: ${JSON.stringify(reminderUpdate.data)}`);
    const jobs = await send("/api/jornal/admin/invoices/run-jobs", {
      method: "POST",
      headers: { Authorization: String(admin.data.token) },
    });
    expect(jobs.response.status).toBe(200);
    expect(Number(jobs.data.created)).toBeGreaterThanOrEqual(1);
    const reminders = await send(
      `/api/jornal/invoicing/reminders?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect(reminders.data.items as unknown[]).toHaveLength(1);
    const pushJobs = await send("/api/jornal/admin/push/run-jobs", {
      method: "POST",
      headers: { Authorization: String(admin.data.token) },
    });
    expect(pushJobs.response.status).toBe(200);
    expect(Number(pushJobs.data.created)).toBeGreaterThanOrEqual(1);
    const claimed = await send("/api/jornal/internal/push/claim", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Jornal-Push-Secret": "test-push-secret",
      },
      body: JSON.stringify({ limit: 25 }),
    });
    if (claimed.response.status !== 200)
      throw new Error(
        `push claim failed ${claimed.response.status}: ${JSON.stringify(claimed.data)}`,
      );
    const claimedItems = claimed.data.items as Array<Record<string, unknown>>;
    expect(claimedItems.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(claimedItems)).not.toContain("75000");
    const validatedPush = await send(
      `/api/jornal/internal/push/${claimedItems[0].id}/validate`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Jornal-Push-Secret": "test-push-secret",
        },
        body: JSON.stringify({ leaseId: claimedItems[0].leaseId }),
      },
    );
    expect(validatedPush.data.valid).toBe(true);
    const completedPush = await send(
      `/api/jornal/internal/push/${claimedItems[0].id}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Jornal-Push-Secret": "test-push-secret",
        },
        body: JSON.stringify({ leaseId: claimedItems[0].leaseId, outcome: "SENT" }),
      },
    );
    expect(completedPush.response.status).toBe(200);
    const issuedOverdue = overdueIssued.data.invoice as Record<string, unknown>;
    const matchForm = new FormData();
    matchForm.set("companyId", companyId);
    matchForm.set("dataEpoch", "1");
    matchForm.set("source", "UPLOAD");
    matchForm.set("filename", "payment.png");
    matchForm.set("contentBase64", tinyPng);
    matchForm.set(
      "file",
      new File([pngBytes], "payment.png", { type: "image/png" }),
    );
    const matchDocument = await send("/api/jornal/documents", {
      method: "POST",
      headers: { Authorization: owner.token, "X-Jornal-Protocol": "3" },
      body: matchForm,
    });
    const matchDocumentId = String(
      (matchDocument.data.document as Record<string, unknown>).id,
    );
    const partialDocumentCandidates = await send(
      `/api/jornal/documents/${matchDocumentId}/invoice-candidates?companyId=${companyId}&dataEpoch=1&amount=30000`,
      { headers: headers(owner.token) },
    );
    expect((partialDocumentCandidates.data.items as Array<Record<string, unknown>>).some((item) => item.id === issuedOverdue.id)).toBe(true);
    const matched = await send(
      `/api/jornal/documents/${matchDocumentId}/confirm`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "document-match-invoice",
          expectedRevision: 1,
          mode: "MATCH_INVOICE",
          invoiceId: issuedOverdue.id,
          expectedInvoiceRevision: issuedOverdue.revision,
          transactionId: "overdue-document-cash",
          amount: 30_000,
          transactionDate: today,
          description: "Bukti pembayaran invoice",
        }),
      },
    );
    if (matched.response.status !== 200)
      throw new Error(
        `invoice document match failed ${matched.response.status}: ${JSON.stringify(matched.data)}`,
      );
    expect((matched.data.invoice as Record<string, unknown>).status).toBe("UNPAID");
    expect((matched.data.invoice as Record<string, unknown>).remainingAmount).toBe(45_000);
    expect(
      (matched.data.document as Record<string, unknown>).linkedPaymentId,
    ).toBeTruthy();
    const matchedPayment = matched.data.payment as Record<string, unknown>;
    const correctedMatch = await send(
      `/api/jornal/invoicing/payments/${matchedPayment.id}/correct`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "correct-document-match",
          expectedRevision: matchedPayment.revision,
          reason: "Bukti salah",
        }),
      },
    );
    expect(correctedMatch.response.status).toBe(200);
    const documentAfterCorrection = await send(
      `/api/jornal/documents/${matchDocumentId}?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect(
      (documentAfterCorrection.data.document as Record<string, unknown>).status,
    ).toBe("REVIEW_READY");
    const correctedInvoice = correctedMatch.data.invoice as Record<
      string,
      unknown
    >;
    const paidOverdue = await send(
      `/api/jornal/invoicing/invoices/${issuedOverdue.id}/mark-paid`,
      {
        method: "POST",
        headers: headers(owner.token),
        body: JSON.stringify({
          ...base,
          commandKey: "pay-overdue",
          expectedRevision: correctedInvoice.revision,
          paidOn: today,
          transactionId: "overdue-cash-1",
          mode: "CREATE",
        }),
      },
    );
    expect(paidOverdue.response.status).toBe(200);
    const resolvedReminders = await send(
      `/api/jornal/invoicing/reminders?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    expect(resolvedReminders.data.items as unknown[]).toHaveLength(0);

    const backup = await send(
      `/api/jornal/invoicing/backup?companyId=${companyId}&dataEpoch=1`,
      { headers: headers(owner.token) },
    );
    if (backup.response.status !== 200)
      throw new Error(
        `backup export failed ${backup.response.status}: ${JSON.stringify(backup.data)}`,
      );
    expect(backup.data.manifest).toMatchObject({
      format: "jornal-invoice-backup",
      version: 1,
      remindersIncluded: false,
    });
    expect(
      (backup.data.data as Record<string, unknown[]>).invoices.length,
    ).toBe(3);
    expect(((backup.data.data as Record<string, unknown[]>).ledger as Array<Record<string, unknown>>).some((row) => (row.payload as Record<string, unknown>)?.relatedInvoiceId === duplicateDraft.id)).toBe(true);
    const backupPreview = await send("/api/jornal/invoicing/backup/dry-run", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({ ...base, backup: backup.data, replaceLogo: true }),
    });
    if (backupPreview.response.status !== 200)
      throw new Error(
        `backup preview failed ${backupPreview.response.status}: ${JSON.stringify(backupPreview.data)}`,
      );
    expect(backupPreview.data).toMatchObject({
      valid: true,
      willReplaceActiveLogo: true,
      remindersWillNotBeRestored: true,
    });
    expect(backupPreview.data.requiredAccountIds as unknown[]).toHaveLength(0);
    const restored = await send("/api/jornal/invoicing/backup/restore", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({
        ...base,
        backup: backup.data,
        replaceLogo: true,
        confirm: true,
        commandKey: "invoice-backup-restore-1",
        reason: "Integration restore",
      }),
    });
    if (restored.response.status !== 200)
      throw new Error(
        `backup restore failed ${restored.response.status}: ${JSON.stringify(restored.data)}`,
      );
    expect(restored.data).toMatchObject({
      restored: true,
      remindersRestored: false,
    });
    expect(
      Number((restored.data.counts as Record<string, unknown>).merged),
    ).toBeGreaterThan(0);
    const restoredReplay = await send("/api/jornal/invoicing/backup/restore", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({
        ...base,
        backup: backup.data,
        replaceLogo: true,
        confirm: true,
        commandKey: "invoice-backup-restore-1",
        reason: "Integration restore",
      }),
    });
    expect(restoredReplay.response.status).toBe(200);
    expect(restoredReplay.data).toEqual(restored.data);
    const corruptedBackup = structuredClone(backup.data);
    (corruptedBackup.checksums as Record<string, string>).bundle = "corrupt";
    const rejectedBackup = await send("/api/jornal/invoicing/backup/dry-run", {
      method: "POST",
      headers: headers(owner.token),
      body: JSON.stringify({ ...base, backup: corruptedBackup }),
    });
    expect(rejectedBackup.response.status).toBe(400);

    const legacyNumber = "777";
    const legacyInvoice = invoice;
    const patchedLegacyInvoice = await send(
      `/api/collections/invoices/records/${legacyInvoice.id}`,
      {
        method: "PATCH",
        headers: headers(String(admin.data.token)),
        body: JSON.stringify({ invoice_number: legacyNumber }),
      },
    );
    expect(patchedLegacyInvoice.response.status).toBe(200);
    const displayedLegacyNumber = `${String(legacyInvoice.issueDate).slice(0, 7).replace("-", "/")}/INV/${legacyNumber}`;
    const legacySearch = await send(
      `/api/jornal/invoicing/invoices?companyId=${companyId}&dataEpoch=1&search=${encodeURIComponent(displayedLegacyNumber)}`,
      { headers: headers(owner.token) },
    );
    expect(legacySearch.response.status).toBe(200);
    expect(
      (legacySearch.data.items as Record<string, unknown>[]).some(
        (item) => item.id === legacyInvoice.id,
      ),
    ).toBe(true);

    const adjustmentDraft = await send("/api/jornal/invoicing/invoices", {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "draft-payment-adjustment", customerId: reminderCustomerId, issueDate: today, dueDate: nextWeek, items: [{ description: "Jasa revisi pembayaran", quantityScaled: 1_000, unitLabel: "pcs", unitPrice: 90_000, sortOrder: 0 }] }),
    });
    expect(adjustmentDraft.response.status).toBe(201);
    const adjustmentInvoice = adjustmentDraft.data.invoice as Record<string, unknown>;
    const adjustmentIssued = await send(`/api/jornal/invoicing/invoices/${adjustmentInvoice.id}/issue`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "issue-payment-adjustment", expectedRevision: adjustmentInvoice.revision }),
    });
    expect(adjustmentIssued.response.status).toBe(200);
    const adjustmentPaid = await send(`/api/jornal/invoicing/invoices/${adjustmentInvoice.id}/mark-paid`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "pay-payment-adjustment", expectedRevision: (adjustmentIssued.data.invoice as Record<string, unknown>).revision, transactionId: "payment-adjustment-cash", paidOn: today, amount: 90_000 }),
    });
    expect(adjustmentPaid.response.status).toBe(200);
    const overpaidAdjustment = await send(`/api/jornal/invoicing/invoices/${adjustmentInvoice.id}/set-paid-amount`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "adjust-to-overpaid", expectedRevision: (adjustmentPaid.data.invoice as Record<string, unknown>).revision, paidAmount: 100_000, reason: "Transfer sebenarnya lebih besar" }),
    });
    expect(overpaidAdjustment.response.status).toBe(200);
    expect(overpaidAdjustment.data.invoice).toMatchObject({ status: "PAID", paidAmount: 100_000, remainingAmount: 0, overpaidAmount: 10_000 });
    expect((overpaidAdjustment.data.ledgerChanges as Array<Record<string, unknown>>)[0].transaction).toMatchObject({ amount: 100_000, invoiceRevenueAmount: 90_000, invoiceTaxAmount: 0, invoiceOverpaidAmount: 10_000 });
    const partialAdjustment = await send(`/api/jornal/invoicing/invoices/${adjustmentInvoice.id}/set-paid-amount`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "adjust-to-partial", expectedRevision: (overpaidAdjustment.data.invoice as Record<string, unknown>).revision, paidAmount: 35_000, reason: "Nominal transfer dikoreksi" }),
    });
    expect(partialAdjustment.response.status).toBe(200);
    expect(partialAdjustment.data.invoice).toMatchObject({ status: "UNPAID", paidAmount: 35_000, overpaidAmount: 0 });
    expect((partialAdjustment.data.ledgerChanges as Array<Record<string, unknown>>)[0].transaction).toMatchObject({ amount: 35_000, invoiceRevenueAmount: 35_000 });
    const repaid = await send(`/api/jornal/invoicing/invoices/${adjustmentInvoice.id}/mark-paid`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "repay-payment-adjustment", expectedRevision: (partialAdjustment.data.invoice as Record<string, unknown>).revision, transactionId: "payment-adjustment-cash-2", paidOn: today, amount: 55_000 }),
    });
    expect(repaid.response.status).toBe(200);
    expect(repaid.data.invoice).toMatchObject({ status: "PAID", paidAmount: 90_000 });
    const multipleAdjustment = await send(`/api/jornal/invoicing/invoices/${adjustmentInvoice.id}/set-paid-amount`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "adjust-multiple-payments", expectedRevision: (repaid.data.invoice as Record<string, unknown>).revision, paidAmount: 20_000, reason: "Dua transfer dikoreksi" }),
    });
    expect(multipleAdjustment.response.status).toBe(200);
    expect(multipleAdjustment.data.invoice).toMatchObject({ status: "UNPAID", paidAmount: 20_000 });
    expect((multipleAdjustment.data.ledgerChanges as Array<Record<string, unknown>>).some((change) => change.ledgerDeleted === true)).toBe(true);
    const unpaidAdjustment = await send(`/api/jornal/invoicing/invoices/${adjustmentInvoice.id}/set-paid-amount`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "adjust-to-unpaid", expectedRevision: (multipleAdjustment.data.invoice as Record<string, unknown>).revision, paidAmount: 0, reason: "Pembayaran dibatalkan" }),
    });
    expect(unpaidAdjustment.response.status).toBe(200);
    expect(unpaidAdjustment.data.invoice).toMatchObject({ status: "UNPAID", paidAmount: 0 });
    expect((unpaidAdjustment.data.ledgerChanges as Array<Record<string, unknown>>)[0].ledgerDeleted).toBe(true);

    const firstRepayment = await send(`/api/jornal/invoicing/invoices/${adjustmentInvoice.id}/mark-paid`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "overpaid-first-repayment", expectedRevision: (unpaidAdjustment.data.invoice as Record<string, unknown>).revision, transactionId: "overpaid-first-cash", paidOn: today, amount: 30_000 }),
    });
    expect(firstRepayment.response.status).toBe(200);
    const secondRepayment = await send(`/api/jornal/invoicing/invoices/${adjustmentInvoice.id}/mark-paid`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "overpaid-second-repayment", expectedRevision: (firstRepayment.data.invoice as Record<string, unknown>).revision, transactionId: "overpaid-second-cash", paidOn: today, amount: 60_000 }),
    });
    expect(secondRepayment.response.status).toBe(200);
    const multiOverpaid = await send(`/api/jornal/invoicing/invoices/${adjustmentInvoice.id}/set-paid-amount`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "overpaid-multiple-payments", expectedRevision: (secondRepayment.data.invoice as Record<string, unknown>).revision, paidAmount: 130_000, reason: "Koreksi jumlah transfer" }),
    });
    expect(multiOverpaid.response.status).toBe(200);
    expect(multiOverpaid.data.invoice).toMatchObject({ status: "PAID", paidAmount: 130_000, overpaidAmount: 40_000 });
    const cancelledFirst = await send(`/api/jornal/invoicing/payments/${(firstRepayment.data.payment as Record<string, unknown>).id}/correct`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "cancel-overpaid-first", expectedRevision: (firstRepayment.data.payment as Record<string, unknown>).revision, reason: "Pembayaran pertama salah catat" }),
    });
    expect(cancelledFirst.response.status).toBe(200);
    expect(cancelledFirst.data.invoice).toMatchObject({ status: "PAID", paidAmount: 100_000, overpaidAmount: 10_000 });
    expect((cancelledFirst.data.ledgerChanges as Array<Record<string, unknown>>)[0].transaction).toMatchObject({ amount: 100_000, invoiceRevenueAmount: 90_000, invoiceOverpaidAmount: 10_000 });

    const taxableDraft = await send("/api/jornal/invoicing/invoices", {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "draft-taxable-overpayment", customerId: reminderCustomerId, issueDate: today, dueDate: nextWeek, taxRateBps: 1_000, items: [{ description: "Jasa kena pajak", quantityScaled: 1_000, unitLabel: "pcs", unitPrice: 100_000, sortOrder: 0 }] }),
    });
    expect(taxableDraft.response.status).toBe(201);
    const taxableInvoice = taxableDraft.data.invoice as Record<string, unknown>;
    expect(taxableInvoice).toMatchObject({ grandTotal: 110_000, taxAmount: 10_000 });
    const taxableIssued = await send(`/api/jornal/invoicing/invoices/${taxableInvoice.id}/issue`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "issue-taxable-overpayment", expectedRevision: taxableInvoice.revision }),
    });
    expect(taxableIssued.response.status).toBe(200);
    const taxablePaid = await send(`/api/jornal/invoicing/invoices/${taxableInvoice.id}/mark-paid`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "pay-taxable-overpayment", expectedRevision: (taxableIssued.data.invoice as Record<string, unknown>).revision, transactionId: "taxable-overpayment-cash", paidOn: today, amount: 110_000 }),
    });
    expect(taxablePaid.response.status).toBe(200);
    const taxableOverpaid = await send(`/api/jornal/invoicing/invoices/${taxableInvoice.id}/set-paid-amount`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "adjust-taxable-overpayment", expectedRevision: (taxablePaid.data.invoice as Record<string, unknown>).revision, paidAmount: 120_000, reason: "Kelebihan transfer pelanggan" }),
    });
    expect(taxableOverpaid.response.status).toBe(200);
    expect(taxableOverpaid.data.invoice).toMatchObject({ status: "PAID", paidAmount: 120_000, overpaidAmount: 10_000 });
    expect((taxableOverpaid.data.ledgerChanges as Array<Record<string, unknown>>)[0].transaction).toMatchObject({ amount: 120_000, invoiceRevenueAmount: 100_000, invoiceTaxAmount: 10_000, invoiceOverpaidAmount: 10_000 });
    const taxableExact = await send(`/api/jornal/invoicing/invoices/${taxableInvoice.id}/set-paid-amount`, {
      method: "POST", headers: headers(owner.token),
      body: JSON.stringify({ ...base, commandKey: "adjust-taxable-exact", expectedRevision: (taxableOverpaid.data.invoice as Record<string, unknown>).revision, paidAmount: 110_000, reason: "Kelebihan transfer dibatalkan" }),
    });
    expect(taxableExact.response.status).toBe(200);
    expect(taxableExact.data.invoice).toMatchObject({ status: "PAID", paidAmount: 110_000, overpaidAmount: 0 });
    expect((taxableExact.data.ledgerChanges as Array<Record<string, unknown>>)[0].transaction).toMatchObject({ amount: 110_000, invoiceRevenueAmount: 100_000, invoiceTaxAmount: 10_000, invoiceOverpaidAmount: 0 });
  },
);
