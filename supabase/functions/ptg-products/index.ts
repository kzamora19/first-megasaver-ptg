import { createClient } from "npm:@supabase/supabase-js@2";

const projectUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SECRET_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const publicKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY")!;
const salesInventoryUrl = "https://psoopubvdpwztzkdyifa.supabase.co/functions/v1/ptg-inventory";
const salesPublicKey = "sb_publishable_e_6K64Wul2fJEq2KiuvnTA_NmuaKqNm";
const allowedOrigins = new Set(
  (Deno.env.get("PTG_ALLOWED_ORIGINS") ?? "https://kzamora19.github.io,http://localhost:3000,http://127.0.0.1:3000")
    .split(",").map(value => value.trim()).filter(Boolean).concat(["https://flyer-studio-ken-s-project5.vercel.app", "https://first-megasaver-ptg.vercel.app"]),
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

type ActiveSession = {
  id: string;
  userId: string;
  role: string;
  legacyRole: string;
  branchId: string | null;
  username: string;
  mustChangePassword: boolean;
};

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
    .select("role_key,legacy_role,is_active,session_version,must_change_password")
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
    legacyRole: profile.legacy_role ?? "",
    branchId: row.branch_id,
    username: typeof username === "string" ? username : "",
    mustChangePassword: profile.must_change_password === true,
  };
}

function clean(value: unknown, max: number) {
  return String(value ?? "").trim().slice(0, max);
}

async function readSalesInventory(request: Request, mode: string, barcode?: string, branchCode?: string) {
  const isProduction = projectUrl.replace(/\/$/, "") === "https://agknxlowackphvwyvxge.supabase.co";
  const configuredUrl = Deno.env.get("PTG_STOCK_SALES_URL")?.trim();
  const configuredKey = Deno.env.get("PTG_STOCK_SALES_PUBLISHABLE_KEY")?.trim();
  const inventoryUrl = configuredUrl && configuredKey
    ? new URL("/functions/v1/ptg-inventory", configuredUrl).href
    : isProduction ? salesInventoryUrl : null;
  const inventoryKey = configuredUrl && configuredKey ? configuredKey : salesPublicKey;
  if (!inventoryUrl) {
    return new Response(JSON.stringify(fail("Sales Tracker inventory is not configured for this environment.")), {
      status: 503, headers: { "Content-Type": "application/json" },
    });
  }
  return fetch(inventoryUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: inventoryKey, "x-ptg-public-key": publicKey,
      Authorization: request.headers.get("authorization") ?? "", "x-ptg-session-id": request.headers.get("x-ptg-session-id") ?? "" },
    body: JSON.stringify({ mode, barcode, branch_code: branchCode }),
    signal: AbortSignal.timeout(20000),
  });
}

async function searchMemoProducts(origin: string, session: ActiveSession, body: Record<string, unknown>, request: Request) {
  if (session.mustChangePassword) return respond(origin, fail("Password change required."), 403);
  if (!["SYSTEM_ADMIN", "BRANCH_ADMIN", "BRANCH_USER"].includes(session.role)) return respond(origin, fail("PTG access is not enabled for this account."), 403);
  const canSeeSubdealer = session.role === "SYSTEM_ADMIN" ||
    (session.role === "BRANCH_ADMIN" && session.legacyRole.trim().toUpperCase() === "BRANCH MANAGER") ||
    (["BRANCH_USER", "BRANCH_ADMIN"].includes(session.role) && session.legacyRole.trim().toUpperCase() === "TEAM LEADER");
  const includeSubdealer = body.include_subdealer === true;
  const memoFormat = clean(body.memo_format,40);
  if(memoFormat && (!["MEMO_LIST","KIOSK_MEMO_LIST"].includes(memoFormat)||includeSubdealer))
    return respond(origin,fail("Choose a valid unrestricted workbook memo format."),400);
  if (includeSubdealer && !canSeeSubdealer) {
    return respond(origin, fail("Subdealer prices are restricted to authorized managers."), 403);
  }
  const page = Math.min(1_000_000, Math.max(1, Math.trunc(Number(body.page || 1)) || 1));
  let stock = {};
  if (body.in_stock === true) {
    const response = await readSalesInventory(request, "codes");
    const inventory = await response.json();
    if (!response.ok || !Array.isArray(inventory.barcodes)) {
      return respond(origin, fail(inventory.message || "Could not load the stock filter."), response.ok ? 502 : response.status);
    }
    stock = { p_stock_barcodes: inventory.barcodes.map((barcode: string) => /^\d+$/.test(barcode)
      ? barcode.replace(/^0+(?=\d)/, "") : barcode) };
  }
  const params = {
    p_query: clean(body.q, 100),
    p_branch_id: session.branchId ?? null,
    p_system_admin: session.role === "SYSTEM_ADMIN",
    p_page: page,
    p_stock_barcodes: null as string[] | null,
    // Subdealer is an exclusive search mode: do not apply regular/promo
    // filters or a campaign selector to a restricted subdealer search.
    p_promotions_only: !includeSubdealer && body.promotions_only === true,
    p_campaign: includeSubdealer ? null : clean(body.campaign, 80) || null,
    p_regular_only: !includeSubdealer && body.regular_only === true,
    ...stock,
  };
  // The legacy regular-only filter excludes promotions but can still select a kiosk workbook.
  const searchFormat = memoFormat || (params.p_regular_only ? "MEMO_LIST" : "");
  const { data, error } = includeSubdealer
    ? await admin.rpc("ptg_ordered_product_search_secure", { ...params, p_include_subdealer: true })
    : searchFormat
    ? await admin.rpc("ptg_ordered_product_search_by_format", { ...params, p_memo_type: searchFormat })
    : await admin.rpc("ptg_ordered_product_search", params);
  if (error || !data) return respond(origin, fail("Could not search imported memo products."), 500);
  const canSeeCashPrice = session.role === "SYSTEM_ADMIN" ||
    (session.role === "BRANCH_ADMIN" && session.legacyRole.trim().toUpperCase() === "BRANCH MANAGER");
  const products = canSeeCashPrice ? data.products : data.products.map(
    (product: Record<string, unknown>) => {
      const { cash_payment, unit_only_offer, ...visible } = product;
      // A paired unit-only variant contains its own cash price. Never expose
      // this nested value to roles that cannot view cash prices.
      let safeUnitOnly: Record<string, unknown> | null = null;
      if (unit_only_offer && typeof unit_only_offer === "object" && !Array.isArray(unit_only_offer)) {
        const { cash_payment: unitCash, ...unitFields } = unit_only_offer as Record<string, unknown>;
        safeUnitOnly = { ...unitFields, has_cash_payment: Number(unitCash ?? 0) !== 0 };
      }
      return {
        ...visible,
        has_cash_payment: Number(cash_payment ?? 0) !== 0,
        ...(safeUnitOnly ? { unit_only_offer: safeUnitOnly } : {}),
      };
    },
  );
  return respond(origin, { ok: true, products, total: data.total, campaigns: data.campaigns ?? [], page, pageSize: 5 });
}

// Read-only registry preview. This does not change effective legacy search or print eligibility.
// Sales Tracker token is validated by its own trusted project. No shared service credentials,
// caller-provided URL, or user metadata are accepted. RLS and can_access_branch are rechecked.
async function salesRegistryCandidates(origin:string,request:Request,body:Record<string,unknown>) {
  if(!(await registryReleaseEnabled("sales_read")))
    return respond(origin,fail("Sales registry preview is disabled."),503);
  // Only the verified production PTG project may default to the existing Sales project.
  // Staging never falls through to production credentials or data.
  const production=projectUrl.replace(/\/$/,"")==="https://agknxlowackphvwyvxge.supabase.co";
  const salesUrl=Deno.env.get("PTG_REGISTRY_SALES_URL")??(production?new URL(salesInventoryUrl).origin:undefined);
  const salesKey=Deno.env.get("PTG_REGISTRY_SALES_PUBLISHABLE_KEY")??(production?salesPublicKey:undefined);
  if(!salesUrl||!salesKey)return respond(origin,fail("Sales registry integration is not configured."),503);
  const authorization=request.headers.get("authorization")??"";
  if(!authorization.startsWith("Bearer "))return respond(origin,fail("Sign in to Sales Tracker."),401);
  const branchId=typeof body.branchId==="string"?body.branchId:"";
  const barcode=typeof body.barcode==="string"?body.barcode:"";
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(branchId)||!barcode.trim()||barcode.length>80)
    return respond(origin,fail("Valid branch and exact barcode required."),400);
  const sales=createClient(salesUrl,salesKey,{auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false},global:{headers:{Authorization:authorization}}});
  const {data:auth,error:authError}=await sales.auth.getUser(authorization.slice(7));
  if(authError||!auth.user)return respond(origin,fail("Sales Tracker session is invalid."),401);
  const {data:profile,error:profileError}=await sales.from("profiles").select("id,dealer_id,branch_id,role,active").eq("id",auth.user.id).maybeSingle();
  if(profileError||!profile?.active||!["ps","manager","district_manager","admin"].includes(profile.role)||!profile.dealer_id)
    return respond(origin,fail("Sales Tracker promotion access required."),403);
  const {data:allowed,error:accessError}=await sales.rpc("can_access_branch",{p_branch_id:branchId});
  if(accessError||allowed!==true)return respond(origin,fail("Branch access denied."),403);
  const {data:branch,error:branchError}=await sales.from("branches").select("code,dealer_id").eq("id",branchId).eq("dealer_id",profile.dealer_id).maybeSingle();
  if(branchError||!branch?.code)return respond(origin,fail("Canonical branch mapping unavailable."),403);
  const {data,error}=await admin.rpc("promotion_registry_sales_candidates",{p_branch:branch.code,p_barcode:barcode});
  if(error||!Array.isArray(data))return respond(origin,fail("Registry lookup unavailable."),503);
  // Explicit source identity and review information; no cash, raw excerpts or tokens returned.
  const offers=data.map((o:Record<string,unknown>)=>({offer_id:o.offer_id,memo_id:o.memo_id,barcode:o.barcode,
    description:o.description,valid_from:o.valid_from,valid_to:o.valid_to,tag_price:o.tag_price,campaign:o.campaign,
    source_file:o.source_file,source_page:o.source_page,price_conflict:o.price_conflict,source_digest:o.source_digest,restrictions:o.restrictions,payment_profile:o.payment_profile}));
  if(body.action==="sales-registry-authorize"){
    if(!(await registryReleaseEnabled("sales_write")))
      return respond(origin,fail("Central sale authorization is disabled."),503);
    if(profile.role!=="ps"||profile.branch_id!==branchId)
      return respond(origin,fail("Assigned product specialist required."),403);
    const uuid=(value:unknown)=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    if(!uuid(body.ticketId)||!uuid(body.offerId)||typeof body.soldOn!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(body.soldOn))
      return respond(origin,fail("Valid ticket identity, source offer and sale date required."),400);
    const offer=offers.find((o:Record<string,unknown>)=>o.offer_id===body.offerId);
    if(!offer||offer.price_conflict!==false||!(Number(offer.tag_price)>0)||offer.payment_profile!=="card_straight_tag_this_v1"||body.paymentProfile!=="card_straight_tag_this_v1"||String(body.paymentMode).trim().toLowerCase()!=="credit card")
      return respond(origin,fail("Central offer is unavailable or conflicting."),409);
    // Precheck the manager-reviewed catalog match before pinning a source.
    const {data:match,error:matchError}=await sales.from("central_promotion_branch_matches")
      .select("central_offer_id,source_digest").eq("central_offer_id",body.offerId)
      .eq("branch_id",branchId).eq("source_digest",offer.source_digest).is("revoked_at",null).maybeSingle();
    if(matchError||!match)return respond(origin,fail("Manager-reviewed branch match required."),409);
    // The Sales project pulls a receipt directly from this pinned HTTPS
    // endpoint using the same verified Sales user JWT. It never accepts a
    // receipt supplied by a browser, so a shared cross-project secret is unnecessary.
    const {data:receipt,error:receiptError}=await admin.rpc("promotion_registry_authorize_sale_v2",{p_ticket:body.ticketId,p_actor:auth.user.id,
      p_branch:branch.code,p_offer:body.offerId,p_barcode:barcode,p_sold_on:body.soldOn,p_payment_mode:body.paymentMode,p_payment_profile:body.paymentProfile});
    if(receiptError||!receipt)return respond(origin,fail("Central offer authorization unavailable."),receiptError?.code==="22023"?409:503);
    const c=receipt.candidate;
    if(!c||receipt.ticket_id!==body.ticketId||receipt.actor_id!==auth.user.id||receipt.branch_code!==branch.code||c.offer_id!==body.offerId||c.barcode!==barcode||c.payment_mode!=="Credit Card"||c.payment_profile!==body.paymentProfile)
      return respond(origin,fail("Central authorization receipt failed identity validation."),503);
    // Restrict the receipt to the sale snapshot contract. No raw PDF excerpt,
    // cash, private installments or service credentials are returned.
    return respond(origin,{ok:true,authorization:{
      ticket_id:receipt.ticket_id,actor_id:receipt.actor_id,branch_code:receipt.branch_code,sold_on:receipt.sold_on,
      issued_at:receipt.issued_at,expires_at:receipt.expires_at,source_digest:receipt.source_digest,
      candidate:{offer_id:c.offer_id,memo_id:c.memo_id,barcode:c.barcode,description:c.description,
        valid_from:c.valid_from,valid_to:c.valid_to,tag_price:c.tag_price,memo_srp:c.memo_srp,campaign:c.campaign,
        source_file:c.source_file,source_page:c.source_page,payment_mode:c.payment_mode,payment_profile:c.payment_profile,
        source_excerpt:"Central source SHA-256 "+receipt.source_digest+", page "+c.source_page,price_conflict:c.price_conflict}
    }});
  }
  return respond(origin,{ok:true,offers,preview:true,branchCode:branch.code});
}

async function registryCandidates(origin: string, session: ActiveSession, body: Record<string, unknown>, marketing = false) {
  if (session.mustChangePassword || !["SYSTEM_ADMIN","BRANCH_ADMIN","BRANCH_USER"].includes(session.role))
    return respond(origin,fail("PTG access required."),403);
  if (!(await registryReleaseEnabled("registry_read")))
    return respond(origin,fail("Registry consumer preview is disabled."),503);
  const barcode = typeof body.barcode === "string" ? body.barcode : "";
  if (!barcode.trim() || barcode.length > 80) return respond(origin,fail("Valid barcode required."),400);
  let query = admin.from("branches").select("branch_code").eq("status","ACTIVE").eq("operational_status","ON");
  if (session.branchId) query = query.eq("id",session.branchId);
  else if (session.role==="SYSTEM_ADMIN" && typeof body.branchCode==="string" && body.branchCode.trim())
    query = query.eq("branch_code",body.branchCode);
  else return respond(origin,fail("Select an authorized branch to review offers."),403);
  const {data:branch,error:branchError}=await query.maybeSingle();
  if (branchError || !branch) return respond(origin,fail("Authorized branch unavailable."),403);
  if(marketing){
    const scope=body.scope??"active";
    if(!["active","upcoming","expired","all","regular"].includes(String(scope)))return respond(origin,fail("Invalid promotion scope."),400);
    const legacy=await admin.rpc("megapost_legacy_public_candidates",{p_branch:branch.branch_code,p_barcode:barcode,p_scope:scope});
    if(legacy.error||!Array.isArray(legacy.data))return respond(origin,fail("PTG memo and SRP lookup unavailable."),503);
    if(scope==="regular")return respond(origin,{ok:true,branchCode:branch.branch_code,offers:legacy.data,preview:true});
    let active:Record<string,unknown>[]=[];
    if(scope==="active"||scope==="all"){
     const {data,error}=await admin.rpc("promotion_registry_marketing_candidates",{p_branch:branch.branch_code,p_barcode:barcode});
     if(error||!Array.isArray(data))return respond(origin,fail("Marketing approval lookup unavailable."),503);
     active=data;
    }
    let other:Record<string,unknown>[]=[];
    if(scope!=="active"){
     const dated=await admin.rpc("promotion_registry_megapost_dated_candidates",{p_branch:branch.branch_code,p_barcode:barcode,p_scope:scope});
     if(dated.error||!Array.isArray(dated.data))return respond(origin,fail("Dated promotion lookup unavailable."),503);
     other=dated.data;
    }
    // Preserve registry offers and explicitly distinct retail memo alternatives.
    // Identical candidates are not automatically collapsed by price.
    return respond(origin,{ok:true,branchCode:branch.branch_code,offers:[...active,...other,...legacy.data],preview:true});
  }
  const {data,error}=await admin.rpc("promotion_registry_active_candidates",{p_branch:branch.branch_code,p_barcode:barcode});
  if(error||!Array.isArray(data)) return respond(origin,fail("Central promotion offers unavailable."),503);
  const canSeeCash = session.role==="SYSTEM_ADMIN" || (session.role==="BRANCH_ADMIN"&&session.legacyRole.trim().toUpperCase()==="BRANCH MANAGER");
  const offers=data.map((o:Record<string,unknown>)=>({offer_id:o.offer_id,memo_id:o.memo_id,barcode:o.barcode,description:o.description,
    valid_from:o.valid_from,valid_to:o.valid_to,tag_price:o.tag_price,memo_srp:o.memo_srp,campaign:o.campaign,
    source_file:o.source_file,source_page:o.source_page,price_conflict:o.price_conflict,
    ...(!marketing&&canSeeCash?{cash_price:o.cash_price}:{}),
    ...(!marketing&&session.role==="SYSTEM_ADMIN"?{source_excerpt:o.source_excerpt,restrictions:o.restrictions,installments:o.installments}:{})}));
  return respond(origin,{ok:true,branchCode:branch.branch_code,offers,preview:true});
}

// Explicit queue selection/revalidation only; legacy search is not silently replaced.
async function registryPrintProduct(origin:string,session:ActiveSession,body:Record<string,unknown>){
  if(session.mustChangePassword||!["SYSTEM_ADMIN","BRANCH_ADMIN","BRANCH_USER"].includes(session.role))
    return respond(origin,fail("PTG access required."),403);
  if(!(await registryReleaseEnabled("ptg_queue")))
    return respond(origin,fail("Central price-tag queue is disabled."),503);
  if(typeof body.offerId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.offerId)||
     typeof body.barcode!=="string"||!body.barcode.trim()||body.barcode.length>80)
    return respond(origin,fail("Exact source offer and barcode required."),400);
  let q=admin.from("branches").select("branch_code").eq("status","ACTIVE").eq("operational_status","ON");
  if(session.branchId)q=q.eq("id",session.branchId);
  else if(session.role==="SYSTEM_ADMIN"&&typeof body.branchCode==="string"&&body.branchCode.trim())q=q.eq("branch_code",body.branchCode);
  else return respond(origin,fail("Authorized branch required."),403);
  const {data:branch,error:branchError}=await q.maybeSingle();
  if(branchError||!branch)return respond(origin,fail("Branch unavailable."),403);
  const {data,error}=await admin.rpc("promotion_registry_ptg_product",{p_branch:branch.branch_code,p_offer:body.offerId});
  if(error)return respond(origin,fail("Central price could not be verified."),503);
  if(!data||data.barcode!==body.barcode)return respond(origin,fail("Offer is no longer active for this exact barcode and branch."),409);
  if(data.eligible_for_price_tag!==true)return respond(origin,fail(data.registry_block_reason||"This central price needs review."),409);
  // A cached pre-profile UI labels Tag This as CASH / STRAIGHT. Do not issue
  // a newly eligible restricted offer until that UI has upgraded.
  if(data.registry_payment_profile&&body.printTermsVersion!==2)
    return respond(origin,fail("Update or reload PTG to use the verified payment-term print layout."),409);
  const {cash_payment,...visible}=data;
  const canSeeCash=session.role==="SYSTEM_ADMIN"||(session.role==="BRANCH_ADMIN"&&session.legacyRole.trim().toUpperCase()==="BRANCH MANAGER");
  return respond(origin,{ok:true,branchCode:branch.branch_code,product:{...visible,has_cash_payment:Number(cash_payment??0)!==0,...(canSeeCash?{cash_payment}:{})}});
}

async function comparableOffers(origin: string, session: ActiveSession, body: Record<string, unknown>) {
  if (session.mustChangePassword || !["SYSTEM_ADMIN", "BRANCH_ADMIN", "BRANCH_USER"].includes(session.role))
    return respond(origin, fail("PTG access is not enabled for this account."), 403);
  const requested = clean(body.barcode, 64).toUpperCase();
  if (!/^[A-Z0-9-]{1,64}$/.test(requested)) return respond(origin, fail("Provide a valid barcode."), 400);
  const canSeeSubdealer = session.role === "SYSTEM_ADMIN" ||
    (session.role === "BRANCH_ADMIN" && session.legacyRole.trim().toUpperCase() === "BRANCH MANAGER") ||
    (["BRANCH_USER", "BRANCH_ADMIN"].includes(session.role) && session.legacyRole.trim().toUpperCase() === "TEAM LEADER");
  const includeSubdealer = body.include_subdealer === true;
  if (includeSubdealer && !canSeeSubdealer)
    return respond(origin, fail("Subdealer pricing is restricted to authorized managers."), 403);
  const identity = (value: string) => /^\d+$/.test(value)
    ? value.replace(/^0+(?=\d)/, "") : value;
  const eligible = [];
  let count = 0;
  const maxPages = 10; // Server search is 5 rows/page, so cap at 50 per barcode.
  for (let page = 1; page <= maxPages; page++) {
    const params = {
      p_query: requested, p_branch_id: session.branchId ?? null,
      p_system_admin: session.role === "SYSTEM_ADMIN",
      p_page: page, p_stock_barcodes: null,
      p_promotions_only: false, p_campaign: null, p_regular_only: false,
    };
    const { data, error } = includeSubdealer
      ? await admin.rpc("ptg_ordered_product_search_secure", { ...params, p_include_subdealer: true })
      : await admin.rpc("ptg_ordered_product_search", params);
    if (error || !data) return respond(origin, fail("Could not compare searchable offers."), 503);
    count = Number(data.total || 0);
    const products = Array.isArray(data.products) ? data.products : [];
    for (const product of products) {
      if (identity(clean(product.barcode, 64).toUpperCase()) !== identity(requested)) continue;
      // Explicit allowlist: do not return cash_payment, internal memo rows or
      // privileged pricing metadata to the browser.
      eligible.push({
        id: clean(product.id, 120), barcode: clean(product.barcode, 64),
        memo_id: clean(product.memo_id, 120),
        campaign: clean(product.campaign, 80), remarks: clean(product.remarks, 400),
        tag_this: Number(product.tag_this || 0), srp: Number(product.srp || 0),
        months_6: Number(product.months_6 || 0), months_9: Number(product.months_9 || 0),
        months_12: Number(product.months_12 || 0), months_18: Number(product.months_18 || 0),
        months_24: Number(product.months_24 || 0),
        selling_starts_on: product.selling_starts_on || null,
        selling_ends_on: product.selling_ends_on || null,
        price_memos: product.price_memos || null,
      });
    }
    if (products.length < 5 || page * 5 >= count) break;
  }
  return respond(origin, {
    ok: true, products: eligible, searchedRows: Math.min(count, maxPages * 5),
    partial: count > maxPages * 5,
    note: "Currently searchable offers only; this is not all historical memo revisions.",
  });
}

async function productInsights(origin: string, session: ActiveSession, body: Record<string, unknown>, request: Request) {
  if (session.mustChangePassword || !["SYSTEM_ADMIN", "BRANCH_ADMIN", "BRANCH_USER"].includes(session.role)) {
    return respond(origin, fail("PTG access is not enabled for this account."), 403);
  }
  // Disabled until both the PTG and Sales Tracker endpoints pass coordinated
  // rollout checks. No new browser keys, service keys, or database grants.
  if (Deno.env.get("PTG_SALES_INSIGHTS_ENABLED") !== "true")
    return respond(origin, fail("Read-only product insights are not yet enabled."), 503);
  const response = await readSalesInventory(request, "insights", clean(body.barcode, 64));
  return respond(origin, await response.json(), response.status);
}

async function productInventory(origin: string, session: ActiveSession, body: Record<string, unknown>, request: Request) {
  if (session.mustChangePassword || !["SYSTEM_ADMIN", "BRANCH_ADMIN", "BRANCH_USER"].includes(session.role)) {
    return respond(origin, fail("PTG access is not enabled for this account."), 403);
  }
  const response = await readSalesInventory(request, body.include_serials === true ? "serials" : "stock", clean(body.barcode, 64),
    body.branch_code === undefined ? undefined : clean(body.branch_code, 64));
  return respond(origin, await response.json(), response.status);
}

async function searchProductMaster(origin: string, session: ActiveSession, body: Record<string, unknown>) {
  if (session.mustChangePassword) return respond(origin, fail("Password change required."), 403);
  const q = clean(body.q, 200);
  if (q.length < 2) return respond(origin, { ok: true, products: [] });
  const pattern = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
  const searchable = ["barcode", "description", "brand", "category", "sub_category"] as const;
  const field = searchable.find(value => value === body.field);
  if (body.field !== undefined && !field) return respond(origin, fail("Unsupported product search field."), 400);
  const fields = field ? [field] : searchable.slice(0, 3);
  const results = await Promise.all(fields.map(field => {
    const products = admin.from("product_master").select("barcode,description,brand,category,sub_category");
    return (field === "barcode" && body.exact === true ? products.eq(field,q) : products.ilike(field,pattern)).limit(50);
  }));
  if (results.some(result => result.error)) return respond(origin, fail("Product search failed."), 500);
  const unique = new Map<string, NonNullable<(typeof results)[number]["data"]>[number]>();
  for (const result of results) for (const product of result.data ?? []) unique.set(product.barcode, product);
  const products = [...unique.values()]
    .sort((a, b) => String(a.brand).localeCompare(String(b.brand)) || a.description.localeCompare(b.description))
    .slice(0, 50);
  return respond(origin, { ok: true, products });
}

async function importProductMaster(origin: string, session: ActiveSession, body: Record<string, unknown>) {
  if (session.mustChangePassword) return respond(origin, fail("Password change required."), 403);
  if (session.role !== "SYSTEM_ADMIN") return respond(origin, fail("Only the System Admin can import the product master."), 403);
  const maxRows = 10000;
  const sourceFile = clean(body.sourceFile, 240);
  const input = body.rows;
  if (!sourceFile || !Array.isArray(input) || input.length === 0 || input.length > maxRows) {
    return respond(origin, fail("Provide a source file name and 1–" + maxRows + " product rows."), 400);
  }
  const importedAt = new Date().toISOString();
  const deduped = new Map<string, { barcode: string; description: string; brand: string; category: string; sub_category: string; source_file: string; imported_at: string; updated_at: string }>();
  let invalidRows = 0;
  for (const value of input) {
    const row = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const barcode = clean(row.barcode, 100);
    const description = clean(row.description, 500);
    if (!barcode || !description) { invalidRows++; continue; }
    deduped.set(barcode, {
      barcode, description, brand: clean(row.brand, 100), category: clean(row.category, 160),
      sub_category: clean(row.sub_category, 160), source_file: sourceFile, imported_at: importedAt, updated_at: importedAt,
    });
  }
  if (!deduped.size) return respond(origin, fail("No valid rows found. Barcode and description are required."), 400);
  const rows = [...deduped.values()];
  if (body.mode === "macsbe-names") {
    if (invalidRows || rows.length !== input.length) return respond(origin, fail("Resolve invalid or duplicate product rows first."), 400);
    const { data, error } = await admin.rpc("import_macsbe_product_names", {
      p_source_file: sourceFile,
      p_rows: rows.map(({ barcode, description }) => ({ barcode, description })),
    });
    if (error) return respond(origin, fail("Could not update product names from the inventory report."), 500);
    await admin.from("security_audit_logs").insert({
      actor_user_id: session.userId, branch_id: null, event_category: "PRODUCT_MASTER",
      action: "MACSBE_NAMES_IMPORT", target_identifier: sourceFile, outcome: "SUCCESS",
      message: "Product names imported from the MACSBE inventory report.",
      metadata: { received: rows.length, changed: data },
    });
    return respond(origin, { ok: true, changed: data });
  }
  // Keep lookup URLs short and each result below the Data API row limit.
  const barcodes = rows.map(row => row.barcode);
  const lookupSize = 100;
  const batches = Array.from({ length: Math.ceil(barcodes.length / lookupSize) }, (_, index) =>
    barcodes.slice(index * lookupSize, (index + 1) * lookupSize),
  );
  const existing = new Set<string>();
  for (let index = 0; index < batches.length; index += 8) {
    const results = await Promise.all(batches.slice(index, index + 8).map(batch =>
      admin.from("product_master").select("barcode").in("barcode", batch),
    ));
    for (const result of results) {
      if (result.error) return respond(origin, fail("Could not validate existing product records."), 500);
      for (const row of result.data ?? []) existing.add(row.barcode);
    }
  }
  const { error } = await admin.from("product_master").upsert(rows, { onConflict: "barcode" });
  if (error) return respond(origin, fail("Product import failed; no success was recorded."), 500);
  const inserted = rows.filter(row => !existing.has(row.barcode)).length;
  const updated = rows.length - inserted;
  const duplicateRows = input.length - invalidRows - rows.length;
  await admin.from("security_audit_logs").insert({
    actor_user_id: session.userId, branch_id: null, event_category: "PRODUCT_MASTER", action: "IMPORT",
    target_identifier: sourceFile, outcome: "SUCCESS", message: "Product master import completed.",
    metadata: { received: input.length, unique_valid: rows.length, inserted, updated, invalid_rows: invalidRows, duplicate_rows: duplicateRows },
  });
  return respond(origin, { ok: true, summary: { received: input.length, uniqueValid: rows.length, inserted, updated, invalidRows, duplicateRows } });
}

// Authenticated MegaPost photo catalog, independently hosted in PTG.
// Fixed official origin, bounded response sizes, no credentials forwarded.
const megaPostStore="https://www.1stmegasaver.com.ph";
function megaPostStoreURL(raw:unknown,prefix:string):URL|null{
 if(typeof raw!=="string"||raw.length>1800)return null;
 try{const u=new URL(raw);return u.origin===megaPostStore&&!u.username&&!u.password&&!u.hash&&u.pathname.startsWith(prefix)?u:null;}catch{return null;}
}
async function megaPostFetch(u:URL,maxBytes:number){
 const response=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(12000),headers:{Accept:"application/json,image/jpeg,image/png,image/webp"}});
 if(!response.ok||!response.body)throw Error("Official catalog unavailable.");
 if(Number(response.headers.get("content-length")||0)>maxBytes){await response.body.cancel();throw Error("Official file too large.");}
 const reader=response.body.getReader();const chunks:Uint8Array[]=[];let n=0;
 while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>maxBytes){await reader.cancel();throw Error("Official file too large.");}chunks.push(value);}
 const bytes=new Uint8Array(n);let pos=0;for(const c of chunks){bytes.set(c,pos);pos+=c.length;}return {bytes,type:(response.headers.get("content-type")||"").split(";")[0].trim().toLowerCase()};
}
function megaPostModelMatch(name:string,model:string){const parts=model.match(/[a-z0-9]+/gi);return !!parts&&new RegExp("(?:^|[^a-z0-9])"+parts.join("[^a-z0-9]*")+"(?![a-z0-9])","i").test(name);}
async function megaPostPhoto(origin:string,body:Record<string,unknown>){
 if(body.action==="megapost-official-search"){
  const code=typeof body.barcode==="string"?body.barcode.trim():"",model=typeof body.model==="string"?body.model.trim():"";
  if(!code||code.length>80||model.length>100)return respond(origin,fail("Enter a valid barcode or model."),400);
  const find=async(field:string,value:string)=>{const u=new URL("/wp-json/wc/store/v1/products",megaPostStore);u.search=new URLSearchParams({[field]:value,per_page:"20"}).toString();const data=JSON.parse(new TextDecoder().decode((await megaPostFetch(u,2*1024*1024)).bytes));if(!Array.isArray(data))throw Error("Invalid official catalog response.");return data as Record<string,unknown>[];};
  let items=(await find("sku",code)).filter(p=>p.sku===code),match="barcode";
  if(!items.length&&model){items=(await find("search",model)).filter(p=>megaPostModelMatch(String(p.name||""),model));match="model";}
  const photos=items.flatMap(p=>{const page=megaPostStoreURL(p.permalink,"/product/");if(!page||!Array.isArray(p.images))return [];return p.images.flatMap((im:Record<string,unknown>)=>{const original=megaPostStoreURL(im.src,"/wp-content/uploads/"),preview=megaPostStoreURL(im.thumbnail,"/wp-content/uploads/")||original;return original?[{title:String(p.name||"").slice(0,300),barcode:String(p.sku||"").slice(0,80),match,source:page.href,original:original.href,preview:preview?.href||original.href}]:[];});}).slice(0,12);
  return respond(origin,{ok:true,photos,match});
 }
 const u=megaPostStoreURL(body.url,"/wp-content/uploads/");if(!u)return respond(origin,fail("Choose an image from the official catalog."),400);
 const result=await megaPostFetch(u,5*1024*1024);
 if(!["image/png","image/jpeg","image/webp"].includes(result.type))return respond(origin,fail("Unsupported image format."),415);
 let binary="";for(let i=0;i<result.bytes.length;i+=16384)binary+=String.fromCharCode(...result.bytes.subarray(i,i+16384));
 return respond(origin,{ok:true,mime:result.type,base64:btoa(binary)});
}
async function megaPostResources(origin:string,session:ActiveSession,body:Record<string,unknown>){
 const branch=typeof body.branchCode==="string"?body.branchCode.trim():"",action=String(body.operation||"");
 if(!branch||branch.length>40)return respond(origin,fail("Select an authorized branch."),400);
 let q=admin.from("branches").select("branch_code").eq("status","ACTIVE").eq("operational_status","ON").eq("branch_code",branch);
 if(session.branchId)q=q.eq("id",session.branchId);
 else if(session.role!=="SYSTEM_ADMIN")return respond(origin,fail("Assigned branch required."),403);
 const {data:match,error:branchError}=await q.maybeSingle();
 if(branchError||!match)return respond(origin,fail("Branch unavailable."),403);
 const id=body.id===null||body.id===undefined?null:String(body.id);
 if(id&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return respond(origin,fail("Invalid resource identity."),400);
 const isProject=body.action==="megapost-project";
 const isTemplate=body.action==="megapost-template";
 let args:Record<string,unknown>={p_actor:session.userId,p_branch:match.branch_code,p_action:action,p_id:id};
 if(isTemplate){
  if(!["list","get","save","delete"].includes(action))return respond(origin,fail("Invalid template action."),400);
  args={...args,p_scope:typeof body.scope==="string"?body.scope:null,p_title:typeof body.title==="string"?body.title:null,p_revision:Number.isInteger(body.revision)?body.revision:null,p_document:body.document??null};
  if(action==="save"&&JSON.stringify(body.document??null).length>3145728)return respond(origin,fail("Template exceeds 3 MB."),413);
 }else if(isProject){
  if(!["list","get","save","delete"].includes(action))return respond(origin,fail("Invalid project action."),400);
  args={...args,p_title:typeof body.title==="string"?body.title:null,p_revision:Number.isInteger(body.revision)?body.revision:null,p_document:body.document??null};
  if(action==="save"&&JSON.stringify(body.document??null).length>5242880)return respond(origin,fail("Project exceeds 5 MB."),413);
 }else{
  if(!["list","get","save"].includes(action))return respond(origin,fail("Invalid photo action."),400);
  args={...args,p_barcode:typeof body.barcode==="string"?body.barcode:"",p_description:typeof body.description==="string"?body.description:"",p_original:typeof body.original==="string"?body.original:"",p_cutout:typeof body.cutout==="string"?body.cutout:"",p_source:typeof body.source==="string"?body.source:""};
  if(String(args.p_original).length+String(args.p_cutout).length>4194304)return respond(origin,fail("Combined photo exceeds 4 MB."),413);
 }
 const {data,error}=await admin.rpc(isTemplate?"megapost_template_action":isProject?"megapost_project_action":"megapost_photo_action",args);
 if(error)return respond(origin,fail(error.code==="22023"||error.code==="42501"?error.message:"MegaPost resources unavailable."),error.code==="42501"?403:400);
 return respond(origin,{ok:true,result:data});
}
function megaPostAllowed(session:ActiveSession){return !session.mustChangePassword&&(session.role==="SYSTEM_ADMIN"||session.role==="BRANCH_ADMIN"||(session.role==="BRANCH_USER"&&session.legacyRole.trim().toUpperCase()==="TEAM LEADER"));}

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
    const body = await request.json() as Record<string, unknown>;
    if (body.action === "sales-registry-candidates" || body.action === "sales-registry-authorize") return await salesRegistryCandidates(origin,request,body);
    const session = await getSession(request);
    if (!session) return respond(origin, fail("Please sign in again."), 401);
    switch (String(body.action ?? "")) {
      case "search": return await searchMemoProducts(origin, session, body, request);
      case "comparable-offers": return await comparableOffers(origin, session, body);
      case "registry-candidates": return await registryCandidates(origin, session, body);
      case "registry-print": return await registryPrintProduct(origin,session,body);
      case "megapost-template":
      case "megapost-project":
      case "megapost-shared-photo":
        if(!megaPostAllowed(session)||!(await registryReleaseEnabled("megapost")))return respond(origin,fail("Studio access required."),403);
        return await megaPostResources(origin,session,body);
      case "megapost-official-search":
      case "megapost-official-image":
        if(!megaPostAllowed(session)||!(await registryReleaseEnabled("megapost")))return respond(origin,fail("Studio access required."),403);
        return await megaPostPhoto(origin,body);
      case "megapost-candidates":
        if (!(await registryReleaseEnabled("megapost")))
          return respond(origin,fail("MegaPost Studio is not enabled."),503);
        if (!(session.role==="SYSTEM_ADMIN"||session.role==="BRANCH_ADMIN"||(session.role==="BRANCH_USER"&&session.legacyRole.trim().toUpperCase()==="TEAM LEADER")))
          return respond(origin,fail("Team Leader or higher access required."),403);
        return await registryCandidates(origin,session,body,true);
      case "inventory": return await productInventory(origin, session, body, request);
      case "insights": return await productInsights(origin, session, body, request);
      case "master-search": return await searchProductMaster(origin, session, body);
      case "master-import": return await importProductMaster(origin, session, body);
      case "master-import-capability": {
        if(session.role!=="SYSTEM_ADMIN"||session.mustChangePassword)return respond(origin,fail("Active System Admin required."),403);
        if(Deno.env.get("PTG_ENABLE_REVIEWED_CATALOG_WRITES")!=="true")return respond(origin,fail("Reviewed catalog writes are disabled pending controlled release."),403);
        const result=await admin.rpc("ptg_catalog_receipt_capability");
        if(result.error||result.data?.version!==1||result.data?.receipt_parts!==25)
          return respond(origin,fail("Reviewed catalog receipt unavailable."),503);
        return respond(origin,{ok:true,capability:result.data});
      }
      case "master-import-reviewed": {
        if(session.role!=="SYSTEM_ADMIN"||session.mustChangePassword)return respond(origin,fail("Active System Admin required."),403);
        if(Deno.env.get("PTG_ENABLE_REVIEWED_CATALOG_WRITES")!=="true")return respond(origin,fail("Reviewed catalog writes are disabled pending controlled release."),403);
        const result=await admin.rpc("ptg_reviewed_catalog_receipt",{p_actor:session.userId,p_session:session.id,p_source:body.sourceFile,p_rows:body.rows});
        if(result.error)return respond(origin,fail("Reviewed catalog receipt unavailable. Do not use the legacy writer to retry."),result.error.code==="22023"?400:result.error.code==="42501"?403:503);
        const receipt=result.data;
        if(!receipt||typeof receipt.receiptId!=="string"||!Number.isSafeInteger(receipt.products)||receipt.products<1||receipt.products>25)return respond(origin,fail("Receipt could not be verified."),503);
        return respond(origin,{ok:true,receipt});
      }
      case "display-tags-board":
      case "display-tags-flag":
      case "display-tags-confirm": {
        if(session.mustChangePassword)return respond(origin,fail("Password change required."),403);
        if(Deno.env.get("PTG_ENABLE_DISPLAY_TAG_TRACKING")!=="true")return respond(origin,fail("Display tag tracking is disabled pending controlled release."),403);
        const branch=typeof body.branchCode==="string"?body.branchCode.trim().toUpperCase():"";
        if(!/^[A-Z0-9_-]{1,20}$/.test(branch))return respond(origin,fail("Branch is required."),400);
        const base={p_actor:session.userId,p_session:session.id,p_branch_code:branch};
        const result=body.action==="display-tags-board"?await admin.rpc("ptg_display_tag_board",base)
          :body.action==="display-tags-flag"?await admin.rpc("ptg_display_tag_flag",{...base,p_items:body.items})
          :await admin.rpc("ptg_display_tag_confirm",{...base,p_request:body.requestId,p_barcode:body.barcode,p_campaign:body.campaign,p_variant:body.variant,p_price:body.price,p_installed_on:body.installedOn});
        if(result.error)return respond(origin,fail(result.error.code==="42501"?"Not authorized for this branch.":result.error.code==="22023"?"Request rejected. Check the dates, prices and items.":"Display tag tracking is unavailable."),result.error.code==="22023"?400:result.error.code==="42501"?403:503);
        return respond(origin,{ok:true,result:result.data});
      }
      default: return respond(origin, fail("Unknown product action."), 400);
    }
  } catch {
    return respond(origin, fail("Product service is temporarily unavailable."), 503);
  }
});
