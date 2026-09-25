/** Cloudflare Turnstile on the web (docs/18 #7 web half): loads the widget script on demand and
 * renders the challenge into a plain div; `onToken` gets the token ('' when it expires or errors).
 * Native builds render nothing — the public site is web-only. */
import React, { useEffect, useId } from 'react';
import { Platform, View } from 'react-native';

/* eslint-disable @typescript-eslint/no-explicit-any */
let loading: Promise<void> | null = null;
function loadScript(): Promise<void> {
  const w = window as any;
  if (w.turnstile) return Promise.resolve();
  if (!loading) {
    loading = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { loading = null; reject(new Error('turnstile script blocked')); };
      document.head.appendChild(s);
    });
  }
  return loading;
}

export function Turnstile({ siteKey, onToken, onError }: { siteKey: string; onToken: (t: string) => void; onError?: () => void }) {
  const id = `ts-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  useEffect(() => {
    if (Platform.OS !== 'web' || !siteKey) return undefined;
    let widget: string | undefined;
    let dead = false;
    loadScript().then(() => {
      if (dead) return;
      widget = (window as any).turnstile.render(`#${id}`, {
        sitekey: siteKey,
        callback: (t: string) => onToken(t),
        'expired-callback': () => onToken(''),
        'error-callback': () => { onToken(''); onError?.(); },
      });
    }).catch(() => onError?.());
    return () => {
      dead = true;
      if (widget !== undefined) (window as any).turnstile?.remove(widget);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteKey, id]);
  if (Platform.OS !== 'web' || !siteKey) return null;
  return <View nativeID={id} style={{ minHeight: 65, marginTop: 8 }} />;
}
