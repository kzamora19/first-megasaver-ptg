// Both credentials and the selected project must belong to the staging build.
export function useSharedCatalog() {
  return process.env.NEXT_PUBLIC_SALES_TRACKER_SUPABASE_URL === "https://wghvwtpdlxtlvdveejpd.supabase.co"
    && process.env.NEXT_PUBLIC_SUPABASE_URL === "https://rlfdvmiqkbitetatxkju.supabase.co";
}

export async function readSharedCatalog(client, branches, barcodes) {
  const rows = [];
  const seen = new Set();
  const codes = barcodes && [...new Set(barcodes)];
  if (codes?.length === 0) return rows;
  for (const branch of branches) {
    if (!branch.id) throw Error("Catalog requires a branch.");
    for (let start = 0; start < (codes?.length ?? 1); start += 100) {
      const batch = codes?.slice(start, start + 100);
      for (let offset = 0; ; offset += 1000) {
        let query = client.rpc("global_catalog_for_branch", {p_branch_id: branch.id});
        if (batch) query = query.in("barcode", batch);
        const {data, error} = await query.order("barcode").range(offset, offset + 999);
        if (error || !Array.isArray(data)) throw Error("Shared catalog lookup failed. Review again.");
        for (const row of data) {
          const key = JSON.stringify([branch.id, row.barcode]);
          if (row.branch_id !== branch.id || !row.active || !row.barcode ||
              (batch && !batch.includes(row.barcode)) || seen.has(key)) {
            throw Error("Shared catalog identity or scope changed. Review again.");
          }
          seen.add(key);
          rows.push(row);
        }
        if (data.length < 1000) break;
      }
    }
  }
  return rows;
}
