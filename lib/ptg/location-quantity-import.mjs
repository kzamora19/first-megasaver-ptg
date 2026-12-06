// Convert a MACSBE quantity matrix to location-scoped import records.
const label = value => String(value ?? "").trim().replace(/\s+/g, " ");
const key = value => label(value).toUpperCase();

export function parseLocationQuantityRows(rows, merges = []) {
  const headerIndex = rows.findIndex(row =>
    row.some(cell => key(cell) === "ITEM CODE") && row.some(cell => key(cell) === "ITEM NAME"));
  if (headerIndex < 0) throw new Error("The report must contain Item Code and Item Name headers.");

  const header = rows[headerIndex].map(key);
  const barcodeColumn = header.indexOf("ITEM CODE");
  const nameColumn = header.indexOf("ITEM NAME");
  const totalColumn = header.indexOf("TOTAL");
  const locations = header.flatMap((name, column) =>
    name && column > nameColumn && column !== totalColumn
      ? [{ name: label(rows[headerIndex][column]), column }] : []);
  if (!locations.length) throw new Error("The report must contain at least one location column.");
  if (new Set(locations.map(location => key(location.name))).size !== locations.length) {
    throw new Error("Duplicate location columns must be resolved before import.");
  }

  const mergedBarcodeAnchors = new Map();
  for (const {s, e} of merges) {
    if (s.c !== barcodeColumn || e.c !== barcodeColumn || s.r <= headerIndex) continue;
    for (let index = s.r + 1; index <= e.r && index < rows.length; index += 1) {
      mergedBarcodeAnchors.set(index, s.r);
    }
  }
  const seen = new Map();
  const items = [];
  const totalMismatches = [];
  const unkeyedRows = [];
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];
    const anchor = mergedBarcodeAnchors.get(index);
    const itemCode = key(row[barcodeColumn] ?? (anchor === undefined ? null : rows[anchor]?.[barcodeColumn]));
    const itemName = label(row[nameColumn]);
    if (!itemCode && !itemName && locations.every(location => !label(row[location.column]))) continue;
    if (/^TOTAL QTY\s*:?$/.test(itemCode) && !itemName) continue;
    if (!itemCode) { unkeyedRows.push(index + 1); continue; }
    if (!/^[A-Z0-9-]{1,64}$/.test(itemCode) || !itemName) {
      throw new Error("Invalid item code or name on row " + (index + 1) + ".");
    }
    const barcode = /^\d{1,7}$/.test(itemCode) ? itemCode.padStart(8, "0") : itemCode;
    const previous = seen.get(barcode);
    if (previous && (anchor !== previous.index || key(itemName) !== key(previous.item.itemName))) {
      throw new Error("Duplicate item code " + barcode + ".");
    }
    const quantities = locations.map(({column, name}) => {
      const value = label(row[column]);
      if (!value) return null;
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?$/.test(value)) {
        throw new Error("Invalid quantity for " + barcode + " at " + name + ".");
      }
      const quantity = Number(value.replaceAll(",", ""));
      if (!Number.isSafeInteger(quantity) || quantity > 2147483647) {
        throw new Error("Quantity out of range for " + barcode + " at " + name + ".");
      }
      return quantity;
    });
    if (totalColumn >= 0 && label(row[totalColumn]) &&
        Number(label(row[totalColumn]).replaceAll(",", "")) !== quantities.reduce((sum, quantity) => sum + (quantity ?? 0), 0)) {
      totalMismatches.push(barcode);
    }
    if (previous) {
      previous.item.quantities = previous.item.quantities.map((current, column) => {
        const incoming = quantities[column];
        if (incoming === null) return current;
        const total = (current ?? 0) + incoming;
        if (total > 2147483647) throw new Error("Merged quantity out of range for " + barcode + ".");
        return total;
      });
    } else {
      const item = { barcode, itemName, quantities };
      seen.set(barcode, { index, item });
      items.push(item);
    }
  }
  if (!items.length) throw new Error("No inventory items were found.");
  return { locations: locations.map(location => location.name), items, totalMismatches, unkeyedRows };
}

// A complete snapshot can replace only locations explicitly marked complete.
// A partial update emits only reported cells, including explicit zero counts.
export function buildLocationQuantityUpdates(report, completeLocations = []) {
  const complete = new Set(completeLocations.map(key));
  if ([...complete].some(location => !report.locations.some(name => key(name) === location))) {
    throw new Error("A complete location must be present in the report.");
  }
  if (complete.size && (report.totalMismatches.length || report.unkeyedRows.length)) {
    throw new Error("Resolve unkeyed rows and report total mismatches before replacing a complete location.");
  }
  return report.locations.map((name, index) => ({
    name,
    complete: complete.has(key(name)),
    items: report.items.flatMap(({ barcode, quantities }) => quantities[index] === null
      ? [] : [{ barcode, quantity: quantities[index] }]),
  }));
}
