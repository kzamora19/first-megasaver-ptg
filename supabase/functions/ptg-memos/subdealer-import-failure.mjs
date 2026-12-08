// Only fixed, reviewed messages may leave the database boundary.
const validation = new Map([
  ["Invalid subdealer memo import input", "Invalid subdealer memo number, action or product list."],
  ["Subdealer memo needs readable start/end dates", "Review the memo's effective start and end dates."],
  ["Duplicate barcode in subdealer memo", "Duplicate barcode detected. Review the PDF product rows."],
  ["A subdealer product barcode is blank", "A product barcode is missing. Review the PDF product rows."],
  ["Use a distinct subdealer memo ID for a different effective start date", "The memo number conflicts with another effective period. Review the memo identity and date before retrying."],
  ["A higher or equal numeric subdealer memo ID already supplies this barcode; older or ambiguous memo cannot replace it", "A higher or equal memo sequence already supplies a product for the same effective start date. Review the competing memos."],
  ["Partial replacement of the same memo would discard unaffected products", "Replacement would remove products from the existing memo. Import the complete memo or select Skip."],
]);

/** @param {{code?: string, message?: string}} error */
export function subdealerImportFailure(error) {
  const known = error.code === "P0001" && validation.get(error.message ?? "");
  if (known) return { status: 409, message: known };
  if (error.code === "42501") return { status: 403, message: "Subdealer memo import is not authorized." };
  if (error.code === "PGRST202") return { status: 503, message: "Subdealer memo import is not available on this backend. Contact your administrator." };
  if (error.code === "57014") return { status: 503, message: "The database canceled the import. Verify the memo history before retrying." };
  return { status: 503, message: "Subdealer memo save could not be confirmed. Check memo history before retrying." };
}
