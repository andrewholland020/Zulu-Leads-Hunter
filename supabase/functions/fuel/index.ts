import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Weekly on-highway diesel prices from EIA. Saved copy is served right away;
// when it is older than a few hours a fresh copy is fetched in the background.
// Needs the Edge Function secret EIA_API_KEY (free key from eia.gov/opendata).
const AREAS: Record<string, string> = {
  NUS: "U.S.", R1X: "New England", R1Y: "Central Atlantic", R1Z: "Lower Atlantic",
  R20: "Midwest", R30: "Gulf Coast", R40: "Rocky Mountain", R5XCA: "West Coast (not CA)", SCA: "California",
  R10: "East Coast", R50: "West Coast", // whole-coast averages for the "Diesel by region" cards (Dec 2026)
};
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const FRESH_MS = 3 * 60 * 60 * 1000;

async function fromEIA(key: string) {
  const start = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
  const p = new URLSearchParams();
  p.set("api_key", key); p.set("frequency", "weekly"); p.append("data[0]", "value");
  p.append("facets[product][]", "EPD2D");
  Object.keys(AREAS).forEach((a) => p.append("facets[duoarea][]", a));
  p.set("start", start); p.set("sort[0][column]", "period"); p.set("sort[0][direction]", "desc"); p.set("length", "2000");
  const r = await fetch(`https://api.eia.gov/v2/petroleum/pri/gnd/data/?${p}`, { signal: AbortSignal.timeout(90000) });
  if (!r.ok) throw new Error(`EIA answered ${r.status}`);
  const rows = (await r.json())?.response?.data ?? [];
  const areas: Record<string, { name: string; series: { period: string; value: number }[] }> = {};
  for (const row of rows) {
    const a = row.duoarea; if (!AREAS[a] || row.value == null) continue;
    (areas[a] ??= { name: AREAS[a], series: [] }).series.push({ period: row.period, value: Number(row.value) });
  }
  for (const a of Object.values(areas)) a.series.sort((x, y) => x.period.localeCompare(y.period));
  if (!areas.NUS?.series.length) throw new Error("EIA returned no diesel prices");
  return { week: areas.NUS.series.at(-1)!.period, areas, source: "U.S. Energy Information Administration" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const key = Deno.env.get("EIA_API_KEY");
  const refresh = async () => {
    const data = await fromEIA(key!);
    const now = new Date().toISOString();
    await db.from("lh_fuel_cache").upsert({ id: 1, data, fetched_at: now });
    return { ...data, checked: now };
  };
  const { data: cached } = await db.from("lh_fuel_cache").select("data,fetched_at").eq("id", 1).maybeSingle();
  if (cached) {
    const age = Date.now() - new Date(cached.fetched_at).getTime();
    if (age >= FRESH_MS && key) {
      // mark as being refreshed so many visitors do not all ask EIA at once
      await db.from("lh_fuel_cache").update({ fetched_at: new Date(Date.now() - FRESH_MS + 10 * 60000).toISOString() }).eq("id", 1);
      // @ts-ignore EdgeRuntime is provided by Supabase
      EdgeRuntime.waitUntil(refresh().catch(() => {}));
    }
    return json({ ...cached.data, checked: cached.fetched_at });
  }
  if (!key) return json({ error: "Fuel prices are not set up yet." }, 503);
  try { return json(await refresh()); }
  catch (e) { return json({ error: `Could not get fuel prices: ${(e as Error).message}` }, 502); }
});
