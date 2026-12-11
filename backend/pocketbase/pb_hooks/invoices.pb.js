// Invoice collections are closed to raw writes. Every mutation goes through
// these scoped, revision-checked, idempotent command endpoints.

routerAdd("POST", "/api/jornal/invoicing/customers", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`)
  const body = h.jsonBody(event)
  const { tenantId, companyId, epoch } = h.requestScope(event, body, true)
  const commandKey = h.requireCommand(body)
  const hash = h.commandHash("CREATE_CUSTOMER", body)
  let response; let status = 201
  $app.runInTransaction((tx) => {
    const replay = h.replayCommand(tx, tenantId, companyId, epoch, commandKey, "CREATE_CUSTOMER", hash)
    if (replay) { response = replay.body; status = replay.status; return }
    const input = h.customerInput(body)
    const npwpDocument = input.pkp_status ? h.customerDocumentInput(body.npwpDocument) : null
    if (input.normalized_email && tx.findRecordsByFilter("invoice_customers", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && normalized_email = {:email}", "", 1, 0, { tenant: tenantId, company: companyId, epoch, email: input.normalized_email }).length) throw new ApiError(409, "Email pelanggan sudah digunakan pada company ini")
    const warnings = []; const samePhone = input.normalized_phone ? tx.findRecordsByFilter("invoice_customers", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && normalized_phone = {:phone} && status = 'ACTIVE'", "", 3, 0, { tenant: tenantId, company: companyId, epoch, phone: input.normalized_phone }) : []; const sameName = tx.findRecordsByFilter("invoice_customers", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && name = {:name} && status = 'ACTIVE'", "", 3, 0, { tenant: tenantId, company: companyId, epoch, name: input.name }); if (samePhone.length) warnings.push("Telepon sama dengan pelanggan aktif lain"); if (sameName.length) warnings.push("Nama sama dengan pelanggan aktif lain")
    const record = new Record(tx.findCollectionByNameOrId("invoice_customers"), { tenant_id: tenantId, company_id: companyId, data_epoch: epoch, ...input, npwp_document: npwpDocument, status: "ACTIVE", revision: 1 })
    tx.save(record); response = { customer: h.customerResponse(record), warnings }
    h.audit(tx, tenantId, companyId, epoch, tenantId, "customer-created", "customer", record.id, commandKey, "", null, response.customer)
    h.saveCommand(tx, tenantId, companyId, epoch, commandKey, "CREATE_CUSTOMER", hash, status, response)
  })
  return event.json(status, response)
}, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/customers", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const query = event.requestInfo().query || {}
  const { tenantId, companyId, epoch } = h.requestScope(event, query, false)
  const page = Math.max(1, Number(query.page || 1)); const perPage = Math.max(1, Math.min(100, Number(query.perPage || 25)))
  const status = ["ACTIVE", "ARCHIVED"].includes(String(query.status)) ? String(query.status) : "ACTIVE"
  let filter = "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && status = {:status}"
  const params = { tenant: tenantId, company: companyId, epoch, status }
  const needle = String(query.search || "").trim().toLowerCase()
  // PocketBase filters accept field comparisons, not SQL LOWER() calls.
  // The ~ operator already matches text without regard to letter case.
  if (needle) {
    const phoneNeedle = h.normalizePhone(needle)
    filter += " && (name ~ {:needle} || normalized_email ~ {:needle} || city ~ {:needle}"
    if (phoneNeedle) { filter += " || normalized_phone ~ {:phoneNeedle}"; params.phoneNeedle = phoneNeedle }
    filter += ")"
    params.needle = needle
  }
  const all = h.findAllRecords($app, "invoice_customers", filter, "name,id", params)
  const items = all.slice((page - 1) * perPage, page * perPage).map((record) => {
    const customer = h.customerResponse(record)
    const invoices = h.findAllRecords($app, "invoices", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && customer_id = {:customer} && deleted_at = ''", "-issue_date", { tenant: tenantId, company: companyId, epoch, customer: record.id })
    return { ...customer, activeInvoiceCount: invoices.filter((item) => item.getString("status") === "UNPAID").length, unpaidTotal: invoices.filter((item) => item.getString("status") === "UNPAID").reduce((sum, item) => sum + item.getInt("grand_total") - item.getInt("paid_amount"), 0) }
  })
  return event.json(200, { items, page, perPage, totalItems: all.length, totalPages: Math.max(1, Math.ceil(all.length / perPage)) })
}, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/customers/{id}", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const query = event.requestInfo().query || {}
  const scope = h.requestScope(event, query, false); const customer = h.ownedRecord($app, "invoice_customers", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Pelanggan")
  const invoices = h.findAllRecords($app, "invoices", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && customer_id = {:customer} && deleted_at = ''", "-issue_date", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch, customer: customer.id })
  return event.json(200, { customer: h.customerResponse(customer), invoices: invoices.map(h.invoiceResponse), summary: { invoiceCount: invoices.length, paidTotal: invoices.reduce((sum, item) => sum + item.getInt("paid_amount"), 0), unpaidTotal: invoices.filter((item) => item.getString("status") === "UNPAID").reduce((sum, item) => sum + item.getInt("grand_total") - item.getInt("paid_amount"), 0) } })
}, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/customers/{id}/npwp-document", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const query = event.requestInfo().query || {}
  const scope = h.requestScope(event, query, false)
  const customer = h.ownedRecord($app, "invoice_customers", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Pelanggan")
  const document = h.json(customer, "npwp_document", null)
  if (!document || !document.contentBase64) throw new ApiError(404, "Dokumen NPWP tidak ditemukan")
  return event.json(200, { filename: document.filename, mimeType: document.mimeType, contentBase64: document.contentBase64 })
}, $apis.requireAuth())

routerAdd("PATCH", "/api/jornal/invoicing/customers/{id}", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const hash = h.commandHash("UPDATE_CUSTOMER", body); let response
  $app.runInTransaction((tx) => {
    const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "UPDATE_CUSTOMER", hash); if (replay) { response = replay.body; return }
    const record = h.ownedRecord(tx, "invoice_customers", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Pelanggan")
    if (record.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Pelanggan telah berubah")
    const before = h.customerResponse(record); const input = h.customerInput(body)
    const npwpDocument = input.pkp_status ? (body.npwpDocument ? h.customerDocumentInput(body.npwpDocument) : h.json(record, "npwp_document", null)) : null
    if (input.pkp_status && !npwpDocument) throw new ApiError(400, "Dokumen NPWP wajib diunggah")
    if (input.normalized_email) { const duplicate = tx.findRecordsByFilter("invoice_customers", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && normalized_email = {:email} && id != {:id}", "", 1, 0, { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch, email: input.normalized_email, id: record.id }); if (duplicate.length) throw new ApiError(409, "Email pelanggan sudah digunakan pada company ini") }
    Object.entries(input).forEach(([name, value]) => record.set(name, value)); record.set("npwp_document", npwpDocument); record.set("revision", record.getInt("revision") + 1); tx.save(record); response = { customer: h.customerResponse(record) }
    h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "customer-updated", "customer", record.id, key, String(body.reason || ""), before, response.customer); h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "UPDATE_CUSTOMER", hash, 200, response)
  }); return event.json(200, response)
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/customers/{id}/archive", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const hash = h.commandHash("ARCHIVE_CUSTOMER", body); let response
  $app.runInTransaction((tx) => { const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "ARCHIVE_CUSTOMER", hash); if (replay) { response = replay.body; return }; const record = h.ownedRecord(tx, "invoice_customers", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Pelanggan"); if (record.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Pelanggan telah berubah"); record.set("status", "ARCHIVED"); record.set("revision", record.getInt("revision") + 1); tx.save(record); response = { customer: h.customerResponse(record) }; h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "customer-archived", "customer", record.id, key, String(body.reason || ""), null, response.customer); h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "ARCHIVE_CUSTOMER", hash, 200, response) }); return event.json(200, response)
}, $apis.requireAuth())
routerAdd("POST", "/api/jornal/invoicing/customers/{id}/restore", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const hash = h.commandHash("RESTORE_CUSTOMER", body); let response
  $app.runInTransaction((tx) => { const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "RESTORE_CUSTOMER", hash); if (replay) { response = replay.body; return }; const record = h.ownedRecord(tx, "invoice_customers", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Pelanggan"); if (record.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Pelanggan telah berubah"); record.set("status", "ACTIVE"); record.set("revision", record.getInt("revision") + 1); tx.save(record); response = { customer: h.customerResponse(record) }; h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "customer-restored", "customer", record.id, key, String(body.reason || ""), null, response.customer); h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "RESTORE_CUSTOMER", hash, 200, response) }); return event.json(200, response)
}, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/settings", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const query = event.requestInfo().query || {}; const scope = h.requestScope(event, query, false); const company = h.ownedCompany($app, scope.tenantId, scope.companyId, scope.epoch, false); let settings
  $app.runInTransaction((tx) => { settings = h.ensureSettings(tx, scope.tenantId, scope.companyId, scope.epoch, company.getString("name")) })
  const units = h.findAllRecords($app, "invoice_units", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch}", "sort_order,label", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch })
  return event.json(200, { settings: h.settingsResponse(settings), units: units.map(h.unitResponse) })
}, $apis.requireAuth())

routerAdd("PUT", "/api/jornal/invoicing/settings", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const hash = h.commandHash("UPDATE_SETTINGS", body); let response
  $app.runInTransaction((tx) => { const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "UPDATE_SETTINGS", hash); if (replay) { response = replay.body; return }; const company = h.ownedCompany(tx, scope.tenantId, scope.companyId, scope.epoch, true); const record = h.ensureSettings(tx, scope.tenantId, scope.companyId, scope.epoch, company.getString("name")); if (record.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Pengaturan invoice telah berubah")
    const email = h.requireText(body.senderEmail, "Email", 255, false); if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "Format email tidak valid"); const instructions = h.paymentInstructionsInput(Array.isArray(body.paymentInstructions) ? body.paymentInstructions : []); instructions.forEach((instruction) => { if (!instruction.accountId) return; try { tx.findFirstRecordByFilter("jornal_records", "business_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && entity = 'accounts' && app_id = {:id} && deleted_at = ''", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch, id: instruction.accountId }) } catch { throw new ApiError(400, "Rekening pembayaran tidak berada pada company ini") } })
    const numberingStart = Number(body.numberingStart || 1); if (!Number.isSafeInteger(numberingStart) || numberingStart < (record.getInt("numbering_start") || 1) || numberingStart > 999_999_999) throw new ApiError(400, "Nomor awal hanya boleh dinaikkan")
    const defaultUnitId = String(body.defaultUnitId || ""); if (defaultUnitId) { const unit = h.ownedRecord(tx, "invoice_units", defaultUnitId, scope.tenantId, scope.companyId, scope.epoch, "Satuan default"); if (unit.getString("status") !== "ACTIVE") throw new ApiError(400, "Satuan default sudah diarsipkan") }; const defaultAccountId = String(body.defaultAccountId || ""); if (defaultAccountId) { try { tx.findFirstRecordByFilter("jornal_records", "business_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && entity = 'accounts' && app_id = {:id} && deleted_at = ''", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch, id: defaultAccountId }) } catch { throw new ApiError(400, "Rekening default tidak berada pada company ini") } }
    let sequence; try { sequence = tx.findFirstRecordByFilter("invoice_sequences", "tenant_id = {:tenant} && company_id = {:company}", { tenant: scope.tenantId, company: scope.companyId }) } catch { sequence = null }; if (sequence && numberingStart > sequence.getInt("next_value")) { sequence.set("next_value", numberingStart); tx.save(sequence) } else if (sequence && numberingStart < sequence.getInt("next_value") && numberingStart !== (record.getInt("numbering_start") || 1)) throw new ApiError(400, "Nomor awal tidak boleh lebih kecil dari nomor berikutnya")
    const reminderEnabled = body.reminderEnabled !== false; const reminderTimezone = h.requireText(body.reminderTimezone || "Asia/Jakarta", "Timezone", 60, true); const reminderHour = Math.max(0, Math.min(23, Number(body.reminderHour || 0))); const reminderRepeatDays = Math.max(1, Math.min(365, Number(body.reminderRepeatDays || 7))); const scheduleChanged = record.getBool("reminder_enabled") !== reminderEnabled || record.getString("reminder_timezone") !== reminderTimezone || record.getInt("reminder_hour") !== reminderHour || record.getInt("reminder_repeat_days") !== reminderRepeatDays
    record.set("sender_name", h.requireText(body.senderName || company.getString("name"), "Nama pengirim", 255, true)); record.set("sender_phone", h.requireText(body.senderPhone, "Telepon", 50, false)); record.set("sender_email", email); record.set("default_due_days", Math.max(0, Math.min(365, Number(body.defaultDueDays || 0)))); record.set("numbering_prefix", h.requireText(body.numberingPrefix, "Prefix", 20, false)); record.set("numbering_padding", Math.max(3, Math.min(12, Number(body.numberingPadding || 3)))); record.set("numbering_start", numberingStart); record.set("payment_instructions", instructions); record.set("default_unit_id", defaultUnitId); record.set("default_account_id", defaultAccountId); record.set("reminder_enabled", reminderEnabled); record.set("reminder_timezone", reminderTimezone); record.set("reminder_hour", reminderHour); record.set("reminder_repeat_days", reminderRepeatDays); if (scheduleChanged) record.set("schedule_version", record.getInt("schedule_version") + 1); record.set("revision", record.getInt("revision") + 1); tx.save(record); if (scheduleChanged) { const reminders = tx.findRecordsByFilter("invoice_reminders", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && status != 'RESOLVED'", "", 0, 0, { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch }); reminders.forEach((reminder) => { reminder.set("status", "RESOLVED"); reminder.set("resolved_at", new Date().toISOString()); tx.save(reminder) }) }; response = { settings: h.settingsResponse(record) }; h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "invoice-settings-updated", "settings", record.id, key, "", null, response.settings); h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "UPDATE_SETTINGS", hash, 200, response)
  }); return event.json(200, response)
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/units", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const hash = h.commandHash("CREATE_UNIT", body); let response
  $app.runInTransaction((tx) => { const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "CREATE_UNIT", hash); if (replay) { response = replay.body; return }; const label = h.requireText(body.label, "Satuan", 20, true); const normalized = h.normalize(label); if (tx.findRecordsByFilter("invoice_units", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && normalized_label = {:label} && status = 'ACTIVE'", "", 1, 0, { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch, label: normalized }).length) throw new ApiError(409, "Satuan aktif dengan nama ini sudah ada"); const record = new Record(tx.findCollectionByNameOrId("invoice_units"), { tenant_id: scope.tenantId, company_id: scope.companyId, data_epoch: scope.epoch, label, normalized_label: normalized, status: "ACTIVE", sort_order: Number(body.sortOrder || 99), revision: 1 }); tx.save(record); response = { unit: h.unitResponse(record) }; h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "invoice-unit-created", "unit", record.id, key, "", null, response.unit); h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "CREATE_UNIT", hash, 201, response) }); return event.json(201, response)
}, $apis.requireAuth())

routerAdd("PATCH", "/api/jornal/invoicing/units/{id}", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const hash = h.commandHash("UPDATE_UNIT", body); let response
  $app.runInTransaction((tx) => { const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "UPDATE_UNIT", hash); if (replay) { response = replay.body; return }; const record = h.ownedRecord(tx, "invoice_units", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Satuan"); if (record.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Satuan telah berubah"); if (body.label !== undefined) { const label = h.requireText(body.label, "Satuan", 20, true); record.set("label", label); record.set("normalized_label", h.normalize(label)) }; if (body.status !== undefined) { if (!["ACTIVE", "ARCHIVED"].includes(String(body.status))) throw new ApiError(400, "Status satuan tidak valid"); record.set("status", String(body.status)) }; record.set("revision", record.getInt("revision") + 1); tx.save(record); response = { unit: h.unitResponse(record) }; h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "invoice-unit-updated", "unit", record.id, key, "", null, response.unit); h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "UPDATE_UNIT", hash, 200, response) }); return event.json(200, response)
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/invoices", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`)
  const body = h.jsonBody(event)
  const { tenantId, companyId, epoch } = h.requestScope(event, body, true)
  const commandKey = h.requireCommand(body)
  const hash = h.commandHash("CREATE_DRAFT", body)
  let response; let status = 201
  $app.runInTransaction((tx) => {
    const replay = h.replayCommand(tx, tenantId, companyId, epoch, commandKey, "CREATE_DRAFT", hash)
    if (replay) { response = replay.body; status = replay.status; return }
    const input = h.invoiceInput(body)
    const customer = h.ownedRecord(tx, "invoice_customers", input.customerId, tenantId, companyId, epoch, "Pelanggan")
    if (customer.getString("status") !== "ACTIVE") throw new ApiError(409, "Pelanggan diarsipkan")
    const record = new Record(tx.findCollectionByNameOrId("invoices"), { tenant_id: tenantId, company_id: companyId, data_epoch: epoch, ...h.invoiceDraftData(input), status: "DRAFT", template_version: "dropify-order-v1", payment_cycle: 1, revision: 1 })
    tx.save(record); response = { invoice: h.invoiceResponse(record) }
    h.audit(tx, tenantId, companyId, epoch, tenantId, "invoice-draft-created", "invoice", record.id, commandKey, "", null, response.invoice)
    h.saveCommand(tx, tenantId, companyId, epoch, commandKey, "CREATE_DRAFT", hash, status, response)
  })
  return event.json(status, response)
}, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/invoices", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const query = event.requestInfo().query || {}; const scope = h.requestScope(event, query, false)
  const page = Math.max(1, Number(query.page || 1)); const perPage = Math.max(1, Math.min(100, Number(query.perPage || 25))); const allowed = ["DRAFT", "UNPAID", "PAID", "VOID"]
  let filter = "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && deleted_at = ''"; const params = { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch }
  if (allowed.includes(String(query.status))) { filter += " && status = {:status}"; params.status = String(query.status) }
  if (String(query.expenseLinkable) === "true") filter += " && status != 'DRAFT' && status != 'VOID'"
  if (query.customerId) { filter += " && customer_id = {:customer}"; params.customer = String(query.customerId) }
  const all = h.findAllRecords($app, "invoices", filter, "-issue_date,-created", params)
  const customers = h.findAllRecords($app, "invoice_customers", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch}", "", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch })
  const customerById = new Map(customers.map((record) => [record.id, h.customerResponse(record)]))
  const search = h.normalize(query.search)
  const phoneSearch = h.normalizePhone(query.search)
  const customerFields = ["name", "email", "phone", "addressLine1", "addressLine2", "district", "city", "province", "postalCode"]
  const matchesCustomer = (customer) => customer && (customerFields.some((field) => h.normalize(customer[field]).includes(search)) || (phoneSearch && h.normalizePhone(customer.phone).includes(phoneSearch)))
  const filtered = search ? all.filter((record) => {
    const snapshot = h.json(record, "customer_snapshot", null)
    return h.normalize(record.getString("invoice_number")).includes(search)
      || h.normalize(h.invoiceNumberForDisplay(record)).includes(search)
      || matchesCustomer(snapshot)
      || matchesCustomer(customerById.get(record.getString("customer_id")))
  }) : all
  const items = filtered.slice((page - 1) * perPage, page * perPage).map((record) => {
    const invoice = h.invoiceResponse(record)
    if (!invoice.customerSnapshot) invoice.customerSnapshot = customerById.get(invoice.customerId) || null
    return invoice
  })
  return event.json(200, { items, page, perPage, totalItems: filtered.length, totalPages: Math.max(1, Math.ceil(filtered.length / perPage)) })
}, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/products", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const query = event.requestInfo().query || {}; const scope = h.requestScope(event, query, false)
  const needle = h.normalize(query.search); const limit = Math.max(1, Math.min(50, Number(query.limit || 20)))
  if (!needle) return event.json(200, { items: [] })
  const invoices = h.findAllRecords($app, "invoices", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && status != 'DRAFT' && deleted_at = ''", "-updated,-created", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch })
  const seen = new Set(); const items = []
  for (const invoice of invoices) {
    const lastUsedAt = invoice.getString("updated") || invoice.getString("issued_at")
    for (const item of h.json(invoice, "items", [])) {
      const description = String(item && item.description || "").trim(); const normalized = h.normalize(description)
      const productKey = String(item && item.productKey || normalized).trim()
      if (!description || !productKey || seen.has(productKey)) continue
      seen.add(productKey)
      if (!normalized.includes(needle)) continue
      items.push({ productKey, description, unitId: item.unitId ? String(item.unitId) : null, unitLabel: String(item.unitLabel || ""), unitPrice: Number(item.unitPrice || 0), lastUsedAt })
    }
  }
  items.sort((a, b) => Number(h.normalize(b.description).startsWith(needle)) - Number(h.normalize(a.description).startsWith(needle)) || b.lastUsedAt.localeCompare(a.lastUsedAt) || a.description.localeCompare(b.description))
  return event.json(200, { items: items.slice(0, limit) })
}, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/invoices/{id}", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const query = event.requestInfo().query || {}; const scope = h.requestScope(event, query, false); const invoice = h.ownedRecord($app, "invoices", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Invoice")
  const payments = h.findAllRecords($app, "invoice_payments", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && invoice_id = {:invoice} && status = 'ACTIVE'", "paid_on,created", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch, invoice: invoice.id }).map(h.paymentResponse)
  return event.json(200, { invoice: h.invoiceResponseWithContactFallback($app, invoice), payments, payment: payments[0] || null })
}, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/invoices/{id}/payment-candidates", (event) => { const h = require(`${__hooks}/invoice_helpers.js`); const query = event.requestInfo().query || {}; const scope = h.requestScope(event, query, false); const invoice = h.ownedRecord($app, "invoices", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Invoice"); if (invoice.getString("status") !== "UNPAID") return event.json(200, { items: [] }); const rows = h.findAllRecords($app, "jornal_records", "business_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && entity = 'transactions' && deleted_at = ''", "-updated", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch }); const items = rows.map((record) => ({ record, value: h.json(record, "payload", {}) })).filter(({ value }) => value.direction === "MONEY_IN" && value.classification === "REVENUE" && Number(value.amount) > 0 && Number(value.amount) <= invoice.getInt("grand_total") - invoice.getInt("paid_amount") && !value.invoiceId && !value.taxSettlementId && !value.receivableTransactionId && !value.transferAccountId && String(value.transactionDate || "") >= invoice.getString("issue_date") && String(value.transactionDate || "") <= new Date().toISOString().slice(0, 10)).slice(0, 50).map(({ record, value }) => ({ transaction: value, revision: record.getInt("revision") })); return event.json(200, { items }) }, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/invoices/{id}/document", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const query = event.requestInfo().query || {}; const scope = h.requestScope(event, query, false); const invoice = h.ownedRecord($app, "invoices", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Invoice")
  if (invoice.getString("deleted_at")) throw new ApiError(404, "Invoice tidak ditemukan")
  const result = h.invoiceResponseWithContactFallback($app, invoice); return event.json(200, { documentVersion: invoice.getString("template_version"), contentHash: $security.sha256(h.stableStringify({ stored: invoice.getString("content_hash"), sender: result.senderSnapshot })), invoice: result })
}, $apis.requireAuth())

routerAdd("PATCH", "/api/jornal/invoicing/invoices/{id}", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const action = "UPDATE_INVOICE"; const hash = h.commandHash(action, body); let response
  $app.runInTransaction((tx) => {
    const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, action, hash); if (replay) { response = replay.body; return }
    const invoice = h.ownedRecord(tx, "invoices", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Invoice")
    const currentStatus = invoice.getString("status")
    if (!["DRAFT", "UNPAID"].includes(currentStatus) || invoice.getString("deleted_at")) throw new ApiError(409, "Hanya draft atau invoice belum dibayar yang dapat direvisi")
    if (invoice.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Invoice telah berubah")
    if (invoice.getInt("paid_amount") > 0) throw new ApiError(409, "Koreksi pembayaran sebelum merevisi invoice")
    const input = h.invoiceInput(body)
    const customer = h.ownedRecord(tx, "invoice_customers", input.customerId, scope.tenantId, scope.companyId, scope.epoch, "Pelanggan")
    if (customer.getString("status") !== "ACTIVE") throw new ApiError(409, "Pelanggan diarsipkan")
    const before = h.invoiceResponse(invoice)
    Object.entries(h.invoiceDraftData(input)).forEach(([name, value]) => invoice.set(name, value))
    let auditAction = "invoice-draft-updated"
    if (currentStatus === "UNPAID") {
      const company = h.ownedCompany(tx, scope.tenantId, scope.companyId, scope.epoch, true)
      const settings = h.ensureSettings(tx, scope.tenantId, scope.companyId, scope.epoch, company.getString("name"))
      const number = invoice.getString("invoice_number")
      const paymentInstructions = h.activePaymentInstructions(tx, settings, scope.tenantId, scope.companyId, scope.epoch)
      invoice.set("customer_snapshot", h.customerResponse(customer))
      invoice.set("sender_snapshot", { name: settings.getString("sender_name"), phone: settings.getString("sender_phone") || null, email: settings.getString("sender_email") || null, logoAssetId: company.getString("logo_asset_id") || null })
      invoice.set("payment_instructions_snapshot", paymentInstructions)
      invoice.set("content_hash", $security.sha256(h.stableStringify({ number, customer: h.customerResponse(customer), items: input.items, total: input.grandTotal, paymentInstructions })))
      const reminders = tx.findRecordsByFilter("invoice_reminders", "invoice_id = {:invoice} && status != 'RESOLVED'", "", 0, 0, { invoice: invoice.id })
      reminders.forEach((record) => { record.set("status", "RESOLVED"); record.set("resolved_at", new Date().toISOString()); tx.save(record) })
      auditAction = "invoice-revised"
    }
    invoice.set("revision", invoice.getInt("revision") + 1); tx.save(invoice)
    response = { invoice: h.invoiceResponse(invoice) }
    h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, auditAction, "invoice", invoice.id, key, "", before, response.invoice)
    h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, action, hash, 200, response)
  }); return event.json(200, response)
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/invoices/{id}/delete-draft", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const hash = h.commandHash("DELETE_DRAFT", body); let response
  $app.runInTransaction((tx) => { const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "DELETE_DRAFT", hash); if (replay) { response = replay.body; return }; const invoice = h.ownedRecord(tx, "invoices", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Invoice"); if (invoice.getString("status") !== "DRAFT") throw new ApiError(409, "Hanya draft yang dapat dihapus"); if (invoice.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Draft invoice telah berubah"); invoice.set("deleted_at", new Date().toISOString()); invoice.set("revision", invoice.getInt("revision") + 1); tx.save(invoice); response = { invoice: h.invoiceResponse(invoice) }; h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "invoice-draft-deleted", "invoice", invoice.id, key, String(body.reason || ""), null, response.invoice); h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "DELETE_DRAFT", hash, 200, response) }); return event.json(200, response)
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/invoices/{id}/duplicate", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const hash = h.commandHash("DUPLICATE_INVOICE", body); let response; let status = 201
  $app.runInTransaction((tx) => { const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "DUPLICATE_INVOICE", hash); if (replay) { response = replay.body; status = replay.status; return }; const source = h.ownedRecord(tx, "invoices", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Invoice"); const record = new Record(tx.findCollectionByNameOrId("invoices"), { tenant_id: scope.tenantId, company_id: scope.companyId, data_epoch: scope.epoch, customer_id: source.getString("customer_id"), status: "DRAFT", issue_date: String(body.issueDate || new Date().toISOString().slice(0, 10)), due_date: String(body.dueDate || source.getString("due_date")), timezone: source.getString("timezone"), items: h.json(source, "items", []), audit_included: source.getBool("audit_included"), shipping_method: source.getString("shipping_method"), subtotal: source.getInt("subtotal"), discount_amount: source.getInt("discount_amount"), shipping_amount: source.getInt("shipping_amount"), tax_rate_bps: source.getInt("tax_rate_bps"), tax_amount: source.getInt("tax_amount"), grand_total: source.getInt("grand_total"), currency: "IDR", template_version: source.getString("template_version"), payment_cycle: 1, replaced_invoice_id: source.id, revision: 1 }); tx.save(record); response = { invoice: h.invoiceResponse(record) }; h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "invoice-duplicated", "invoice", record.id, key, "", null, response.invoice); h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "DUPLICATE_INVOICE", hash, status, response) }); return event.json(status, response)
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/invoices/{id}/void", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const hash = h.commandHash("VOID_INVOICE", body); let response
  $app.runInTransaction((tx) => { const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "VOID_INVOICE", hash); if (replay) { response = replay.body; return }; const invoice = h.ownedRecord(tx, "invoices", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Invoice"); if (invoice.getString("status") !== "UNPAID") throw new ApiError(409, "Hanya invoice belum dibayar yang dapat dibatalkan"); if (invoice.getInt("paid_amount") > 0) throw new ApiError(409, "Koreksi pembayaran sebelum membatalkan invoice"); if (invoice.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Invoice telah berubah"); const reason = h.requireText(body.reason, "Alasan pembatalan", 500, true); invoice.set("status", "VOID"); invoice.set("void_reason", reason); invoice.set("revision", invoice.getInt("revision") + 1); tx.save(invoice); const reminders = tx.findRecordsByFilter("invoice_reminders", "invoice_id = {:invoice} && status != 'RESOLVED'", "", 0, 0, { invoice: invoice.id }); reminders.forEach((record) => { record.set("status", "RESOLVED"); record.set("resolved_at", new Date().toISOString()); tx.save(record) }); response = { invoice: h.invoiceResponse(invoice) }; h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "invoice-voided", "invoice", invoice.id, key, reason, null, response.invoice); h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "VOID_INVOICE", hash, 200, response) }); return event.json(200, response)
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/invoices/{id}/issue", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`)
  const body = h.jsonBody(event)
  const { tenantId, companyId, epoch } = h.requestScope(event, body, true)
  const id = event.request.pathValue("id")
  const commandKey = h.requireCommand(body)
  const hash = h.commandHash("ISSUE_INVOICE", body)
  let response; let status = 200
  $app.runInTransaction((tx) => {
    const replay = h.replayCommand(tx, tenantId, companyId, epoch, commandKey, "ISSUE_INVOICE", hash)
    if (replay) { response = replay.body; status = replay.status; return }
    const invoice = h.ownedRecord(tx, "invoices", id, tenantId, companyId, epoch, "Invoice")
    if (invoice.getString("status") !== "DRAFT") throw new ApiError(409, "Hanya draft yang dapat diterbitkan")
    if (invoice.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Draft invoice telah berubah")
    const customer = h.ownedRecord(tx, "invoice_customers", invoice.getString("customer_id"), tenantId, companyId, epoch, "Pelanggan"); if (customer.getString("status") !== "ACTIVE") throw new ApiError(409, "Pelanggan diarsipkan; pulihkan sebelum menerbitkan invoice")
    const company = h.ownedCompany(tx, tenantId, companyId, epoch, true)
    const settings = h.ensureSettings(tx, tenantId, companyId, epoch, company.getString("name"))
    let sequence
    try { sequence = tx.findFirstRecordByFilter("invoice_sequences", "tenant_id = {:tenant} && company_id = {:company}", { tenant: tenantId, company: companyId }) }
    catch { sequence = new Record(tx.findCollectionByNameOrId("invoice_sequences"), { tenant_id: tenantId, company_id: companyId, next_value: settings.getInt("numbering_start") || 1 }) }
    const value = sequence.getInt("next_value") || settings.getInt("numbering_start") || 1
    sequence.set("next_value", value + 1); tx.save(sequence)
    const [issueYear, issueMonth] = invoice.getString("issue_date").split("-")
    const sequenceNumber = `${settings.getString("numbering_prefix")}${String(value).padStart(settings.getInt("numbering_padding") || 3, "0")}`
    const number = `${issueYear}/${issueMonth}/INV/${sequenceNumber}`
    invoice.set("status", "UNPAID"); invoice.set("sequence", value); invoice.set("invoice_number", number)
    invoice.set("customer_snapshot", h.customerResponse(customer))
    invoice.set("sender_snapshot", { name: settings.getString("sender_name"), phone: settings.getString("sender_phone") || null, email: settings.getString("sender_email") || null, logoAssetId: company.getString("logo_asset_id") || null })
    const paymentInstructions = h.activePaymentInstructions(tx, settings, tenantId, companyId, epoch)
    invoice.set("payment_instructions_snapshot", paymentInstructions)
    const issuedItems = h.json(invoice, "items", []).map((item) => ({ ...item, productKey: String(item.productKey || h.normalize(item.description)) }))
    invoice.set("items", issuedItems)
    invoice.set("content_hash", $security.sha256(h.stableStringify({ number, customer: h.customerResponse(customer), items: issuedItems, total: invoice.getInt("grand_total"), paymentInstructions })))
    invoice.set("issued_at", new Date().toISOString()); invoice.set("revision", invoice.getInt("revision") + 1); tx.save(invoice)
    response = { invoice: h.invoiceResponse(invoice) }
    h.audit(tx, tenantId, companyId, epoch, tenantId, "invoice-issued", "invoice", invoice.id, commandKey, "", null, response.invoice)
    h.saveCommand(tx, tenantId, companyId, epoch, commandKey, "ISSUE_INVOICE", hash, status, response)
  })
  return event.json(status, response)
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/invoices/{id}/mark-paid", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`)
  const body = h.jsonBody(event)
  const { tenantId, companyId, epoch } = h.requestScope(event, body, true)
  const id = event.request.pathValue("id")
  const commandKey = h.requireCommand(body)
  const hash = h.commandHash("MARK_PAID", body)
  let response; let status = 200
  $app.runInTransaction((tx) => {
    const replay = h.replayCommand(tx, tenantId, companyId, epoch, commandKey, "MARK_PAID", hash)
    if (replay) { response = replay.body; status = replay.status; return }
    const invoice = h.ownedRecord(tx, "invoices", id, tenantId, companyId, epoch, "Invoice")
    if (invoice.getString("status") !== "UNPAID") throw new ApiError(409, invoice.getString("status") === "PAID" ? "Invoice sudah lunas" : "Invoice tidak dapat dilunasi")
    if (invoice.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Invoice telah berubah")
    const paidOn = body.paidOn ? h.isoDate(body.paidOn, "Tanggal pembayaran") : ""
    const transactionId = String(body.transactionId || "")
    if (!transactionId || transactionId.length > 100) throw new ApiError(400, "transactionId wajib diisi")
    const mode = String(body.mode || "CREATE"); if (!["CREATE", "LINK_EXISTING"].includes(mode)) throw new ApiError(400, "Mode pembayaran tidak valid")
    if (mode === "CREATE" && (!paidOn || paidOn < invoice.getString("issue_date") || paidOn > new Date().toISOString().slice(0, 10))) throw new ApiError(400, "Tanggal pembayaran harus berada antara tanggal invoice dan hari ini")
    const customer = h.ownedRecord(tx, "invoice_customers", invoice.getString("customer_id"), tenantId, companyId, epoch, "Pelanggan")
    const alreadyPaid = invoice.getInt("paid_amount"); const remaining = invoice.getInt("grand_total") - alreadyPaid
    let linkedLedgerRecord = null
    if (mode === "LINK_EXISTING") {
      try { linkedLedgerRecord = tx.findFirstRecordByFilter("jornal_records", "business_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && entity = 'transactions' && app_id = {:id}", { tenant: tenantId, company: companyId, epoch, id: transactionId }) } catch { throw new ApiError(404, "Transaksi pemasukan tidak ditemukan") }
    }
    const amount = h.int(body.amount === undefined ? linkedLedgerRecord ? h.json(linkedLedgerRecord, "payload", {}).amount : remaining : body.amount, "Nominal pembayaran", 1, remaining)
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > remaining) throw new ApiError(400, "Nominal pembayaran harus lebih dari nol dan tidak melebihi sisa tagihan")
    const now = new Date().toISOString(); let ledgerRecord; let ledgerTransaction; let originalLedgerSnapshot = null
    const taxBefore = h.invoiceRecordedTax(tx, invoice)
    const taxAfter = h.proportionalAmount(alreadyPaid + amount, invoice.getInt("tax_amount"), invoice.getInt("grand_total"))
    const invoiceTaxAmount = taxAfter - taxBefore
    const invoiceMetadata = { invoiceId: invoice.id, invoiceNumber: invoice.getString("invoice_number"), customerId: customer.id, invoiceRevenueAmount: amount - invoiceTaxAmount, invoiceTaxAmount }
    if (mode === "CREATE") {
      if (tx.findRecordsByFilter("jornal_records", "business_id = {:tenant} && company_id = {:company} && entity = 'transactions' && app_id = {:id}", "", 1, 0, { tenant: tenantId, company: companyId, id: transactionId }).length) throw new ApiError(409, "ID transaksi sudah digunakan")
      ledgerTransaction = { auditIncluded: invoice.getBool("audit_included"), id: transactionId, businessId: tenantId, companyId, direction: "MONEY_IN", amount, currency: "IDR", transactionDate: paidOn, description: `Pembayaran invoice ${invoice.getString("invoice_number")}`, notes: h.requireText(body.notes, "Catatan", 2000, false), categoryId: null, paymentMethod: h.requireText(body.paymentMethod || "BANK_TRANSFER", "Metode pembayaran", 80, true), supplierCustomer: customer.getString("name"), tags: "invoice", accountId: body.accountId ? String(body.accountId) : null, transferAccountId: null, attachmentName: null, attachmentDataUrl: null, receivableTransactionId: null, receivableDueDate: null, taxSubjectId: null, taxObligationId: null, taxSettlementId: null, taxKind: null, taxPeriod: null, ...invoiceMetadata, classification: "REVENUE", taxClassification: "REVENUE", businessRelevance: "BUSINESS", classificationSource: "SYSTEM", classificationConfidence: 1, reviewStatus: "ACCEPTED", createdAt: now, updatedAt: now }
      if (ledgerTransaction.accountId) { let accountRecord; try { accountRecord = tx.findFirstRecordByFilter("jornal_records", "business_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && entity = 'accounts' && app_id = {:id} && deleted_at = ''", { tenant: tenantId, company: companyId, epoch, id: ledgerTransaction.accountId }) } catch { throw new ApiError(400, "Rekening tidak berada pada company ini") }; if (h.json(accountRecord, "payload", {}).enabled === false) throw new ApiError(409, "Rekening sudah dinonaktifkan") }
      ledgerRecord = new Record(tx.findCollectionByNameOrId("jornal_records"), { business_id: tenantId, company_id: companyId, data_epoch: epoch, entity: "transactions", app_id: transactionId, payload: ledgerTransaction, revision: 1 }); tx.save(ledgerRecord)
    } else {
      ledgerRecord = linkedLedgerRecord
      if (ledgerRecord.getInt("revision") !== Number(body.expectedTransactionRevision)) throw new ApiError(409, "Transaksi pemasukan telah berubah")
      ledgerTransaction = h.json(ledgerRecord, "payload", {}); originalLedgerSnapshot = ledgerTransaction
      if (ledgerTransaction.direction !== "MONEY_IN" || ledgerTransaction.classification !== "REVENUE" || Number(ledgerTransaction.amount) !== amount || String(ledgerTransaction.currency || "IDR") !== "IDR") throw new ApiError(409, "Transaksi tidak cocok dengan nilai invoice")
      if (ledgerTransaction.invoiceId || ledgerTransaction.taxSettlementId || ledgerTransaction.receivableTransactionId || ledgerTransaction.transferAccountId) throw new ApiError(409, "Transaksi sudah terhubung ke proses lain")
      if (String(ledgerTransaction.transactionDate || "") < invoice.getString("issue_date") || String(ledgerTransaction.transactionDate || "") > new Date().toISOString().slice(0, 10)) throw new ApiError(409, "Tanggal transaksi tidak valid untuk invoice ini")
      ledgerTransaction = { ...ledgerTransaction, ...invoiceMetadata, auditIncluded: invoice.getBool("audit_included"), updatedAt: now }; ledgerRecord.set("payload", ledgerTransaction); ledgerRecord.set("revision", ledgerRecord.getInt("revision") + 1); tx.save(ledgerRecord)
    }
    const payment = new Record(tx.findCollectionByNameOrId("invoice_payments"), { tenant_id: tenantId, company_id: companyId, data_epoch: epoch, invoice_id: invoice.id, amount, paid_on: mode === "CREATE" ? paidOn : String(ledgerTransaction.transactionDate), account_id: String(ledgerTransaction.accountId || ""), ledger_transaction_id: transactionId, origin: mode === "CREATE" ? "CREATED" : "LINKED", original_ledger_snapshot: originalLedgerSnapshot, status: "ACTIVE", lifecycle: "CURRENT", reference: h.requireText(body.reference, "Referensi", 255, false), revision: 1 })
    tx.save(payment); ledgerTransaction.invoicePaymentId = payment.id; ledgerRecord.set("payload", ledgerTransaction); tx.save(ledgerRecord); invoice.set("paid_amount", alreadyPaid + amount); if (amount === remaining) { invoice.set("status", "PAID"); invoice.set("paid_at", now) }; invoice.set("revision", invoice.getInt("revision") + 1); tx.save(invoice)
    if (amount === remaining) { const reminders = tx.findRecordsByFilter("invoice_reminders", "invoice_id = {:invoice} && status != 'RESOLVED'", "", 0, 0, { invoice: invoice.id }); reminders.forEach((record) => { record.set("status", "RESOLVED"); record.set("resolved_at", now); tx.save(record) }) }
    response = { invoice: h.invoiceResponse(invoice), payment: h.paymentResponse(payment), ledgerTransaction, ledgerRevision: ledgerRecord.getInt("revision") }
    h.audit(tx, tenantId, companyId, epoch, tenantId, "invoice-paid", "invoice", invoice.id, commandKey, "", null, response)
    h.saveCommand(tx, tenantId, companyId, epoch, commandKey, "MARK_PAID", hash, status, response)
  })
  return event.json(status, response)
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/payments/{id}/correct", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true); const key = h.requireCommand(body); const hash = h.commandHash("CORRECT_PAYMENT", body); let response
  $app.runInTransaction((tx) => {
    const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "CORRECT_PAYMENT", hash); if (replay) { response = replay.body; return }
    const payment = h.ownedRecord(tx, "invoice_payments", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Pembayaran"); if (payment.getString("status") !== "ACTIVE") throw new ApiError(409, "Pembayaran sudah dikoreksi"); if (payment.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Pembayaran telah berubah"); const reason = h.requireText(body.reason, "Alasan koreksi", 500, true)
    const invoice = h.ownedRecord(tx, "invoices", payment.getString("invoice_id"), scope.tenantId, scope.companyId, scope.epoch, "Invoice"); if (!["PAID", "UNPAID"].includes(invoice.getString("status"))) throw new ApiError(409, "Status invoice tidak konsisten")
    let ledgerRecord; try { ledgerRecord = tx.findFirstRecordByFilter("jornal_records", "business_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && entity = 'transactions' && app_id = {:id}", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch, id: payment.getString("ledger_transaction_id") }) } catch { throw new ApiError(409, "Transaksi pembayaran tidak ditemukan") }
    let ledgerTransaction = h.json(ledgerRecord, "payload", {}); const origin = payment.getString("origin")
    if (origin === "CREATED") { ledgerTransaction = { ...ledgerTransaction, lifecycle: "REVERSED", reversedAt: new Date().toISOString(), reversalReason: reason, updatedAt: new Date().toISOString() }; ledgerRecord.set("payload", ledgerTransaction); ledgerRecord.set("deleted_at", new Date().toISOString()); ledgerRecord.set("revision", ledgerRecord.getInt("revision") + 1); tx.save(ledgerRecord) }
    else { const original = h.json(payment, "original_ledger_snapshot", null); if (!original) throw new ApiError(409, "Snapshot transaksi sebelum link tidak tersedia"); ledgerTransaction = { ...original, auditIncluded: ledgerTransaction.auditIncluded === true, updatedAt: new Date().toISOString() }; ledgerRecord.set("payload", ledgerTransaction); ledgerRecord.set("revision", ledgerRecord.getInt("revision") + 1); tx.save(ledgerRecord) }
    const now = new Date().toISOString()
    payment.set("status", "REVERSED"); payment.set("reversal_reason", reason); payment.set("reversed_at", now); payment.set("revision", payment.getInt("revision") + 1); tx.save(payment)
    const target = invoice.getInt("paid_amount") - payment.getInt("amount"); const changes = new Map()
    if (h.reallocateInvoicePayments(tx, h, scope, invoice, now, changes) !== target) throw new ApiError(409, "Riwayat pembayaran tidak sesuai dengan invoice")
    const remainsPaid = target >= invoice.getInt("grand_total"); const wasPaid = invoice.getString("status") === "PAID"
    if (wasPaid && !remainsPaid) invoice.set("payment_cycle", invoice.getInt("payment_cycle") + 1)
    invoice.set("paid_amount", target); invoice.set("status", remainsPaid ? "PAID" : "UNPAID"); invoice.set("paid_at", remainsPaid ? invoice.getString("paid_at") || now : ""); invoice.set("revision", invoice.getInt("revision") + 1); tx.save(invoice)
    const documents = tx.findRecordsByFilter("document_inbox", "linked_payment_id = {:payment} && status = 'LINKED'", "", 0, 0, { payment: payment.id }); documents.forEach((document) => { document.set("status", "REVIEW_READY"); document.set("linked_transaction_id", ""); document.set("linked_payment_id", ""); document.set("unlink_reason", reason); document.set("revision", document.getInt("revision") + 1); tx.save(document) })
    response = { invoice: h.invoiceResponse(invoice), payment: h.paymentResponse(payment), ledgerTransaction, ledgerRevision: ledgerRecord.getInt("revision"), ledgerDeleted: origin === "CREATED", ledgerChanges: [...changes.values()] }; h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "invoice-payment-corrected", "payment", payment.id, key, reason, null, response); h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, "CORRECT_PAYMENT", hash, 200, response)
  }); return event.json(200, response)
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/invoices/{id}/set-paid-amount", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, true)
  const key = h.requireCommand(body); const action = "SET_INVOICE_PAID_AMOUNT"; const hash = h.commandHash(action, body); let response
  $app.runInTransaction((tx) => {
    const replay = h.replayCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, action, hash)
    if (replay) { response = replay.body; return }
    const invoice = h.ownedRecord(tx, "invoices", event.request.pathValue("id"), scope.tenantId, scope.companyId, scope.epoch, "Invoice")
    if (invoice.getInt("revision") !== Number(body.expectedRevision)) throw new ApiError(409, "Invoice telah berubah")
    const before = h.invoiceResponse(invoice); const currentPaid = invoice.getInt("paid_amount"); const target = h.int(body.paidAmount, "Nominal pembayaran", 0, 1_000_000_000_000)
    if (!["PAID", "UNPAID"].includes(invoice.getString("status")) || currentPaid <= 0 || target === currentPaid) throw new ApiError(400, "Jumlah pembayaran setelah koreksi tidak valid")
    const reason = h.requireText(body.reason, "Alasan koreksi", 500, true); const now = new Date().toISOString()
    const payments = h.findAllRecords(tx, "invoice_payments", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && invoice_id = {:invoice} && status = 'ACTIVE'", "-paid_on,-created", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch, invoice: invoice.id })
    if (payments.reduce((sum, payment) => sum + payment.getInt("amount"), 0) !== currentPaid) throw new ApiError(409, "Riwayat pembayaran tidak sesuai dengan invoice")
    const changes = new Map(); let reduction = Math.max(0, currentPaid - target)
    const ledgerFor = (payment) => {
      try { return tx.findFirstRecordByFilter("jornal_records", "business_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && entity = 'transactions' && app_id = {:id} && deleted_at = ''", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch, id: payment.getString("ledger_transaction_id") }) }
      catch { throw new ApiError(409, "Transaksi pembayaran tidak ditemukan") }
    }
    if (target > currentPaid) {
      const payment = payments.find((item) => item.getString("origin") === "CREATED" && !tx.findRecordsByFilter("document_inbox", "linked_payment_id = {:payment} && status = 'LINKED'", "", 1, 0, { payment: item.id }).length)
      if (!payment) throw new ApiError(409, "Pembayaran tertaut tidak dapat dinaikkan. Koreksi transaksi asal atau catat pembayaran baru.")
      const amount = payment.getInt("amount"); const increasedAmount = amount + target - currentPaid
      if (!Number.isSafeInteger(increasedAmount) || increasedAmount > 1_000_000_000_000) throw new ApiError(400, "Nominal pembayaran terlalu besar")
      const ledger = ledgerFor(payment); const transaction = h.json(ledger, "payload", {})
      if (transaction.invoiceId !== invoice.id || transaction.invoicePaymentId !== payment.id || Number(transaction.amount) !== amount) throw new ApiError(409, "Transaksi pembayaran tidak sesuai dengan invoice")
      payment.set("amount", increasedAmount); payment.set("revision", payment.getInt("revision") + 1); tx.save(payment)
      const updated = { ...transaction, amount: increasedAmount, updatedAt: now }
      ledger.set("payload", updated); ledger.set("revision", ledger.getInt("revision") + 1); tx.save(ledger)
      changes.set(payment.getString("ledger_transaction_id"), { transaction: updated, ledgerRevision: ledger.getInt("revision"), ledgerDeleted: false })
    }
    for (const payment of payments) {
      if (reduction <= 0) break
      const amount = payment.getInt("amount"); const ledger = ledgerFor(payment); const transaction = h.json(ledger, "payload", {})
      if (transaction.invoiceId !== invoice.id || transaction.invoicePaymentId !== payment.id || Number(transaction.amount) !== amount) throw new ApiError(409, "Transaksi pembayaran tidak sesuai dengan invoice")
      const documents = tx.findRecordsByFilter("document_inbox", "linked_payment_id = {:payment} && status = 'LINKED'", "", 0, 0, { payment: payment.id })
      if (reduction >= amount) {
        let updated
        if (payment.getString("origin") === "CREATED") {
          updated = { ...transaction, lifecycle: "REVERSED", reversedAt: now, reversalReason: reason, updatedAt: now }
          ledger.set("deleted_at", now)
        } else {
          updated = h.json(payment, "original_ledger_snapshot", null)
          if (!updated) throw new ApiError(409, "Snapshot transaksi sebelum link tidak tersedia")
          updated = { ...updated, auditIncluded: transaction.auditIncluded === true, updatedAt: now }
        }
        ledger.set("payload", updated); ledger.set("revision", ledger.getInt("revision") + 1); tx.save(ledger)
        changes.set(payment.getString("ledger_transaction_id"), { transaction: updated, ledgerRevision: ledger.getInt("revision"), ledgerDeleted: payment.getString("origin") === "CREATED" })
        payment.set("status", "REVERSED"); payment.set("reversal_reason", reason); payment.set("reversed_at", now); payment.set("revision", payment.getInt("revision") + 1); tx.save(payment)
        documents.forEach((document) => { document.set("status", "REVIEW_READY"); document.set("linked_transaction_id", ""); document.set("linked_payment_id", ""); document.set("unlink_reason", reason); document.set("revision", document.getInt("revision") + 1); tx.save(document) })
        reduction -= amount
      } else {
        if (documents.length) throw new ApiError(409, "Pembayaran terhubung ke dokumen. Koreksi tautan dokumen terlebih dahulu.")
        const adjustedAmount = amount - reduction
        if (payment.getString("origin") === "LINKED") {
          const original = h.json(payment, "original_ledger_snapshot", null)
          if (!original || Number(original.amount) !== amount) throw new ApiError(409, "Snapshot transaksi sebelum link tidak sesuai")
          payment.set("original_ledger_snapshot", { ...original, amount: adjustedAmount, updatedAt: now })
        }
        payment.set("amount", adjustedAmount); payment.set("revision", payment.getInt("revision") + 1); tx.save(payment)
        const updated = { ...transaction, amount: adjustedAmount, updatedAt: now }
        ledger.set("payload", updated); ledger.set("revision", ledger.getInt("revision") + 1); tx.save(ledger)
        changes.set(payment.getString("ledger_transaction_id"), { transaction: updated, ledgerRevision: ledger.getInt("revision"), ledgerDeleted: false })
        reduction = 0
      }
    }
    if (reduction !== 0) throw new ApiError(409, "Pembayaran tidak dapat dikoreksi")
    const cumulative = h.reallocateInvoicePayments(tx, h, scope, invoice, now, changes)
    if (cumulative !== target) throw new ApiError(409, "Jumlah pembayaran tidak sesuai")
    const remainsPaid = target >= invoice.getInt("grand_total")
    if (invoice.getString("status") === "PAID" && !remainsPaid) invoice.set("payment_cycle", invoice.getInt("payment_cycle") + 1)
    if (invoice.getString("status") === "UNPAID" && remainsPaid) {
      const reminders = tx.findRecordsByFilter("invoice_reminders", "invoice_id = {:invoice} && status != 'RESOLVED'", "", 0, 0, { invoice: invoice.id })
      reminders.forEach((record) => { record.set("status", "RESOLVED"); record.set("resolved_at", now); tx.save(record) })
    }
    invoice.set("paid_amount", target); invoice.set("status", remainsPaid ? "PAID" : "UNPAID"); invoice.set("paid_at", remainsPaid ? invoice.getString("paid_at") || now : ""); invoice.set("revision", invoice.getInt("revision") + 1); tx.save(invoice)
    response = { invoice: h.invoiceResponse(invoice), ledgerChanges: [...changes.values()] }
    h.audit(tx, scope.tenantId, scope.companyId, scope.epoch, scope.tenantId, "invoice-payment-amount-corrected", "invoice", invoice.id, key, reason, before, response)
    h.saveCommand(tx, scope.tenantId, scope.companyId, scope.epoch, key, action, hash, 200, response)
  })
  return event.json(200, response)
}, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/summary", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`)
  const query = event.requestInfo().query || {}
  const { tenantId, companyId, epoch } = h.requestScope(event, query, false)
  const today = new Date().toISOString().slice(0, 10)
  const records = h.findAllRecords($app, "invoices", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && status = 'UNPAID' && deleted_at = ''", "", { tenant: tenantId, company: companyId, epoch })
  let unpaidTotal = 0; let overdueTotal = 0; let overdueCount = 0
  for (const record of records) {
    const amount = record.getInt("grand_total") - record.getInt("paid_amount"); unpaidTotal += amount
    if (record.getString("due_date") < today) { overdueTotal += amount; overdueCount += 1 }
  }
  return event.json(200, { unpaidTotal, unpaidCount: records.length, overdueTotal, overdueCount, serverDate: today, computedAt: new Date().toISOString() })
}, $apis.requireAuth())

routerAdd("GET", "/api/jornal/invoicing/reminders", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const query = event.requestInfo().query || {}; const scope = h.requestScope(event, query, false)
  const records = h.findAllRecords($app, "invoice_reminders", "tenant_id = {:tenant} && company_id = {:company} && data_epoch = {:epoch} && status != 'RESOLVED'", "-scheduled_local_date,-created", { tenant: scope.tenantId, company: scope.companyId, epoch: scope.epoch })
  return event.json(200, { items: records.map((record) => ({ id: record.id, invoiceId: record.getString("invoice_id"), status: record.getString("status"), scheduledLocalDate: record.getString("scheduled_local_date"), createdAt: record.getString("created") })) })
}, $apis.requireAuth())

routerAdd("POST", "/api/jornal/invoicing/reminders/read", (event) => {
  const h = require(`${__hooks}/invoice_helpers.js`); const body = h.jsonBody(event); const scope = h.requestScope(event, body, false); const ids = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 100) : []; let updated = 0
  $app.runInTransaction((tx) => { for (const id of ids) { let record; try { record = h.ownedRecord(tx, "invoice_reminders", id, scope.tenantId, scope.companyId, scope.epoch, "Reminder") } catch { continue }; if (record.getString("status") === "UNREAD") { record.set("status", "READ"); record.set("read_at", new Date().toISOString()); tx.save(record); updated += 1 } } })
  return event.json(200, { updated })
}, $apis.requireAuth())
