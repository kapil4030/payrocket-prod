/** Status words for the CUSTOMER's pages (/s, /p): their point of view, not the shop's.
 * A "sent" invoice is something they owe; a "sent" quote is something waiting on their OK. */
export function customerStatus(kind: string, status: string): string {
  if (kind === 'invoice') {
    if (status === 'sent') return 'To pay';
    if (status === 'overdue') return 'Past due';
    if (status === 'paid') return 'Paid';
    if (status === 'void') return 'Cancelled';
    if (status === 'refunded') return 'Refunded';
  }
  if (kind === 'estimate' || kind === 'job_change') {
    if (status === 'sent' || status === 'pending' || status === 'needs your OK') return 'Needs your OK';
    if (status === 'approved') return 'Approved';
    if (status === 'declined') return 'Declined';
    if (status === 'changes_requested') return 'Changes asked';
    if (status === 'expired') return 'Expired';
  }
  return status;
}
