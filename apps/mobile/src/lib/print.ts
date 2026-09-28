/**
 * Print support for a single on-screen element (docs/19 S11). Web-only —
 * native has no OS print dialog without expo-print, and the spec is "the
 * view", not printing per se, so on native the clean receipt/share layout
 * IS the deliverable and this hook is a no-op there.
 *
 * `usePrintArea(nativeID)` injects a `@media print` rule (once per mount,
 * removed on unmount) that hides everything on the page except the element
 * with that `nativeID` — the standard "print just this card" trick. RN Web
 * turns `nativeID` into a real DOM `id`, so no extra web-only markup is
 * needed on the printable element itself.
 */
import { useEffect } from 'react';
import { Platform } from 'react-native';

export function usePrintArea(nativeID: string): void {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const style = document.createElement('style');
    style.setAttribute('data-print-area', nativeID);
    style.textContent = `
      @media print {
        body * { visibility: hidden; }
        #${nativeID}, #${nativeID} * { visibility: visible; }
        #${nativeID} { position: absolute; left: 0; top: 0; width: 100%; }
      }
    `;
    document.head.appendChild(style);
    return () => { document.head.removeChild(style); };
  }, [nativeID]);
}

/** Triggers the browser print dialog on web; a harmless no-op on native
 * (the "Print" button only renders on web — see the receipt/share screens). */
export function printNow(): void {
  if (Platform.OS === 'web' && typeof window !== 'undefined') window.print();
}
