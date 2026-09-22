/** React wiring for the SessionStore: one store per app, hydrated at boot. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react';

import { SHARE_BASE_URL, SUPABASE_ANON_KEY, SUPABASE_URL } from './config';
import { SessionStore } from './session';
import type { SessionState } from './session';

const Ctx = createContext<SessionStore | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const store = useMemo(
    () => new SessionStore({ url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY, shareBase: SHARE_BASE_URL, fetch: (...a) => fetch(...a), storage: AsyncStorage }),
    [],
  );
  useEffect(() => {
    void store.hydrate();
  }, [store]);
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

export function useSessionStore(): SessionStore {
  const store = useContext(Ctx);
  if (!store) throw new Error('useSessionStore outside SessionProvider');
  return store;
}

export function useSession(): SessionState {
  const store = useSessionStore();
  return useSyncExternalStore(store.subscribe, () => store.getState(), () => store.getState());
}
