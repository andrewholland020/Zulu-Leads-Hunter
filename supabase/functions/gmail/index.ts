import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Send email to carriers from the signed-in user's own Gmail.
// Actions (POST JSON): status | connect {code} | send {to, subject, body, attachments?} | disconnect
// attachments: [{name, type, data (base64)}] files added for this email only
// tplFiles: [{path, name, type}] files saved with the user's email template (storage bucket "mailfiles", folder = user id)
// together up to MAX_FILES files and MAX_BYTES in total
// Needs Edge Function secret GOOGLE_CLIENT_SECRET. Only scope used: gmail.send (+ openid email to know the address).
const CLIENT_ID = "928316853435-t96rv9e404dfc1kdr5a15ppknjs45mhs.apps.googleusercontent.com";
const DAILY_LIMIT = 200;
const MAX_FILES = 5, MAX_BYTES = 10 * 1024 * 1024; // Gmail allows 25 MB per email; 10 MB keeps uploads quick
// Gmail refuses these file types, so stop them early with a clear message
const BLOCKED = /\.(ade|adp|apk|appx|bat|cab|chm|cmd|com|cpl|dll|dmg|exe|hta|ins|isp|iso|jar|js|jse|lib|lnk|mde|msc|msi|msp|mst|nsh|pif|ps1|scr|sct|shb|sys|vb|vbe|vbs|vxd|wsc|wsf|wsh)$/i;
const FEATURES = ["attach", "tplfiles"];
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
type Att = { name: string; type: string; data: string; size: number };
const wrap76 = (b64: string) => b64.replace(/(.{76})/g, "$1\r\n");
function buildMime(fromName: string, from: string, to: string, subject: string, body: string, atts: Att[] = []) {
  const name = fromName.replace(/["\r\n]/g, "").slice(0, 80);
  const head = [
    `From: ${name ? `${encHeader(`"${name}"`)} ` : ""}<${from}>`,
    `To: <${to}>`,
    `Subject: ${encHeader(subject.replace(/[\r\n]+/g, " "))}`,
    "MIME-Version: 1.0",
  ];
  const text = wrap76(b64utf8(body.replace(/\r?\n/g, "\r\n")));
  let lines: string[];
  if (!atts.length) {
    lines = [...head, 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", text];
  } else {
    const bd = "lh_" + crypto.randomUUID().replace(/-/g, "");
    lines = [...head, `Content-Type: multipart/mixed; boundary="${bd}"`, "", `--${bd}`,
      'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", text];
    for (const a of atts) {
      const fn = encHeader(a.name);
      lines.push(`--${bd}`, `Content-Type: ${a.type}; name="${fn}"`, `Content-Disposition: attachment; filename="${fn}"`,
        "Content-Transfer-Encoding: base64", "", wrap76(a.data));
    }
    lines.push(`--${bd}--`, "");
  }
  return lines.join("\r\n");
}
const b64url = (mime: string) => {
  const raw = new TextEncoder().encode(mime);
  let s = ""; for (let i = 0; i < raw.length; i += 0x8000) s += String.fromCharCode(...raw.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const cleanName = (n: unknown) => String(n || "").replace(/[\r\n"\\/]/g, "_").replace(/^\.+/, "").trim().slice(0, 120) || "file";
const cleanType = (t: unknown) => /^[\w.+-]+\/[\w.+-]+$/.test(String(t || "")) ? String(t) : "application/octet-stream";
function bytesB64(b: Uint8Array) { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); }
// check the files the browser sent; returns an error text or the clean list
function readAttachments(list: unknown, already = 0, alreadyBytes = 0): string | Att[] {
  if (list == null) return [];
  if (!Array.isArray(list)) return "Attachments were not sent correctly.";
  if (list.length + already > MAX_FILES) return `You can attach up to ${MAX_FILES} files.`;
  const out: Att[] = []; let total = alreadyBytes;
  for (const f of list as any[]) {
    const name = cleanName(f?.name);
    if (BLOCKED.test(name)) return `Gmail does not allow this type of file: ${name}`;
    const type = cleanType(f?.type);
    const data = String(f?.data || "").replace(/\s+/g, "");
    if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4) return `The file ${name} could not be read. Please attach it again.`;
    const size = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    total += size;
    if (total > MAX_BYTES) return `Attachments are too big. The total must be under ${MAX_BYTES / 1048576} MB.`;
    out.push({ name, type, data, size });
  }
  return out;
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
    return json({ connected: !!g, gmail: g?.gmail || null, sentToday: await sentToday(), limit: DAILY_LIMIT, ready: !!secret, features: FEATURES, maxFiles: MAX_FILES, maxBytes: MAX_BYTES });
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
    // template files: only from this user's own folder, fetched straight from storage
    const tpl: Att[] = []; let tplBytes = 0;
    const tlist = Array.isArray(body.tplFiles) ? body.tplFiles : [];
    if (tlist.length > MAX_FILES) return json({ error: `You can attach up to ${MAX_FILES} files.` }, 400);
    for (const f of tlist) {
      const path = String(f?.path || "");
      if (!path.startsWith(`${user.id}/`) || path.includes("..")) return json({ error: "One of the template files is not yours." }, 400);
      const name = cleanName(f?.name);
      if (BLOCKED.test(name)) return json({ error: `Gmail does not allow this type of file: ${name}` }, 400);
      const dl = await db.storage.from("mailfiles").download(path);
      if (dl.error || !dl.data) return json({ error: `The template file ${name} could not be found. Open My Account → Email template and add it again.` }, 400);
      const bytes = new Uint8Array(await dl.data.arrayBuffer());
      tplBytes += bytes.length;
      if (tplBytes > MAX_BYTES) return json({ error: `Attachments are too big. The total must be under ${MAX_BYTES / 1048576} MB.` }, 400);
      tpl.push({ name, type: cleanType(f?.type || dl.data.type), data: bytesB64(bytes), size: bytes.length });
    }
    const extra = readAttachments(body.attachments, tpl.length, tplBytes);
    if (typeof extra === "string") return json({ error: extra }, 400);
    const atts = [...tpl, ...extra];
    const g = await row(); if (!g) return json({ error: "Connect your Gmail first (My Account → Gmail).", needConnect: true }, 400);
    const n = await sentToday(); if (n >= DAILY_LIMIT) return json({ error: `You have sent ${DAILY_LIMIT} emails today, the daily limit. You can send more tomorrow.`, sentToday: n, limit: DAILY_LIMIT }, 429);
    const t = await googleToken({ client_id: CLIENT_ID, client_secret: secret, refresh_token: g.refresh_token, grant_type: "refresh_token" });
    if (!t.ok) {
      if (t.j.error === "invalid_grant") { await db.from("lh_gmail").delete().eq("user_id", user.id); return json({ error: "Your Gmail connection has expired. Please connect Gmail again.", needConnect: true }, 400); }
      return json({ error: "Google is not answering right now. Please try again in a minute." }, 502);
    }
    const name = String(user.user_metadata?.full_name || "");
    const mime = buildMime(name, g.gmail, to, subject, text, atts);
    // with files the whole email is uploaded as-is (Gmail accepts up to 35 MB this way)
    const r = atts.length
      ? await fetch("https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media", { method: "POST", headers: { Authorization: `Bearer ${t.j.access_token}`, "Content-Type": "message/rfc822" }, body: mime })
      : await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", headers: { Authorization: `Bearer ${t.j.access_token}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw: b64url(mime) }) });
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
    return json({ sent: true, id: sj.id, sentToday: n + 1, limit: DAILY_LIMIT, from: g.gmail, attached: atts.length });
  }
  return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: `Leads Hunter could not finish this (${(e as Error).message}). Please try again; if it keeps happening, tell your admin.` }, 500);
  }
});
