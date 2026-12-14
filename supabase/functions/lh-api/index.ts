import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Leads Hunter gate. The website reaches FMCSA data only through this function, so limits are kept
// on the server and cannot be skipped by refreshing, signing out or editing the page.
//
// POST JSON {op}
//   hello  {gid}        -> who am I: guest look ups used, or signed-in plan and today's searches
//   lookup {gid}        -> start a carrier look up. Guests: takes 1 of their free look ups. Signed in: free.
//   search {f, t}       -> start a new-authority lead search (signed in only). Takes 1 of today's searches.
//   fuel                -> saved weekly diesel prices (for guests; signed-in users use the fuel function)
// GET ?p=<dataset>.json?<query>&t=<ticket>  -> FMCSA (data.transportation.gov) answer
//
// Tickets are short-lived and signed here (HMAC). Kinds:
//   g  guest look up, 4 minutes, single-carrier queries only
//   u  signed-in user, 60 minutes, single-carrier and list-of-DOT queries
//   s  one lead search, 20 minutes, the new-authority list for exactly the dates that were paid for

const SOCRATA = "https://data.transportation.gov/resource/";
const APP_TOKEN = "0T7jOuRygUpAqSEsxAnv1gPKX"; // public Socrata app identifier (not a password)
const DATASETS = new Set(["yu5v-wbh6", "dm5j-zc6c", "az4n-8mr2", "kjg3-diqy", "inys-ebih", "c5y8-a4uz", "3uet-3z4i", "6snj-ed7q", "wb4f-neki"]);
const AUTH_SETS = new Set(["yu5v-wbh6", "dm5j-zc6c"]);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-lh-t",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Expose-Headers": "Retry-After",
  "Access-Control-Max-Age": "86400",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

const URL_ = Deno.env.get("SUPABASE_URL")!, SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(URL_, SRK, { auth: { persistSession: false } });
const enc = new TextEncoder();
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
let keyP: Promise<CryptoKey> | null = null;
const hkey = () => keyP ??= crypto.subtle.digest("SHA-256", enc.encode("lh-ticket-v1:" + SRK))
  .then((raw) => crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]));
async function sha(s: string) { return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode("lh-guest:" + SRK.slice(-16) + s)))).slice(0, 32); }

type Ticket = { k: "g" | "u" | "s"; s: string; e: number; f?: string; t?: string };
async function sign(t: Ticket) {
  const body = b64u(enc.encode(JSON.stringify(t)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hkey(), enc.encode(body)));
  return body + "." + b64u(sig);
}
async function verify(tok: string | null): Promise<Ticket | null> {
  if (!tok || tok.length > 600) return null;
  const [body, sig] = tok.split(".");
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hkey(), unb64u(sig), enc.encode(body));
    if (!ok) return null;
    const t = JSON.parse(new TextDecoder().decode(unb64u(body))) as Ticket;
    return t.e > Date.now() ? t : null;
  } catch { return null; }
}

async function userOf(req: Request) {
  const h = req.headers.get("authorization") || "";
  const jwt = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!jwt || jwt.split(".").length !== 3) return null;
  const { data } = await db.auth.getUser(jwt);
  return data?.user ?? null;
}
function ipOf(req: Request) {
  return (req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0] || "").trim();
}
async function guestKeys(req: Request, gid: unknown) {
  const keys: string[] = [];
  const ip = ipOf(req);
  if (ip) keys.push("ip:" + await sha(ip));
  if (typeof gid === "string" && /^[0-9a-f-]{36}$/i.test(gid)) keys.push("id:" + gid.toLowerCase());
  return keys;
}
const ymdOk = (s: unknown) => typeof s === "string" && /^\d{8}$/.test(s);

// ---- which FMCSA questions each ticket may ask ----
const IDS = ["dot_number", "usdot_number", "docket_number", "phone", "cell_phone", "docket1prefix", "docket1", "docket2prefix", "docket2"];
const ALLOWED = new Set(["$select", "$where", "$limit", "$order", "$q", ...IDS]);
const LIT = "'(?:[^'<>]|''){1,80}'";
const W_IN = new RegExp(`^(dot_number|usdot_number|docket_number|telephone) in\\(${LIT}(,${LIT})*\\)$`, "i");
const W_NAME = new RegExp(`^starts_with\\((upper\\()?(legal_name|dba_name)\\)?,'(?:[^'<>]|''){2,80}'\\)$`, "i");
const W_MAIL = new RegExp(`^(upper\\(email_address\\)|email_address)=${LIT}$`, "i");

function check(path: string, t: Ticket | null): string | null {
  const m = path.match(/^([a-z0-9]{4}-[a-z0-9]{4})\.json(\?.*)?$/);
  if (!m || !DATASETS.has(m[1])) return "This data set is not allowed.";
  const ds = m[1];
  const qs = new URLSearchParams((m[2] || "").slice(1));
  const keys = [...qs.keys()];
  if (new Set(keys).size !== keys.length) return "Query not allowed.";
  for (const k of keys) if (!ALLOWED.has(k)) return "Query not allowed.";
  const where = (qs.get("$where") || "").trim(), sel = (qs.get("$select") || "").trim();
  const limit = qs.has("$limit") ? Number(qs.get("$limit")) : null;
  if (limit != null && (!Number.isFinite(limit) || limit < 1)) return "Bad limit.";
  // total number of records (shown on the Look up page): open to everyone
  if (ds === "az4n-8mr2" && sel === "count(*) as n" && [...qs.keys()].length === 1) return null;
  if (!t) return "Sign in or start a look up first.";
  // lead search: the new-authority list, only for the dates this ticket was given for
  if (where.includes("status_change_date")) {
    if (t.k !== "s" || !AUTH_SETS.has(ds)) return "Start a lead search first.";
    const between = where.match(/^status_change_date between '(\d{8})' and '(\d{8})' AND /);
    const since = where.match(/^status_change_date >= '(\d{8})'$/);
    if (between && between[1] === t.f && between[2] === t.t) return null;
    if (since && since[1] === t.f) return null;
    return "This search was not started.";
  }
  if (t.k === "s") return "Wrong ticket.";
  // everything else must point at particular carriers
  for (const k of qs.keys()) if (IDS.includes(k) && !/^[A-Za-z0-9-]{1,20}$/.test(qs.get(k)!)) return "Bad value.";
  const hasId = IDS.some((k) => qs.has(k));
  const q = qs.get("$q");
  let ok = hasId;
  let max = t.k === "g" ? 100 : 5000;
  if (where) {
    if (W_IN.test(where)) { ok = true; if ((where.match(/,/g) || []).length > (t.k === "g" ? 60 : 400)) return "List too long."; }
    else if (W_NAME.test(where) || W_MAIL.test(where)) { ok = true; max = Math.min(max, 50); }
    else return "Query not allowed.";
  }
  if (q != null) { if (q.trim().length < 2 || q.length > 80) return "Name too short."; ok = true; max = Math.min(max, 50); }
  if (!ok) return "Query not allowed.";
  if (limit == null ? max <= 50 : limit > max) return "Too many rows asked for.";
  return null;
}

async function proxy(req: Request) {
  const u = new URL(req.url);
  const path = u.searchParams.get("p") || "";
  const t = await verify(u.searchParams.get("t") || req.headers.get("x-lh-t"));
  const why = check(path, t);
  if (why) return json({ error: why, code: t ? "denied" : "ticket" }, t ? 403 : 401);
  // send FMCSA exactly the query that was checked
  const [ds, q = ""] = path.split("?");
  const qs = new URLSearchParams(q); qs.set("$$app_token", APP_TOKEN);
  const r = await fetch(SOCRATA + ds + "?" + qs.toString(), { headers: { Accept: "application/json" } });
  const h: Record<string, string> = { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" };
  const ra = r.headers.get("Retry-After"); if (ra) h["Retry-After"] = ra;
  return new Response(r.body, { status: r.status, headers: h });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (req.method === "GET") return await proxy(req);
    const body = await req.json().catch(() => ({}));
    const op = body?.op;
    if (op === "fuel") {
      const { data } = await db.from("lh_fuel_cache").select("data,fetched_at").eq("id", 1).maybeSingle();
      // saved copy older than 3 hours: let the fuel function fetch a fresh one in the background
      if (!data || Date.now() - new Date(data.fetched_at).getTime() > 3 * 3600e3) {
        // @ts-ignore EdgeRuntime is provided by Supabase
        EdgeRuntime.waitUntil(fetch(URL_ + "/functions/v1/fuel", { headers: { Authorization: "Bearer " + SRK, apikey: SRK } }).then((r) => r.body?.cancel()).catch(() => {}));
      }
      return data ? json({ ...data.data, checked: data.fetched_at }) : json({ error: "Fuel prices are not ready yet." }, 503);
    }
    const user = await userOf(req);
    if (op === "hello") {
      if (user) {
        const { data: sub } = await db.rpc("lh_sub_of", { p_uid: user.id });
        return json({ user: true, sub, ticket: await sign({ k: "u", s: user.id, e: Date.now() + 3600e3 }) });
      }
      const keys = await guestKeys(req, body.gid);
      const { data, error } = await db.rpc("lh_guest_take", { p_keys: keys, p_take: false });
      if (error) throw error;
      return json({ guest: true, used: data.used, limit: data.limit });
    }
    if (op === "lookup") {
      if (user) return json({ ok: true, ticket: await sign({ k: "u", s: user.id, e: Date.now() + 3600e3 }) });
      const keys = await guestKeys(req, body.gid);
      if (!keys.length) return json({ error: "Could not identify this browser." }, 400);
      const { data, error } = await db.rpc("lh_guest_take", { p_keys: keys, p_take: true });
      if (error) throw error;
      if (!data.ok) return json({ ok: false, code: "limit", used: data.used, limit: data.limit });
      return json({ ok: true, used: data.used, limit: data.limit, ticket: await sign({ k: "g", s: keys[0], e: Date.now() + 240e3 }) });
    }
    if (op === "search") {
      if (!user) return json({ ok: false, code: "login", error: "Sign in to search for new carrier leads." }, 401);
      if (!ymdOk(body.f) || !ymdOk(body.t) || body.f > body.t) return json({ error: "Bad dates." }, 400);
      const { data, error } = await db.rpc("lh_take_search", { p_uid: user.id });
      if (error) throw error;
      if (!data.ok) return json({ ok: false, code: "limit", sub: data.sub });
      return json({ ok: true, sub: data.sub, ticket: await sign({ k: "s", s: user.id, e: Date.now() + 1200e3, f: body.f, t: body.t }),
        uticket: await sign({ k: "u", s: user.id, e: Date.now() + 3600e3 }) });
    }
    return json({ error: "Unknown request." }, 400);
  } catch (e) {
    return json({ error: "Server error: " + ((e as Error).message || e) }, 500);
  }
});
