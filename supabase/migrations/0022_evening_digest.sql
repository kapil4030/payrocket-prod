-- 0022_evening_digest.sql — docs/19 #13. One new event type; the detector
-- (_shared/detectors.ts's detectEveningDigest) and the policy
-- (@field-os/agent's eveningDigest, 'notify_owner' — already a known trust-
-- override kind, so no change needed there) do the rest. No new tables: the
-- detector reads activity_log, the ledger, estimate and proposal, exactly
-- like computeBusinessPulse (metrics.ts) already does for the Money tab.

alter type domain_event_type add value if not exists 'digest.evening';
