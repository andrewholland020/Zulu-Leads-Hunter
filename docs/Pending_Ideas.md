# Leads Hunter: Pending ideas and decisions

Last updated: Dec 1, 2026

## Waiting on the owner
- **Third admin email.** The email that owns the leads-hunter Supabase account. Add when asked.
- **Subscription (Stripe).** A demo was approved for look and feel:
  - 3-day trial, then Free (look-up only) or paid plans
  - Example prices: Pro $49/mo or $490/yr; Team $129/mo (5 people)
  - Trial-ended lock with blurred leads
  - Billing page with cancel at period end
  - Admin MRR/subscriber counts

  Needs a company Stripe account with a bank account. Before launch, data fetching must move behind a server function that checks the plan.

## Recommended next steps (safety)
1. Move FMCSA fetching into a Supabase Edge Function. This checks login and plan per request, hides the token, and adds daily search/export limits.
2. Custom email sender (Resend, free 3,000/mo). Turn "Confirm email" back on and make "Forgot password" work for everyone.
3. One trial per card (Stripe), limit sessions per paid account.
4. Terms of Service and Privacy Policy pages (Stripe requires them).
5. Supabase Pro ($25/mo) for daily backups once there are paying users.

## Parked
- **"Website wala idea".** Marketing landing page plus app page for Leads Hunter. Resume only when the owner says "website wala idea".
- **Spot rates (van/reefer/flatbed $/mile).** No free official source. Options:
  - DAT RateView API (needs DAT subscription and API license)
  - Weekly numbers entered by an admin (needs DAT permission)
  - Zulu's own load history from Zulu-Portal, internal only
- **Daily state fuel prices.** Needs a licensed source with public display rights (OPIS or Barchart). OilPriceAPI's free tier has no display rights.
- **Petrol (gasoline) toggle** on the Fuel tab. EIA has it free, including a few states.

## Removed on request
- Change-email option on My Account.
- Invite-only accounts (site is public sign-up).
- Names in admin activity (Usage shows counts only).
