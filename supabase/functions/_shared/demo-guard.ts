// The shared demo login (one-tap "Explore the demo shop" on /sign-in, Oct 2) is public by design, so the demo
// business must not be a megaphone: no website publishing/content (public page), no AI drafting (cost), no
// invites/teammates, no settings or trust changes, no bulk imports. Everything else — jobs, quotes, invoices,
// the agent — stays explorable and is wiped by the Monday reseed. Real texts are suppressed in the rail (messaging.ts).
import { CommandError } from './commands/context.ts';

export const DEMO_BLOCKED = new Set([
  'site.update', 'site.aiDraft', 'user.invite', 'user.create', 'user.setRate', 'settings.update', 'settings.trust',
  'customer.import', 'customer.portalLink', 'user.registerPushToken', 'user.setNotifyPrefs',
]);

export function assertDemoAllowed(sub: string, demoAuthUser: string | undefined, command: string): void {
  if (demoAuthUser && sub === demoAuthUser && DEMO_BLOCKED.has(command)) {
    throw new CommandError('forbidden', 'this is the shared demo — create your free account to do this for your own business');
  }
}
