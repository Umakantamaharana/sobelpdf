/**
 * native.ts — Glue for the Android app (Capacitor shell around this web build).
 * Does nothing in a browser. When the OS hands us a PDF ("Open with", "Share",
 * or default app), open it in the reader through Capacitor's local content
 * route, and make the system Back button walk back through the app's history.
 */
type Native = { displayName?: (uri: string) => string; canRead?: (uri: string) => boolean };
type Cap = { isNativePlatform?: () => boolean; convertFileSrc?: (u: string) => string };
const cap = (window as unknown as { Capacitor?: Cap }).Capacitor;
const native = () => (window as unknown as { SobelNative?: Native }).SobelNative;

/** localStorage: Capacitor content URL → recents fingerprint (written by viewer.ts). */
export const HANDED_KEY = 'sobelpdf.handedOver';
const LAUNCH_KEY = 'sobelpdf.launchHandled';

if (cap?.isNativePlatform?.()) {
  const open = (url: string) => {
    if (!/^(content|file):/i.test(url)) return;
    const src = cap.convertFileSrc ? cap.convertFileSrc(url) : url;
    const next = new URL('./', location.href);
    if (native()?.canRead?.(url) === false) {
      // Access ended (the app was restarted and Android re-sent the old intent):
      // reopen the copy kept in recent files, if there is one.
      let fp: string | undefined;
      try {
        fp = JSON.parse(localStorage.getItem(HANDED_KEY) || '{}')[src];
      } catch {
        /* no map yet */
      }
      if (!fp) return;
      next.searchParams.set('recent', fp);
    } else {
      next.searchParams.set('file', src);
      const name = native()?.displayName?.(url);
      if (name) next.searchParams.set('name', name);
    }
    if (location.href !== next.href) location.href = next.href;
  };
  import('@capacitor/app').then(({ App }) => {
    // The launch intent is reported again on every page load: act on it once
    // per app process, or Back to the home screen would reopen the document.
    App.getLaunchUrl()
      .then((r) => {
        if (!r?.url || sessionStorage.getItem(LAUNCH_KEY) === r.url) return;
        sessionStorage.setItem(LAUNCH_KEY, r.url);
        open(r.url);
      })
      .catch(() => {});
    App.addListener('appUrlOpen', (e) => open(e.url));
    // Back: close the sidebar overlay first, then leave the document for the
    // home screen, then (on the home screen) send the app to the background.
    // Capacitor's own `canGoBack` is unreliable after a programmatic navigation,
    // so decide from the page itself.
    App.addListener('backButton', () => {
      if (document.body.classList.contains('sidebar-open')) {
        void import('@sobelpdf/reader/core/settings').then(({ settings }) => settings.set('viewing.sidebar.visible', false));
      } else if (location.search) {
        if (history.length > 1) history.back();
        else location.replace(new URL('./', location.href).href);
      } else {
        void App.minimizeApp();
      }
    });
  });
}
export {};
