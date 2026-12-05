export interface DisplayTagBoard {
  tags: { barcode: string; campaign: string; variant: string; price: number | string; installedOn: string }[];
  open: { id: string; barcode: string; campaign: string; variant: string; targetPrice: number | string; offerId?: string | null; flaggedAt: string; daysOpen: number }[];
  history: { id: number; barcode: string; campaign: string; variant: string; kind: "FLAGGED" | "REPLACED" | "SUPERSEDED"; price: number | string; installedOn?: string | null; at: string }[];
}
export type FollowUp = DisplayTagBoard["open"][number] & { targetPrice: number; overdue: boolean };
export const defaultOverdueDays: number;
export function historyFromBoard(board: DisplayTagBoard, branch: string): { branch: string; barcode: string; campaign: string; remarks: string; installedOn: string; price: number; confirmed: true }[];
export function flagItemsFromReview(rows: readonly { status: string; barcode: string; campaign: string; variant: string; newPrice: number | null; offerId?: string | null }[] | undefined): { barcode: string; campaign: string; variant: string; new_price: number; offer_id?: string }[];
export function followUpQueue(open: DisplayTagBoard["open"], overdueDays?: number): FollowUp[];
export function confirmationRequest(item: { barcode: string; campaign: string; variant: string; targetPrice: number }, installedOn: string, today: string, randomUUID?: () => string): { requestId: string; barcode: string; campaign: string; variant: string; price: number; installedOn: string };
