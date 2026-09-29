# 28 · Unit economics per tenant (O28)

*Opus, Sep 29. Vendor prices are from their public pages, retrieved today; sources are at the bottom. Usage per tenant
is **estimated**, and each estimate is marked. Rerun the model when real usage exists: the O3 telemetry spine
events give jobs per tenant, and the ledger gives card GPV.*

## Bottom line

1. **Subscription alone doesn't fund the business. Card processing does.** If we pass card fees through at Stripe's
   list 2.9% + 30¢, the Connect costs we pay on top eat almost the whole subscription:
   - $2 per active account each month;
   - 0.25% + 25¢ per payout.

   At the live prices, a Pro shop contributes **$7/month** and a Business shop **loses $65/month**. A 0.4-point
   processing spread (e.g. **3.3% + 30¢**, or 2.9% + 30¢ plus a $1 ACH/payout fee) adds **$43 / $162 / $432** a month
   per tier. That is the fintech-native model we pitch, so the price sheet has to say it.
2. **Our largest cost we can't pass through is SMS.** It runs about **$0.09 per job** at 6 outbound + 2 inbound
   segments (estimated), so $37/month for a 400-job shop. Every other variable cost is under $1 per tenant.
3. **Runtime AI cost is $0 today.** The agent is deterministic policies, and draft-from-words matches against the
   price book. No LLM is called in production, so there is no per-tenant token bill. Development tokens are R&D,
   not cost of goods.
4. **Fixed platform cost is about $171/month:**
   - Supabase Pro $25, Small compute $15, and PITR $100, which O26 recommends before the first partner;
   - Vercel Pro $20;
   - the central number plus a 10DLC campaign, about $11.

   At the draft prices with a 0.4-point card spread, about **2 tenants** cover it. At live prices with at-cost card
   fees, it takes **25+ Pro-equivalent tenants**.

## Per-tenant monthly model

Assumptions: average ticket **$450**, **60%** paid by card, about 20 Stripe payouts a month (all estimated).

| Tier | Jobs/mo (est.) | SMS | Stripe Connect (at-cost cards) | Other variable | Contribution at live price | Contribution at draft price | + 0.4-pt card spread |
|---|---|---|---|---|---|---|---|
| Starter, owner-operator ($39 → $59) | 40 | $3.66 | $34.00 | < $0.03 | **$1** | $21 | +$43 |
| Pro, ~5 techs ($129 → $179) | 150 | $13.74 | $108.25 | < $0.08 | **$7** | $57 | +$162 |
| Business, ~12 techs ($249 → $329) | 400 | $36.64 | $277.00 | < $0.21 | **−$65** | $15 | +$432 |

"Other variable" covers photo storage (4 photos × 1.5 MB per job at $0.021/GB) and Edge Function invocations
(~200 per job, with 2 M per month included, then $2/M). Both are rounding error. The database stays within Pro's
8 GB for hundreds of tenants.

## Vendor price sheet (Sep 29, 2026)

| Vendor | Price we pay | Notes |
|---|---|---|
| Twilio SMS (US) | $0.0083 per segment, in or out, plus a carrier fee of $0.0035–0.0045 per outbound segment | Long code $1.15/mo; 10DLC brand and campaign fees are one-time or monthly and small (estimated ~$10/mo) |
| Stripe Connect (we set the pricing) | Card 2.9% + 30¢; $2 per monthly active account; payouts 0.25% + 25¢; Instant Payouts 1% | Earned-wage *instant* cash-out: pass the 1% to the tech. The fee model in the payout code already supports tech-pays |
| Supabase Pro | $25 base incl. $10 compute; Small compute $15; PITR $100 per 7 days; 8 GB DB, 250 GB egress, 2 M function calls included | Egress $0.09/GB beyond |
| Vercel Pro | $20 per seat | Also hosts the O27 site functions; well inside included usage |
| EAS (Expo) | $0 today (local builds, O17) | Production plan only if the cloud build queue matters |

## Decisions for Kapil

1. **Card pricing:** pick the processing spread. Recommended: **2.9% + 30¢ list** with a **1% Instant Payout pass-through**
   to techs, plus **negotiated interchange-plus from Stripe** once GPV justifies it. That turns the spread from 0 to
   about 0.5–0.8 points without raising the sticker price.
2. **SMS caps per tier** (estimated need at 8 segments per job): Starter 500 segments/mo, Pro 1,500, Business 4,000.
   Above the cap, bill $0.02 per segment or require a dedicated number, which is the upgrade already built.
3. **Tier prices:** the draft $59/$179/$329 is the floor that keeps every tier contribution-positive even at at-cost
   card fees. The live $39/$129/$249 only works with a processing spread.

## Sources

- [Twilio US SMS pricing](https://www.twilio.com/en-us/sms/pricing/us)
- [Stripe Connect pricing](https://stripe.com/connect/pricing)
- [Supabase pricing](https://supabase.com/pricing)
