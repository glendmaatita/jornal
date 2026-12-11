migrate(
  (app) => {
    const collection = app.findCollectionByNameOrId("invoices")
    collection.fields.add(new BoolField({ name: "audit_included" }))
    app.save(collection)
  },
  (app) => {
    const collection = app.findCollectionByNameOrId("invoices")
    collection.fields.removeByName("audit_included")
    app.save(collection)
  },
)
