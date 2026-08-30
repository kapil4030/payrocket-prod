import type { DomainEvent, Policy, PolicyContext, Proposal } from './types.ts';
import { DEFAULT_POLICIES } from './policies.ts';

/** Run every policy against one event. Pure: returns proposals, executes nothing. */
export function decide(event: DomainEvent, ctx: PolicyContext, policies: Policy[] = DEFAULT_POLICIES): Proposal[] {
  const out: Proposal[] = [];
  for (const p of policies) {
    const r = p(event, ctx);
    if (!r) continue;
    if (Array.isArray(r)) out.push(...r);
    else out.push(r);
  }
  return out;
}

/** Split proposals by what should happen next. */
export function triage(proposals: Proposal[]) {
  return {
    execute: proposals.filter((p) => p.trust === 'auto'),
    review: proposals.filter((p) => p.trust === 'draft'),
    escalate: proposals.filter((p) => p.trust === 'human'),
  };
}
