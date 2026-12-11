import { createClient } from "npm:@supabase/supabase-js@2";
import { subdealerImportFailure } from "./subdealer-import-failure.mjs";

const projectUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SECRET_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const publicKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY")!;
const allowedOrigins = new Set(
  (Deno.env.get("PTG_ALLOWED_ORIGINS") ?? "https://kzamora19.github.io,http://localhost:3000,http://127.0.0.1:3000")
    .split(",").map(value => value.trim()).filter(Boolean).concat(["https://first-megasaver-ptg.vercel.app"]),
);
const admin = createClient(projectUrl, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
});
const respond = (origin: string, body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type, x-ptg-session-id",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  },
});
const fail = (message: string) => ({ ok: false, message });
const clean = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
const MAX_ROWS = 10_000;

type ActiveSession = { id: string; userId: string; role: string; branchId: string | null; username: string; mustChangePassword: boolean };

async function getSession(request: Request): Promise<ActiveSession | null> {
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return null;
  const client = createClient(projectUrl, publicKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: authData, error: authError } = await client.auth.getUser();
  if (authError || !authData.user) return null;
  const appSessionId = request.headers.get("x-ptg-session-id");
  if (!appSessionId || appSessionId.length > 100) return null;
  const { data: row, error: rowError } = await admin.from("app_sessions")
    .select("id,user_id,branch_id,session_version,remember_device,last_activity_at,expires_at,revoked_at")
    .eq("id", appSessionId).eq("user_id", authData.user.id).is("revoked_at", null).maybeSingle();
  if (rowError || !row) return null;
  const now = Date.now();
  const idleLimitMs = row.remember_device === true ? 7 * 24 * 60 * 60 * 1000 : 30 * 60 * 1000;
  const idleExpired = now - new Date(row.last_activity_at).getTime() > idleLimitMs;
  const absoluteExpired = new Date(row.expires_at).getTime() <= now;
  const { data: profile, error: profileError } = await admin.from("user_profiles")
    .select("role_key,is_active,session_version,must_change_password")
    .eq("id", authData.user.id).maybeSingle();
  if (profileError || !profile || !profile.is_active || Number(profile.session_version) !== Number(row.session_version) || idleExpired || absoluteExpired) {
    await admin.from("app_sessions").update({ revoked_at: new Date().toISOString(), revoke_reason: "EXPIRED_OR_INVALID" })
      .eq("id", appSessionId).is("revoked_at", null);
    return null;
  }
  if (row.branch_id) {
    const { data: branch } = await admin.from("branches").select("status,operational_status").eq("id", row.branch_id).maybeSingle();
    if (!branch || branch.status !== "ACTIVE" || branch.operational_status !== "ON") {
      await admin.from("app_sessions").update({ revoked_at: new Date().toISOString(), revoke_reason: "BRANCH_UNAVAILABLE" })
        .eq("id", appSessionId).is("revoked_at", null);
      return null;
    }
  }
  await admin.from("app_sessions").update({ last_activity_at: new Date().toISOString() })
    .eq("id", appSessionId).is("revoked_at", null);
  const { data: username } = await admin.rpc("get_ptg_login_username", { p_user_id: authData.user.id });
  return {
    id: row.id,
    userId: authData.user.id,
    role: profile.role_key,
    branchId: row.branch_id,
    username: typeof username === "string" ? username : "",
    mustChangePassword: profile.must_change_password === true,
  };
}

// Private release switches fail closed on configuration or database failure.
async function registryReleaseEnabled(name:string):Promise<boolean>{
  try{const {data,error}=await admin.rpc("promotion_registry_release_enabled",{p_name:name});return !error&&data===true;}catch{return false;}
}

Deno.serve(async request => {
  const origin = request.headers.get("origin") ?? "";
  if (!origin || !allowedOrigins.has(origin)) return new Response(JSON.stringify({ ok: false, message: "Request origin is not allowed." }), {
    status: 403, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type, x-ptg-session-id",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  } });
  if (request.method !== "POST") return respond(origin, fail("Method not allowed."), 405);

  try {
    const session = await getSession(request);
    if (!session) return respond(origin, fail("Please sign in again."), 401);
    if (session.mustChangePassword) return respond(origin, fail("Password change required."), 403);
    if (!["SYSTEM_ADMIN", "BRANCH_ADMIN"].includes(session.role)) {
      return respond(origin, fail("Only Branch Admin and System Admin can import price memos."), 403);
    }
    const body = await request.json() as Record<string, unknown>;
    const requestedAction = clean(body.action, 20).toLowerCase();
    if (requestedAction === "classification-read") {
      if(session.role!=="SYSTEM_ADMIN")return respond(origin,fail("System Admin access required."),403);
      const codes=body.barcodes;
      if(!Array.isArray(codes)||codes.length<1||codes.length>200||codes.some(code=>typeof code!=="string"||!/^[A-Za-z0-9-]{1,64}$/.test(code))||new Set(codes).size!==codes.length)
        return respond(origin,fail("Provide 1–200 distinct exact barcodes."),400);
      const {data,error}=await admin.rpc("ptg_memo_classification_evidence",{p_codes:codes});
      if(error||!Array.isArray(data)||data.length!==codes.length)return respond(origin,fail("Memo classification evidence is unavailable."),503);
      return respond(origin,{ok:true,evidence:data});
    }
    if (requestedAction === "registry-branches") {
      if (session.role !== "SYSTEM_ADMIN") return respond(origin, fail("System Admin access required."), 403);
      if (!(await registryReleaseEnabled("admin_import"))) return respond(origin, fail("Registry not enabled."), 503);
      const {data,error} = await admin.from("branches").select("branch_code,branch_name").eq("status","ACTIVE").order("branch_name");
      if (error) return respond(origin, fail("Branch list unavailable."), 503);
      return respond(origin,{ok:true,branches:data});
    }
    if (["registry-offers","registry-reconcile"].includes(requestedAction)) {
      if (session.role !== "SYSTEM_ADMIN") return respond(origin,fail("System Admin access required."),403);
      if (!(await registryReleaseEnabled("admin_import"))) return respond(origin,fail("Registry not enabled."),503);
      const params: Record<string,unknown> = {p_actor:session.userId};
      let rpc = "promotion_registry_admin_offers";
      if (requestedAction === "registry-offers") {
        if (typeof body.barcode !== "string" || !body.barcode.trim() || body.barcode.length > 80 || typeof body.branchCode !== "string" || !body.branchCode.trim())
          return respond(origin,fail("Exact barcode and branch required."),400);
        params.p_barcode=body.barcode;params.p_branch=body.branchCode;
      } else {
        rpc="promotion_registry_reconciliation";
        if (!Number.isSafeInteger(body.offset??0) || Number(body.offset??0)<0 || Number(body.offset??0)>50000)
          return respond(origin,fail("Invalid audit page."),400);
        params.p_offset=body.offset??0;
      }
      const {data,error}=await admin.rpc(rpc,params);
      if(error||!data)return respond(origin,fail("Registry review unavailable."),error?.code==="22023"?400:503);
      return respond(origin,{ok:true,review:data});
    }
    if (requestedAction === "registry-ad-approval") {
      if (session.role !== "SYSTEM_ADMIN") return respond(origin,fail("System Admin access required."),403);
      if (!(await registryReleaseEnabled("admin_import")) || !(await registryReleaseEnabled("megapost")))
        return respond(origin,fail("Marketing approval is disabled."),503);
      if (typeof body.offerId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.offerId) ||
          typeof body.branchCode !== "string" || !body.branchCode.trim() ||
          typeof body.evidence !== "string" || !body.evidence.trim() || body.evidence.length > 1000 ||
          !["approve","revoke"].includes(String(body.decision)) ||
          (body.decision==="approve" && (typeof body.price!=="number" || !Number.isFinite(body.price))))
        return respond(origin,fail("Offer, branch, documented authorization and decision required."),400);
      const {data,error}=await admin.rpc("promotion_registry_marketing_approve",{p_actor:session.userId,p_offer:body.offerId,
        p_branch:body.branchCode,p_price:body.decision==="approve"?body.price:null,p_evidence:body.evidence,p_action:body.decision});
      if(error||!data)return respond(origin,fail(error?.code==="22023"?error.message:"Advertising approval outcome unavailable; verify before retrying."),error?.code==="22023"?400:503);
      return respond(origin,{ok:true,result:data});
    }
    if (["registry-revert","registry-override"].includes(requestedAction)) {
      if (session.role !== "SYSTEM_ADMIN") return respond(origin, fail("System Admin access required."), 403);
      if (!(await registryReleaseEnabled("admin_import"))) return respond(origin, fail("Registry not enabled."), 503);
      const uuid = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason || reason.length > 1000) return respond(origin,fail("A documented reason is required."),400);
      let rpc: string; let params: Record<string, unknown>;
      if (requestedAction === "registry-revert") {
        if (!(await registryReleaseEnabled("reversion"))) return respond(origin,fail("Reversion is disabled until consumer history protection is verified."),403);
        if (!uuid(body.batchId)) return respond(origin,fail("Invalid batch identifier."),400);
        rpc = "promotion_registry_revert_batch";
        params = {p_actor:session.userId,p_batch:body.batchId,p_reason:reason};
      } else {
        if (!uuid(body.offerId) || typeof body.branchCode !== "string" || !body.branchCode.trim() || !["include","exclude","price","inherit"].includes(String(body.mode)))
          return respond(origin,fail("Provide an offer, branch and override mode."),400);
        if ((body.tagPrice!=null && (typeof body.tagPrice!=="number" || !Number.isFinite(body.tagPrice))) ||
            (body.cashPrice!=null && (typeof body.cashPrice!=="number" || !Number.isFinite(body.cashPrice))))
          return respond(origin,fail("Prices must be valid printed amounts."),400);
        rpc = "promotion_registry_set_override";
        params = {p_actor:session.userId,p_offer:body.offerId,p_branch:body.branchCode,p_mode:body.mode,p_tag:body.tagPrice??null,p_cash:body.cashPrice??null,p_reason:reason};
      }
      const {data,error} = await admin.rpc(rpc,params);
      if (error || !data) return respond(origin,fail(error?.code==="22023"?error.message:"Registry change rejected. Verify the result before retrying."),error?.code==="22023"?400:503);
      return respond(origin,{ok:true,result:data});
    }
    // Registry 3.0 is opt-in until every consumer has completed compatibility testing.
    if (["registry-create", "registry-status", "registry-process", "registry-control"].includes(requestedAction)) {
      if (session.role !== "SYSTEM_ADMIN") return respond(origin, fail("System Admin access required."), 403);
      if (!(await registryReleaseEnabled("admin_import")))
        return respond(origin, fail("Central promotion import is not enabled in this environment."), 503);
      const batchId = typeof body.batchId === "string" ? body.batchId : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batchId))
        return respond(origin, fail("Provide a valid batch identifier."), 400);
      const params: Record<string, unknown> = {p_actor: session.userId, p_batch: batchId};
      let rpc = "promotion_registry_batch_status";
      if (requestedAction === "registry-create") {
        rpc = "promotion_registry_create_batch";
        if (!Array.isArray(body.memos) || body.memos.length < 1 || body.memos.length > 250)
          return respond(origin, fail("Provide 1–250 reviewed memos."), 400);
        const memos: Record<string, unknown>[] = [];
        let offerCount = 0;
        for (const candidate of body.memos) {
          if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
            return respond(origin, fail("Invalid memo manifest."), 400);
          const memo = candidate as Record<string, unknown>;
          if (!Array.isArray(memo.offers) || !memo.offers.length || memo.offers.length > 3000)
            return respond(origin, fail("Provide 1–3000 reviewed offers per memo."), 400);
          offerCount += memo.offers.length;
          if (offerCount > 10000) return respond(origin, fail("Split batches above 10,000 offers."), 400);
          const offers: Record<string, unknown>[] = [];
          for (const raw of memo.offers) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw))
              return respond(origin, fail("Invalid source offer."), 400);
            const row = raw as Record<string, unknown>;
            if (typeof row.barcode !== "string" || !row.barcode.trim() || row.barcode.length > 80 ||
                !Number.isInteger(row.source_page) || Number(row.source_page) < 1 ||
                typeof row.source_excerpt !== "string" || !row.source_excerpt.trim() || row.source_excerpt.length > 4000)
              return respond(origin, fail("Source barcode, page and excerpt are required."), 400);
            // Identity is derived from source evidence, never supplied by the caller.
            const identity = JSON.stringify([row.source_page, row.barcode, row.source_excerpt]);
            const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
            const sourceKey = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
            offers.push({source_key:sourceKey,barcode:row.barcode,description:row.description,
              brand:row.brand,category:row.category,valid_from:row.valid_from,valid_to:row.valid_to,
              source_page:row.source_page,source_excerpt:row.source_excerpt,memo_srp:row.memo_srp,
              cash_price:row.cash_price,tag_price:row.tag_price,installments:row.installments,
              restrictions:row.restrictions});
          }
          memos.push({file_digest:memo.file_digest,file:memo.file,memo_number:memo.memo_number,
            campaign:memo.campaign,applicability:memo.applicability,branch_codes:memo.branch_codes,offers,
            source_count:Number.isSafeInteger(memo.source_count)&&Number(memo.source_count)>=offers.length?memo.source_count:offers.length,
            exceptions:Array.isArray(memo.exceptions)?memo.exceptions.slice(0,10000).map((raw:unknown)=>{
              const item = raw && typeof raw==="object" ? raw as Record<string,unknown> : {};
              return {barcode:clean(item.barcode,80),page:Number.isSafeInteger(item.page)?item.page:null,reason:clean(item.reason,500)};
            }):[]});
        }
        params.p_memos = memos;
      } else if (requestedAction === "registry-process") {
        rpc = "promotion_registry_process_memo";
        if (typeof body.fileDigest !== "string" || !/^[0-9a-f]{64}$/.test(body.fileDigest))
          return respond(origin, fail("Provide a valid memo digest."), 400);
        params.p_digest = body.fileDigest;
      } else if (requestedAction === "registry-control") {
        rpc = "promotion_registry_control_batch";
        if (body.control !== "cancel" && body.control !== "resume")
          return respond(origin, fail("Invalid batch action."), 400);
        params.p_action = body.control;
      }
      const {data,error} = await admin.rpc(rpc,params);
      if (error || !data) {
        const status = error?.code === "42501" ? 403 : error?.code === "22023" || error?.code === "23505" ? 400 : 503;
        return respond(origin, fail(status === 503 ? "Registry result unavailable. Check batch status before retrying." :
          status === 403 ? "System Admin access required." : "Registry request rejected. Review the batch manifest."), status);
      }
      return respond(origin, {ok:true, batch:data});
    }
    if (requestedAction === "price-revisions") {
      if (session.role !== "SYSTEM_ADMIN") return respond(origin, fail("System Admin access required."), 403);
      const memoNumber = clean(body.memoId, 140);
      const offset = Number(body.offset ?? 0);
      if (!memoNumber || !Number.isSafeInteger(offset) || offset < 0 || offset > 50000)
        return respond(origin, fail("Provide a memo number and valid audit page."), 400);
      const { data, error } = await admin.rpc("ptg_admin_memo_price_revisions", {
        p_memo_number: memoNumber, p_offset: offset,
      });
      if (error || !data) return respond(origin, fail("Memo price revisions are unavailable. The protected audit migration may not be installed."), 503);
      const rows = Array.isArray(data.events) ? data.events : [];
      const people = [...new Set(rows.map((row: Record<string, unknown>) =>
        clean(row.importedById, 120)).filter(Boolean))];
      const { data: users, error: namesError } = people.length
        ? await admin.from("user_profiles").select("id,display_name").in("id", people)
        : { data: [], error: null };
      if (namesError) return respond(origin, fail("Could not resolve memo importers."), 503);
      const lookup = new Map((users || []).map(user => [user.id, user.display_name]));
      const events = rows.map((row: Record<string, unknown>) => {
        const { importedById, ...rest } = row;
        return { ...rest, importedBy: clean(lookup.get(importedById) || "Former / unknown user", 120) };
      });
      return respond(origin, { ok: true, events, hasMore: data.hasMore === true,
        nextOffset: data.nextOffset ?? offset + events.length,
        historyStartsAtInstallation: true });
    }
    if (requestedAction === "history") {
      // Import audit events are security-sensitive. Only a verified System Admin
      // session may read the curated view; no raw audit metadata is returned.
      if (session.role !== "SYSTEM_ADMIN") return respond(origin, fail("System Admin access required."), 403);
      const rawOffset = Number(body.offset);
      if (!Number.isSafeInteger(rawOffset) || rawOffset < 0 || rawOffset > 50000)
        return respond(origin, fail("Invalid audit page offset."), 400);
      const pageSize = 40;
      const exactMemoId = clean(body.memoId, 120);
      let query = admin.from("security_audit_logs")
        .select("id,actor_user_id,action,target_identifier,metadata,created_at")
        .eq("event_category", "PRICE_MEMO")
        .eq("outcome", "SUCCESS")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false });
      if (exactMemoId) query = query.eq("target_identifier", exactMemoId);
      const { data: found, error: historyError } = await query.range(rawOffset, rawOffset + pageSize);
      if (historyError) return respond(origin, fail("Memo import history is unavailable."), 503);
      const events = (found ?? []).slice(0, pageSize);
      const people = [...new Set(events.map(event => event.actor_user_id).filter(Boolean))];
      const { data: users, error: usersError } = people.length
        ? await admin.from("user_profiles").select("id,display_name").in("id", people)
        : { data: [], error: null };
      if (usersError) return respond(origin, fail("Audit identity lookup is unavailable."), 503);
      const names = new Map((users ?? []).map(user => [user.id, user.display_name]));
      return respond(origin, {
        ok: true,
        events: events.map(event => {
          const meta = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata)
            ? event.metadata as Record<string, unknown> : {};
          return {
            id: event.id,
            memoId: clean(event.target_identifier, 120),
            storedMemoId: clean(meta.stored_memo_id, 140) || clean(event.target_identifier, 120),
            action: clean(event.action, 30),
            createdAt: event.created_at,
            importedBy: clean(names.get(event.actor_user_id) || "Former / unknown user", 120),
            sourceFile: clean(meta.source_file, 240),
            period: clean(meta.period, 120),
            memoType: clean(meta.memo_type, 40),
            productCount: Number.isFinite(Number(meta.total_products)) ? Number(meta.total_products) : null,
            supersededRows: Number.isFinite(Number(meta.superseded_product_rows))
              ? Number(meta.superseded_product_rows) : null,
          };
        }),
        hasMore: (found ?? []).length > pageSize,
        nextOffset: rawOffset + events.length,
      });
    }
    if (["promotion-history","promotion-rename","promotion-campaigns"].includes(requestedAction)) {
      if (session.role !== "SYSTEM_ADMIN") return respond(origin,fail("System Admin access required."),403);
      if (requestedAction === "promotion-campaigns") {
        const {data,error} = await admin.from("ptg_memo_campaigns").select("campaign").order("campaign").limit(1000);
        if (error) return respond(origin,fail("Promotion names are unavailable."),503);
        return respond(origin,{ok:true,campaigns:[...new Set((data ?? []).map(row => row.campaign))].filter(name => name && name !== "SUBDEALER")});
      }
      if (requestedAction === "promotion-rename") {
        const memoId = clean(body.memoId,120);
        const campaign = typeof body.campaign === "string" ? body.campaign.trim().replace(/\s+/g," ").toUpperCase() : null;
        if (!/^PDF-[0-9a-f]{64}$/.test(memoId) || campaign === null || campaign.length > 80 || campaign === "SUBDEALER")
          return respond(origin,fail("Provide a valid PDF memo and promotion name."),400);
        const {data,error} = await admin.rpc("ptg_rename_pdf_promotion",{p_memo_id:memoId,p_campaign:campaign,p_actor:session.userId});
        if (error) return respond(origin,fail("Promotion name was not changed."),error.code === "42501" ? 403 : error.code === "22023" ? 400 : 503);
        return respond(origin,{ok:true,result:data});
      }
      const offset = Number(body.offset ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 50000) return respond(origin,fail("Invalid history page."),400);
      const pageSize = 40;
      const {data:found,error} = await admin.from("security_audit_logs")
        .select("id,actor_user_id,action,target_identifier,metadata,created_at")
        .eq("event_category","PRICE_MEMO").eq("outcome","SUCCESS").like("target_identifier","PDF-%")
        .order("created_at",{ascending:false}).order("id",{ascending:false}).range(offset,offset+pageSize);
      if (error) return respond(origin,fail("Promotion import history is unavailable."),503);
      const events = (found ?? []).slice(0,pageSize);
      const ids = [...new Set(events.map(row => row.target_identifier))];
      const actors = [...new Set(events.map(row => row.actor_user_id).filter(Boolean))];
      const [{data:campaigns,error:campaignError},{data:users,error:userError}] = await Promise.all([
        ids.length ? admin.from("ptg_memo_campaigns").select("memo_number,campaign").in("memo_number",ids) : Promise.resolve({data:[],error:null}),
        actors.length ? admin.from("user_profiles").select("id,display_name").in("id",actors) : Promise.resolve({data:[],error:null})
      ]);
      if (campaignError || userError) return respond(origin,fail("Promotion history metadata unavailable."),503);
      const names = new Map((users ?? []).map(row => [row.id,row.display_name]));
      const current = new Map((campaigns ?? []).map(row => [row.memo_number,row.campaign]));
      return respond(origin,{ok:true,events:events.map(event => {
        const meta = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata) ? event.metadata as Record<string,unknown> : {};
        const number = (value:unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
        return {id:String(event.id),memoId:event.target_identifier,printedMemoNumber:clean(meta.printed_memo_number,120),campaign:current.get(event.target_identifier) ?? "",
          recordedCampaign:clean(meta.campaign,80),sourceFile:clean(meta.source_file,240),period:clean(meta.period,120),createdAt:event.created_at,
          importedBy:clean(names.get(event.actor_user_id) ?? "Former / unknown user",120),action:event.action,
          added:number(meta.added_products),skipped:number(meta.skipped_products),total:number(meta.total_products)};
      }),hasMore:(found ?? []).length>pageSize,nextOffset:offset+events.length});
    }
    if (requestedAction==="memo-capability"){
      if(session.role!=="SYSTEM_ADMIN")return respond(origin,fail("System Admin required."),403);
      const capability=await admin.rpc("ptg_reviewed_memo_capability");
      if(capability.error||capability.data?.version!==1||capability.data?.skip_only!==true)return respond(origin,fail("Reviewed memo receipt unavailable."),503);
      return respond(origin,{ok:true,capability:capability.data});
    }
    const reviewed=requestedAction==="import-reviewed";
    if (requestedAction !== "import"&&!reviewed) return respond(origin, fail("Unsupported memo operation."), 400);
    if(reviewed&&session.role!=="SYSTEM_ADMIN")return respond(origin,fail("System Admin required."),403);
    const memoId = clean(body.memoId, 120);
    const sourceFile = clean(body.sourceFile, 240);
    const memoType = clean(body.memoType, 40).toUpperCase();
    const period = clean(body.period, 120);
    const importKind = clean(body.importKind, 40).toUpperCase();
    const isSubdealer = importKind === "SUBDEALER_PDF";
    const isPromotionPdf = !isSubdealer && /^PDF-[0-9a-f]{64}$/.test(memoId);
    if (!isSubdealer && /^PDF-/i.test(memoId) && !isPromotionPdf) {
      return respond(origin, fail("Invalid promotion PDF identifier."), 400);
    }
    if (isPromotionPdf && session.role !== "SYSTEM_ADMIN") {
      return respond(origin, fail("Only System Admin can import shared promotion PDFs."), 403);
    }
    if (isPromotionPdf && (!/\.pdf$/i.test(sourceFile) || memoType !== "MEMO_LIST" ||
        !/^\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}$/.test(period) ||
        clean(body.duplicateAction, 20).toUpperCase() !== "SKIP")) {
      return respond(origin, fail("Shared promotion PDF imports require confirmed dates and append-only import."), 400);
    }
    const campaign = typeof body.campaign === "string" ? body.campaign.trim().replace(/\s+/g," ") : "";
    const printedMemoNumber = typeof body.printedMemoNumber === "string" ? body.printedMemoNumber.trim() : "";
    if (isPromotionPdf && printedMemoNumber.length > 120) return respond(origin,fail("Printed memo number is too long."),400);
    // The generic importer cannot impersonate the restricted subdealer workflow.
    if (campaign.toUpperCase() === "SUBDEALER" && !isSubdealer) {
      return respond(origin, fail("Use SUBDEALER MEMO IMPORTER for restricted prices."), 403);
    }
    if (isSubdealer && (!/^SUB(?:CON-\d+|D?20\d{2}-\d+)$/i.test(clean(body.memoId, 120)) ||
        !/\.pdf$/i.test(clean(body.sourceFile, 240)))) {
      return respond(origin, fail("A valid subdealer PDF and memo number are required."), 400);
    }
    if (campaign.length > 80) return respond(origin, fail("Promotion name must be 80 characters or fewer."), 400);
    const action = clean(body.duplicateAction, 20).toUpperCase();
    if (!memoId || !sourceFile || !["MEMO_LIST", "KIOSK_MEMO_LIST"].includes(memoType) ||
        !Array.isArray(body.products) || !body.products.length || body.products.length > MAX_ROWS ||
        !["SKIP", "REPLACE"].includes(action)) {
      return respond(origin, fail("A memo number, source file and valid product rows are required."), 400);
    }
    if (isPromotionPdf && body.products.some(value => {
      if (!value || typeof value !== "object") return true;
      const row = value as Record<string, unknown>;
      const fields = ["srp","cash_payment","tag_this","months_6","months_9","months_12","months_18","months_24"];
      return typeof row.tag_this !== "number" || row.tag_this <= 0 || fields.some(field => {
        const amount = row[field];
        return amount != null && (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > 9999999999.99 ||
          Math.abs(amount - Math.round(amount * 100) / 100) > 1e-8);
      });
    })) return respond(origin, fail("A reviewed PDF row has an invalid price or missing Tag This amount."), 400);
    const products = body.products.map(value => {
      const row = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
      return {
        period,
        source_file: sourceFile,
        brand: clean(row.brand, 120),
        category: clean(row.category, 160),
        barcode: clean(row.barcode, 100),
        model: clean(row.model, 240),
        srp: Number(row.srp) || 0,
        cash_payment: Number(row.cash_payment) || 0,
        tag_this: Number(isSubdealer ? row.tag_this ?? row.cash_payment : row.tag_this) || 0,
        months_6: Number(row.months_6) || 0,
        months_9: Number(row.months_9) || 0,
        months_12: Number(row.months_12) || 0,
        months_18: Number(row.months_18) || 0,
        months_24: Number(row.months_24) || 0,
        remarks: clean(row.remarks, 500),
        eligible_for_price_tag: true,
        price_tag_status: "ELIGIBLE",
      };
    });
    if (products.some(row => !row.brand || !row.barcode || !row.model ||
        [row.srp, row.cash_payment, row.tag_this, row.months_6, row.months_9, row.months_12, row.months_18, row.months_24]
          .some(value => !Number.isFinite(value) || value < 0))) {
      return respond(origin, fail("One or more product rows contain missing identifiers or invalid prices."), 400);
    }

    if(reviewed){
      if(action!=="SKIP")return respond(origin,fail("Reviewed memo intake supports SKIP only. Use the original revision review for replacements."),400);
      if(!isSubdealer&&/^SUB(?:CON-|D?20\d{2}-)/i.test(memoId))return respond(origin,fail("Restricted memo requires Subdealer route."),400);
      const result=await admin.rpc("ptg_reviewed_memo_receipt",{p_actor:session.userId,p_session:session.id,p_kind:isSubdealer?"subdealer":isPromotionPdf?"promotion":"regular",
        p_request:{memo_id:memoId,period,source_file:sourceFile,memo_type:memoType,duplicate_action:action,products,campaign,printed_memo_number:printedMemoNumber}});
      if(result.error){
        if(isSubdealer){const diagnostic=subdealerImportFailure(result.error);return respond(origin,fail(diagnostic.message),diagnostic.status);}
        return respond(origin,fail("Reviewed memo was not confirmed. Reconcile the same receipt; do not use a replacement."),result.error.code==="42501"?403:result.error.code==="22023"?400:503);
      }
      if(typeof result.data?.receiptId!=="string"||!result.data?.summary)return respond(origin,fail("Memo receipt could not be confirmed."),503);
      return respond(origin,{ok:true,receipt:{receiptId:result.data.receiptId,recovered:result.data.recovered===true},summary:result.data.summary});
    }
    const { data, error } = isPromotionPdf
      ? await admin.rpc("ptg_import_named_promotion_pdf", {
          p_memo_id: memoId, p_period: period, p_source_file: sourceFile,
          p_imported_by: session.userId, p_products: products,
          p_campaign: campaign, p_printed_memo_number: printedMemoNumber,
        })
      : await admin.rpc(isSubdealer ? "import_subdealer_price_memo" : "import_price_memo", {
      ...(isSubdealer ? {} : { p_branch_id: null }),
      p_memo_id: memoId,
      p_period: period,
      ...(isSubdealer ? {} : { p_memo_type: memoType }),
      p_source_file: sourceFile,
      p_imported_by: session.userId,
      p_duplicate_action: action,
      p_products: products,
      ...(!isSubdealer && campaign ? { p_campaign: campaign } : {}),
    });
    if (isPromotionPdf && error?.code === "PGRST202") {
      return respond(origin, fail("Shared PDF import is not enabled on this backend. No offers were imported."), 400);
    }
    if (isPromotionPdf && error?.code === "42501") return respond(origin, fail("System Admin authorization is required."), 403);
    if (isPromotionPdf && ["22023", "22007", "22008"].includes(error?.code ?? "")) {
      return respond(origin, fail("The PDF memo failed backend validation. Review dates, identifiers and prices."), 400);
    }
    if (isSubdealer && error) {
      const diagnostic = subdealerImportFailure(error);
      return respond(origin, fail(diagnostic.message), diagnostic.status);
    }
    if (error) return respond(origin, fail("Price memo import failed. The existing memo was not changed."), 500);
    const result = data as { skipped?: boolean; duplicate?: boolean; totalProducts?: number; addedProducts?: number; storedMemoId?: string; printedMemoNumber?: string };
    // PDF imports are audited atomically with their price and campaign writes in the database.
    if (!isPromotionPdf && !result.skipped) {
      await admin.from("security_audit_logs").insert({
        actor_user_id: session.userId,
        branch_id: null,
        event_category: "PRICE_MEMO",
        action: isPromotionPdf ? "IMPORT" : result.duplicate ? "REPLACE" : "IMPORT",
        target_identifier: memoId,
        outcome: "SUCCESS",
        message: "Shared price memo import completed.",
        metadata: {
          source_file: sourceFile,
          stored_memo_id: result.storedMemoId ?? memoId,
          printed_memo_number: result.printedMemoNumber ?? memoId,
          period,
          memo_type: isSubdealer ? "SUBDEALER" : memoType,
          total_products: result.totalProducts,
          ...(isPromotionPdf ? { added_products: result.addedProducts } : {}),
          superseded_product_rows: (result as { supersededProductsRemoved?: number }).supersededProductsRemoved ?? 0,
          scope: "ALL_BRANCHES",
        },
      });
    }
    return respond(origin, { ok: true, summary: {
      skipped: result.skipped === true,
      ...(isPromotionPdf ? { addedProducts: result.addedProducts } : {}),
      duplicate: result.duplicate === true,
      totalProducts: result.totalProducts ?? 0,
      ...(result.storedMemoId ? {storedMemoId:result.storedMemoId,printedMemoNumber:result.printedMemoNumber??memoId,memoType}:{}),
    } });
  } catch {
    return respond(origin, fail("Price memo import service is temporarily unavailable."), 503);
  }
});
