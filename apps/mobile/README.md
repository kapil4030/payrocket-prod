# apps/mobile — not yet

There is no mobile app in this repo. The prototype (`field-os`, Expo + expo-router, `src/app/*`) remains
the UI spec: docs/07-ia-cut.md (in the prototype) lists the 21 route files that ship and the 12 spine
screens; docs/09-ui-simplification.md here carries the current direction.

It gets ported after the backend spine is real (ledger-post, agent-worker, stripe-webhook — see
`supabase/functions/README.md`), as a thin client: reads derived state, posts commands, no money math,
no policy logic (CLAUDE.md rule 3). When it lands it goes here, as its own workspace, with the spine e2e
in `apps/mobile/e2e`.
