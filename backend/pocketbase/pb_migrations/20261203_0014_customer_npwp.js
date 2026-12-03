migrate(
  (app) => {
    const customers = app.findCollectionByNameOrId("invoice_customers")
    if (!customers.fields.getByName("pkp_status")) customers.fields.add(new BoolField({ name: "pkp_status" }))
    if (!customers.fields.getByName("npwp")) customers.fields.add(new TextField({ name: "npwp", max: 32 }))
    if (!customers.fields.getByName("npwp_document")) customers.fields.add(new JSONField({ name: "npwp_document", maxSize: 2_900_000 }))
    app.save(customers)
  },
  () => { /* Customer tax documents are retained on application rollback. */ },
)
