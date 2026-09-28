# 25 · Battle map: Payrocket vs Housecall Pro, Jobber, ServiceTitan (O19)

*Opus, Sep 28. Competitor facts come from their public pricing pages and third-party breakdowns, retrieved today;
sources are at the bottom. Payrocket rows describe only what is live on main today. "Mock-gated" means it
runs end to end on mock rails and needs vendor keys to move real money. This is the partner-pitch backbone, so
every claim here must survive a skeptical owner.*

## Price, owner-operator to a 10-tech shop

| | Entry | Mid | Top | Extra users | Contract | Card rate |
|---|---|---|---|---|---|---|
| **Payrocket (live site)** | $39 | $129 | $249 | Per plan | Monthly | Not live yet: Stripe keys pending |
| Jobber | $29–49 (1 user) | Connect $139–399 | Grow $199–499 · Plus $499–699 | $29/user | Monthly or annual | 2.9% + 30¢ · ACH 1% |
| Housecall Pro | $59–79 (1 user) | Essentials $149–189 (5 users) | Max $299–329 (8 users) | $35/user on Max | Monthly or annual | From 2.59% · bank 1% |
| ServiceTitan | ~$245 per tech | ~$300–400 per tech | ~$400–500 per tech | Per tech | 12-month minimum | Quote-based; $5k–50k implementation |

**Read:** our live prices sit at or below Jobber's and about a third under Housecall Pro's. That's the case
for the draft $59/$179/$329 (`docs/19-pricing-draft.md`, field-os). It would match Housecall Pro's
entry price, and we'd win on what's included, not on being cheaper. **Kapil decides.**

## Feature by feature, honest

| Capability | Payrocket | Housecall Pro | Jobber | ServiceTitan |
|---|---|---|---|---|
| Quotes → jobs → invoices, price book, sales tax | Live | Yes | Yes | Yes |
| Deposits on quotes | Live, with a proportional tax split | Yes | Yes | Yes |
| Partial payments, part refunds, balance write-offs, payment reversal | Live, owner-only; every correction is a ledger event with a reason | Partly | Partly | Yes |
| Customer portal: approve quotes, pay balances, visit photos, message the shop | Backend live; screen landing now (S23) | Yes | Client hub | Yes |
| Business website + lead form with bot check | Live (Turnstile + honeypot); reviews/license/financing strip in S22 | Site add-on | Website on Core | Marketing Pro add-on |
| Agent that acts: receipts, reminder ladder, quote follow-up, review asks, inbound triage, evening digest; owner trust dial only tightens | Live; auto/draft/human per action, every action logged with its rationale | CSR AI (calls/chat) | AI Receptionist $29/mo | Titan Intelligence (enterprise) |
| **Earned pay for techs, cash out same day** | Live: ledger-derived availability, owner approval, cap race fixed. Mock-gated until the payout rail | No; Instapay pays the *business* in minutes for 1% | No | No |
| Card payments | Mock-gated (Stripe flip is Fable's) | Live | Live | Live |
| Consumer financing | Coming (Wisetack, F1); we show honest "ask us" copy | Live | Via partner | Live |
| Accountant export | CSV journal with named accounts | QuickBooks sync | QuickBooks sync | Deep integrations |
| Native apps in the stores | Not yet: Android builds locally today, iOS waits on Xcode, store accounts pending | Yes | Yes | Yes |
| Implementation | Self-serve signup, weekly demo shop | Self-serve | Self-serve, 14-day trial | Sales-led, weeks |

**Gaps to own in the pitch, not hide:**

- live card processing;
- financing;
- store apps;
- a QuickBooks sync (we export CSV only).

The first three are vendor flips already scoped. The fourth is a real gap for shops with a bookkeeper.

## Our wedge (what nobody else has)

1. **Techs get paid when the job gets paid.** Earned-wage cash-out comes from the same ledger that books the
   invoice. The best competitor answer is Housecall Pro's Instapay, which speeds up the *owner's* money.
   Retention is a trade-business owner's #1 people problem, and this is a hiring tool.
2. **An agent with a leash.** Every automated action carries its rationale and a trust level the owner can
   only tighten, never loosen. Competitors sell AI as a receptionist; ours runs the back office, and its
   decisions are auditable.
3. **Fintech-grade books underneath.** One double-entry ledger with database-enforced invariants: no overpay,
   no over-refund, append-only corrections. Money screens can't disagree with each other.

## Five demo moments that win

1. **Quote to approval on the phone:** the customer approves from a text link, and the deposit invoice is
   created and texted automatically.
2. **"Pay part now":** the customer pays $300 of $1,200. They get a receipt showing the balance, the reminder
   later asks for $900, not $1,200, and the owner's Money tile moves.
3. **A bounced check, fixed in two taps:** the owner hits Reverse, gives a reason, and it's owed again, with
   a clean audit trail.
4. **The tech cashes out tonight:** the job gets paid, the earned pay appears, the tech requests it and the
   owner approves. *(Say that it's mock-gated until the payout rail is live.)*
5. **The evening digest:** "Today: 3 jobs done, $2,340 collected, 2 quotes out, 1 thing needs you." Then
   show the trust dial.

## Sources

- [Housecall Pro pricing](https://www.housecallpro.com/pricing/)
- [Housecall Pro Instapay](https://www.housecallpro.com/features/instapay/)
- [Jobber pricing](https://www.getjobber.com/pricing/)
- [ServiceTitan pricing breakdown, Tooled Up Pro](https://tooleduppro.com/guides/servicetitan-pricing/)
