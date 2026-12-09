// Only book membership and its timestamp may bypass operational transaction locks.
function isAuditMarkerOnlyUpdate(before, after) {
  if (!before || !after || (after.auditIncluded !== undefined && typeof after.auditIncluded !== "boolean")) return false
  if (before.auditIncluded !== undefined && after.auditIncluded === undefined) return false
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const key of keys) {
    if (key === "auditIncluded" || key === "updatedAt") continue
    // The local normalizer materializes these missing optional fields as null.
    if (["attachmentDataUrl", "receivableTransactionId", "receivableDueDate", "relatedInvoiceId"].includes(key) && before[key] == null && after[key] == null) continue
    if (key === "attachmentName" && (before[key] == null || before[key] === "") && (after[key] == null || after[key] === "")) continue
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) return false
  }
  return true
}
module.exports = { isAuditMarkerOnlyUpdate }
