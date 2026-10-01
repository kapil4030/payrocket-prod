// Text generation for owner-facing drafting (site copy today). Plain fetch to the
// Anthropic Messages API — no SDK, so this file stays importable by Deno and Node
// tests alike. No key → undefined, and callers use their deterministic drafts.
// Only public business facts are ever sent (name, trades, area, the owner's own notes).
import type { CommandCtx } from './commands/context.ts';

export function aiFromEnv(env: (k: string) => string | undefined, fetchImpl: typeof fetch = fetch): CommandCtx['ai'] {
  const key = env('ANTHROPIC_API_KEY') ?? '';
  if (!key) return undefined;
  const model = env('FIELD_OS_AI_MODEL') || 'claude-haiku-4-5';
  return {
    async complete(system, user, maxTokens = 600) {
      const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
      });
      if (!res.ok) throw new Error(`ai: ${res.status}`);
      const j = await res.json() as { content?: { type: string; text?: string }[] };
      return (j.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('').trim();
    },
  };
}
