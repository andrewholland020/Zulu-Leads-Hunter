# Leads Hunter: Changelog

| Version | Date | Change |
|---|---|---|
| server fix | Dec 4 | Fix: "Connect Gmail" looked connected but Send said "Connect your Gmail first". The server functions had no permission to write their tables (also stopped the fuel price cache). Granted, set as default for new tables, and the `gmail` function now reports any database error instead of acting as "not connected". Reconnecting after a lost connection is handled ("approve once more") |
| 2026.12.04-1 | Dec 4 | Send email straight from Leads Hunter through the user's own Gmail: "Connect Gmail" once in My Account, then the email box has only "Send email" (no new window). 200 emails per user per day. Server function `gmail`, tables `lh_gmail` and `lh_email_log`. Usage shows emails sent today |
| 2026.12.03-8 | Dec 3 | Email template in My Account (saved to the user's account, works on any device; Insert buttons and Preview); Privacy Policy page (privacy.html) for the Gmail connection |
| 2026.12.03-7 | Dec 3 | "✉ Email" button on leads, saved lists and Look up: opens a ready email (editable template saved per user) in the user's own Gmail, Outlook or email app, sent from their own account; carriers already emailed show "· sent" |
| 2026.12.03-6 | Dec 3 | Saved lists remember the row where a number was last copied (or Call tapped), mark it "📋 Last copied", and Continue returns there; works from the Find table too |
| 2026.12.03-5 | Dec 3 | Saved lists remember where you stopped: "💾 Save progress" button, Continue jumps to the lead after the last one worked on, calls marked on the Find table also update saved lists, progress saves instantly and when the page is closed |
| 2026.12.03-4 | Dec 3 | Faster Look up: fast FMCSA files are asked in parallel, the slow Company Census only gets a few seconds; the carrier card shows right away and updates itself when the Census answers. Name, phone and email look-ups also search the SMS census |
| 2026.12.03-2 | Dec 3 | Faster search: leads appear in a few seconds from the fast FMCSA files (SMS census, Motus carrier); truck type, cargo, owner and cell phone are added from the Company Census in the background when it answers |
| 2026.12.03-1 | Dec 3 | Fix "Auth session missing!" on password/name/photo change: expired sign-in is now detected and the person is sent to the sign-in screen with a clear message |
| 2026.11.30-2 | Nov 30 | Fuel Prices tab (EIA weekly diesel via `fuel` server function); short tab names on phones |
| 2026.11.30-1 | Nov 30 | SMS census (`kjg3-diqy`) as first backup when Company Census is busy, so trucks and email no longer show 0 |
| 2026.11.25-17 | Nov 25 | Phones: leads and saved lists as call cards with tap-to-call |
| 2026.11.25-16 | Nov 25 | Removed change-email from My Account |
| 2026.11.25-15 | Nov 25 | Phones: short footer |
| 2026.11.25-14 | Nov 25 | Phones: carrier tables as cards; update notice above tab bar |
| 2026.11.25-13 | Nov 25 | Phones: tidy table footer and table height |
| 2026.11.25-12 | Nov 25 | New call status "Already Has Dispatcher" |
| 2026.11.25-11 | Nov 25 | Phones: readable Usage chart labels |
| 2026.11.25-10 | Nov 25 | Phones: compact header and bottom tab bar |
| 2026.11.25-9 | Nov 25 | Header shows only profile photo; Sign out moved to My Account |
| 2026.11.25-8 | Nov 25 | My Account: photo, name, password (email change later removed) |
| 2026.11.25-7 | Nov 25 | Cloudflare Turnstile CAPTCHA on sign-in, sign-up, password reset |
| 2026.11.25-6 | Nov 25 | Sign-in / sign-up (Supabase), saved call lists, admin Usage page |
| 2026.11.25-5 and earlier | Nov 18–25 | Lead finder, look-up, insurance and BOC-3, age filters, Excel/CSV, app token, backups, hosting on leadhunter.zululogisticshub.com |
