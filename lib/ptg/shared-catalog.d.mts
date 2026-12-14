import type { SupabaseClient } from "@supabase/supabase-js";

export function useSharedCatalog(): boolean;
export function readSharedCatalog(client: SupabaseClient, branches: {id: string}[], barcodes?: string[]): Promise<{
  branch_id: string;
  barcode: string;
  model_description: string;
  brand: string | null;
  category: string | null;
  sub_category: string | null;
  srp: number | null;
  legacy_product_id: string | null;
  active: boolean;
}[]>;
