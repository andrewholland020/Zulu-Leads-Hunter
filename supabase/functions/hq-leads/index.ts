import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// ZULU HQ -> Leads Hunter plans and subscriptions.
// Called from hq.html (Zulu-Portal project). The caller's HQ sign-in is checked by asking the Zulu-Portal
// database (rpc zulu_hq_ok) with the caller's own token, so only the HQ owner can use this.
// POST JSON {op}: load | plan_save {plan} | plan_delete {id} | settings_save {settings}
//                 activate {user_id, plan_id, billing, months|expires_at, starts_at?, amount?, note?, request_id?}
//                 reject {request_id, note} | sub_update {id, expires_at?, status?}
const PORTAL = "https://ppwhvoemfkuiwckudlhm.supabase.co";
const PORTAL_KEY = "sb_publishable_5sgHPnVLB8R6xtEyjCZggQ_hIZ88-DZ"; // public key of the portal project
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const UUID = /^[0-9a-f-]{36}$/i;
const txt = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? "").split("\n")).map((x) => txt(x, 160)).filter(Boolean).slice(0, 20);
const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

async function isHQ(req: Request) {
  const h = req.headers.get("authorization") || "";
  if (!h.startsWith("Bearer ") || h.split(".").length !== 3) return false;
  const r = await fetch(PORTAL + "/rest/v1/rpc/zulu_hq_ok", { method: "POST", headers: { apikey: PORTAL_KEY, Authorization: h, "Content-Type": "application/json" }, body: "{}" });
  if (!r.ok) return false;
  return (await r.json()) === true;
}
async function load() {
  const [plans, settings, users, reqs, subs] = await Promise.all([
    db.from("lh_plans").select("*").order("sort").order("price_month", { nullsFirst: false }),
    db.from("lh_settings").select("*").eq("id", 1).maybeSingle(),
    db.rpc("lh_hq_users"),
    db.from("lh_sub_requests").select("*").order("created_at", { ascending: false }).limit(100),
    db.from("lh_subscriptions").select("*").order("created_at", { ascending: false }).limit(300),
  ]);
  for (const x of [plans, settings, users, reqs, subs]) if (x.error) throw x.error;
  return { plans: plans.data, settings: settings.data, users: users.data, requests: reqs.data, subs: subs.data };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (!(await isHQ(req))) return json({ error: "Only the HQ owner can do this. Sign in to HQ again." }, 403);
    const b = await req.json().catch(() => ({}));
    const op = b?.op;
    if (op === "load") return json(await load());

    if (op === "plan_save") {
      const p = b.plan || {};
      const id = txt(p.id, 30).toLowerCase();
      if (!/^[a-z0-9_-]{2,30}$/.test(id)) return json({ error: "Plan code: 2–30 letters, numbers, - or _ (e.g. pro)." }, 400);
      const row: Record<string, unknown> = {
        id, name: txt(p.name, 60), tagline: txt(p.tagline, 120),
        price_month: num(p.price_month), price_year: num(p.price_year),
        searches_per_day: num(p.searches_per_day), features: list(p.features), benefits: list(p.benefits),
        highlight: !!p.highlight, active: id === "free" ? true : p.active !== false, sort: Number(p.sort) || 10, updated_at: new Date().toISOString(),
      };
      if (!row.name) return json({ error: "Give the plan a name." }, 400);
      for (const k of ["price_month", "price_year", "searches_per_day"]) {
        const v = row[k] as number | null;
        if (v !== null && (!Number.isFinite(v) || v < 0)) return json({ error: "Prices and limits must be 0 or more (leave empty for none)." }, 400);
      }
      if (row.searches_per_day !== null) row.searches_per_day = Math.floor(row.searches_per_day as number);
      if (id === "free") { row.price_month = 0; row.price_year = 0; }
      else if (row.price_month === null && row.price_year === null) return json({ error: "Set a monthly or a yearly price." }, 400);
      const { error } = await db.from("lh_plans").upsert(row);
      if (error) throw error;
      return json(await load());
    }
    if (op === "plan_delete") {
      const id = txt(b.id, 30);
      if (id === "free") return json({ error: "The Free plan cannot be removed." }, 400);
      const { count } = await db.from("lh_subscriptions").select("id", { count: "exact", head: true }).eq("plan_id", id);
      const { count: rc } = await db.from("lh_sub_requests").select("id", { count: "exact", head: true }).eq("plan_id", id);
      if ((count || 0) + (rc || 0) > 0) { const { error } = await db.from("lh_plans").update({ active: false }).eq("id", id); if (error) throw error; }
      else { const { error } = await db.from("lh_plans").delete().eq("id", id); if (error) throw error; }
      return json(await load());
    }
    if (op === "settings_save") {
      const s = b.settings || {};
      const g = Math.floor(Number(s.guest_lookups));
      if (!Number.isFinite(g) || g < 0 || g > 1000) return json({ error: "Free look ups for guests: 0 to 1000." }, 400);
      const { error } = await db.from("lh_settings").update({ guest_lookups: g, pay_info: txt(s.pay_info, 2000), contact: txt(s.contact, 300), updated_at: new Date().toISOString() }).eq("id", 1);
      if (error) throw error;
      return json(await load());
    }
    if (op === "activate") {
      const uid = String(b.user_id || "");
      if (!UUID.test(uid)) return json({ error: "Pick a user." }, 400);
      const { data: plan } = await db.from("lh_plans").select("*").eq("id", txt(b.plan_id, 30)).maybeSingle();
      if (!plan || plan.id === "free") return json({ error: "Pick a paid plan." }, 400);
      const billing = ["month", "year", "custom"].includes(b.billing) ? b.billing : "month";
      // renewing: the new period starts when the current one ends
      const { data: cur } = await db.from("lh_subscriptions").select("expires_at").eq("user_id", uid).eq("status", "active").gt("expires_at", new Date().toISOString()).order("expires_at", { ascending: false }).limit(1).maybeSingle();
      let start = b.starts_at ? new Date(b.starts_at) : (cur ? new Date(cur.expires_at) : new Date());
      if (isNaN(start.getTime())) start = new Date();
      let end: Date;
      if (b.expires_at) end = new Date(b.expires_at);
      else { const m = Math.max(1, Math.min(60, Number(b.months) || (billing === "year" ? 12 : 1))); end = new Date(start); end.setMonth(end.getMonth() + m); }
      if (isNaN(end.getTime()) || end <= start) return json({ error: "The end date must be after the start date." }, 400);
      const amount = num(b.amount);
      const { error } = await db.from("lh_subscriptions").insert({ user_id: uid, plan_id: plan.id, billing, starts_at: start.toISOString(), expires_at: end.toISOString(), amount: amount !== null && Number.isFinite(amount) ? amount : null, note: txt(b.note, 300) });
      if (error) throw error;
      if (b.request_id) await db.from("lh_sub_requests").update({ status: "approved", handled_at: new Date().toISOString(), hq_note: txt(b.note, 300) }).eq("id", Number(b.request_id)).eq("status", "pending");
      else await db.from("lh_sub_requests").update({ status: "approved", handled_at: new Date().toISOString(), hq_note: "activated from HQ" }).eq("user_id", uid).eq("status", "pending");
      return json(await load());
    }
    if (op === "reject") {
      const { error } = await db.from("lh_sub_requests").update({ status: "rejected", handled_at: new Date().toISOString(), hq_note: txt(b.note, 300) }).eq("id", Number(b.request_id)).eq("status", "pending");
      if (error) throw error;
      return json(await load());
    }
    if (op === "sub_update") {
      const patch: Record<string, unknown> = {};
      if (b.expires_at) { const d = new Date(b.expires_at); if (isNaN(d.getTime())) return json({ error: "Bad date." }, 400); patch.expires_at = d.toISOString(); }
      if (b.status) { if (!["active", "cancelled"].includes(b.status)) return json({ error: "Bad status." }, 400); patch.status = b.status; }
      if (!Object.keys(patch).length) return json({ error: "Nothing to change." }, 400);
      const { error } = await db.from("lh_subscriptions").update(patch).eq("id", Number(b.id));
      if (error) throw new Error(error.message.includes("check") ? "The end date must be after the start date." : error.message);
      return json(await load());
    }
    return json({ error: "Unknown request." }, 400);
  } catch (e) {
    return json({ error: "Server error: " + ((e as Error).message || e) }, 500);
  }
});
