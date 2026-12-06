export interface LocationQuantityReport {
  locations: string[];
  items: { barcode: string; itemName: string; quantities: (number | null)[] }[];
  totalMismatches: string[];
  unkeyedRows: number[];
}
export interface LocationQuantityUpdate {
  name: string;
  complete: boolean;
  items: { barcode: string; quantity: number }[];
}
export function parseLocationQuantityRows(rows: unknown[][]): LocationQuantityReport;
export function buildLocationQuantityUpdates(
  report: LocationQuantityReport, completeLocations?: string[],
): LocationQuantityUpdate[];
