/**
 * pwa.ts — Registers the web app's service worker (sw.js, offline support).
 * Only in production builds served over http(s); the extension never loads this.
 */
if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !(window as any).Capacitor?.isNativePlatform?.() && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* offline support is optional */ });
  });
}
export {};
