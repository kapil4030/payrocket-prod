/**
 * Shared bits for the Agent inbox: the proposal row shape, how an action
 * describes itself in plain words, and the trust-dial config. Pulled out of
 * (tabs)/agent.tsx and agent-settings.tsx so the inbox and the dial (two
 * separate routes, like the prototype) share one source of truth instead of
 * two copies drifting apart.
 */
import { Colors, FontSizes, Radius, Spacing } from '@/lib/theme';
import { StyleSheet } from 'react-native';

export interface ProposalListRow {
  id: string;
  trust: 'auto' | 'draft' | 'human';
  status: 'pending' | 'executed' | 'approved' | 'dismissed' | 'failed';
  rationale: string;
  action: { kind: string; [k: string]: unknown };
  created_at: string;
}

export const TRUST_TONE = { auto: 'success', draft: 'warning', human: 'danger' } as const;
export const LEVELS = ['auto', 'draft', 'human'] as const;
export const RANK = { auto: 0, draft: 1, human: 2 } as const;

/** The action kinds the dial governs, in plain words — same list settings.trust accepts. */
export const DIAL_KINDS: { kind: string; label: string }[] = [
  { kind: 'assign_job', label: 'Putting a tech on a job' },
  { kind: 'draft_invoice', label: 'Drafting invoices' },
  { kind: 'draft_estimate', label: 'Drafting quotes from new leads' },
  { kind: 'send_share_link', label: 'Texting customers their links' },
  { kind: 'send_reminder', label: 'Payment reminders' },
  { kind: 'send_quote_followup', label: 'Following up on quiet quotes' },
  { kind: 'send_review_ask', label: 'Review asks after payment' },
  { kind: 'reply_customer', label: 'Replying to customers' },
  { kind: 'notify_owner', label: 'Notifying you' },
];

export function describeAction(a: ProposalListRow['action']): string {
  switch (a.kind) {
    case 'notify_owner': return String(a.title ?? 'Heads-up for the owner');
    case 'assign_job': return `Assign ${String(a.technicianName ?? 'a tech')} to a job`;
    case 'draft_invoice': return 'Draft the invoice for a finished job';
    case 'draft_estimate': return `Draft a quote: ${String(a.title ?? 'from a new lead')}`;
    case 'send_share_link': return `Text the ${String(a.shareKind ?? 'document')} link to the customer`;
    case 'send_reminder': return `Send a payment reminder (${String(a.channel ?? 'email')})`;
    case 'send_quote_followup': return 'Text a follow-up on a quiet quote';
    case 'send_review_ask': return 'Text a review ask to a paying customer';
    case 'reply_customer': return 'Reply to a customer message';
    case 'page_oncall': return 'Page the on-call tech';
    case 'explain_cashflow': return 'Explain a cash-flow dip';
    case 'flag_anomaly': return String(a.text ?? 'Anomaly flagged for review');
    case 'send_receipt': return 'Text the customer a payment receipt';
    // Never show a raw policy key (docs/17 P1: "send_receipt" on the Agent tab).
    default: { const k = String(a.kind).replace(/_/g, ' '); return k.charAt(0).toUpperCase() + k.slice(1); }
  }
}

/** Styles shared by the inbox list and the decision trail. */
export const agentStyles = StyleSheet.create({
  propHead: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, marginBottom: Spacing.xs },
  propTitle: { flex: 1, fontSize: FontSizes.base, fontWeight: '800', color: Colors.ink },
  rationale: { fontSize: FontSizes.sm, color: Colors.slate, lineHeight: 19, marginBottom: Spacing.sm },
  trailRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.xs },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.line },
  trailTitle: { fontSize: FontSizes.sm, fontWeight: '700', color: Colors.ink },
  meta: { fontSize: FontSizes.xs, color: Colors.slate, marginTop: 1, marginBottom: Spacing.xs },
  dialRow: { marginTop: Spacing.md },
  dialLabel: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.ink, marginBottom: Spacing.xs },
  dialChips: { flexDirection: 'row', gap: Spacing.xs },
  chip: { borderRadius: Radius.pill, borderWidth: 1, borderColor: Colors.line, paddingHorizontal: 14, paddingVertical: 6, backgroundColor: Colors.paper },
  chipActive: { backgroundColor: Colors.navy, borderColor: Colors.navy },
  chipLocked: { opacity: 0.45 },
  chipText: { fontSize: FontSizes.xs, fontWeight: '800', color: Colors.slate },
  chipTextActive: { color: Colors.white },
  chipTextLocked: { color: Colors.gray },
  dialDefault: { fontSize: 10, color: Colors.gray, marginTop: 3 },
  tabBar: { flexDirection: 'row', gap: Spacing.xs, marginBottom: Spacing.md },
  tabBtn: { flex: 1, borderRadius: Radius.pill, paddingVertical: Spacing.sm, alignItems: 'center', backgroundColor: Colors.white, borderWidth: 1, borderColor: Colors.line },
  tabBtnActive: { backgroundColor: Colors.navy, borderColor: Colors.navy },
  tabBtnText: { fontSize: FontSizes.sm, fontWeight: '800', color: Colors.slate },
  tabBtnTextActive: { color: Colors.white },
});
