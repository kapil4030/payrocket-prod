/**
 * The session store — real Supabase auth, no SDK. Pure enough to unit-test in
 * Node (fetch and storage are injected); the app reads it through
 * useSession() in session-context.tsx.
 *
 * Sign-in: POST /auth/v1/token?grant_type=password → access/refresh tokens.
 * The access token then drives BOTH protocols (commands door + PostgREST).
 * After sign-in we resolve WHO this is — role, name, tenant — through the
 * `me.get` command (the server's resolveActor), because roles live in
 * app_user, not in the JWT.
 */
import { FieldOSClient } from '@field-os/client';
import type { MeResult } from '@field-os/client';

/** The signed-in identity — exactly what the server's me.get returns. */
export type Actor = MeResult;

export interface SessionState {
  status: 'loading' | 'signed_out' | 'signed_in';
  token: string;
  refreshToken: string;
  /** Epoch ms when the access token expires. */
  expiresAt: number;
  actor: Actor | null;
  /** Human-readable failure from the last sign-in attempt. */
  error: string | null;
}

export interface SessionDeps {
  /** Customer share-link base (the app's /s/ page). */
  shareBase?: string;
  url: string;
  anonKey: string;
  fetch: typeof fetch;
  storage: { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void>; removeItem(k: string): Promise<void> };
  now?: () => number;
}

const KEY = 'field-os-session-v1';

export class SessionStore {
  private deps: SessionDeps;
  private state: SessionState = { status: 'loading', token: '', refreshToken: '', expiresAt: 0, actor: null, error: null };
  private listeners = new Set<() => void>();

  constructor(deps: SessionDeps) {
    this.deps = deps;
  }

  getState(): SessionState {
    return this.state;
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };

  private set(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** A FieldOSClient for the current token (cheap to construct; no caching to go stale). */
  client(): FieldOSClient {
    return new FieldOSClient({ url: this.deps.url, token: this.state.token, anonKey: this.deps.anonKey, fetch: this.deps.fetch, shareBase: this.deps.shareBase });
  }

  /** Restore a persisted session at boot; refresh it if expired. */
  async hydrate(): Promise<void> {
    try {
      const raw = await this.deps.storage.getItem(KEY);
      if (!raw) return this.set({ status: 'signed_out' });
      const saved = JSON.parse(raw) as Pick<SessionState, 'token' | 'refreshToken' | 'expiresAt' | 'actor'>;
      const now = this.deps.now?.() ?? Date.now();
      if (saved.expiresAt > now + 60_000 && saved.actor) {
        return this.set({ status: 'signed_in', ...saved, error: null });
      }
      if (saved.refreshToken) {
        this.set({ refreshToken: saved.refreshToken });
        const ok = await this.refresh();
        if (ok) return;
      }
      await this.deps.storage.removeItem(KEY);
      this.set({ status: 'signed_out' });
    } catch {
      this.set({ status: 'signed_out' });
    }
  }

  async signIn(email: string, password: string): Promise<boolean> {
    this.set({ error: null });
    const grant = await this.tokenRequest('password', { email, password });
    if (!grant) return false;
    return this.completeSignIn(grant);
  }

  /**
   * Self-serve onboarding: create the auth login, then the BUSINESS
   * (tenant.signup — the one pre-identity command), then resolve the actor.
   */
  async signUpNewBusiness(
    email: string,
    password: string,
    biz: { businessName: string; ownerName: string; phone: string },
  ): Promise<boolean> {
    this.set({ error: null });
    try {
      const res = await this.deps.fetch(`${this.deps.url.replace(/\/+$/, '')}/auth/v1/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: this.deps.anonKey },
        body: JSON.stringify({ email, password }),
      });
      const json = (await res.json()) as {
        access_token?: string; refresh_token?: string; expires_in?: number;
        error_description?: string; msg?: string;
      };
      if (!res.ok) {
        this.set({ error: json.error_description ?? json.msg ?? `Sign-up failed (HTTP ${res.status})` });
        return false;
      }
      if (!json.access_token) {
        // Email confirmation is on for this environment — the session arrives
        // only after the user clicks the link.
        this.set({ error: 'Check your email to confirm the account, then sign in.' });
        return false;
      }
      const now = this.deps.now?.() ?? Date.now();
      this.set({ token: json.access_token, refreshToken: json.refresh_token ?? '', expiresAt: now + (json.expires_in ?? 3600) * 1000 });
      await this.client().signup({ businessName: biz.businessName, ownerName: biz.ownerName, phone: biz.phone, email });
      return this.resolveActor();
    } catch (e) {
      this.set({ error: e instanceof Error ? e.message : 'Sign-up failed' });
      return false;
    }
  }

  /** Join an existing team: create the login, redeem the invite code the
   * owner texted, and resolve as the invited teammate. */
  async joinTeam(email: string, password: string, code: string): Promise<boolean> {
    this.set({ error: null });
    try {
      const res = await this.deps.fetch(`${this.deps.url.replace(/\/+$/, '')}/auth/v1/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: this.deps.anonKey },
        body: JSON.stringify({ email, password }),
      });
      const json = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string; msg?: string };
      if (!res.ok) {
        this.set({ error: json.error_description ?? json.msg ?? `Sign-up failed (HTTP ${res.status})` });
        return false;
      }
      if (!json.access_token) {
        this.set({ error: 'Check your email to confirm the account, then sign in and enter the code again.' });
        return false;
      }
      const now = this.deps.now?.() ?? Date.now();
      this.set({ token: json.access_token, refreshToken: json.refresh_token ?? '', expiresAt: now + (json.expires_in ?? 3600) * 1000 });
      await this.client().acceptInvite(code);
      return this.resolveActor();
    } catch (e) {
      this.set({ error: e instanceof Error ? e.message : 'Joining failed' });
      return false;
    }
  }

  /** Dev fallback: paste a JWT signed with the local secret (docs/10). */
  async signInWithToken(token: string): Promise<boolean> {
    this.set({ token, refreshToken: '', expiresAt: (this.deps.now?.() ?? Date.now()) + 3600_000, error: null });
    return this.resolveActor();
  }

  async refresh(): Promise<boolean> {
    const grant = await this.tokenRequest('refresh_token', { refresh_token: this.state.refreshToken });
    if (!grant) {
      this.set({ status: 'signed_out', token: '', refreshToken: '', actor: null });
      return false;
    }
    return this.completeSignIn(grant);
  }

  /** Re-fetch the actor (role, tenant rules) without touching tokens — e.g. after settings.update. */
  async reloadActor(): Promise<void> {
    try {
      const actor = await this.client().command('me.get', {});
      this.set({ actor });
    } catch {
      /* keep the current actor; the next hydrate or sign-in corrects it */
    }
  }

  /** Sign out. Revokes the refresh token server-side first (r5 M2: clearing local storage alone left a stolen
   * refresh token working after "sign out"); `everywhere` ends every session of this login. Best-effort: an
   * offline sign-out still clears this device. */
  async signOut(opts: { everywhere?: boolean } = {}): Promise<void> {
    const token = this.state.token;
    if (token) {
      await this.deps.fetch(`${this.deps.url.replace(/\/+$/, '')}/auth/v1/logout?scope=${opts.everywhere ? 'global' : 'local'}`, {
        method: 'POST',
        headers: { apikey: this.deps.anonKey, authorization: `Bearer ${token}` },
      }).catch(() => undefined);
    }
    await this.deps.storage.removeItem(KEY).catch(() => undefined);
    this.set({ status: 'signed_out', token: '', refreshToken: '', expiresAt: 0, actor: null, error: null });
  }

  private async tokenRequest(grantType: string, body: Record<string, string>): Promise<{ access_token: string; refresh_token: string; expires_in: number } | null> {
    try {
      const res = await this.deps.fetch(`${this.deps.url.replace(/\/+$/, '')}/auth/v1/token?grant_type=${grantType}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: this.deps.anonKey },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string; msg?: string };
      if (!res.ok || !json.access_token) {
        this.set({ error: json.error_description ?? json.msg ?? `Sign-in failed (HTTP ${res.status})` });
        return null;
      }
      return { access_token: json.access_token, refresh_token: json.refresh_token ?? '', expires_in: json.expires_in ?? 3600 };
    } catch (e) {
      this.set({ error: e instanceof Error ? e.message : 'Network error' });
      return null;
    }
  }

  private async completeSignIn(grant: { access_token: string; refresh_token: string; expires_in: number }): Promise<boolean> {
    const now = this.deps.now?.() ?? Date.now();
    this.set({ token: grant.access_token, refreshToken: grant.refresh_token, expiresAt: now + grant.expires_in * 1000 });
    return this.resolveActor();
  }

  private async resolveActor(): Promise<boolean> {
    try {
      const actor = await this.client().command('me.get', {});
      this.set({ status: 'signed_in', actor, error: null });
      const { token, refreshToken, expiresAt } = this.state;
      await this.deps.storage.setItem(KEY, JSON.stringify({ token, refreshToken, expiresAt, actor })).catch(() => undefined);
      return true;
    } catch (e) {
      this.set({
        status: 'signed_out', token: '', refreshToken: '', actor: null,
        error: e instanceof Error ? e.message : 'This login has no Payrocket user',
      });
      return false;
    }
  }
}
