import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Send email to carriers from the signed-in user's own Gmail.
// Actions (POST JSON): status | connect {code} | send {to, subject, body} | disconnect
// Needs Edge Function secret GOOGLE_CLIENT_SECRET. Only scope used: gmail.send (+ openid email to know the address).
const CLIENT_ID = "928316853435-t96rv9e404dfc1kdr5a15ppknjs45mhs.apps.googleusercontent.com";
const DAILY_LIMIT = 200;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

// start of today in New York, as a UTC instant
function startOfNYDay(): string {
  const now = new Date();
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(now).map((p) => [p.type, p.value]));
  const nyAsUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offset = nyAsUTC - now.getTime();
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset).toISOString();
}
function b64utf8(s: string) { const b = new TextEncoder().encode(s); let out = ""; for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(out); }
const encHeader = (s: string) => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64utf8(s)}?=`;
function buildMime(fromName: string, from: string, to: string, subject: string, body: string) {
  const name = fromName.replace(/["\r\n]/g, "").slice(0, 80);
  const lines = [
    `From: ${name ? `${encHeader(`"${name}"`)} ` : ""}<${from}>`,
    `To: <${to}>`,
    `Subject: ${encHeader(subject.replace(/[\r\n]+/g, " "))}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64utf8(body.replace(/\r?\n/g, "\r\n")).replace(/(.{76})/g, "$1\r\n"),
  ];
  const raw = new TextEncoder().encode(lines.join("\r\n"));
  let s = ""; for (let i = 0; i < raw.length; i += 0x8000) s += String.fromCharCode(...raw.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function googleToken(params: Record<string, string>) {
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, j };
}
function emailFromIdToken(idt?: string) {
  try { const p = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(idt!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))); return p.email_verified === false ? "" : (p.email || ""); } catch { return ""; }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  if (url.searchParams.get("ping") === "1") {
    const sec = Deno.env.get("GOOGLE_CLIENT_SECRET");
    // with a fake code Google answers "invalid_grant" when the client ID and secret are right, "invalid_client" when they are wrong
    let google = "";
    if (sec && url.searchParams.get("check") === "1") { const t = await googleToken({ code: "x", client_id: CLIENT_ID, client_secret: sec, redirect_uri: "postmessage", grant_type: "authorization_code" }); google = t.j.error || "ok"; }
    return json({ ready: !!sec, google });
  }
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = await db.auth.getUser(jwt);
  const user = u?.user; if (!user) return json({ error: "Please sign in again." }, 401);
  let body: any = {}; try { body = await req.json(); } catch { /* empty */ }
  const secret = Deno.env.get("GOOGLE_CLIENT_SECRET");
  // database errors must never look like "not connected" or "0 sent", so they stop the request
  const sentToday = async () => { const r = await db.from("lh_email_log").select("id", { count: "exact", head: true }).eq("user_id", user.id).gte("sent_at", startOfNYDay()); if (r.error) throw new Error(`database: ${r.error.message}`); return r.count ?? 0; };
  const row = async () => { const r = await db.from("lh_gmail").select("gmail,refresh_token").eq("user_id", user.id).maybeSingle(); if (r.error) throw new Error(`database: ${r.error.message}`); return r.data; };
  try {

  if (body.action === "status") {
    const g = await row();
    return json({ connected: !!g, gmail: g?.gmail || null, sentToday: await sentToday(), limit: DAILY_LIMIT, ready: !!secret });
  }
  if (!secret) return json({ error: "Gmail sending is not set up yet (missing Google client secret)." }, 503);

  if (body.action === "connect") {
    if (!body.code) return json({ error: "Missing Google code." }, 400);
    const { ok, j } = await googleToken({ code: body.code, client_id: CLIENT_ID, client_secret: secret, redirect_uri: "postmessage", grant_type: "authorization_code" });
    if (!ok) return json({ error: `Google did not accept the connection (${j.error_description || j.error || "unknown"}). Please try again.` }, 400);
    if (!String(j.scope || "").includes("gmail.send")) return json({ error: "Please tick the box that lets Leads Hunter send email, then try again." }, 400);
    const gmail = emailFromIdToken(j.id_token);
    let refresh = j.refresh_token as string | undefined;
    if (!refresh) { const old = await row(); refresh = old?.refresh_token; }
    if (!refresh) {
      // Google gives the lasting key only on a fresh approval: undo the old approval so the next try gets one
      if (j.access_token) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(j.access_token)}`, { method: "POST" }).catch(() => {});
      return json({ error: "Google needs you to approve once more. Please click Connect Gmail again.", retry: true }, 409);
    }
    const sv = await db.from("lh_gmail").upsert({ user_id: user.id, gmail: gmail || user.email, refresh_token: refresh, connected_at: new Date().toISOString() });
    if (sv.error) throw new Error(`database: ${sv.error.message}`);
    const check = await row(); if (!check) throw new Error("database: the Gmail connection was not saved");
    return json({ connected: true, gmail: gmail || user.email, sentToday: await sentToday(), limit: DAILY_LIMIT });
  }

  if (body.action === "disconnect") {
    const g = await row();
    if (g) { await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(g.refresh_token)}`, { method: "POST" }).catch(() => {}); await db.from("lh_gmail").delete().eq("user_id", user.id); }
    return json({ connected: false });
  }

  if (body.action === "send") {
    const to = String(body.to || "").trim().toLowerCase(), subject = String(body.subject || "").trim(), text = String(body.body || "");
    if (!EMAIL_RE.test(to)) return json({ error: "The carrier email address does not look right." }, 400);
    if (!subject || subject.length > 250) return json({ error: "Please write a subject (up to 250 characters)." }, 400);
    if (!text.trim() || text.length > 20000) return json({ error: "Please write a message (up to 20,000 characters)." }, 400);
    const g = await row(); if (!g) return json({ error: "Connect your Gmail first (My Account → Gmail).", needConnect: true }, 400);
    const n = await sentToday(); if (n >= DAILY_LIMIT) return json({ error: `You have sent ${DAILY_LIMIT} emails today, the daily limit. You can send more tomorrow.`, sentToday: n, limit: DAILY_LIMIT }, 429);
    const t = await googleToken({ client_id: CLIENT_ID, client_secret: secret, refresh_token: g.refresh_token, grant_type: "refresh_token" });
    if (!t.ok) {
      if (t.j.error === "invalid_grant") { await db.from("lh_gmail").delete().eq("user_id", user.id); return json({ error: "Your Gmail connection has expired. Please connect Gmail again.", needConnect: true }, 400); }
      return json({ error: "Google is not answering right now. Please try again in a minute." }, 502);
    }
    const name = String(user.user_metadata?.full_name || "");
    const raw = buildMime(name, g.gmail, to, subject, text);
    const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", headers: { Authorization: `Bearer ${t.j.access_token}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw }) });
    const sj = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = sj?.error?.message || `HTTP ${r.status}`;
      if (r.status === 401 || r.status === 403) return json({ error: `Gmail refused to send (${msg}). Try connecting Gmail again.`, needConnect: r.status === 401 }, 400);
      if (r.status === 429) return json({ error: "Gmail says you have sent too many emails for now. Please wait and try later." }, 429);
      return json({ error: `Gmail could not send this email (${msg}).` }, 502);
    }
    const lg = await db.from("lh_email_log").insert({ user_id: user.id, to_email: to, gmail_id: sj.id || null });
    if (lg.error) console.error("email log failed", lg.error.message);
    await db.from("lh_events").insert({ user_id: user.id, kind: "email" });
    return json({ sent: true, id: sj.id, sentToday: n + 1, limit: DAILY_LIMIT, from: g.gmail });
  }
  return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: `Leads Hunter could not finish this (${(e as Error).message}). Please try again; if it keeps happening, tell your admin.` }, 500);
  }
});
