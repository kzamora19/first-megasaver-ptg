// Reviewed catalog publication across Sales Tracker and PTG in receipt-sized parts.
// Every part is an independent durable receipt in each destination, so a deliberate
// same-input replay recovers the original receipt instead of writing twice.
export const partSize = 25;
export const publicationDestinations = ["sales", "ptg"];
const journalPrefix = "branchline-catalog-publication:";
const states = new Set(["pending", "saved", "blocked", "verify"]);

const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, canonical(value[k])])) : value;

async function digest(value, cryptoApi) {
  if (!cryptoApi?.subtle) throw Error("Secure catalog publication requires Web Crypto.");
  const bytes = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonical(value))));
  return Array.from(new Uint8Array(bytes), v => v.toString(16).padStart(2, "0")).join("");
}

export function sourceLabel(sourceNames, index, total) {
  const base = sourceNames.length === 1 ? sourceNames[0] : "Data Desk · " + sourceNames.length + " reviewed workbooks";
  // A single part keeps the pilot's label so earlier pilot receipts still reconcile.
  if (total === 1) return base;
  const suffix = " · part " + (index + 1) + " of " + total;
  return base.slice(0, 240 - suffix.length) + suffix;
}

export async function planCatalogParts({ sourceNames, rows, destinations, actor }, cryptoApi = globalThis.crypto) {
  if (!Array.isArray(sourceNames) || !sourceNames.length || sourceNames.some(name => typeof name !== "string" || !name.trim())) throw Error("Reviewed source workbooks are required.");
  if (!Array.isArray(rows) || !rows.length) throw Error("A reviewed catalog is required.");
  if (!Array.isArray(destinations) || !destinations.length || destinations.some(d => !publicationDestinations.includes(d)) || new Set(destinations).size !== destinations.length) throw Error("Choose Sales Tracker, PTG, or both.");
  if (typeof actor !== "string" || !actor) throw Error("The reviewing administrator could not be identified.");
  const ordered = publicationDestinations.filter(d => destinations.includes(d));
  const total = Math.ceil(rows.length / partSize);
  const parts = [];
  for (let index = 0; index < total; index++) {
    const partRows = rows.slice(index * partSize, (index + 1) * partSize);
    const source = sourceLabel(sourceNames, index, total);
    parts.push({ index, source, rows: partRows, digest: await digest(["catalog-part-v1", source, partRows], cryptoApi) });
  }
  const id = await digest(["catalog-publication-v1", actor, ordered, parts.map(p => p.digest)], cryptoApi);
  return { id, actor, destinations: ordered, parts };
}

export function initialPublication(plan) {
  return { id: plan.id, parts: plan.parts.map(() => Object.fromEntries(plan.destinations.map(d => [d, { state: "pending" }]))) };
}

const anyUncertain = state => state.parts.some(part => Object.values(part).some(cell => cell.state === "verify"));
const errorText = error => error instanceof Error ? error.message : "The request could not be verified.";

export async function publishCatalogParts(plan, previous, { authorize, send, update }) {
  if (previous.id !== plan.id || previous.parts.length !== plan.parts.length) throw Error("Publication progress belongs to a different review.");
  const state = { id: previous.id, parts: previous.parts.map(part => ({ ...part })) };
  const stopped = new Set();
  for (const part of plan.parts) {
    for (const destination of plan.destinations) {
      // An uncertain write must be reconciled with the same input before anything else moves.
      if (anyUncertain(state)) return state;
      if (stopped.has(destination)) continue;
      const current = state.parts[part.index][destination].state;
      if (current === "saved") continue;
      try {
        await authorize(destination, part);
      } catch (error) {
        state.parts[part.index][destination] = { state: "blocked", detail: errorText(error) };
        stopped.add(destination);
        update(snapshot(state));
        continue;
      }
      try {
        const result = await send(destination, part);
        state.parts[part.index][destination] = result?.state === "saved" || result?.state === "blocked" ? result : { state: "verify", detail: "Unrecognized destination response." };
        if (result?.state === "blocked") stopped.add(destination);
      } catch (error) {
        state.parts[part.index][destination] = { state: "verify", detail: errorText(error) };
      }
      update(snapshot(state));
    }
  }
  return state;
}

// Deliberate same-input replay for uncertain parts only. Receipts make the replay
// return the original commit when it happened; a failure stays uncertain.
export async function reconcileUncertainParts(plan, previous, { authorize, send, update }) {
  if (previous.id !== plan.id) throw Error("Publication progress belongs to a different review.");
  const state = { id: previous.id, parts: previous.parts.map(part => ({ ...part })) };
  for (const part of plan.parts) for (const destination of plan.destinations) {
    if (state.parts[part.index][destination].state !== "verify") continue;
    try {
      await authorize(destination, part);
      const result = await send(destination, part);
      state.parts[part.index][destination] = result?.state === "saved" ? result : { state: "verify", detail: result?.detail || "Receipt still unconfirmed." };
    } catch (error) {
      state.parts[part.index][destination] = { state: "verify", detail: errorText(error) };
    }
    update(snapshot(state));
  }
  return state;
}

const snapshot = state => ({ id: state.id, parts: state.parts.map(part => ({ ...part })) });

export function summarizePublication(plan, state) {
  const counts = Object.fromEntries(plan.destinations.map(d => [d, { saved: 0, pending: 0, blocked: 0, verify: 0 }]));
  const oneSided = [], uncertain = [];
  state.parts.forEach((part, index) => {
    for (const d of plan.destinations) counts[d][part[d].state]++;
    const saved = plan.destinations.filter(d => part[d].state === "saved");
    if (saved.length && saved.length < plan.destinations.length) oneSided.push({ part: index + 1, saved, missing: plan.destinations.filter(d => part[d].state !== "saved") });
    for (const d of plan.destinations) if (part[d].state === "verify") uncertain.push({ part: index + 1, destination: d });
  });
  const complete = plan.destinations.every(d => counts[d].saved === plan.parts.length);
  return { complete, counts, oneSided, uncertain, next: complete ? "done" : uncertain.length ? "reconcile" : "resume" };
}

// The journal stores only digests, states and receipt notes, never catalog rows.
export function journalKey(plan) { return journalPrefix + plan.id; }

export function journalRecord(plan, state) {
  return JSON.stringify({ version: 1, id: plan.id, parts: plan.parts.map(p => p.digest), states: state.parts.map(part =>
    Object.fromEntries(Object.entries(part).map(([d, cell]) => [d, { state: cell.state, ...(cell.detail ? { detail: String(cell.detail).slice(0, 200) } : {}) }]))) });
}

export function restorePublication(plan, text) {
  const fresh = initialPublication(plan);
  if (typeof text !== "string" || !text) return fresh;
  let record;
  try { record = JSON.parse(text); } catch { return fresh; }
  if (record?.version !== 1 || record.id !== plan.id || !Array.isArray(record.parts) || !Array.isArray(record.states)
    || record.parts.length !== plan.parts.length || record.parts.some((d, i) => d !== plan.parts[i].digest) || record.states.length !== plan.parts.length) return fresh;
  return { id: plan.id, parts: record.states.map((part, i) => Object.fromEntries(plan.destinations.map(d => {
    const cell = part?.[d];
    if (!cell || !states.has(cell.state)) return [d, fresh.parts[i][d]];
    // A blocked destination is retried after the administrator re-authorizes.
    return [d, cell.state === "blocked" ? { state: "pending" } : { state: cell.state, ...(typeof cell.detail === "string" ? { detail: cell.detail.slice(0, 200) } : {}) }];
  }))) };
}
