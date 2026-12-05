export type PublicationDestination = "sales" | "ptg";
export type PartState = { state: "pending" | "saved" | "blocked" | "verify"; detail?: string };
export interface CatalogPart<Row> { index: number; source: string; rows: Row[]; digest: string }
export interface CatalogPublicationPlan<Row> { id: string; actor: string; destinations: PublicationDestination[]; parts: CatalogPart<Row>[] }
export interface CatalogPublicationState { id: string; parts: Partial<Record<PublicationDestination, PartState>>[] }
export interface PublicationHandlers<Row> {
  authorize: (destination: PublicationDestination, part: CatalogPart<Row>) => Promise<void>;
  send: (destination: PublicationDestination, part: CatalogPart<Row>) => Promise<PartState>;
  update: (state: CatalogPublicationState) => void;
}
export interface PublicationSummary {
  complete: boolean;
  counts: Partial<Record<PublicationDestination, Record<PartState["state"], number>>>;
  oneSided: { part: number; saved: PublicationDestination[]; missing: PublicationDestination[] }[];
  uncertain: { part: number; destination: PublicationDestination }[];
  next: "done" | "resume" | "reconcile";
}
export const partSize: number;
export const publicationDestinations: readonly PublicationDestination[];
export function sourceLabel(sourceNames: readonly string[], index: number, total: number): string;
export function planCatalogParts<Row>(input: { sourceNames: readonly string[]; rows: readonly Row[]; destinations: readonly PublicationDestination[]; actor: string }, cryptoApi?: Crypto): Promise<CatalogPublicationPlan<Row>>;
export function initialPublication<Row>(plan: CatalogPublicationPlan<Row>): CatalogPublicationState;
export function publishCatalogParts<Row>(plan: CatalogPublicationPlan<Row>, state: CatalogPublicationState, handlers: PublicationHandlers<Row>): Promise<CatalogPublicationState>;
export function reconcileUncertainParts<Row>(plan: CatalogPublicationPlan<Row>, state: CatalogPublicationState, handlers: PublicationHandlers<Row>): Promise<CatalogPublicationState>;
export function summarizePublication<Row>(plan: CatalogPublicationPlan<Row>, state: CatalogPublicationState): PublicationSummary;
export function journalKey<Row>(plan: CatalogPublicationPlan<Row>): string;
export function journalRecord<Row>(plan: CatalogPublicationPlan<Row>, state: CatalogPublicationState): string;
export function restorePublication<Row>(plan: CatalogPublicationPlan<Row>, text: string | null | undefined): CatalogPublicationState;
