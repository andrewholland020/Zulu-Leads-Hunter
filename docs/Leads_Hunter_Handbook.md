# Zulu Logistics Leads Hunter: Handbook

Last updated: Dec 14, 2026 · Live version `2026.12.14-1`

## 1. What it is

Leads Hunter is Zulu Logistics' web tool for finding and calling new trucking carriers.
It pulls brand-new motor-carrier authorities from FMCSA (Motus) every day and adds company, owner, phone, email, truck count, insurance and status.

- **Live site:** https://leadhunter.zululogisticshub.com
- **Footer credit:** Powered by Prohauls Services
- Free accounts. Anyone can sign up (CAPTCHA protected).

## 2. Features (what users see)

| Tab | What it does |
|---|---|
| **Find New Carriers** | Search new authorities by age (e.g. 0–2 days, this week, months, years) or exact dates. Filters (pick several at once): state, fleet size, truck type, likely trailer, call status; plus contact (phone / email / not emailed yet), US only, authority age, and "Keep carriers with missing truck details" (on by default). Fewer than 50 matches shows one-click "Get more" buttons. Email any carrier from your Gmail. Files saved in the email template (My Account) go with every email; in the email box you can leave one out or add another for that carrier only (up to 5 files, 10 MB). Call status per carrier. Excel / CSV export. **★ Save list**. |
| **My Lists** | Saved call lists (kept in that computer's browser). Progress bar, status chips, **Continue where I left off**, notes, last called, Excel export. |
| **Look up a Carrier** | Search by DOT, MC, phone, email or company name. Profile card, fleet, insurance on file, BOC-3 agent, revocations, insurance history, authority history, SAFER link. |
| **Fuel Prices** | EIA weekly on-highway diesel: U.S. average, each state (its region's average), colour map, region table, 12-week trend. Checked automatically; new prices appear every Monday. |
| **Usage** (admins only) | Counts only, no names: total accounts, signed in today, using it now, new accounts this week, searches today, 14-day charts. |
| **My Account** (click profile photo) | Profile photo, name, account type, member since, last sign-in, change password, Sign out. |

Call statuses: Not Called, No Answer, Voicemail, Call Back, Interested, Not Interested, Already Has Dispatcher, Signed Up, Wrong Number.

Phones get their own layout: app-style bottom tab bar (Find, Lists, Look up, Fuel, Usage), carrier cards with a green **Call** button (tap-to-call), short footer.

## 3. Where everything lives

| Piece | Where | Notes |
|---|---|---|
| Website code | GitHub `andrewholland020/Zulu-Leads-Hunter`, branch `main` | One file: `index.html`. GitHub Pages serves it. |
| Domain | Wix DNS for `zululogisticshub.com` | CNAME `leadhunter` → `andrewholland020.github.io`. HTTPS enforced. |
| Sign-in, usage, photos, fuel cache | Supabase project **leads-hunter** (ref `tjrmfgaknoabduajlvrq`, Americas) | Separate org "leads-hunter" (Free plan). Andrew is Administrator. Kept apart from Zulu-Portal on purpose: public sign-ups must never touch the internal portal. |
| CAPTCHA | Cloudflare Turnstile widget "Leads Hunter" | Site key in `index.html`; secret key saved in Supabase → Authentication → Attack Protection. |
| Fuel data | EIA Open Data API | Free key saved as Supabase Edge Function secret `EIA_API_KEY`. |
| FMCSA data | data.transportation.gov (Socrata) | App token `0T7jOuRygUpAqSEsxAnv1gPKX` (public identifier). |

2FA is on for Supabase, GitHub and Wix.

### Admins
`andrewholland.zl020@gmail.com`, `allansam934@gmail.com`.
A third admin (the email that owns the leads-hunter Supabase account) will be added when the owner asks.
To add one: Supabase SQL editor → `insert into public.lh_admins(email) values ('name@example.com');`

## 4. FMCSA data sources and fallbacks

| Dataset | ID | Used for |
|---|---|---|
| Motus AuthHist (all history / daily) | `yu5v-wbh6` / `dm5j-zc6c` | New authorities (Granted, Motor Carrier of Property) |
| Company Census | `az4n-8mr2` | Phone, email, trucks, drivers, truck type, cargo (best source) |
| SMS Motor Carrier Census (monthly) | `kjg3-diqy` | **Backup 1** when Census is busy: trucks, drivers, email. No truck type or cargo. |
| Motus Carrier | `inys-ebih` | **Backup 2**: name, phone, city only |
| Insurance / history | `c5y8-a4uz` / `3uet-3z4i` | Look-up insurance |
| BOC-3 | `6snj-ed7q` | Process agent |
| Revocations | `wb4f-neki` | Warnings |

**How a search runs (since Dec 3, 2026):** leads appear in a few seconds from the fast files (SMS census, then Motus carrier for very new DOTs). The slow Company Census is then asked in the background (2 at a time); rows fill in with truck type, cargo, owner and cell as answers arrive. After 2 failed tries it stops and the status line says so. **Known issue:** since Nov 2026 the Company Census is often slow (17–19 s) or returns "Too many requests", so truck type and cargo may stay empty for some searches.

## 5. Accounts, privacy and safety

- Sign-in: Supabase Auth, email + password. **Confirm email is OFF** (Supabase's free email sender only reaches team addresses). Site URL is set to the live domain.
- Usage tracking stores only counts per event type (login, search, lookup, export, save_list) and last-seen time. Admins see totals, never names.
- Tables have RLS on and no direct API access. Everything goes through `lh_track`, `lh_is_admin` and `lh_usage` functions.
- Profile photos: public `avatars` bucket; each user can only write their own folder.
- Saved lists stay in the user's browser (IndexedDB), not on the server.
- Passwords can never be shown, only changed.

## 6. How updates are deployed

1. Edit `index.html`. Bump `APP_VERSION` in it and in `version.json`.
2. Commit and push to `main`. GitHub Pages publishes in about 1–2 minutes.
3. Open pages check `version.json` every 5 minutes and show **"New update available · Refresh now"**.

Database changes are in `supabase/migrations/all_migrations.sql`. The fuel server function is in `supabase/functions/fuel/index.ts`.

## 7. Limits to know

- EIA publishes diesel for regions and California only, so each state shows its region's average. Updated weekly (Monday). Daily state prices need a paid, licensed source (OPIS or Barchart). Copying AAA's numbers is not allowed for commercial use.
- Saved lists don't move between computers.
- "Forgot password" emails only reach team addresses until a custom email sender (e.g. Resend) is set up.
- The login screen is a gate for people, not for data: FMCSA data is still fetched in the browser. Before charging money, move data fetching behind a server function (see Pending ideas).
