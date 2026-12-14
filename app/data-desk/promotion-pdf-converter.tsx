"use client";
import { readSharedCatalog, useSharedCatalog } from "@/lib/ptg/shared-catalog.mjs";

import { useMemo, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient as ptgClient } from "@/lib/supabase/client";
import { normalizeSrpBarcode, referenceSrpCandidates, planReferenceSrps, missingSrp } from "@/lib/ptg/promotion-standard-srp.mjs";
import { getPtgAppSessionId } from "@/lib/ptg/auth-client";
import { formatPromotionPeriod } from "@/lib/ptg/price-validation.mjs";
import { invokePtgData } from "@/lib/ptg/edge-api";
import { runBatch, type BatchJob, type Branch } from "@/lib/ptg/batch-import";
import { competingPromotionPrices, planPromotionPdfImport, type CatalogProduct, type SavedPromotion } from "@/lib/ptg/promotion-pdf-import";
import { downloadPromotionImportReport, downloadPromotionWorkbook, readPromotionPdfs } from "@/lib/ptg/promotion-pdf-workbook";

const mb = 1024 * 1024;
const live = (process.env.NEXT_PUBLIC_PTG_ENABLE_PROMOTION_PDF_WRITES ??
  process.env.NEXT_PUBLIC_PTG_ENABLE_BATCH_IMPORT_WRITES) === "true";
const pesos = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });
type Scope = { userId: string; branches: Branch[] };
type Access = { scope: Scope; client: SupabaseClient };
type SrpRepair = { branch_id: string; barcode: string; model_description: string; srp: number };
type StandardSrp = { barcode: string; model_description: string; srp: number | string | null };

async function readStandardSrps(codes: string[]): Promise<StandardSrp[]> {
  const variants = [...new Set(codes.flatMap(code => /^\d{8}$/.test(code) ?
    [code,code.replace(/^0+(?=\d)/,"")] : [code]))];
  const rows: StandardSrp[] = [];
  for (let first=0; first<variants.length; first+=100) {
    const {data,error}=await ptgClient().from("product_srp")
      .select("barcode,model_description,srp").in("barcode",variants.slice(first,first+100));
    if(error)throw new Error("Could not verify the standard SRP register. Review again before import.");
    rows.push(...(data??[]));
  }
  return rows;
}

async function syncReviewedSrps(access: Access, repairs: SrpRepair[]) {
  if(!repairs.length)return;
  const codes=[...new Set(repairs.map(row=>normalizeSrpBarcode(row.barcode)))];
  const refs=await readStandardSrps(codes);
  const current: (CatalogProduct & {legacy_product_id?: string | null})[]=[];
  for(let first=0;first<codes.length;first+=100){
    const batch=codes.slice(first,first+100);
    const variants=[...new Set(batch.flatMap(code=>/^\d{8}$/.test(code)?[code,code.replace(/^0+(?=\d)/,"")]:[code]))];
    if (useSharedCatalog()) {
      const rows = await readSharedCatalog(access.client, access.scope.branches, variants);
      current.push(...rows.map(row => ({...row, brand: row.brand ?? ""})));
      continue;
    }
    const {data,error}=await access.client.from("products").select("branch_id,barcode,brand,model_description,srp")
      .in("branch_id",access.scope.branches.map(branch=>branch.id)).in("barcode",variants).eq("active",true);
    if(error)throw new Error("Could not verify current branch SRPs.");
    current.push(...(data??[]));
  }
  const planned=planReferenceSrps(current,refs,codes) as SrpRepair[];
  for(const row of repairs){
    const key=normalizeSrpBarcode(row.barcode);
    const matches=current.filter(p=>p.branch_id===row.branch_id&&p.barcode===row.barcode);
    const reference=refs.filter(r=>normalizeSrpBarcode(r.barcode)===key);
    if(matches.length!==1||matches[0].model_description!==row.model_description||
      reference.length!==1||Number(reference[0].srp)!==row.srp||
      String(reference[0].model_description).trim().toUpperCase().replace(/\s+/g," ")!==
        row.model_description.trim().toUpperCase().replace(/\s+/g," "))
      throw new Error("Standard SRP reference or catalog identity changed. Review again.");
    if(Number(matches[0].srp)===row.srp)continue;
    if(!missingSrp(matches[0].srp)||!planned.some(p=>p.branch_id===row.branch_id&&p.barcode===row.barcode&&p.srp===row.srp))
      throw new Error("Standard SRP conflict. Existing prices have been preserved.");
    if (useSharedCatalog() && matches[0].legacy_product_id === null) {
      const {data,error} = await access.client.rpc("catalog_fill_standard_srp", {
        p_branch: row.branch_id, p_code: row.barcode, p_description: row.model_description, p_srp: row.srp
      });
      if (error || Number(data) !== row.srp) throw Error("Shared SRP changed. Review again.");
      continue;
    }
    const {data,error}=await access.client.from("products").update({srp:row.srp,updated_at:new Date().toISOString()})
      .eq("branch_id",row.branch_id).eq("barcode",row.barcode).eq("model_description",row.model_description)
      .eq("active",true).or("srp.is.null,srp.eq.0").select("srp");
    if(error||data?.length!==1||Number(data[0].srp)!==row.srp)
      throw new Error("Standard SRP synchronization could not be verified. Review again; no existing positive price was replaced.");
  }
}
type PromotionHistoryEvent = { id: string; memoId: string; printedMemoNumber: string; campaign: string; sourceFile: string; period: string; createdAt: string; importedBy: string; action: string; added: number | null; skipped: number | null; total: number | null };
type SalesHistoryEvent = {file_digest:string;branch_id:string;branch_name:string;memo_number:string;campaign:string;source_name:string;valid_from:string|null;valid_to:string|null;linked_by:string;importer:string;linked_at:string;offers:number;revoked_offers:number};
type Props = { verifyPtg: (id: string) => Promise<void>; verifySales: () => Promise<Access> };

export default function PromotionPdfConverter({ verifyPtg, verifySales }: Props) {
  const busy = useRef(false);
  const [sessionId] = useState(getPtgAppSessionId);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof readPromotionPdfs>>>();
  const [excluded, setExcluded] = useState(new Set<string>());
  const [excludedFiles, setExcludedFiles] = useState(new Set<string>());
  const [currentJob, setCurrentJob] = useState("");
  const [history, setHistory] = useState<PromotionHistoryEvent[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [historyOffset, setHistoryOffset] = useState(0);
  const [historyMore, setHistoryMore] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [renameValues, setRenameValues] = useState<Record<string,string>>({});
  const [salesHistory,setSalesHistory] = useState<SalesHistoryEvent[]>([]);
  const [salesHistoryBusy,setSalesHistoryBusy] = useState(false);
  const [salesHistoryError,setSalesHistoryError] = useState("");
  const [salesHistoryOffset,setSalesHistoryOffset] = useState(0);
  const [salesHistoryMore,setSalesHistoryMore] = useState(false);
  const [salesRenameValues,setSalesRenameValues] = useState<Record<string,string>>({});
  const [existingCampaigns,setExistingCampaigns] = useState<string[]>([]);
  const competingPrices = useMemo(() => result ? competingPromotionPrices(result.offers.filter(offer => !excludedFiles.has(offer.fileDigest))) : [], [result, excludedFiles]);
  const [destinations, setDestinations] = useState({ sales: true, ptg: true, start: "", end: "", barcode: "", campaign: "", campaignOverrides: {} as Record<string,string> });
  const [review, setReview] = useState<Awaited<ReturnType<typeof planPromotionPdfImport>> & { scope?: Scope; srpRepairs?: SrpRepair[] }>();
  const [confirmed, setConfirmed] = useState(false);
  const [exceptionQuery, setExceptionQuery] = useState("");
  const [exceptionReason, setExceptionReason] = useState("");
  const [exceptionPage, setExceptionPage] = useState(0);
  const [exceptionPageSize, setExceptionPageSize] = useState(25);
  const groupedExceptions = useMemo(() => {
    const groups = new Map<string, number>();
    for (const item of review?.exceptions ?? []) {
      groups.set(item.reason, (groups.get(item.reason) ?? 0) + 1);
    }
    return [...groups].sort((a, b) => b[1] - a[1]);
  }, [review]);
  const filteredExceptions = useMemo(() => {
    const query = exceptionQuery.trim().toLowerCase();
    return (review?.exceptions ?? []).filter(item =>
      (!exceptionReason || item.reason === exceptionReason) &&
      (!query || [item.destination, item.barcode, item.description, item.file, item.reason]
        .some(value => value.toLowerCase().includes(query))));
  }, [review, exceptionQuery, exceptionReason]);
  const lastExceptionPage = Math.max(0, Math.ceil(filteredExceptions.length / exceptionPageSize) - 1);
  const visibleExceptionPage = Math.min(exceptionPage, lastExceptionPage);
  const started = review?.jobs.some(job => job.state !== "pending") ?? false;
  const pending = review?.jobs.some(job => job.state === "pending" || job.state === "blocked") ?? false;
  const uncertain = review?.jobs.some(job => job.state === "verify") ?? false;
  const completed = review?.jobs.filter(job => job.state === "saved" || job.state === "skipped").length ?? 0;
  const remainingJobs = review?.jobs.filter(job => job.state === "pending" || job.state === "blocked") ?? [];
  const readyOffers = remainingJobs.reduce((total, job) => {
    const rows = job.ptg?.body.products ?? job.sales?.params.p_offers;
    return total + (Array.isArray(rows) ? rows.length : 0);
  }, 0);

  const countJob = (job: BatchJob) => {
    const rows = job.ptg?.body.products ?? job.sales?.params.p_offers;
    return Array.isArray(rows) ? rows.length : 0;
  };
  const summaries = useMemo(() => (result?.memos ?? []).map(memo => {
    const jobs = memo.state === "read" ? (review?.jobs ?? []).filter(job => job.promotion?.fileDigest === memo.digest) : [];
    const errors = memo.state === "read" ? (review?.exceptions ?? []).filter(item => item.fileDigest === memo.digest) : [];
    const prior = memo.state === "read" ? (review?.alreadySavedByMemo ?? []).filter(item => item.fileDigest === memo.digest) : [];
    const selected = memo.state === "read" && !excludedFiles.has(memo.digest);
    const added = jobs.reduce((sum,job) => sum + (job.resultCounts?.added ?? 0),0);
    const skipped = jobs.reduce((sum,job) => sum + (job.resultCounts?.skipped ?? 0),0) + prior.reduce((sum,item) => sum + item.count,0);
    const ready = jobs.filter(job => job.state === "pending" || job.state === "blocked").reduce((sum,job) => sum + countJob(job),0);
    const blocked = jobs.filter(job => job.state === "blocked").length;
    const unconfirmed = jobs.filter(job => job.state === "verify").length;
    const active = jobs.some(job => job.key === currentJob);
    const status = memo.state === "duplicate" ? "Duplicate file" : memo.state === "reference" ? "Reference only" : memo.state === "failed" ? "Failed" : memo.state === "empty" ? "Needs review" :
      !selected ? "Excluded" : !review ? "Awaiting review" : active ? "Importing" : unconfirmed ? "Verify result" :
      added + skipped > 0 && (ready > 0 || errors.length > 0 || blocked > 0) ? "Partial" :
      blocked ? "Failed" : ready ? "Ready" : errors.length ? "Needs review" : added + skipped > 0 && memo.notes > 0 ? "Imported with notes" : added ? "Imported" : skipped ? "Skipped" : memo.notes ? "Needs review" : "No selected offers";
    const campaign = (destinations.campaignOverrides[memo.digest] ?? destinations.campaign).trim();
    const period = [memo.validFrom || destinations.start, memo.validTo || destinations.end].filter(Boolean).join(" to ");
    const scopes = [...new Set([...jobs.map(job => job.scope),...errors.map(item => item.destination),...prior.map(item => item.destination)])];
    const detail = scopes.map(scope => {
      const matching = jobs.filter(job => job.scope === scope);
      return { scope, added: matching.reduce((sum,job) => sum + (job.resultCounts?.added ?? 0),0),
        skipped: matching.reduce((sum,job) => sum + (job.resultCounts?.skipped ?? 0),0) + prior.filter(item => item.destination === scope).reduce((sum,item) => sum + item.count,0),
        ready: matching.filter(job => job.state === "pending" || job.state === "blocked").reduce((sum,job) => sum + countJob(job),0),
        issues: errors.filter(item => item.destination === scope).length,
        states: matching.map(job => job.state + (job.detail ? ": " + job.detail : "")).join(" · ") };
    });
    return { memo, selected, jobs, errors, added, skipped, ready, blocked, unconfirmed, status, campaign, period, detail };
  }),[result,review,excludedFiles,currentJob,destinations]);
  const suggestedNames = [...new Set((result?.memos ?? []).filter(memo => memo.state === "read" || memo.state === "reference").map(memo => memo.suggestedCampaign).filter(Boolean))];
  const readyMemoCount = summaries.filter(row => row.ready > 0 && !row.unconfirmed).length;

  function report() {
    downloadPromotionImportReport(
      [["Memo number","Number source","Source file","Promotion","Period","Extracted rows","Pending destination rows","Newly saved","Already present / duplicates","Exceptions","Review notes","Status"],...summaries.map(row => [row.memo.memoNumber,row.memo.memoNumberSource,row.memo.name,row.campaign,row.period,row.memo.rows,row.ready,row.added,row.skipped,row.errors.length,row.memo.notes,row.status])],
      [["Source file","Memo number","Destination","Newly saved","Already present / duplicates","Pending rows","Exceptions","Result"],...summaries.flatMap(row => row.detail.map(item => [row.memo.name,row.memo.memoNumber,item.scope,item.added,item.skipped,item.ready,item.issues,item.states]))],
      [["Memo file","Destination","Barcode","Description","Page","Issue"],...(review?.exceptions ?? []).map(item => [item.file,item.destination,item.barcode,item.description,item.page,item.reason])]);
  }

  async function loadHistory(reset = true) {
    if (historyBusy) return;
    setHistoryBusy(true); setHistoryError("");
    try {
      await verifyPtg(sessionId);
      const data = await invokePtgData("ptg-memos",{action:"promotion-history",offset:reset ? 0 : historyOffset});
      if (!Array.isArray(data.events)) throw new Error("Import history unavailable.");
      const events = data.events as PromotionHistoryEvent[];
      setHistory(previous => reset ? events : [...previous,...events]);
      setHistoryOffset(Number(data.nextOffset) || 0); setHistoryMore(data.hasMore === true);
    } catch (failure) { setHistoryError(failure instanceof Error ? failure.message : "Unable to load PTG history."); }
    finally { setHistoryBusy(false); }
  }

  async function renameCampaign(memoId: string, original: string) {
    const name = (renameValues[memoId] ?? original).trim();
    if (historyBusy || name.length > 80) return;
    setHistoryBusy(true); setHistoryError("");
    try {
      await verifyPtg(sessionId);
      await invokePtgData("ptg-memos",{action:"promotion-rename",memoId,campaign:name});
      setHistory(previous => previous.map(item => item.memoId === memoId ? {...item,campaign:name.toUpperCase()} : item));
      setRenameValues(previous => ({...previous,[memoId]:name.toUpperCase()}));
    } catch (failure) { setHistoryError(failure instanceof Error ? failure.message : "Unable to update promotion name."); }
    finally { setHistoryBusy(false); }
  }

  async function loadExistingCampaigns() {
    if (historyBusy) return;
    setHistoryBusy(true);setHistoryError("");
    try {
      await verifyPtg(sessionId);
      const data=await invokePtgData("ptg-memos",{action:"promotion-campaigns"});
      if (!Array.isArray(data.campaigns)) throw new Error("Existing promotion names unavailable.");
      setExistingCampaigns(data.campaigns.filter((item):item is string=>typeof item==="string"));
    } catch(failure){setHistoryError(failure instanceof Error?failure.message:"Unable to load promotion names.");}
    finally{setHistoryBusy(false);}
  }

  async function loadSalesHistory(reset=true) {
    if(salesHistoryBusy)return;
    setSalesHistoryBusy(true);setSalesHistoryError("");
    try {
      await verifyPtg(sessionId);
      const access=await verifySales();
      const offset=reset?0:salesHistoryOffset;
      const {data,error}=await access.client.rpc("sales_promotion_pdf_history",{p_offset:offset,p_limit:40});
      if(error||!Array.isArray(data?.events))throw new Error(error?.message||"Sales Tracker import history unavailable.");
      const events=(data.events as SalesHistoryEvent[]).slice(0,40);
      setSalesHistory(previous=>reset?events:[...previous,...events]);
      setSalesHistoryOffset(offset+events.length);setSalesHistoryMore(data.hasMore===true);
    }catch(failure){setSalesHistoryError(failure instanceof Error?failure.message:"Unable to load Sales Tracker history.");}
    finally{setSalesHistoryBusy(false);}
  }

  async function renameSalesCampaign(item:SalesHistoryEvent) {
    const key=item.branch_id+"|"+item.file_digest;
    const campaign=(salesRenameValues[key]??item.campaign).trim();
    if(salesHistoryBusy||campaign.length>80)return;
    setSalesHistoryBusy(true);setSalesHistoryError("");
    try {
      await verifyPtg(sessionId);
      const access=await verifySales();
      const {data,error}=await access.client.rpc("sales_rename_pdf_promotion",{p_branch:item.branch_id,p_file_digest:item.file_digest,p_campaign:campaign});
      if(error||!Number.isInteger(data?.changed)||typeof data?.campaign!=="string")throw new Error(error?.message||"Sales Tracker could not confirm the metadata correction.");
      setSalesHistory(previous=>previous.map(row=>row.branch_id===item.branch_id&&row.file_digest===item.file_digest&&row.revoked_offers===0?{...row,campaign:data.campaign}:row));
      setSalesRenameValues(previous=>({...previous,[key]:data.campaign}));
    }catch(failure){setSalesHistoryError(failure instanceof Error?failure.message:"Unable to correct Sales Tracker promotion name.");}
    finally{setSalesHistoryBusy(false);}
  }

  function changeSelection(next: Partial<typeof destinations>) {
    setDestinations(current => ({ ...current, ...next }));
    setReview(undefined);
    setConfirmed(false);
    setExceptionQuery(""); setExceptionReason(""); setExceptionPage(0);
    setError("");
  }

  async function convert(files: File[]) {
    if (busy.current || !files.length) return;
    setResult(undefined);
    setExcluded(new Set());
    setExcludedFiles(new Set());
    setDestinations(current => ({...current,campaign:"",campaignOverrides:{}}));
    setReview(undefined);
    setConfirmed(false);
    setError("");
    if (files.length > 80 || files.some(file => !/\.pdf$/i.test(file.name) || !file.size || file.size > 20 * mb) ||
        files.reduce((total, file) => total + file.size, 0) > 160 * mb) {
      setError("Choose up to 80 PDFs, 20 MB each and 160 MB combined.");
      return;
    }
    busy.current = true;
    setProgress("Reading the printed columns…");
    try { setResult(await readPromotionPdfs(files)); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to convert the PDFs."); }
    finally { busy.current = false; setProgress(""); }
  }

  async function prepare() {
    if (!result || busy.current || (!destinations.sales && !destinations.ptg)) return;
    busy.current = true;
    setProgress("Checking promotion offers and destinations…");
    setError("");
    setReview(undefined);
    setConfirmed(false);
    try {
      await verifyPtg(sessionId);
      const access = destinations.sales ? await verifySales() : undefined;
      const catalog: CatalogProduct[] = [];
      const saved: SavedPromotion[] = [];
      const selectedOffers = result.offers.filter(offer => !excluded.has(offer.id) && !excludedFiles.has(offer.fileDigest));
      if (access && useSharedCatalog()) {
        const rows = await readSharedCatalog(access.client, access.scope.branches);
        catalog.push(...rows.map(row => ({...row, brand: row.brand ?? ""})));
      } else if (access) for (let first = 0; ; first += 1000) {
        const response = await access.client.from("products").select("branch_id,barcode,brand,model_description,srp")
          .in("branch_id", access.scope.branches.map(branch => branch.id)).eq("active", true)
          .order("branch_id").order("barcode").range(first, first + 999);
        if (response.error) throw new Error("Could not read the Sales Tracker product catalog.");
        catalog.push(...(response.data ?? []));
        if ((response.data?.length ?? 0) < 1000) break;
      }
      if (access) {
        const files = [...new Set(selectedOffers.map(offer => offer.sourceName))];
        for (let index = 0; index < files.length; index += 10) {
          for (let first = 0; ; first += 1000) {
            const response = await access.client.from("reviewed_promotions").select("branch_id,barcode,source_name,source_page,source_excerpt,valid_from,valid_to,memo_srp,tag_price,description,price_conflict,components")
              .in("branch_id", access.scope.branches.map(branch => branch.id)).in("source_name", files.slice(index, index + 10))
              .is("revoked_at", null).order("id").range(first, first + 999);
            if (response.error) throw new Error("Could not check offers already saved in Sales Tracker.");
            saved.push(...(response.data ?? []));
            if ((response.data?.length ?? 0) < 1000) break;
          }
        }
      }
      const brandsUrl = "/branchline/import-engine/brand-reference.mjs";
      const brands = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ brandsUrl)).BRAND_REFERENCE.brands
        .map((brand: { name: string }) => brand.name) as string[];
      const capability = access ? await access.client.rpc("promotion_single_item_srp_capability") : undefined;
      const allowMemoSrpFallback = capability?.error == null && capability?.data === 1;
      const selectedCodes=selectedOffers.map(offer=>normalizeSrpBarcode(offer.barcode));
      const candidates=access?referenceSrpCandidates(catalog,selectedCodes):[];
      const standardReferences=await readStandardSrps(candidates);
      const srpRepairs=planReferenceSrps(catalog,standardReferences,selectedCodes) as SrpRepair[];
      const plannedSrps=new Map(srpRepairs.map(row=>[JSON.stringify([row.branch_id,row.barcode]),row.srp]));
      const plannedCatalog=catalog.map(row=>({...row,srp:plannedSrps.get(JSON.stringify([row.branch_id,row.barcode]))??row.srp}));
      const plan = await planPromotionPdfImport(selectedOffers, {...destinations, allowMemoSrpFallback}, access?.scope.branches ?? [], plannedCatalog, brands, saved);
      setReview({ ...plan, scope: access?.scope, srpRepairs });
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to check the promotion offers."); }
    finally { busy.current = false; setProgress(""); }
  }

  async function save(onlyMemo?: string) {
    if (!live || !review || !confirmed || !pending || uncertain || busy.current) return;
    const selectedJobs = onlyMemo ? review.jobs.filter(job => job.promotion?.fileDigest === onlyMemo) : review.jobs;
    if (!selectedJobs.some(job => job.state === "pending" || job.state === "blocked")) return;
    busy.current = true;
    setProgress("Importing approved promotion offers…");
    setError("");
    let sales: Access | undefined;
    try {
      await runBatch(selectedJobs, async job => {
        setCurrentJob(job.key);
        await verifyPtg(sessionId);
        if (job.sales) {
          sales = await verifySales();
          if (JSON.stringify(sales.scope) !== JSON.stringify(review.scope)) throw new Error("The Sales Tracker account or branches changed. Review the PDFs again.");
        }
      }, async job => {
        if (job.ptg) {
          try {
            const result = await invokePtgData(job.ptg.functionName, job.ptg.body);
            const summary = result.summary as { skipped?: boolean; totalProducts?: number; addedProducts?: number } | undefined;
            if (!summary || !Number.isInteger(summary.totalProducts) || !Number.isInteger(summary.addedProducts) || (summary.addedProducts ?? -1) < 0 || (summary.addedProducts ?? 0) > (summary.totalProducts ?? 0) || Boolean(summary.skipped) !== (summary.addedProducts === 0)) throw new Error("PTG could not confirm its import.");
            const added = summary.addedProducts!;
            if (added > countJob(job)) throw new Error("PTG returned inconsistent offer counts.");
            const resultCounts = {added,skipped:countJob(job)-added};
            return summary.skipped ? { state: "skipped", detail: "Offers already imported.",resultCounts }
              : { state: "saved", detail: added + " newly saved · " + summary.totalProducts + " total in memo.",resultCounts };
          } catch (failure) {
            if (failure instanceof Error && "status" in failure && [400, 401, 403, 429].includes(Number(failure.status))) {
              return { state: "blocked", detail: failure.message };
            }
            throw failure;
          }
        }
        if (!job.sales || !sales) throw new Error("Sales Tracker access could not be verified.");
        const offers=job.sales.params.p_offers as {p_components?:{barcode:string}[]}[]|undefined;
        const componentCodes=new Set((offers??[]).flatMap(offer=>(offer.p_components??[]).map(part=>part.barcode)));
        await syncReviewedSrps(sales,(review.srpRepairs??[]).filter(row=>row.branch_id===job.sales?.params.p_branch&&componentCodes.has(row.barcode)));
        let { data, error } = await sales.client.rpc(job.sales.rpc, job.sales.params);
        // SQLSTATE 57014 is a canceled statement: its transaction did not commit.
        // Retry once only, and never blindly retry a transport/unknown outcome.
        if (error?.code === "57014") ({ data, error } = await sales.client.rpc(job.sales.rpc, job.sales.params));
        if (error) {
          if (/^[0-9A-Z]{5}$/.test(error.code ?? "")) return { state: "blocked", detail: error.message };
          throw new Error(error.message);
        }
        if (!Number.isInteger(data?.imported) || !Number.isInteger(data?.skipped) || data.imported < 0 || data.skipped < 0 || data.imported + data.skipped !== countJob(job)) throw new Error("Sales Tracker could not confirm its import.");
        return { state: data.imported ? "saved" : "skipped", detail: data.imported + " saved · " + data.skipped + " already present.",resultCounts:{added:data.imported,skipped:data.skipped} };
      }, jobs => setReview(previous => previous ? {...previous,jobs:previous.jobs.map(job => jobs.find(updated => updated.key === job.key) ?? job)} : previous));
    } finally { busy.current = false; setCurrentJob(""); setProgress(""); setConfirmed(false); }
  }

  return <main className="ptg-main">
    <h1>Promotion PDF Import</h1>
    <p>Upload the original PDFs, then review and import the offers here.</p>
    <section className="admin-card">
      <label className="upload-drop">
        <input type="file" accept=".pdf,application/pdf" multiple disabled={Boolean(progress) || uncertain} onChange={event => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void convert(files);
        }} />
        <strong>Choose promotion PDFs</strong>
        <span>Up to 80 files · 20 MB each · 160 MB combined</span>
      </label>
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error}</p>}
      {result && <>
        <section aria-label="Batch import summary" style={{border:"1px solid #cbd5e1",borderRadius:10,padding:16,background:"var(--card-bg, Canvas)",margin:"12px 0"}}>
          <h2>Batch import summary</h2>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(108px,1fr))",gap:12}}>
            {[["Files selected",result.memos.length],["Imported",summaries.filter(row => row.status === "Imported").length],["Partial",summaries.filter(row => row.status === "Partial").length],["Skipped / duplicate",summaries.filter(row => ["Skipped","Duplicate file"].includes(row.status)).length],["Failed / needs review",summaries.filter(row => ["Failed","Needs review","Verify result"].includes(row.status)).length],["Extracted product rows",result.offerCount],["Ready memos",readyMemoCount]].map(([label,value]) => <div key={label}><small>{label}</small><div style={{fontSize:"1.25rem",fontWeight:700}}>{value}</div></div>)}
          </div>
        </section>
        <h2>Memo summary</h2>
        <div style={{overflowX:"auto"}}>
          <table className="admin-table" style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr><th scope="col">Select</th><th scope="col">Memo no.</th><th scope="col">Period</th><th scope="col">Source file / Promotion</th><th scope="col">Products</th><th scope="col">Status</th></tr></thead>
            <tbody>{summaries.map(row => <tr key={row.memo.id} style={{borderBottom:"1px solid #cbd5e1",verticalAlign:"top"}}>
              <td style={{padding:8}}><input aria-label={"Include "+row.memo.name} type="checkbox" checked={row.selected} disabled={row.memo.state !== "read" || Boolean(progress) || uncertain || started} onChange={event => {const next = new Set(excludedFiles); if (event.target.checked) next.delete(row.memo.digest); else next.add(row.memo.digest);setExcludedFiles(next);changeSelection({});}} /></td>
              <td style={{padding:8}}>{row.memo.memoNumber || "—"}{row.memo.memoNumberSource === "filename" && <div><small>From filename</small></div>}</td>
              <td style={{padding:8}}>{formatPromotionPeriod(row.period) || "—"}</td>
              <td style={{padding:8}}><strong>{row.memo.name}</strong><div><small>{row.campaign || "Unnamed promotion"}</small></div>
                {row.memo.state === "read" && <details><summary>Promotion override</summary><label>Promotion name <input type="text" maxLength={80} value={destinations.campaignOverrides[row.memo.digest] ?? ""} placeholder="Use batch name" disabled={Boolean(progress) || uncertain || started} onChange={event => {const next={...destinations.campaignOverrides};if(event.target.value) next[row.memo.digest]=event.target.value;else delete next[row.memo.digest];changeSelection({campaignOverrides:next});}} /></label></details>}
                {(row.detail.length > 0 || row.memo.issue || row.memo.notes > 0) && <details><summary>View memo details</summary>
                  {row.memo.issue && <p>{row.memo.issue}</p>}
                  {row.memo.notes > 0 && <p>{row.memo.notes} PDF review notes. See the reference workbook.</p>}
                  {row.detail.map(item => <p key={item.scope}><strong>{item.scope}</strong><br />{item.added} saved · {item.skipped} already present / duplicate · {item.ready} pending · {item.issues} exceptions{item.states && <><br /><small>{item.states}</small></>}</p>)}
                  {row.ready > 0 && <button type="button" className="admin-button" disabled={!live || !confirmed || Boolean(progress) || uncertain} onClick={() => void save(row.memo.digest)}>Import / retry this memo</button>}
                </details>}
              </td>
              <td style={{padding:8}}>{row.memo.rows}<div><small>{review ? row.added+" saved · "+row.skipped+" skipped" : ""}</small></div></td>
              <td style={{padding:8}}><strong style={{color:row.status==="Imported"?"#15803d":row.status==="Failed"?"#b91c1c":["Partial","Verify result","Needs review"].includes(row.status)?"#a16207":undefined}}>{row.status}</strong>{row.ready>0 && <div><small>{row.ready} destination rows pending</small></div>}{row.errors.length>0 && <div><small>{row.errors.length} validation exceptions · {row.errors[0].reason}</small></div>}{row.blocked>0 && <div><small>{row.jobs.find(job => job.state === "blocked")?.detail || "Destination blocked"}</small></div>}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <p><small>Product counts are extracted PDF rows; saved, skipped and pending counts are destination rows, including each selected branch separately. Imported with notes means all planned destination jobs finished, but PDF review notes remain.</small></p>
        {result.reviewCount > 0 && <p>Open the Review sheet for the PDF pages and rows that need attention.</p>}
        <button type="button" className="admin-button" onClick={() => downloadPromotionWorkbook(result.book)}>Download Excel for reference</button>
        <button type="button" className="admin-button" onClick={report}>Download import results</button>
        {result.offerCount > 0 && <fieldset disabled={Boolean(progress) || uncertain || started}>
          <legend>Promotion destinations</legend>
          <p><label><input type="checkbox" checked={destinations.sales} onChange={event => changeSelection({ sales: event.target.checked })} /> Sales Tracker</label>{" "}
            <label><input type="checkbox" checked={destinations.ptg} onChange={event => changeSelection({ ptg: event.target.checked })} /> PTG</label></p>
          <p><label>Only this barcode <input type="search" value={destinations.barcode} placeholder="Optional"
            onChange={event => changeSelection({ barcode: event.target.value })} /></label></p>
          <p><label>Promotion name for this batch (optional) <input maxLength={80} list="promotion-pdf-campaign-suggestions" value={destinations.campaign} placeholder="e.g. PAYDAY SULIT BUYS" onChange={event => changeSelection({campaign:event.target.value})} /></label></p>
          <datalist id="promotion-pdf-campaign-suggestions">{[...new Set([...suggestedNames,...existingCampaigns])].map(name => <option key={name} value={name}/>)}</datalist>
          <button type="button" disabled={historyBusy} onClick={()=>void loadExistingCampaigns()}>Load existing promotion names</button>
          {suggestedNames.length === 1 && <p>Suggested from printed memo: <button type="button" onClick={() => changeSelection({campaign:suggestedNames[0]})}>{suggestedNames[0]}</button></p>}
          <p>Supply dates where the PDF leaves them blank.</p>
          <p><label>Start date <input type="date" value={destinations.start} onChange={event => changeSelection({ start: event.target.value })} /></label>{" "}
            <label>End date <input type="date" value={destinations.end} onChange={event => changeSelection({ end: event.target.value })} /></label></p>
          {competingPrices.length > 0 && <details>
            <summary>{competingPrices.length} barcodes with different offer prices · {excluded.size} offers excluded</summary>
            <p>Keep separate offers or uncheck a source offer to exclude it from both destinations.</p>
            {competingPrices.map(([barcode, offers]) => <fieldset key={barcode}>
              <legend>{barcode}</legend>
              {offers.map(offer => {
                const price = offer.tagPrice ?? offer.cashPayment;
                return <p key={offer.id}><label><input type="checkbox" checked={!excluded.has(offer.id)} onChange={event => {
                  const next = new Set(excluded);
                  if (event.target.checked) next.delete(offer.id);
                  else next.add(offer.id);
                  setExcluded(next);
                  changeSelection({});
                }} /> {price == null ? "Installment terms only" : pesos.format(price)} · {offer.description}
                {" · "}{offer.remarks ? offer.remarks + " · " : ""}{offer.sourceName}, page {offer.sourcePage}</label></p>;
              })}
            </fieldset>)}
          </details>}
          <button type="button" className="admin-button" disabled={(!destinations.sales && !destinations.ptg) || !summaries.some(row => row.selected)} onClick={() => void prepare()}>Review import</button>
        </fieldset>}
      </>}
    </section>
    {review && <section className="admin-card">
      <h2>Confirm promotion import</h2>
      <p role="status">{started ? completed + " of " + review.jobs.length + " import batches confirmed." : "Review ready. Nothing saved yet."}</p>
      <p><strong>{readyOffers} destination offer rows pending import</strong> · {review.exceptions.length} destination exceptions</p>
      {review.coverage.length > 0 && <div>
        <h3>Sales Tracker barcode coverage</h3>
        <details><summary>Show branch coverage</summary><ul>{review.coverage.map(row => <li key={row.branch}>{row.branch} · {row.total} barcodes · {row.alreadyPresent} already saved · {row.ready} ready to add · {row.needsReview} need review</li>)}</ul></details>
      </div>}
      {review.alreadySaved > 0 && <p>{review.alreadySaved} Sales Tracker offers already saved across the selected branches.</p>}
      {review.repeatedRows > 0 && <p>{review.repeatedRows} repeated bundle rows combined for this import.</p>}
      {review.jobs.length > 0 && <details>
        <summary>{review.jobs.length} import batches · {completed} completed</summary>
        <ul>{review.jobs.map(job => <li key={job.key}>{job.scope} · {job.label} · {job.state}{job.detail ? " · " + job.detail : ""}</li>)}</ul>
      </details>}
      {!review.jobs.length && <p role="status">No offers are ready to import. Review the exceptions and correct the source or matching issues, then revalidate.</p>}
      {!live && <p role="status">Import writes are disabled in this build; conversion and review are available.</p>}
      {uncertain && <p role="alert">Check the destination before retrying the unconfirmed batch. Do not reimport until the previous result has been verified.</p>}
      {review.exceptions.length > 0 && <details>
        <summary>{review.exceptions.length} destination exceptions · {groupedExceptions.length} distinct reasons</summary>
        <p>Repeated exceptions are grouped. Search by barcode, memo, destination or description.</p>
        <label>Search exceptions <input type="search" value={exceptionQuery} onChange={event => { setExceptionQuery(event.target.value); setExceptionPage(0); }} /></label>{" "}
        <label>Reason <select value={exceptionReason} onChange={event => { setExceptionReason(event.target.value); setExceptionPage(0); }}>
          <option value="">All reasons</option>
          {groupedExceptions.map(([reason, count]) => <option key={reason} value={reason}>{reason} ({count})</option>)}
        </select></label>
        <p>{filteredExceptions.length} matching exceptions</p>
        <ul>{filteredExceptions.slice(visibleExceptionPage * exceptionPageSize, (visibleExceptionPage + 1) * exceptionPageSize).map((item, index) => <li key={index}>
          {item.destination} · {item.barcode} · {item.description} · {item.file}, page {item.page} · {item.reason}
        </li>)}</ul>
        <p><button type="button" disabled={visibleExceptionPage === 0} onClick={() => setExceptionPage(visibleExceptionPage - 1)}>Previous</button>{" "}
          Page {visibleExceptionPage + 1} of {lastExceptionPage + 1}{" "}
          <button type="button" disabled={visibleExceptionPage >= lastExceptionPage} onClick={() => setExceptionPage(visibleExceptionPage + 1)}>Next</button>{" "}
          <label>Rows <select value={exceptionPageSize} onChange={event => { setExceptionPageSize(Number(event.target.value)); setExceptionPage(0); }}>
            {[25, 50, 100].map(size => <option key={size} value={size}>{size}</option>)}
          </select></label></p>
      </details>}
      <div style={{ position: "sticky", bottom: 0, zIndex: 2, background: "var(--card-bg, Canvas)", color: "CanvasText", borderTop: "1px solid #cbd5e1", padding: "12px", marginTop: "16px" }}>
        <fieldset disabled={Boolean(progress)}>
          <legend>Confirm destinations and offers</legend>
          {(review.srpRepairs?.length??0)>0 && <p>{review.srpRepairs!.length} missing branch standard SRPs can be filled from the verified PTG SRP register when the matching offers are imported. Existing positive SRPs are preserved.</p>}
          {pending && live && !uncertain && <p><label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I reviewed these offers, destinations and any standard SRP synchronization shown above.</label></p>}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
            <button type="button" className="admin-button" disabled={uncertain} onClick={() => { setReview(undefined); setConfirmed(false); }}>Cancel review</button>
            <button type="button" className="admin-button" disabled={uncertain} onClick={() => void prepare()}>Revalidate</button>
            <button type="button" className="admin-button" disabled={!live || !pending || uncertain || !confirmed} onClick={() => void save()}>Import {readyMemoCount} ready memo(s)</button>
          </div>
          {!pending && <p>{completed ? "All reviewed batches have been confirmed." : "Import is unavailable until at least one batch passes validation."}</p>}
          {review.exceptions.length > 0 && pending && <p>Only validated batches will be imported; exceptions are not saved.</p>}
        </fieldset>
      </div>
    </section>}
    <section className="admin-card">
      <h2>PTG promotion import history</h2>
      <p>Server-confirmed PTG memo imports and metadata changes. Sales Tracker history is listed separately below.</p>
      <button type="button" className="admin-button" disabled={historyBusy} onClick={() => void loadHistory()}>Load / refresh history</button>
      {historyError && <p role="alert">{historyError}</p>}
      {history.length>0 && <div style={{overflowX:"auto"}}><table className="admin-table"><thead><tr><th>Memo</th><th>Source file</th><th>Period</th><th>Promotion</th><th>Result</th><th>Importer / Time</th></tr></thead><tbody>
        {history.map(event => <tr key={event.id}><td>{event.printedMemoNumber || "—"}</td><td>{event.sourceFile}</td><td>{event.period}</td><td>{event.campaign || "—"}
          <details><summary>Correct PTG promotion name</summary><input aria-label="Corrected promotion name" maxLength={80} value={renameValues[event.memoId] ?? event.campaign} onChange={e => setRenameValues(previous => ({...previous,[event.memoId]:e.target.value}))}/><button type="button" disabled={historyBusy} onClick={() => void renameCampaign(event.memoId,event.campaign)}>Save PTG name</button></details>
        </td><td>{event.action} · {event.added ?? "—"} saved · {event.skipped ?? "—"} skipped</td><td>{event.importedBy}<br/><small>{new Date(event.createdAt).toLocaleString("en-PH",{timeZone:"Asia/Manila"})}</small></td></tr>)}
      </tbody></table></div>}
      {historyMore && <button type="button" disabled={historyBusy} onClick={() => void loadHistory(false)}>Load more</button>}
    </section>
    <section className="admin-card">
      <h2>Sales Tracker promotion import history</h2>
      <p>Confirmed offers linked to PDF memos, grouped by branch, campaign, period and importer. Older offers without PDF metadata are not included.</p>
      <button type="button" className="admin-button" disabled={salesHistoryBusy} onClick={()=>void loadSalesHistory()}>Load / refresh Sales Tracker history</button>
      {salesHistoryError&&<p role="alert">{salesHistoryError}</p>}
      {salesHistory.length>0&&<div style={{overflowX:"auto"}}><table className="admin-table"><thead><tr><th>Memo / Source</th><th>Branch</th><th>Period</th><th>Promotion</th><th>Confirmed offers</th><th>Importer / Time</th></tr></thead><tbody>
        {salesHistory.map((event,index)=>{const key=event.branch_id+"|"+event.file_digest;return <tr key={key+"|"+index}><td>{event.memo_number||"—"}<br/><small>{event.source_name}</small></td><td>{event.branch_name}</td><td>{formatPromotionPeriod(event.valid_from)||"—"} to {formatPromotionPeriod(event.valid_to)||"—"}</td>
          <td>{event.campaign||"—"}{event.revoked_offers===0&&<details><summary>Correct branch promotion name</summary><input aria-label="Corrected Sales Tracker promotion name" maxLength={80} value={salesRenameValues[key]??event.campaign} onChange={e=>setSalesRenameValues(previous=>({...previous,[key]:e.target.value}))}/><button type="button" disabled={salesHistoryBusy} onClick={()=>void renameSalesCampaign(event)}>Save branch name</button></details>}</td>
          <td>{event.offers-event.revoked_offers} active records{event.revoked_offers>0&&<><br/><small>{event.revoked_offers} revoked</small></>}</td><td>{event.importer}<br/><small>{new Date(event.linked_at).toLocaleString("en-PH",{timeZone:"Asia/Manila"})}</small></td></tr>})}
      </tbody></table></div>}
      {salesHistoryMore&&<button type="button" disabled={salesHistoryBusy} onClick={()=>void loadSalesHistory(false)}>Load more</button>}
    </section>
  </main>;
}
